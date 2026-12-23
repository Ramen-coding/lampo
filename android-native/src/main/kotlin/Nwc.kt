package io.github.ramencoding.lampo

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArraySet
import java.util.concurrent.atomic.AtomicInteger

/** Il codice "nostr+walletconnect://…". Vale come una password: chi lo ha può spendere. */
class NwcLink(val uri: String, val wallet: String, val secret: String, val relays: List<String>, val address: String?)

private val LINK = Regex("nostr\\+?walletconnect:(?://)?([0-9a-f]{64})/?\\?(\\S+)", RegexOption.IGNORE_CASE)

fun parseNwc(raw: String): NwcLink? {
    val (wallet, query) = LINK.find(raw)?.destructured ?: return null
    val fields = query.split('&').groupBy({ it.substringBefore('=').lowercase() }, { urlDecode(it.substringAfter('=', "")) })
    val relays = fields["relay"].orEmpty().distinct().filter {
        it.startsWith("ws", ignoreCase = true) && it.replaceFirst("ws", "http", ignoreCase = true).toHttpUrlOrNull() != null
    }
    val secret = fields["secret"]?.first()?.lowercase()?.takeIf(::isSecretKey)
    if (relays.isEmpty() || secret == null || !isPublicKey(wallet.lowercase())) return null
    return NwcLink(raw.trim(), wallet.lowercase(), secret, relays, cleanAddress(fields["lud16"]?.first()))
}

/**
 * UNSENT: la richiesta non è mai partita. SILENT: partita, ma senza risposta: può essere stata eseguita.
 * REFUSED: il servizio ha risposto con un errore.
 */
enum class Why { UNSENT, SILENT, REFUSED }

class NwcError(val why: Why, val code: String = "", val raw: String = "") : AppError(explain(why, code, raw)) {
    /** Di sicuro il pagamento non è partito, o è finito male. */
    val isFinal = why == Why.UNSENT || code in FINAL || Regex("FAILURE_REASON_|already (been )?paid|failed recently", RegexOption.IGNORE_CASE) in raw

    /** Il servizio ha perso il nodo mentre pagava: può essere andato a buon fine. */
    val isUnclear = Regex("Unavailable|\\bEOF\\b|cancel|transport|connection|closing|timed?[ -]?out|deadline", RegexOption.IGNORE_CASE) in raw
}

private val FINAL = setOf(
    "INSUFFICIENT_BALANCE", "QUOTA_EXCEEDED", "RESTRICTED", "UNAUTHORIZED", "EXPIRED", "NOT_IMPLEMENTED",
    "RATE_LIMITED", "BAD_REQUEST", "UNSUPPORTED_ENCRYPTION",
)

private fun explain(why: Why, code: String, raw: String): String = when {
    why == Why.UNSENT -> "Relay Nostr non raggiungibile. Controlla la rete e riprova."
    why == Why.SILENT -> "Il servizio NWC non risponde. Riprova tra qualche secondo."
    code == "INSUFFICIENT_BALANCE" || "INSUFFICIENT_BALANCE" in raw -> "Saldo insufficiente, contando anche le commissioni."
    code == "QUOTA_EXCEEDED" -> "Superato il limite di spesa impostato per questo collegamento."
    code == "RESTRICTED" -> "Questo collegamento non ha il permesso per questa operazione. Creane uno con quel permesso attivo."
    code == "UNAUTHORIZED" || code == "EXPIRED" -> "Questo collegamento è scaduto o è stato revocato. Creane uno nuovo."
    code == "NOT_IMPLEMENTED" -> "Il servizio NWC non prevede questa operazione."
    code == "RATE_LIMITED" || raw.contains("failed recently", true) -> "Troppi tentativi ravvicinati. Aspetta qualche secondo."
    "NO_ROUTE" in raw -> "Nessun percorso trovato. Riprova tra poco."
    "FAILURE_REASON_TIMEOUT" in raw -> "Tempo scaduto: il pagamento non è partito, puoi riprovare."
    raw.contains("already", true) && raw.contains("paid", true) -> "Questa fattura è già stata pagata."
    raw.contains("expired", true) -> "Questa fattura è scaduta. Chiedine una nuova."
    "FAILURE_REASON_" in raw -> "Pagamento non riuscito."
    else -> raw.ifEmpty { "Il servizio ha rifiutato la richiesta." }
}

/** Una fattura, pagata o ricevuta, come la vede il servizio. */
private fun tx(json: JSONObject) = Tx(
    state = if (!json.isNull("state")) json.getString("state").lowercase() else if (json.optLong("settled_at") > 0) "settled" else "pending",
    incoming = json.optString("type") == "incoming",
    hash = json.optString("payment_hash"),
    memo = if (json.isNull("description")) "" else json.getString("description"),
    at = (json.optLong("settled_at").takeIf { it > 0 } ?: json.optLong("created_at")) * 1000,
    sat = json.optLong("amount") / 1000,
    feeSat = json.feeSat(),
)

private fun JSONObject.feeSat(): Long? = if (isNull("fees_paid")) null else optLong("fees_paid") / 1000

private const val INFO = 13194
private const val REQUEST = 23194
private const val RESPONSE = 23195
private val NOTIFICATIONS = listOf(23196, 23197)

/** Dopo questi secondi il servizio deve ignorare un pagamento: non può partire a sorpresa più tardi. */
private const val PAY_VALID_S = 60L

/**
 * Nostr Wallet Connect (NIP-47): una richiesta cifrata va sul relay, il servizio la esegue e risponde
 * allo stesso modo. Non c'è un aggancio da fare: i relay si aprono da soli alla prima richiesta.
 */
class Nwc(val link: NwcLink, nip44: Boolean?, private val web: OkHttpClient = http, private val clock: () -> Long = ::now) : Wallet {
    /** La cifratura capita dal servizio; null finché non lo si sa. */
    @Volatile var nip44 = nip44
        private set

    override val activity = MutableSharedFlow<Unit>(extraBufferCapacity = 1, onBufferOverflow = BufferOverflow.DROP_OLDEST)

    @Volatile override var ping = 0L
        private set

    private val keys = Nostr(link.secret, link.wallet)
    private var session: Session? = null

    private class Pending(relays: Int) {
        val reply = CompletableDeferred<JSONObject>()
        val relays = AtomicInteger(relays)
    }

    /** Un'apertura dei relay: basta che ne risponda uno. Caduto l'ultimo, se ne fa un'altra. */
    private inner class Session : WebSocketListener() {
        val open = CompletableDeferred<Unit>()
        val info = CompletableDeferred<JSONObject>()
        private val pending = ConcurrentHashMap<String, Pending>()
        private val live = CopyOnWriteArraySet<WebSocket>()
        private val left = AtomicInteger(link.relays.size)
        val isDead get() = left.get() == 0
        private val sockets = link.relays.map { web.newWebSocket(Request.Builder().url(it).build(), this) }

        @Volatile private var ended = false

        fun end() {
            ended = true
            sockets.forEach(WebSocket::cancel)
        }

        override fun onOpen(webSocket: WebSocket, response: Response) {
            val from = JSONArray().put(link.wallet)
            val replies = JSONObject().put("kinds", JSONArray(NOTIFICATIONS + RESPONSE)).put("authors", from)
                .put("#p", JSONArray().put(keys.pubkey)).put("since", clock() / 1000 - 600) // l'orologio del servizio può essere indietro
            val about = JSONObject().put("kinds", JSONArray().put(INFO)).put("authors", from).put("limit", 1)
            webSocket.send(JSONArray().put("REQ").put("lampo").put(replies).put(about).toString())
            live += webSocket
            open.complete(Unit)
        }

        override fun onMessage(webSocket: WebSocket, text: String) {
            val msg = runCatching { JSONArray(text) }.getOrNull() ?: return
            when (msg.optString(0)) {
                "EVENT" -> msg.optJSONObject(2)?.let(::receive)
                "OK" -> if (!msg.optBoolean(2, true) && !msg.optString(3).startsWith("duplicate")) {
                    pending[msg.optString(1)]?.let { if (it.relays.decrementAndGet() == 0) it.reply.completeExceptionally(NwcError(Why.UNSENT)) }
                }
                "CLOSED" -> webSocket.cancel() // il relay non ascolta più: da qui non arriverebbero risposte
            }
        }

        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) { webSocket.close(1000, null) }
        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = lost(webSocket)
        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = lost(webSocket)

        private fun lost(socket: WebSocket) {
            live -= socket
            if (left.decrementAndGet() > 0) return
            val wasOpen = !open.completeExceptionally(NwcError(Why.UNSENT))
            pending.values.forEach { it.reply.completeExceptionally(NwcError(Why.SILENT)) }
            if (wasOpen && !ended) activity.tryEmit(Unit)
        }

        private fun receive(event: JSONObject) {
            // La firma copre anche a quale richiesta si risponde: senza controllarla un relay
            // potrebbe spacciare un vecchio "pagato" per la risposta di adesso.
            if (event.optString("pubkey") != link.wallet || !isAuthentic(event)) return
            when (event.optInt("kind")) {
                INFO -> info.complete(event)
                in NOTIFICATIONS -> activity.tryEmit(Unit)
                RESPONSE -> {
                    val wait = pending[event.tag("e")] ?: return
                    val answer = runCatching { JSONObject(keys.decrypt(event.getString("content"))) }.getOrNull() ?: return
                    val error = answer.optJSONObject("error")
                    if (error == null) wait.reply.complete(answer.optJSONObject("result") ?: JSONObject())
                    else wait.reply.completeExceptionally(NwcError(Why.REFUSED, error.optString("code"), error.optString("message")))
                }
            }
        }

        suspend fun ask(event: JSONObject, timeout: Long): JSONObject {
            val id = event.getString("id")
            val wait = Pending(live.size)
            pending[id] = wait
            try {
                val text = """["EVENT",$event]"""
                if (live.count { it.send(text) } == 0) throw NwcError(Why.UNSENT)
                return withTimeoutOrNull(timeout) { wait.reply.await() } ?: throw NwcError(Why.SILENT)
            } finally {
                pending -= id
            }
        }
    }

    @Synchronized override fun close() {
        session?.end()
        session = null
    }

    @Synchronized private fun current() = session?.takeUnless { it.isDead } ?: Session().also { session = it }

    private suspend fun call(method: String, params: JSONObject, timeout: Long = 15_000, validS: Long = 0) = withContext(Dispatchers.Default) {
        val session = current().also { it.open.await() }
        // La prima volta si legge dal biglietto da visita del servizio quale cifratura capisce.
        val v2 = nip44 ?: withTimeoutOrNull(4_000) { session.info.await() }
            .let { it == null || "nip44_v2" in it.tag("encryption").orEmpty() }.also { nip44 = it }
        val tags = JSONArray().put(JSONArray().put("p").put(link.wallet))
        if (v2) tags.put(JSONArray().put("encryption").put("nip44_v2"))
        if (validS > 0) tags.put(JSONArray().put("expiration").put("${clock() / 1000 + validS}"))
        val body = JSONObject().put("method", method).put("params", params).toString()
        val asked = clock()
        session.ask(keys.event(REQUEST, tags, keys.encrypt(body, v2)), timeout).also { if (method == "get_balance") ping = clock() - asked }
    }

    override suspend fun balance(timeout: Long): Long = call("get_balance", JSONObject(), timeout).optLong("balance", -1).let {
        if (it >= 0) it / 1000 else throw AppError("Il servizio NWC non ha comunicato il saldo.")
    }

    /** L'indirizzo Lightning può essere stato creato nel servizio dopo il collegamento. */
    override suspend fun address(): String? = cleanAddress(call("get_info", JSONObject()).optString("lud16"))

    override suspend fun invoice(sat: Long, memo: String): Invoice {
        val params = JSONObject().put("amount", sat * 1000).put("description", memo).put("expiry", 3600)
        return ownInvoice(call("make_invoice", params).optString("invoice"), sat)
    }

    /** Gli ultimi pagamenti, dal più recente. A pezzi: tutti insieme non starebbero in un messaggio cifrato. */
    suspend fun list(limit: Int, offset: Int = 0, incoming: Boolean = false): List<Tx> {
        val params = JSONObject().put("limit", limit).put("offset", offset)
        if (incoming) params.put("type", "incoming")
        val list = call("list_transactions", params).optJSONArray("transactions") ?: return emptyList()
        return (0 until list.length()).mapNotNull { list.optJSONObject(it)?.let(::tx) }
    }

    override fun history(): suspend () -> List<Tx>? {
        var read = 0
        var end = false
        return { if (end) null else list(PAGE, read).also { read += it.size; end = it.size < PAGE }.ifEmpty { null } }
    }

    /** null se il servizio non conosce questa fattura. */
    override suspend fun lookup(hash: String): Tx? = try {
        tx(call("lookup_invoice", JSONObject().put("payment_hash", hash), 8_000))
    } catch (e: NwcError) {
        if (e.code == "NOT_FOUND" || e.raw.contains("not found", true)) null else throw e
    }

    override suspend fun awaitPaid(invoice: Invoice): Long? {
        while (true) {
            val tx = try { lookup(invoice.hash) } catch (_: AppError) { null }
            if (tx?.state == "settled") return tx.sat
            if (tx?.state == "expired") return null
            withTimeoutOrNull(3_000) { activity.first() } // un avviso del servizio accorcia l'attesa
        }
    }

    /**
     * Paga e segue il pagamento fino all'esito. Una risposta persa non è un pagamento fallito: si chiede
     * al servizio com'è finita, e finché non si sa si dice "non si sa". Riprovare alla cieca su un
     * indirizzo nome@dominio pagherebbe due volte.
     */
    override suspend fun pay(invoice: Invoice, sat: Long, big: Boolean): Outcome {
        val params = JSONObject().put("invoice", invoice.text)
        if (invoice.sat == 0L) params.put("amount", sat * 1000)
        val sent = clock()
        val error = try {
            return Outcome.Paid(call("pay_invoice", params, PAY_VALID_S * 1000, PAY_VALID_S).feeSat())
        } catch (e: NwcError) {
            if (e.isFinal) throw e
            e
        }
        val refused = error.why == Why.REFUSED
        var missing = 0
        while (clock() - sent < 90_000 || missing in 1..2) {
            delay(if (refused) 1_000 else 3_000)
            val tx = try {
                lookup(invoice.hash)
            } catch (e: NwcError) {
                if (e.why != Why.REFUSED) continue // relay o servizio irraggiungibili: si riprova
                if (refused && !error.isUnclear) throw error
                return Outcome.Unknown // il servizio non lascia leggere gli esiti
            }
            when {
                tx?.incoming == true -> continue // fattura propria: è l'incasso, non dice nulla del pagamento
                tx?.state == "settled" -> return Outcome.Paid(tx.feeSat)
                tx != null && tx.state != "failed" -> missing = 0
                refused -> if (error.isUnclear) return Outcome.Unknown else throw error
                tx != null -> throw AppError("Pagamento non riuscito.")
                // Mai visto, e la richiesta è scaduta (con un margine per gli orologi): non è partito.
                clock() - sent > (PAY_VALID_S + 15) * 1000 && ++missing >= 3 ->
                    throw AppError("La richiesta non è arrivata al servizio: il pagamento non è partito, puoi riprovare.")
            }
        }
        return Outcome.Unknown
    }
}

fun now() = System.currentTimeMillis()

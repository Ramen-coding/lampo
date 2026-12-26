package io.github.ramencoding.lampo

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import mobile.Mobile
import org.json.JSONObject
import java.util.Base64
import java.util.concurrent.atomic.AtomicInteger

/** Una sessione Lightning Node Connect. Dopo il primo aggancio sono le due chiavi a ritrovare il nodo, non la frase. */
class LncKeys(val phrase: String, val host: String, @Volatile var local: String = "", @Volatile var remote: String = "") {
    constructor(json: JSONObject) : this(json.optString("phrase"), json.optString("host"), json.optString("local"), json.optString("remote"))

    fun toJson(): JSONObject = JSONObject().put("phrase", phrase).put("host", host).put("local", local).put("remote", remote)
}

/** La frase di 10 parole, anche con "||mailbox:porta" in coda, o il link del QR di Lightning Terminal: "frase||mailbox:porta||tipo di sessione". */
fun parsePhrase(raw: String): LncKeys? {
    val linked = urlDecode(raw.trim().substringAfterLast("/pair/", "").split('?', '#', '&')[0]).replace('-', '+').replace('_', '/')
    val plain = if (linked.isEmpty()) raw else runCatching { String(Base64.getDecoder().decode(linked)) }.getOrNull() ?: return null
    val parts = plain.split("||")
    val phrase = parts[0].lowercase().replace(Regex("[^a-z]+"), " ").trim()
    if (phrase.split(' ').size != 10) return null
    return LncKeys(phrase, parts.getOrElse(1) { "" }.trim().ifEmpty { "mailbox.terminal.lightning.today:443" })
}

/** Il motore LNC ufficiale di Lightning Labs. */
interface LncEngine {
    /** Lo carica in memoria in anticipo: la prima volta ci mette un po'. */
    fun warm() {}
    fun open(id: String, keys: LncKeys)
    fun isOpen(id: String): Boolean
    fun status(id: String): String
    fun call(id: String, method: String, request: String, onReply: (String) -> Unit)
    fun close(id: String)
}

/** È scritto in Go e pesa 40 MB, ma entra in memoria solo alla prima chiamata: chi usa NWC non lo tocca mai. */
object GoEngine : LncEngine {
    override fun warm() = Mobile.initLNC("warm", "critical")

    override fun open(id: String, keys: LncKeys) {
        Mobile.initLNC(id, "critical") // da "info" in giù scriverebbe fatture e importi nel log di sistema
        Mobile.registerLocalPrivCreateCallback(id) { keys.local = it }
        Mobile.registerRemoteKeyReceiveCallback(id) { keys.remote = it }
        Mobile.registerAuthDataCallback(id) {}
        Mobile.connectServer(id, keys.host, false, keys.phrase, keys.local, keys.remote)
    }

    override fun isOpen(id: String) = Mobile.isConnected(id)
    override fun status(id: String): String = Mobile.status(id)
    override fun call(id: String, method: String, request: String, onReply: (String) -> Unit) = Mobile.invokeRPC(id, method, request, onReply)
    override fun close(id: String) = Mobile.disconnect(id)
}

/** Il nodo non si raggiunge proprio: inutile rifare subito il collegamento, il motore ci sta già provando. */
class Unreachable(message: String) : AppError(message)

class NodeError(val raw: String) : AppError(explain(raw)) {
    /** È caduto il collegamento: non dice se la richiesta è stata eseguita o no. */
    val isLost = LOST.containsMatchIn(raw)
}

private fun words(pattern: String) = Regex(pattern, RegexOption.IGNORE_CASE)
private val LOST = words("code = (Unavailable|DeadlineExceeded|Canceled)|\\bEOF\\b|context canceled|transport|connection|closing")
private val ALREADY_PAID = words("already (been )?paid")

private fun explain(raw: String): String = when {
    ALREADY_PAID in raw -> "Questa fattura è già stata pagata."
    words("invoice (is |has )?expired|invoice not valid.*expired") in raw -> "Questa fattura è scaduta. Chiedine una nuova."
    words("self-payment") in raw -> "Questa fattura è del tuo stesso nodo: non puoi pagarla da qui."
    words("permission denied") in raw -> "La sessione LNC non ha il permesso per questa operazione. Creane una con permessi di amministratore."
    words("not for current active network") in raw -> "Questa fattura è di un’altra rete Bitcoin."
    words("starting up|not yet ready|wallet (is )?locked|in the process of starting") in raw -> "Il nodo si sta ancora avviando. Riprova tra poco."
    LOST in raw -> "Collegamento al nodo interrotto. Riprova tra qualche secondo."
    else -> raw.replace(Regex("^rpc error: code = \\w+ desc = "), "")
}

/** Perché LND ha rinunciato: è un esito definitivo. */
private fun failure(reason: String) = when (reason) {
    "FAILURE_REASON_NO_ROUTE" -> "Nessun percorso trovato. Riprova tra poco."
    "FAILURE_REASON_INSUFFICIENT_BALANCE" -> "Saldo insufficiente nei canali."
    "FAILURE_REASON_TIMEOUT" -> "Tempo scaduto: il pagamento non è partito, puoi riprovare."
    "FAILURE_REASON_INCORRECT_PAYMENT_DETAILS" -> "Fattura non valida o già pagata."
    else -> "Pagamento non riuscito."
}

private const val NOT_SENT = "Il collegamento è caduto prima dell’invio: il pagamento non è partito. Puoi riprovare."

/** Commissioni libere e massima frammentazione, per la massima probabilità di riuscita. In LND 0 vorrebbe dire "solo gratis". */
private const val FEE_LIMIT_SAT = 100_000_000
private const val MAX_PARTS = 128

private fun parse(text: String) = runCatching { JSONObject(text) }.getOrNull() // un testo che non è JSON è un errore
private val JSONObject.isFinal get() = optString("status").let { it == "SUCCEEDED" || it == "FAILED" }
private val ids = AtomicInteger()

/**
 * Collegamento diretto a LND con Lightning Node Connect. Tre cose da sapere sul motore: "aperto" non vuol dire
 * che il nodo risponda ancora, le richieste non hanno scadenza, e un tentativo di collegamento non si può
 * annullare: continua finché non riesce.
 */
class Lnc(val keys: LncKeys, private val engine: LncEngine = GoEngine, private val io: CoroutineDispatcher = Dispatchers.IO, private val clock: () -> Long = ::now) : Wallet {
    override val activity = emptyFlow<Unit>()
    @Volatile override var ping = 0L
        private set

    private val scope = CoroutineScope(SupervisorJob() + io)
    private var link: Link? = null
    private var closing: Job? = null

    private inner class Link {
        val id = "lampo${ids.incrementAndGet()}"
        val since = clock()
        @Volatile var wanted = true
        private val before = closing
        val dial = scope.async {
            // Due aperti insieme si contenderebbero il nodo. Una chiusura vera dura un attimo; se dura di più il filo è già morto.
            withTimeoutOrNull(1_500) { before?.join() }
            engine.open(id, keys)
            while (!engine.isOpen(id)) delay(if (!wanted) 2_000 else if (clock() - since < 10_000) 50 else 200)
            synchronized(this@Lnc) { if (!wanted) engine.close(id) } // riuscito quando non serviva più
        }
        val isUsable get() = if (dial.isCompleted) runCatching { engine.isOpen(id) }.getOrDefault(false) else clock() - since < 60_000
    }

    /** Un tentativo ancora in corso si riprende, invece di affiancarne un altro. */
    @Synchronized private fun current(): Link {
        link?.let { if (it.isUsable) return it.apply { wanted = true } else it.wanted = false }
        return Link().also { link = it }
    }

    @Synchronized override fun close() {
        val old = link ?: return
        old.wanted = false
        if (!old.dial.isCompleted) return
        closing = scope.launch { runCatching { engine.close(old.id) } }
        link = null
    }

    /** Il collegamento pronto all'uso, aperto se serve. */
    private suspend fun ready(): String {
        val from = clock()
        // "Sessione non trovata" può essere passeggero, finché il nodo non apre la sua parte: il motore riprova ogni 2 secondi.
        // Vale anche per una sessione appena creata, che con il QR si inquadra subito.
        val grace = if (keys.remote.isEmpty()) 5_000 else 15_000
        val link = current()
        while (!link.dial.isCompleted) {
            val status = runCatching { engine.status(link.id) }.getOrDefault("")
            val waited = clock() - from
            if (status.contains("not found", true) && waited >= grace) throw Unreachable(
                "Sessione non trovata: la frase è già stata usata, oppure la sessione è scaduta o è stata revocata. Creane una nuova in Lightning Terminal.",
            )
            if (waited > 45_000) throw Unreachable("Il nodo non risponde. Controlla che Lightning Terminal sia attivo.")
            withTimeoutOrNull(200) { link.dial.join() }
        }
        try { link.dial.await() } catch (e: Exception) { throw Unreachable("Collegamento non riuscito: ${e.message}") }
        return link.id
    }

    private suspend fun rpc(method: String, request: JSONObject = JSONObject(), timeout: Long = 20_000): JSONObject = withContext(io) {
        val id = ready()
        val reply = CompletableDeferred<JSONObject>()
        val asked = clock()
        try {
            engine.call(id, method, request.toString()) { text ->
                parse(text)?.let(reply::complete) ?: reply.completeExceptionally(NodeError(text.ifEmpty { "EOF" }))
            }
        } catch (e: Exception) {
            throw NodeError(e.message ?: "EOF")
        }
        val answer = withTimeoutOrNull(timeout) { reply.await() } ?: throw AppError("Il nodo non risponde. Riprova tra qualche secondo.")
        if (method == BALANCE) ping = clock() - asked
        answer
    }

    /** Quello che si può spendere: la propria parte dei canali. */
    override suspend fun balance(timeout: Long): Long = rpc(BALANCE, timeout = timeout).optJSONObject("local_balance")?.optLong("sat") ?: 0

    override suspend fun address(): String? = null

    override suspend fun invoice(sat: Long, memo: String): Invoice =
        ownInvoice(rpc("lnrpc.Lightning.AddInvoice", JSONObject().put("value", sat).put("memo", memo).put("expiry", 3600)).optString("payment_request"), sat)

    override suspend fun awaitPaid(invoice: Invoice): Long? {
        val request = JSONObject().put("r_hash", base64(invoice.hash))
        while (true) {
            // Una risposta persa (telefono sospeso proprio mentre si aspetta) non ferma i controlli successivi.
            val found = try { rpc("lnrpc.Lightning.LookupInvoice", request, 8_000) } catch (_: AppError) { null }
            when (found?.optString("state")) {
                "SETTLED" -> return found.optLong("amt_paid_sat")
                "CANCELED" -> return null
            }
            delay(2_000)
        }
    }

    /** Si chiede per hash e non dall'elenco: su un nodo che fa molti pagamenti da solo potrebbe non essere tra gli ultimi. */
    private suspend fun track(hash: String): JSONObject? = try {
        rpc("routerrpc.Router.TrackPaymentV2", JSONObject().put("payment_hash", base64(hash)), 8_000)
    } catch (e: NodeError) {
        if (words("code = NotFound|isn't initiated") in e.raw) null else throw e
    }

    override suspend fun lookup(hash: String): Tx? = track(hash)?.let(::sent)?.second

    /**
     * LND porta avanti il pagamento da solo anche se il telefono perde il collegamento. Quindi se il filo cade non
     * si dice "fallito": si chiede al nodo com'è finita. Con un indirizzo nome@dominio riprovare alla cieca
     * pagherebbe due volte.
     */
    override suspend fun pay(invoice: Invoice, sat: Long, big: Boolean): Outcome = withContext(io) {
        val seconds = if (big) 300 else 60
        val request = JSONObject().put("payment_request", invoice.text).put("timeout_seconds", seconds)
            .put("fee_limit_sat", FEE_LIMIT_SAT).put("max_parts", MAX_PARTS).put("no_inflight_updates", true)
        if (invoice.sat == 0L) request.put("amt", sat)
        val id = ready()
        val stream = Channel<String>(Channel.UNLIMITED)
        try {
            engine.call(id, "routerrpc.Router.SendPaymentV2", request.toString()) { stream.trySend(it) }
        } catch (_: Exception) {
            throw AppError(NOT_SENT)
        }
        val deadline = clock() + (seconds + 30) * 1000
        var closed: NodeError? = null // il filo si è chiuso senza un esito
        var inFlight = false
        var missing = 0
        var silent = 0
        var extra = 5 // al ritorno nell'app dopo molti minuti il tempo è già passato: si aspetta comunque che il nodo risponda
        while (clock() < deadline || extra-- > 0) {
            val late = clock() >= deadline
            if (closed == null) {
                val text = withTimeoutOrNull(if (late) 3_000 else 20_000) { stream.receive() }
                val update = text?.let(::parse)
                if (update?.isFinal == true) return@withContext outcome(update)
                if (update != null) continue
                if (text != null) closed = NodeError(text.ifEmpty { "EOF" })
            } else {
                delay(if (inFlight && !late) 15_000 else 3_000)
            }
            val refusal = closed?.takeIf { !it.isLost } // LND ha risposto di no: fattura scaduta, già pagata…
            if (refusal != null && ALREADY_PAID in refusal.raw) throw refusal
            val found = try {
                track(invoice.hash).also { silent = 0 }
            } catch (_: AppError) {
                if (refusal != null) throw refusal
                if (++silent >= 2) { // non risponde più: si rifà il collegamento
                    close()
                    silent = 0
                }
                continue
            }
            if (found?.isFinal == true) {
                // Il fallimento può essere di un tentativo precedente: vale il rifiuto di adesso.
                if (refusal != null && found.optString("status") == "FAILED") throw refusal
                return@withContext outcome(found)
            }
            inFlight = found != null
            when {
                found != null -> { missing = 0; if (late) break }
                refusal != null -> throw refusal
                closed != null && ++missing >= 4 -> throw AppError(NOT_SENT)
            }
        }
        Outcome.Unknown
    }

    private fun outcome(payment: JSONObject): Outcome =
        if (payment.optString("status") == "SUCCEEDED") Outcome.Paid(payment.optLong("fee_sat")) else throw AppError(failure(payment.optString("failure_reason")))

    /** LND tiene pagamenti e fatture in due elenchi: si leggono a pezzi, dal più recente, e si intrecciano per data. */
    override fun history(): suspend () -> List<Tx>? {
        val sent = Shelf("lnrpc.Lightning.ListPayments", "max_payments", "payments", ::sent)
        val got = Shelf("lnrpc.Lightning.ListInvoices", "num_max_invoices", "invoices", ::received)
        val own = HashSet<String>() // pagamenti a sé stessi (ribilanciamenti): spostano sat tra i canali, non sono movimenti
        return {
            val page = mutableListOf<Tx>()
            while (page.size < PAGE) {
                val out = sent.peek()
                val into = got.peek()
                if (out != null && (into == null || out.first >= into.first)) {
                    sent.items.removeFirst()
                    if (got.items.any { it.second.hash == out.second.hash }) own += out.second.hash else page += out.second
                } else if (into != null) {
                    got.items.removeFirst()
                    if (into.second.hash !in own) page += into.second
                } else break
            }
            page.ifEmpty { null }
        }
    }

    private inner class Shelf(val method: String, val limit: String, val field: String, val read: (JSONObject) -> Pair<Long, Tx>?) {
        val items = ArrayDeque<Pair<Long, Tx>>()
        private var offset = 0L
        private var end = false

        suspend fun peek(): Pair<Long, Tx>? {
            while (items.isEmpty() && !end) {
                val reply = rpc(method, JSONObject().put(limit, 25).put("reversed", true).put("index_offset", offset))
                val list = reply.optJSONArray(field)
                val size = list?.length() ?: 0
                withContext(io) { for (i in size - 1 downTo 0) read(list!!.getJSONObject(i))?.let(items::add) }
                offset = reply.optLong("first_index_offset")
                end = size < 25 || offset <= 1 // con 0 LND ripartirebbe dall'inizio
            }
            return items.firstOrNull()
        }
    }

    /** Quando è nato, che dà l'ordine, e il pagamento. */
    private fun sent(p: JSONObject): Pair<Long, Tx> {
        val created = p.optLong("creation_date")
        val state = when (p.optString("status")) { "SUCCEEDED" -> "settled"; "FAILED" -> "failed"; else -> "pending" }
        val memo = runCatching { decodeInvoice(p.getString("payment_request")).memo }.getOrDefault("")
        return created to Tx(state, false, p.optString("payment_hash"), memo, created * 1000, p.optLong("value_sat"), p.optLong("fee_sat"))
    }

    private fun received(i: JSONObject): Pair<Long, Tx>? {
        if (i.optString("state") != "SETTLED") return null
        val hash = Base64.getDecoder().decode(i.optString("r_hash")).toHexString()
        return i.optLong("creation_date") to Tx("settled", true, hash, i.optString("memo"), i.optLong("settle_date") * 1000, i.optLong("amt_paid_sat"), null)
    }

    private companion object {
        const val BALANCE = "lnrpc.Lightning.ChannelBalance"

        fun base64(hex: String): String = Base64.getEncoder().encodeToString(hex.hexToByteArray())
    }
}

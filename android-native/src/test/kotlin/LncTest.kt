package io.github.ramencoding.lampo

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runTest
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Base64
import kotlin.time.Duration.Companion.seconds

private const val SEND = "routerrpc.Router.SendPaymentV2"
private const val TRACK = "routerrpc.Router.TrackPaymentV2"
private const val DROPPED = "rpc error: code = Unavailable desc = error reading from server: EOF"
private const val NOT_STARTED = "rpc error: code = NotFound desc = payment isn't initiated"

/** Il client contro un motore finto. Come per NWC: nessun pagamento va mai raccontato male. */
@OptIn(ExperimentalCoroutinesApi::class)
class LncTest {
    private class Engine : LncEngine {
        val opened = mutableListOf<String>()
        val closed = mutableListOf<String>()
        val remotes = mutableListOf<String>()
        val up = mutableSetOf<String>()
        val asked = mutableListOf<Pair<String, JSONObject>>()
        var works = true
        var state = ""
        var stream: (String) -> Unit = {}

        /** Risposta del nodo per ogni comando; null: silenzio. */
        var answer: (String, JSONObject) -> String? = { _, _ -> null }

        override fun open(id: String, keys: LncKeys) { opened += id; remotes += keys.remote; if (works) up += id }
        override fun isOpen(id: String) = id in up
        override fun status(id: String) = state
        override fun close(id: String) { closed += id; up -= id }
        override fun call(id: String, method: String, request: String, onReply: (String) -> Unit) {
            if (id !in up) throw Exception("RPC connection not ready")
            asked += method to JSONObject(request)
            if (method == SEND) stream = onReply
            answer(method, JSONObject(request))?.let(onReply)
        }
    }

    private val engine = Engine()
    private val invoice = Invoice("lnbc1test", "ab".repeat(32), 100, "", 0)
    private fun payment(status: String, vararg more: Pair<String, Any>) = JSONObject(mapOf("status" to status, "payment_hash" to invoice.hash) + more).toString()
    private fun tracks(text: String?) { engine.answer = { method, _ -> if (method == TRACK) text else null } }
    private fun TestScope.client(paired: Boolean = true) =
        Lnc(LncKeys("a b", "host", "11", if (paired) "22" else ""), engine, StandardTestDispatcher(testScheduler)) { 1_700_000_000_000 + currentTime }

    /** Alla fine ogni tentativo di collegamento riesce: altrimenti, come il motore vero, continuerebbe per sempre. */
    private fun test(body: suspend TestScope.() -> Unit) = runTest(timeout = 20.seconds) {
        try { body() } finally {
            engine.works = true
            engine.up += engine.opened
        }
    }

    /** L'esito, o l'errore mostrato; null se dopo questo tempo non si è ancora detto niente. */
    private suspend fun TestScope.follow(client: Lnc, vararg steps: Pair<Long, () -> Unit>, big: Boolean = false): String? {
        val result = async { runCatching { client.pay(invoice, 100, big) }.fold({ if (it is Outcome.Paid) "pagato ${it.feeSat}" else "non si sa" }, { it.message!! }) }
        for ((ms, step) in steps) { advanceTimeBy(ms); step() }
        testScheduler.runCurrent()
        return if (result.isCompleted) result.await() else null.also { result.cancel() }
    }

    @Test fun `frase di abbinamento - scritta, numerata, con mailbox, dal QR`() {
        val ten = "uno due tre quattro cinque sei sette otto nove dieci"
        assertEquals(ten, parsePhrase("  Uno due\ntre, quattro cinque sei sette otto nove DIECI ")!!.phrase)
        assertEquals(ten, parsePhrase(ten.split(' ').mapIndexed { i, w -> "${i + 1}. $w" }.joinToString("\n"))!!.phrase)
        assertEquals("mailbox.terminal.lightning.today:443", parsePhrase(ten)!!.host)
        assertEquals("casa.it:443", parsePhrase("$ten||casa.it:443")!!.host)
        val code = Base64.getEncoder().withoutPadding().encodeToString("$ten||casa.it:443".toByteArray())
        val linked = parsePhrase("https://terminal.lightning.engineering#/connect/pair/$code")!!
        assertEquals(listOf(ten, "casa.it:443"), listOf(linked.phrase, linked.host))
        // Il QR vero di Lightning Terminal ha un terzo campo, il tipo di sessione: non fa parte dell'indirizzo.
        for (type in listOf("Admin", "Read-Only", "LiT UI Password", "Custom")) {
            val qr = Base64.getEncoder().encodeToString("$ten||mailbox.terminal.lightning.today:443||$type".toByteArray())
            val scanned = parsePhrase("https://terminal.lightning.engineering#/connect/pair/$qr")!!
            assertEquals(listOf(ten, "mailbox.terminal.lightning.today:443"), listOf(scanned.phrase, scanned.host))
        }
        assertEquals("mailbox.terminal.lightning.today:443", parsePhrase("$ten||||Admin")!!.host)
        for (bad in listOf("", "uno due tre", "$ten undici", "nostr+walletconnect://abc", "https://x/pair/%%%")) assertNull(bad, parsePhrase(bad))
    }

    @Test fun `le chiavi salvate tornano uguali`() {
        val keys = LncKeys(LncKeys("a", "b", "c", "d").toJson())
        assertEquals(listOf("a", "b", "c", "d"), listOf(keys.phrase, keys.host, keys.local, keys.remote))
    }

    @Test fun `saldo - la parte propria dei canali, un solo collegamento per più richieste`() = test {
        engine.answer = { _, _ -> """{"local_balance":{"sat":"1284350","msat":"1284350000"},"remote_balance":{"sat":"9"}}""" }
        val client = client()
        val both = listOf(async { client.balance(6_000) }, async { client.balance(6_000) })
        assertEquals(listOf(1_284_350L, 1_284_350L), both.map { it.await() })
        assertEquals(1, engine.opened.size)
    }

    @Test fun `pagamento - commissioni libere, massima frammentazione, tempo giusto`() = test {
        assertEquals("pagato 3", follow(client(), 1_000L to { engine.stream(payment("SUCCEEDED", "fee_sat" to "3")) }))
        val normal = engine.asked.first { it.first == SEND }.second
        assertEquals(listOf(128, 100_000_000, 60, false), listOf(normal.getInt("max_parts"), normal.getInt("fee_limit_sat"), normal.getInt("timeout_seconds"), normal.has("amt")))
        follow(client(), 1_000L to {}, big = true)
        assertEquals(300, engine.asked.last { it.first == SEND }.second.getInt("timeout_seconds"))
    }

    @Test fun `il filo cade ma LND paga lo stesso - pagato, non fallito`() = test {
        tracks(payment("IN_FLIGHT"))
        assertNull(follow(client(), 1_000L to { engine.stream(DROPPED) }, 5_000L to {}))
        assertEquals("pagato 1", follow(client(), 1_000L to { engine.stream(DROPPED) }, 5_000L to { tracks(payment("SUCCEEDED", "fee_sat" to "1")) }, 20_000L to {}))
        assertEquals("q6ur".repeat(10) + "q6s=", engine.asked.last { it.first == TRACK }.second.getString("payment_hash"))
    }

    @Test fun `caduto prima dell'invio - non partito, ma solo dopo più conferme del nodo`() = test {
        tracks(NOT_STARTED)
        assertNull(follow(client(), 1_000L to { engine.stream(DROPPED) }, 7_000L to {}))
        assertTrue(follow(client(), 1_000L to { engine.stream(DROPPED) }, 12_000L to {})!!.contains("non è partito"))
    }

    @Test fun `rifiuti di LND - subito e in italiano, anche se la fattura risulta pagata`() = test {
        tracks(NOT_STARTED)
        assertEquals("Questa fattura è scaduta. Chiedine una nuova.", follow(client(), 1_000L to { engine.stream("rpc error: code = Unknown desc = invoice expired. Valid until 2026-01-01") }, 1_000L to {}))
        tracks(payment("SUCCEEDED"))
        assertEquals("Questa fattura è già stata pagata.", follow(client(), 1_000L to { engine.stream("rpc error: code = AlreadyExists desc = invoice is already paid") }, 1_000L to {}))
        assertEquals("Nessun percorso trovato. Riprova tra poco.", follow(client(), 1_000L to { engine.stream(payment("FAILED", "failure_reason" to "FAILURE_REASON_NO_ROUTE")) }))
    }

    @Test fun `nodo sparito - non si sa, mai fallito, e si prova a ricollegarsi`() = test {
        assertEquals("non si sa", follow(client(), 1_000L to { engine.stream(DROPPED) }, 300_000L to {}))
        assertTrue(engine.opened.size > 1)
        assertEquals(1, engine.asked.count { it.first == SEND }) // mai rispedito da solo
    }

    @Test fun `nodo muto - la richiesta scade e il collegamento si rifà`() = test {
        val client = client()
        assertEquals("Il nodo non risponde. Riprova tra qualche secondo.", runCatching { client.balance(6_000) }.exceptionOrNull()!!.message)
        client.close()
        engine.answer = { _, _ -> """{"local_balance":{"sat":"42"}}""" }
        assertEquals(42, client.balance(6_000))
        assertEquals(engine.opened.first(), engine.closed.single())
    }

    @Test fun `sessione nuova - se il nodo la apre un attimo dopo il QR, ci si collega lo stesso`() = test {
        engine.works = false
        engine.state = "Session Not Found"
        engine.answer = { _, _ -> """{"local_balance":{"sat":"5"}}""" }
        val scanned = async { client(paired = false).balance(6_000) }
        advanceTimeBy(3_000)
        assertTrue(scanned.isActive)
        engine.up += engine.opened.last()
        assertEquals(5L, scanned.await())
        assertTrue(currentTime < 3_200) // appena pronto, si usa
    }

    @Test fun `abbinamento caduto a metà - si riprende con le chiavi già scambiate`() = test {
        val keys = LncKeys("a b", "host")
        val client = Lnc(keys, engine, StandardTestDispatcher(testScheduler)) { 1_700_000_000_000 + currentTime }
        assertNotNull(runCatching { client.balance(6_000) }.exceptionOrNull()) // il nodo accetta la frase, poi tace
        keys.local = "11"
        keys.remote = "22"
        client.close()
        engine.answer = { _, _ -> """{"local_balance":{"sat":"8"}}""" }
        assertEquals(8L, client.balance(6_000))
        assertEquals(listOf("", "22"), engine.remotes)
    }

    @Test fun `sessione non trovata - dopo pochi secondi se è nuova, più tardi se era già abbinata`() = test {
        engine.works = false
        engine.state = "Session Not Found"
        assertTrue(runCatching { client(paired = false).balance(6_000) }.exceptionOrNull() is Unreachable)
        assertTrue(currentTime in 5_000..5_500)
        val waiting = async { runCatching { client().balance(6_000) }.getOrNull() }
        advanceTimeBy(8_000)
        assertTrue(waiting.isActive)
        engine.answer = { _, _ -> """{"local_balance":{"sat":"7"}}""" }
        engine.up += engine.opened.last()
        assertEquals(7L, waiting.await())
    }

    @Test fun `un tentativo lasciato a metà si riprende, e se riesce quando non serve più si chiude`() = test {
        engine.works = false
        val client = client()
        val first = async { runCatching { client.balance(6_000) } }
        advanceTimeBy(1_000)
        first.cancel()
        client.close()
        val again = async { runCatching { client.balance(6_000) } }
        advanceTimeBy(1_000)
        assertEquals(1, engine.opened.size)
        again.cancel()
        client.close()
        engine.up += engine.opened.single()
        advanceTimeBy(3_000)
        assertEquals(engine.opened, engine.closed)
    }

    @Test fun `incasso - la fattura creata dal nodo, ma solo se l'importo è quello chiesto`() = test {
        val text = "lnbc2500u1pvjluezsp5zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygspp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdq5xysxxatsyp3k7enxv4jsxqzpu9qrsgquk0rl77nj30yxdy8j9vdx85fkpmdla2087ne0xh8nhedh8w27kyke0lp53ut353s06fv3qfegext0eh0ymjpf39tuven09sam30g4vgpfna3rh"
        engine.answer = { method, _ -> if (method == "lnrpc.Lightning.AddInvoice") """{"payment_request":"$text"}""" else null }
        assertEquals(text, client().invoice(250_000, "caffè").text)
        val (_, asked) = engine.asked.last()
        assertEquals(listOf(250_000L, "caffè", 3600L), listOf(asked.getLong("value"), asked.getString("memo"), asked.getLong("expiry")))
        assertNotNull(runCatching { client().invoice(1_000, "") }.exceptionOrNull() as? AppError)
    }

    @Test fun `attesa di un incasso - una risposta persa non la ferma, l'annullata scade`() = test {
        var asked = 0
        engine.answer = { _, _ -> if (++asked == 1) null else """{"state":"SETTLED","amt_paid_sat":"500"}""" }
        assertEquals(500L, client().awaitPaid(invoice))
        engine.answer = { _, _ -> """{"state":"CANCELED"}""" }
        assertNull(client().awaitPaid(invoice))
    }

    @Test fun `storico - pagamenti e incassi intrecciati, senza ribilanciamenti né fatture mai pagate`() = test {
        fun hex(n: Int) = "%02x".format(n).repeat(32)
        fun b64(n: Int) = Base64.getEncoder().encodeToString(ByteArray(32) { n.toByte() })
        fun paid(n: Int, at: Int) = JSONObject(mapOf("payment_hash" to hex(n), "creation_date" to "$at", "value_sat" to "$n", "fee_sat" to "1", "status" to "SUCCEEDED", "payment_request" to ""))
        fun got(n: Int, at: Int, state: String = "SETTLED") = JSONObject(mapOf("r_hash" to b64(n), "creation_date" to "$at", "settle_date" to "${at + 5}", "amt_paid_sat" to "$n", "state" to state, "memo" to "m$n"))
        // 30 pagamenti in due pezzi, dal più vecchio al più recente come li dà LND.
        val payments = (1..30).map { paid(it, it * 10) }
        val invoices = listOf(got(50, 5), got(30, 300), got(51, 285), got(52, 999, "OPEN"))
        engine.answer = { method, request ->
            val until = request.getInt("index_offset").let { if (it == 0) 31 else it }
            if (method.endsWith("ListPayments")) {
                val from = maxOf(1, until - request.getInt("max_payments"))
                JSONObject().put("payments", JSONArray(payments.subList(from - 1, until - 1))).put("first_index_offset", "$from").toString()
            } else JSONObject().put("invoices", JSONArray(invoices.sortedBy { it.getInt("creation_date") })).put("first_index_offset", "1").toString()
        }
        val pages = client().history()
        val all = listOf(pages(), pages()).flatMap { assertNotNull(it); it!! }
        assertNull(pages())
        // Il 30 è un pagamento a sé stessi: sparisce da entrambe le parti. Il 52 non è mai stato pagato.
        assertEquals(listOf(29L, 51L, 28L, 27L), all.take(4).map { it.sat })
        assertEquals(31, all.size)
        assertEquals(listOf<Any>(true, 10_000L, "m50"), all.last().let { listOf(it.incoming, it.at, it.memo) })
    }
}

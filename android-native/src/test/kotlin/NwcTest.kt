package io.github.ramencoding.lampo

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.conscrypt.Conscrypt
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.security.Security
import java.util.concurrent.CopyOnWriteArrayList

/** Il client contro un relay e un servizio finti: conta soprattutto che nessun pagamento venga mai raccontato male. */
class NwcTest {
    init { Security.insertProviderAt(Conscrypt.newProvider(), 1) }

    private val service = "2".repeat(64)
    private val app = "1".repeat(64)
    private val keys = Nostr(service, Nostr(app, "").pubkey)
    private val server = MockWebServer().apply { start() }
    private val asked = CopyOnWriteArrayList<String>()
    private var supports: String? = "nip44_v2 nip04"
    private var sealedWith = ""

    /** Risposta del servizio per ogni comando; null: nessuna risposta. */
    private var answer: (String) -> JSONObject? = { null }
    private var onPay: (WebSocket) -> Unit = {}

    @After fun stop() = server.close()

    private fun relay() = object : WebSocketListener() {
        override fun onMessage(webSocket: WebSocket, text: String) {
            val msg = JSONArray(text)
            fun send(sub: String, event: JSONObject) = webSocket.send(JSONArray().put("EVENT").put(sub).put(event).toString())
            if (msg.getString(0) == "REQ") {
                val tags = JSONArray().apply { supports?.let { put(JSONArray().put("encryption").put(it)) } }
                send("lampo", keys.event(13194, tags, "pay_invoice get_balance"))
                return
            }
            val event = msg.getJSONObject(1)
            assertTrue(isAuthentic(event))
            sealedWith = if ("?iv=" in event.getString("content")) "nip04" else "nip44"
            val method = JSONObject(keys.decrypt(event.getString("content"))).getString("method")
            asked += method
            val tags = JSONArray().put(JSONArray().put("e").put(event.getString("id")))
            // Un impostore risponde per primo: la firma non è del servizio, va ignorato.
            send("lampo", Nostr("3".repeat(64), Nostr(app, "").pubkey).event(23195, tags, "x").put("pubkey", keys.pubkey))
            if (method == "pay_invoice") onPay(webSocket)
            answer(method)?.let { send("lampo", keys.event(23195, tags, keys.encrypt(it.toString(), sealedWith == "nip44"))) }
        }

        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) { webSocket.close(1000, null) }
    }

    private val invoice = Invoice("lnbc1test", "ab".repeat(32), 100, "", 0)
    private fun ok(vararg fields: Pair<String, Any>) = JSONObject().put("result", JSONObject(fields.toMap()))
    private fun error(code: String, message: String = "") = JSONObject().put("error", JSONObject().put("code", code).put("message", message))

    private fun TestScope.client(): Nwc {
        repeat(10) { server.enqueue(MockResponse.Builder().webSocketUpgrade(relay()).build()) }
        val url = server.url("/").toString().replace("http", "ws")
        return Nwc(parseNwc("nostr+walletconnect://${keys.pubkey}?relay=$url&secret=$app")!!, null) { 1_700_000_000_000 + currentTime }
    }

    private suspend fun Nwc.tryPay(): String = try {
        when (val o = pay(invoice, 100)) { is Outcome.Paid -> "pagato ${o.feeSat}"; Outcome.Unknown -> "non si sa" }
    } catch (e: AppError) { "errore: ${e.message}" }

    @Test fun `saldo, con la cifratura nuova e con quella vecchia`() = runTest {
        answer = { ok("balance" to 1_234_567L) }
        assertEquals(1234, client().balance(5_000))
        assertEquals("nip44", sealedWith)
        supports = null
        assertEquals(1234, client().balance(5_000))
        assertEquals("nip04", sealedWith)
    }

    @Test fun `pagato`() = runTest {
        answer = { ok("preimage" to "00", "fees_paid" to 2_000) }
        assertEquals("pagato 2", client().tryPay())
        assertEquals(listOf("pay_invoice"), asked)
    }

    @Test fun `rifiuto certo - si dice subito`() = runTest {
        answer = { error("QUOTA_EXCEEDED") }
        assertTrue("limite di spesa" in client().tryPay())
        assertEquals(listOf("pay_invoice"), asked)
    }

    @Test fun `risposta persa ma pagamento riuscito`() = runTest {
        onPay = { it.cancel() }
        answer = { if (it == "lookup_invoice") ok("state" to "settled", "type" to "outgoing", "fees_paid" to 1_000) else null }
        assertEquals("pagato 1", client().tryPay())
    }

    @Test fun `errore generico ma pagamento riuscito`() = runTest {
        answer = { if (it == "lookup_invoice") ok("state" to "settled", "type" to "outgoing") else error("INTERNAL", "boh") }
        assertEquals("pagato null", client().tryPay())
    }

    @Test fun `il servizio perde il nodo - non si sa, mai "riprova"`() = runTest {
        answer = { if (it == "lookup_invoice") ok("state" to "failed", "type" to "outgoing") else error("INTERNAL", "rpc error: code = Unavailable desc = EOF") }
        assertEquals("non si sa", client().tryPay())
    }

    @Test fun `sempre in corso - non si sa`() = runTest {
        onPay = { it.cancel() }
        answer = { if (it == "lookup_invoice") ok("state" to "pending", "type" to "outgoing") else null }
        assertEquals("non si sa", client().tryPay())
    }

    @Test fun `mai arrivata - si dice solo dopo che la richiesta e scaduta`() = runTest {
        onPay = { it.cancel() }
        answer = { if (it == "lookup_invoice") error("NOT_FOUND") else null }
        assertTrue("non è partito" in client().tryPay())
        assertTrue(currentTime > 75_000)
    }

    @Test fun `relay spento - non e partito nulla`() = runTest {
        val client = Nwc(parseNwc("nostr+walletconnect://${keys.pubkey}?relay=ws://127.0.0.1:1&secret=$app")!!, true)
        assertTrue("Relay Nostr non raggiungibile" in client.tryPay())
    }

    @Test fun `storico - campi mancanti o nulli compresi`() = runTest {
        val sent = JSONObject().put("type", "outgoing").put("state", "settled").put("amount", 5_000).put("settled_at", 20).put("payment_hash", "aa").put("description", JSONObject.NULL)
        val got = JSONObject().put("type", "incoming").put("amount", 7_000).put("created_at", 9).put("settled_at", 10).put("description", "Caffè")
        answer = { ok("transactions" to JSONArray().put(sent).put(got)) }
        val (a, b) = client().list(20)
        assertEquals(listOf<Any>(false, 5L, "", 20_000L, "settled"), listOf(a.incoming, a.sat, a.memo, a.at, a.state))
        assertEquals(listOf<Any>(true, 7L, "Caffè", 10_000L, "settled"), listOf(b.incoming, b.sat, b.memo, b.at, b.state))
    }

    @Test fun `un collegamento caduto si segnala, uno mai aperto o chiuso apposta no`() = runTest {
        var signals = 0
        val client = client()
        val job = launch(Dispatchers.Default) { client.activity.collect { signals++ } }
        answer = { ok("balance" to 1_000) }
        client.balance(5_000)
        client.close()
        val off = Nwc(parseNwc("nostr+walletconnect://${keys.pubkey}?relay=ws://127.0.0.1:1&secret=$app")!!, true)
        val offJob = launch(Dispatchers.Default) { off.activity.collect { signals++ } }
        off.tryPay()
        withContext(Dispatchers.Default) { delay(300) }
        assertEquals(0, signals)
        onPay = { it.cancel() }
        answer = { if (it == "lookup_invoice") ok("state" to "settled", "type" to "outgoing") else null }
        client.tryPay()
        withContext(Dispatchers.Default) { delay(300) }
        assertEquals(1, signals)
        job.cancel()
        offJob.cancel()
    }

    @Test fun `attesa di un incasso`() = runTest {
        var tries = 0
        answer = { if (++tries < 3) ok("state" to "pending") else ok("state" to "settled", "amount" to 100_000) }
        assertEquals(100L, async { client().awaitPaid(invoice) }.await())
    }
}

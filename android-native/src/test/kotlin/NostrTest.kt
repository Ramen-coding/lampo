package io.github.ramencoding.lampo

import org.conscrypt.Conscrypt
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.security.Security

/** Con la stessa crittografia di Android e i vettori ufficiali di NIP-44. */
class NostrTest {
    init { Security.insertProviderAt(Conscrypt.newProvider(), 1) }

    private val vectors = JSONObject(javaClass.getResource("/nip44.json")!!.readText())
    private fun each(name: String, test: (JSONObject) -> Unit) = vectors.getJSONArray(name).let { list ->
        repeat(list.length()) { test(list.getJSONObject(it)) }
    }

    @Test fun `chiavi di conversazione ufficiali`() = each("keys") {
        assertEquals(it.getString("conversation_key"), Nostr(it.getString("sec1"), it.getString("pub2")).conversation.toHexString())
    }

    @Test fun `messaggi NIP-44 ufficiali`() = each("messages") {
        val (a, b) = it.getString("sec1") to it.getString("sec2")
        val keys = Nostr(a, Nostr(b, "").pubkey)
        assertEquals(it.getString("payload"), keys.encrypt44(it.getString("plaintext"), it.getString("nonce").hexToByteArray()))
        assertEquals(it.getString("plaintext"), Nostr(b, keys.pubkey).decrypt(it.getString("payload")))
    }

    private val a = "1".repeat(64)
    private val b = "2".repeat(64)
    private val mine = Nostr(a, Nostr(b, "").pubkey)
    private val theirs = Nostr(b, mine.pubkey)

    @Test fun `andata e ritorno con entrambe le cifrature`() {
        for (text in listOf("x", "città ⚡ 1/2", "y".repeat(5000))) for (v2 in listOf(true, false))
            assertEquals(text, theirs.decrypt(mine.encrypt(text, v2)))
    }

    @Test fun `un messaggio toccato viene rifiutato`() {
        val sealed = mine.encrypt("ciao", true)
        val changed = sealed.replaceRange(60, 61, if (sealed[60] == 'A') "B" else "A")
        assertThrows(IllegalArgumentException::class.java) { theirs.decrypt(changed) }
    }

    @Test fun `firma valida, e falsa appena cambia qualcosa`() {
        val event = mine.event(23194, JSONArray().put(JSONArray().put("e").put("ab/c")), "a/b \"c\"\n")
        assertTrue(isAuthentic(event))
        assertFalse(isAuthentic(JSONObject(event.toString()).put("content", "altro")))
        assertFalse(isAuthentic(JSONObject(event.toString()).put("pubkey", theirs.pubkey)))
    }

    @Test fun `codice NWC`() {
        val wallet = mine.pubkey
        val link = parseNwc(" nostr+walletconnect://$wallet?relay=wss%3A%2F%2Frelay.a%2Fv1&relay=wss://b.it&secret=$b&lud16=Io+x@Casa.it ")!!
        assertEquals(listOf("wss://relay.a/v1", "wss://b.it"), link.relays)
        assertEquals("io+x@casa.it", link.address)
        for (bad in listOf("ciao", "nostr+walletconnect://$wallet?relay=wss://a.it", "nostr+walletconnect://$wallet?secret=$b",
            "nostr+walletconnect://$wallet?relay=https://a.it&secret=$b", "nostr+walletconnect://$wallet?relay=wss://a.it&secret=${"0".repeat(64)}",
            "nostr+walletconnect://${"f".repeat(64)}?relay=wss://a.it&secret=$b")) assertEquals(bad, null, parseNwc(bad))
    }
}

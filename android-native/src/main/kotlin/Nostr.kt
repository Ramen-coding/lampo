package io.github.ramencoding.lampo

import fr.acinq.secp256k1.Secp256k1
import org.json.JSONArray
import org.json.JSONObject
import java.nio.ByteBuffer
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.IvParameterSpec
import javax.crypto.spec.SecretKeySpec

private val curve = Secp256k1.get()
private val random = SecureRandom()

private fun randomBytes(n: Int) = ByteArray(n).also(random::nextBytes)

private fun hmac(key: ByteArray, vararg parts: ByteArray): ByteArray = Mac.getInstance("HmacSHA256").run {
    init(SecretKeySpec(key, "HmacSHA256"))
    parts.forEach(::update)
    doFinal()
}

private fun cipher(name: String, mode: Int, key: ByteArray, iv: ByteArray, data: ByteArray): ByteArray =
    Cipher.getInstance(name).run {
        init(mode, SecretKeySpec(key, name.substringBefore('/')), IvParameterSpec(iv))
        doFinal(data)
    }

fun isSecretKey(hex: String) = Regex("[0-9a-f]{64}").matches(hex) && curve.secKeyVerify(hex.hexToByteArray())

fun isPublicKey(hex: String) = runCatching { curve.pubkeyParse(byteArrayOf(2) + hex.hexToByteArray()) }.isSuccess

/** Le chiavi di un collegamento: firmano le richieste e cifrano i messaggi con il servizio [peer]. */
class Nostr(secretHex: String, private val peer: String) {
    private val secret = secretHex.hexToByteArray()
    val pubkey = curve.pubkeyCreate(secret).copyOfRange(1, 33).toHexString()
    private val shared by lazy { curve.pubKeyTweakMul(byteArrayOf(2) + peer.hexToByteArray(), secret).copyOfRange(1, 33) }
    internal val conversation by lazy { hmac("nip44-v2".toByteArray(), shared) }

    fun event(kind: Int, tags: JSONArray, content: String, at: Long = System.currentTimeMillis() / 1000): JSONObject {
        val id = eventId(pubkey, at, kind, tags, content)
        return JSONObject().put("id", id.toHexString()).put("pubkey", pubkey).put("created_at", at).put("kind", kind)
            .put("tags", tags).put("content", content)
            .put("sig", curve.signSchnorr(id, secret, randomBytes(32)).toHexString())
    }

    fun encrypt(text: String, nip44: Boolean): String = if (nip44) encrypt44(text) else encrypt04(text)

    /** Si riconosce dal formato: un servizio può rispondere con la cifratura che preferisce. */
    fun decrypt(payload: String): String = if ("?iv=" in payload) decrypt04(payload) else decrypt44(payload)

    // NIP-44 v2: ChaCha20 + HMAC, con la lunghezza del testo nascosta dal riempimento.
    fun encrypt44(text: String, nonce: ByteArray = randomBytes(32)): String {
        val (key, iv, auth) = messageKeys(nonce)
        val bytes = text.toByteArray()
        require(bytes.size in 1..0xffff)
        val padded = ByteBuffer.allocate(2 + paddedSize(bytes.size)).putShort(bytes.size.toShort()).put(bytes).array()
        val sealed = cipher("ChaCha20", Cipher.ENCRYPT_MODE, key, iv, padded)
        return Base64.getEncoder().encodeToString(byteArrayOf(2) + nonce + sealed + hmac(auth, nonce, sealed))
    }

    private fun decrypt44(payload: String): String {
        val data = Base64.getDecoder().decode(payload)
        require(data.size >= 99 && data[0].toInt() == 2)
        val nonce = data.copyOfRange(1, 33)
        val sealed = data.copyOfRange(33, data.size - 32)
        val (key, iv, auth) = messageKeys(nonce)
        require(MessageDigest.isEqual(hmac(auth, nonce, sealed), data.copyOfRange(data.size - 32, data.size)))
        val padded = cipher("ChaCha20", Cipher.DECRYPT_MODE, key, iv, sealed)
        val size = ByteBuffer.wrap(padded).short.toInt() and 0xffff
        require(size > 0 && padded.size == 2 + paddedSize(size))
        return String(padded, 2, size)
    }

    private fun messageKeys(nonce: ByteArray): Triple<ByteArray, ByteArray, ByteArray> {
        val a = hmac(conversation, nonce, byteArrayOf(1))
        val b = hmac(conversation, a, nonce, byteArrayOf(2))
        val c = hmac(conversation, b, nonce, byteArrayOf(3))
        return Triple(a, b.copyOf(12), b.copyOfRange(12, 32) + c.copyOf(12))
    }

    private fun paddedSize(n: Int): Int {
        if (n <= 32) return 32
        val chunk = maxOf(32, Integer.highestOneBit(n - 1) * 2 / 8)
        return chunk * ((n - 1) / chunk + 1)
    }

    // NIP-04: per i servizi più vecchi.
    private fun encrypt04(text: String): String {
        val iv = randomBytes(16)
        val sealed = cipher("AES/CBC/PKCS5Padding", Cipher.ENCRYPT_MODE, shared, iv, text.toByteArray())
        return Base64.getEncoder().run { "${encodeToString(sealed)}?iv=${encodeToString(iv)}" }
    }

    private fun decrypt04(payload: String): String {
        val (sealed, iv) = payload.split("?iv=").map(Base64.getDecoder()::decode)
        return String(cipher("AES/CBC/PKCS5Padding", Cipher.DECRYPT_MODE, shared, iv, sealed))
    }
}

/** L'impronta di un evento (NIP-01). Android scrive "\/" nel JSON, ma l'impronta si calcola sul testo senza. */
private fun eventId(pubkey: String, at: Long, kind: Int, tags: JSONArray, content: String): ByteArray =
    MessageDigest.getInstance("SHA-256").digest(
        """[0,"$pubkey",$at,$kind,$tags,${JSONObject.quote(content)}]""".replace("\\/", "/").toByteArray(),
    )

/** L'evento è davvero di chi dice di averlo scritto, e nessun relay lo ha toccato. */
fun isAuthentic(e: JSONObject): Boolean = runCatching {
    val id = eventId(e.getString("pubkey"), e.getLong("created_at"), e.getInt("kind"), e.getJSONArray("tags"), e.getString("content"))
    curve.verifySchnorr(e.getString("sig").hexToByteArray(), id, e.getString("pubkey").hexToByteArray())
}.getOrDefault(false)

fun JSONObject.tag(name: String): String? = optJSONArray("tags")?.let { tags ->
    (0 until tags.length()).firstNotNullOfOrNull { i -> tags.optJSONArray(i)?.takeIf { it.optString(0) == name }?.optString(1) }
}

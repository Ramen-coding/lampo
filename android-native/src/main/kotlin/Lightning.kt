package io.github.ramencoding.lampo

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.math.BigInteger
import java.net.URLDecoder
import java.time.Duration
import java.util.concurrent.TimeUnit

/** Un errore già scritto per chi usa l'app. */
open class AppError(message: String) : Exception(message)

/** Unico per tutta l'app. Mai da https a http: chiunque in rete potrebbe sostituire la fattura. */
val http: OkHttpClient by lazy {
    OkHttpClient.Builder()
        .connectTimeout(Duration.ofSeconds(8))
        .pingInterval(Duration.ofSeconds(15))
        .followSslRedirects(false)
        .build()
}

// ---------- bech32: LNURL e fatture ----------

private const val CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l"
private val GENERATOR = intArrayOf(0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3)

private fun checksum(prefix: String, words: List<Int>): Int =
    (prefix.map { it.code shr 5 } + 0 + prefix.map { it.code and 31 } + words).fold(1) { sum, word ->
        GENERATOR.foldIndexed((sum and 0x1ffffff shl 5) xor word) { i, acc, g -> if (sum shr 25 + i and 1 == 1) acc xor g else acc }
    }

/** Prefisso e dati a gruppi di 5 bit; null se la stringa è rovinata. */
private fun decodeBech32(text: String): Pair<String, List<Int>>? {
    val prefix = text.lowercase().substringBeforeLast('1', "")
    val words = text.lowercase().substringAfterLast('1').map(CHARSET::indexOf)
    return if (prefix.isEmpty() || words.size < 6 || -1 in words || checksum(prefix, words) != 1) null else prefix to words.dropLast(6)
}

private fun encodeBech32(prefix: String, text: String): String {
    val words = regroup(text.toByteArray().map { it.toInt() and 255 }, 8, 5, pad = true)
    val check = checksum(prefix, words + List(6) { 0 }) xor 1
    return prefix + "1" + (words + List(6) { check shr 5 * (5 - it) and 31 }).joinToString("") { "${CHARSET[it]}" }
}

private fun regroup(input: List<Int>, from: Int, to: Int, pad: Boolean = false): List<Int> = buildList {
    var acc = 0
    var bits = 0
    for (v in input) {
        acc = (acc shl from or v) and 0xfff
        bits += from
        while (bits >= to) {
            bits -= to
            add(acc shr bits and (1 shl to) - 1)
        }
    }
    if (pad && bits > 0) add(acc shl to - bits and (1 shl to) - 1)
}

private fun List<Int>.bytes() = regroup(this, 5, 8).map(Int::toByte).toByteArray()
private fun List<Int>.number() = fold(0L) { n, w -> n * 32 + w }

// ---------- fatture BOLT11 ----------

/** [sat] è 0 se l'importo lo sceglie chi paga; [expiresAt] in millisecondi. */
data class Invoice(val text: String, val hash: String, val sat: Long, val memo: String, val expiresAt: Long)

/** Decimi di millisatoshi per unità di misura: la più piccola, "p", vale proprio un decimo. */
private val TENTHS = mapOf("" to 1_000_000_000_000, "m" to 1_000_000_000L, "u" to 1_000_000L, "n" to 1_000L, "p" to 1L)

private val INVOICE = Regex("ln(?:bcrt|bc|tbs|tb)(?:(\\d{1,17})([munp]?))?")

/** NWC non sa leggere le fatture, quindi si leggono qui. La firma la verifica il nodo quando paga. */
fun decodeInvoice(raw: String): Invoice {
    val bad = AppError("Fattura non valida: controlla di averla copiata per intero.")
    val text = raw.lowercase()
    val (prefix, all) = decodeBech32(text) ?: throw bad
    val (digits, unit) = INVOICE.matchEntire(prefix)?.destructured ?: throw bad
    if (all.size !in 7 + 104..8_000) throw bad
    val (msat, extra) = (digits.ifEmpty { "0" }.toBigInteger() * TENTHS.getValue(unit).toBigInteger()).divideAndRemainder(BigInteger.TEN)
    if (extra.signum() != 0 || msat.bitLength() > 62) throw bad
    val fields = mutableMapOf<Int, List<Int>>()
    var rest = all.subList(7, all.size - 104)
    while (rest.size >= 3) {
        val size = rest.subList(1, 3).number().toInt()
        if (rest.size < 3 + size) throw bad
        val (tag, data) = rest[0] to rest.subList(3, 3 + size)
        rest = rest.subList(3 + size, rest.size)
        if (tag == HASH && size != 52) continue // da specifica: si salta
        val old = fields.putIfAbsent(tag, data)
        if (tag == HASH && old != null && old != data) throw bad
    }
    return Invoice(
        text = text,
        hash = (fields[HASH] ?: throw bad).bytes().toHexString(),
        sat = (msat.toLong() + 999) / 1000, // per eccesso: meno di 1 sat non è "importo libero"
        memo = fields[MEMO]?.bytes()?.decodeToString().orEmpty(),
        expiresAt = (all.subList(0, 7).number() + (fields[EXPIRY]?.number() ?: 3600)) * 1000,
    )
}

// Etichette dei campi: la posizione delle lettere p, d, x nell'alfabeto bech32.
private const val HASH = 1
private const val MEMO = 13
private const val EXPIRY = 6

// ---------- a chi si paga ----------

/** Un destinatario già controllato: quanto accetta e come farsi dare la fattura. */
class Payee(val name: String, val memo: String, val min: Long, val max: Long, val invoice: suspend (Long) -> Invoice)

private val ADDRESS = Regex("[a-z0-9._+-]+@[a-z0-9-]+(\\.[a-z0-9-]+)+")

fun cleanAddress(raw: String?): String? = raw?.trim()?.lowercase()?.takeIf(ADDRESS::matches)

private fun addressUrl(address: String) = "https://${address.substringAfter('@')}/.well-known/lnurlp/${address.substringBefore('@')}"

/** Il QR per farsi pagare su un indirizzo: come LNURL lo leggono anche i portafogli più vecchi. */
fun addressQr(address: String) = encodeBech32("lnurl", addressUrl(address)).uppercase()

fun urlDecode(text: String): String = runCatching { URLDecoder.decode(text.replace("+", "%2B"), "UTF-8") }.getOrDefault(text)

/** Capisce cosa è stato incollato, inquadrato o aperto da un link: fattura, indirizzo o LNURL. */
suspend fun findPayee(raw: String): Payee {
    var text = raw.trim()
    // "bitcoin:…?lightning=…" e link web: conta solo la parte Lightning.
    if (Regex("(bitcoin:|https?://).*", RegexOption.IGNORE_CASE).matches(text)) {
        text = Regex("[?&]lightning=([^&#]+)", RegexOption.IGNORE_CASE).find(text)?.let { urlDecode(it.groupValues[1]) }.orEmpty()
    }
    text = text.replaceFirst(Regex("^lightning:(//)?", RegexOption.IGNORE_CASE), "")
    val low = text.lowercase()
    cleanAddress(text)?.let { return payUrl(addressUrl(it), it) }
    return when {
        low.startsWith("lnurlp://") -> payUrl("https://" + text.drop("lnurlp://".length))
        low.startsWith("lnurl1") -> payUrl(decodeBech32(text)?.second?.bytes()?.decodeToString() ?: throw AppError(UNKNOWN))
        low.startsWith("ln") -> decodeInvoice(text).let { inv ->
            if (inv.expiresAt < System.currentTimeMillis()) throw AppError("Questa fattura è scaduta. Chiedine una nuova.")
            Payee("", inv.memo, maxOf(inv.sat, 1), if (inv.sat > 0) inv.sat else Long.MAX_VALUE) { inv }
        }
        else -> throw AppError(UNKNOWN)
    }
}

private const val UNKNOWN = "Non riconosco questo testo: serve una fattura Lightning, un indirizzo nome@dominio o un LNURL."

/** LNURL-pay: prima i limiti, poi (scelto l'importo) la fattura, che deve essere esattamente di quell'importo. */
private suspend fun payUrl(url: String, address: String? = null): Payee {
    val target = url.toHttpUrlOrNull()?.takeIf { it.isHttps } ?: throw AppError("Link LNURL non sicuro: serve https.")
    val json = getJson(target.toString())
    if (json.optString("tag") == "withdrawRequest") throw AppError("Questo QR serve a prelevare, non a pagare.")
    val callback = json.optString("callback").toHttpUrlOrNull()?.takeIf { it.isHttps }
    val min = maxOf(1, (json.optLong("minSendable") + 999) / 1000)
    val max = json.optLong("maxSendable") / 1000
    if (json.optString("tag") != "payRequest" || callback == null || max < min) throw AppError("Questo destinatario non accetta pagamenti Lightning.")
    return Payee(address ?: target.host, plainText(json.optString("metadata")), min, max) { sat ->
        val answer = getJson(callback.newBuilder().setQueryParameter("amount", "${sat * 1000}").build().toString())
        decodeInvoice(answer.optString("pr")).also {
            if (it.sat != sat) throw AppError("La fattura ricevuta non corrisponde all’importo: pagamento annullato.")
        }
    }
}

private fun plainText(metadata: String): String = runCatching {
    val list = JSONArray(metadata)
    (0 until list.length()).map(list::getJSONArray).first { it.getString(0) == "text/plain" }.getString(1)
}.getOrDefault("")

suspend fun getJson(url: String): JSONObject = withContext(Dispatchers.IO) {
    val text = try {
        val call = http.newCall(Request.Builder().url(url).header("Accept", "application/json").build())
        call.timeout().timeout(15, TimeUnit.SECONDS)
        call.execute().use { it.body.string() }
    } catch (_: IOException) {
        throw AppError("Servizio non raggiungibile. Controlla la rete e l’indirizzo.")
    }
    val json = runCatching { JSONObject(text) }.getOrNull() ?: throw AppError("Questo indirizzo non esiste o non accetta pagamenti Lightning.")
    if (json.optString("status") == "ERROR") throw AppError(json.optString("reason").ifEmpty { "Il servizio ha rifiutato la richiesta." })
    json
}

package io.github.ramencoding.lampo

import java.io.Serializable
import java.util.Locale

/** Un importo mentre lo si scrive, in sat o in euro. Quello che conta è sempre [sat]: l'euro serve solo a scriverlo. */
data class Amount(val text: String = "", val sat: Long = 0, val euro: Boolean = false) : Serializable {
    /** "1234,5" si mostra "1.234,5". */
    val shown get() = text.substringBefore(',').toLongOrNull()?.grouped().orEmpty() + if (',' in text) "," + text.substringAfter(',') else ""

    /** [field] è il testo mostrato dopo una battuta; [price] sono gli euro per un bitcoin. */
    fun type(field: String, price: Double?): Amount {
        if (!euro || price == null) return field.digits().trimStart('0').take(10).let { copy(text = it, sat = it.toLongOrNull() ?: 0) }
        // I punti già mostrati sono delle migliaia; quello appena battuto è la virgola, che su molte tastiere non c'è.
        // Scrivendo in fretta possono arrivare più tasti insieme: conta tutto ciò che è stato aggiunto in fondo.
        val added = if (field.startsWith(shown)) field.substring(shown.length) else ""
        val typed = field.dropLast(added.length) + if (',' in added) added else added.replaceFirst('.', ',')
        val comma = ',' in typed
        val digits = typed.substringBefore(',').digits()
        val whole = digits.trimStart('0').take(7).ifEmpty { if (comma || digits.isNotEmpty()) "0" else "" }
        val cents = typed.substringAfter(',', "").digits().take(2)
        return copy(text = if (comma) "$whole,$cents" else whole, sat = Math.round("0$whole.${cents}0".toDouble() / price * 1e8))
    }

    /** Cambia unità senza perdere un sat: tornando indietro si ritrova lo stesso importo. */
    fun flip(price: Double?) = when {
        price == null -> this
        euro -> Amount(if (sat > 0) "$sat" else "", sat)
        else -> Amount(if (sat > 0) "%.2f".format(Locale.ITALY, sat / 1e8 * price) else "", sat, true)
    }

    /** Lo stesso importo nell'altra unità. */
    fun other(price: Double) = if (euro) "${sat.grouped()} sat" else "${euros(sat, price)} €"
}

fun Long.grouped() = "%,d".format(Locale.ITALY, this)

fun euros(sat: Long, price: Double) = "%,.2f".format(Locale.ITALY, sat / 1e8 * price)

private fun String.digits() = filter { it in '0'..'9' }

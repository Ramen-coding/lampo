package io.github.ramencoding.lampo

import kotlinx.coroutines.flow.Flow

/** I due modi di usare il nodo: NWC per tutti i giorni, LNC diretto per i pagamenti grossi o come riserva. */
enum class Profile {
    NWC, LNC;

    val other get() = if (this == NWC) LNC else NWC
}

/** Quello che le schermate chiedono a un portafoglio, senza sapere quale dei due c'è dietro. */
interface Wallet {
    /** Qualcosa è cambiato: un pagamento è arrivato o partito, oppure è caduto il collegamento. */
    val activity: Flow<Unit>

    /** Millisecondi tra una domanda e la risposta: il collegamento, senza la rete Lightning. */
    val ping: Long

    suspend fun balance(timeout: Long): Long

    /** L'indirizzo Lightning, se c'è. */
    suspend fun address(): String?

    /** Una richiesta di pagamento valida un'ora. */
    suspend fun invoice(sat: Long, memo: String): Invoice

    /** Gli ultimi pagamenti, dal più recente: ogni chiamata ne dà un altro pezzo, null quando sono finiti. */
    fun history(): suspend () -> List<Tx>?

    /** Com'è finito un pagamento; null se non è mai partito. */
    suspend fun lookup(hash: String): Tx?

    /** Aspetta che una propria fattura venga pagata; null se scade prima. */
    suspend fun awaitPaid(invoice: Invoice): Long?

    /** Paga e segue il pagamento fino all'esito. [big]: più tempo per cercare strade (solo LNC, con NWC decide l'hub). */
    suspend fun pay(invoice: Invoice, sat: Long, big: Boolean = false): Outcome

    /** Chiude il collegamento; si riapre da solo alla richiesta dopo. */
    fun close()
}

const val PAGE = 20

/** Un pagamento. [state]: settled, failed, expired o ancora in corso; [at] in millisecondi. */
class Tx(val state: String, val incoming: Boolean, val hash: String, val memo: String, val at: Long, val sat: Long, val feeSat: Long?)

/** Com'è finito un pagamento. "Non riuscito" è un errore; [Unknown] vuol dire: non riprovare alla cieca. */
sealed interface Outcome {
    class Paid(val feeSat: Long?) : Outcome
    data object Unknown : Outcome
}

/** Si controlla qui: è quello che finisce nel QR mostrato a chi paga. */
fun ownInvoice(text: String, sat: Long): Invoice = decodeInvoice(text).also {
    if (it.sat != sat) throw AppError("La fattura creata ha un importo diverso da quello richiesto.")
}

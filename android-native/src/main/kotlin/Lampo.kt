package io.github.ramencoding.lampo

import android.app.Application
import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.security.KeyStore
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Tutto ciò che Lampo ricorda, in un solo blocco cifrato con una chiave che non esce dal chip del telefono. */
class Vault(context: Context) {
    private val prefs = context.getSharedPreferences("lampo", Context.MODE_PRIVATE)

    private fun key(): SecretKey = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }.getKey("lampo", null) as SecretKey?
        ?: KeyGenerator.getInstance("AES", "AndroidKeyStore").apply {
            init(
                KeyGenParameterSpec.Builder("lampo", KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes("GCM").setEncryptionPaddings("NoPadding").build(),
            )
        }.generateKey()

    /** Vuoto al primo avvio, o se l'archivio è illeggibile: si rifà il collegamento. */
    fun load(): JSONObject = runCatching {
        val data = Base64.getDecoder().decode(prefs.getString("data", null)!!)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, data, 0, 12))
        JSONObject(String(cipher.doFinal(data, 12, data.size - 12)))
    }.getOrDefault(JSONObject())

    fun save(text: String) {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, key()) }
        val data = cipher.iv + cipher.doFinal(text.toByteArray())
        prefs.edit().putString("data", Base64.getEncoder().encodeToString(data)).apply()
    }
}

enum class Net { CONNECTING, ONLINE, OFFLINE }
/** La Home con la pillola, oppure ciò in cui la pillola si è aperta. */
enum class Screen(val title: String = "", val icon: ImageVector? = null) { HOME, SEND("Invia", OUT), RECEIVE("Ricevi", IN), QR("Il mio QR", QR_CODE), HISTORY("Pagamenti", CLOCK) }
enum class Show { SAT, EUR, HIDDEN }

sealed interface Send {
    data class Input(val error: String = "", val busy: Boolean = false) : Send
    data class Amount(val payee: Payee) : Send
    data class Paying(val sat: Long) : Send
    /** [ms]: da "Paga" all'esito; [ping]: quanto di quel tempo è strada tra telefono e servizio. */
    data class Paid(val sat: Long, val feeSat: Long?, val ms: Long = 0, val ping: Long = 0) : Send
    /** Il telefono non sa com'è finita: mai proporre "Riprova", si potrebbe pagare due volte. */
    data class Unknown(val invoice: Invoice, val sat: Long, val note: String = "", val busy: Boolean = false) : Send
    data class Failed(val message: String) : Send
}

sealed interface Receive {
    data class Input(val error: String = "", val busy: Boolean = false) : Receive
    data class Waiting(val invoice: Invoice) : Receive
    data class Paid(val sat: Long) : Receive
    data object Expired : Receive
}

/** Uscendo per un attimo (a copiare una fattura, o sull'altro profilo) LNC resta aperto: riagganciare il nodo costa qualche secondo, i relay un istante. */
private const val REST_S = 60

/** Dopo 8 secondi di silenzio il nodo chiude: se Android ha congelato l'app più a lungo, quel collegamento è morto anche se sembra aperto. */
private const val FROZEN_MS = 8_000L

/** Lo stato dell'app. Vive più a lungo delle schermate: un pagamento prosegue anche chiudendo Invia. */
class Lampo(app: Application) : AndroidViewModel(app) {
    private val vault = Vault(app)
    private val connectivity = app.getSystemService(ConnectivityManager::class.java)
    private val disk = Dispatchers.IO.limitedParallelism(1) // una scrittura alla volta, in ordine
    private var saved = JSONObject()
    private val wallets = mutableMapOf<Profile, Wallet>()
    private var wallet: Wallet? = null // quello in uso
    private val unresolved = mutableMapOf<Profile, Send.Unknown>()
    private var pages: suspend () -> List<Tx>? = { null }
    private var refreshing: Job? = null
    private var resting: Job? = null
    private var beat = 0L // l'ultimo istante in cui LNC, a riposo, era di sicuro vivo; 0 se è stato chiuso
    private var half: Lnc? = null // abbinamento non arrivato in fondo
    private var leftAt = 0L // 0 se l'app è sullo schermo

    var ready by mutableStateOf(false); private set
    var profile by mutableStateOf(Profile.NWC); private set
    var paired by mutableStateOf(false); private set
    var locked by mutableStateOf(true)
    var screen by mutableStateOf(Screen.HOME)
    var net by mutableStateOf(Net.CONNECTING); private set
    var sat by mutableStateOf<Long?>(null); private set
    var satAt by mutableStateOf(0L); private set
    var eur by mutableStateOf<Double?>(null); private set
    var unit by mutableStateOf(Show.SAT); private set
    var address by mutableStateOf<String?>(null); private set
    var send by mutableStateOf<Send>(Send.Input()); private set
    var receive by mutableStateOf<Receive>(Receive.Input())

    var history by mutableStateOf<List<Tx>>(emptyList()); private set
    var historyEnd by mutableStateOf(false); private set
    var historyError by mutableStateOf(""); private set
    var alerts by mutableStateOf(Alerts.isOn(app)); private set

    /** Testo arrivato da un link aperto in un'altra app. */
    var inbox by mutableStateOf<String?>(null)

    /** Torna la rete: ci si ricollega subito, senza aspettare il prossimo giro. */
    private val online = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
            viewModelScope.launch { if (paired && leftAt == 0L && net == Net.OFFLINE && send !is Send.Paying) refresh() }
        }
    }

    init {
        connectivity.registerDefaultNetworkCallback(online)
        viewModelScope.launch {
            saved = withContext(disk) { vault.load() }
            if (!saved.isNull("eur")) eur = saved.getDouble("eur")
            if (saved.optBoolean("hidden")) unit = Show.HIDDEN // la privacy resta finché non la si toglie
            parseNwc(saved.optString("uri"))?.let { add(Profile.NWC, Nwc(it, if (saved.isNull("nip44")) null else saved.getBoolean("nip44"))) }
            saved.optJSONObject("lnc")?.let { add(Profile.LNC, Lnc(LncKeys(it))) }
            // Si riapre dove si era; se quel profilo non è più collegato, sull'altro.
            val last = if (saved.optString("profile") == "LNC") Profile.LNC else Profile.NWC
            use(if (!isPaired(last) && isPaired(last.other)) last.other else last)
            Alerts.sync(app)
            ready = true
        }
    }

    /** Ciò che si ricorda di un profilo. NWC sta in cima, dov'era quando c'era solo lui. */
    private fun memory() = if (profile == Profile.NWC) saved else saved.optJSONObject("lnc") ?: JSONObject()

    private fun save(vararg changes: Pair<String, Any?>, to: JSONObject = saved) {
        changes.forEach { (key, value) -> to.put(key, value) }
        val text = saved.toString()
        viewModelScope.launch(disk) { vault.save(text) }
    }

    private fun add(to: Profile, client: Wallet) {
        wallets[to] = client
        viewModelScope.launch { client.activity.collect { if (wallet === client && net == Net.ONLINE) refresh() } }
    }

    fun isPaired(which: Profile) = which in wallets

    /** Mette in uso un profilo: subito il suo ultimo saldo, poi il collegamento. L'altro si stacca ma resta abbinato. */
    fun use(next: Profile) {
        refreshing?.cancel()
        wallet?.let(::rest)
        (send as? Send.Unknown)?.let { unresolved[profile] = it } // l'esito in sospeso si ritrova tornando di qua
        profile = next
        wallet = wallets[next]
        paired = isPaired(next)
        val memory = memory()
        sat = if (memory.isNull("sat")) null else memory.getLong("sat")
        satAt = memory.optLong("at")
        address = if (next == Profile.NWC) cleanAddress(saved.optString("address")) ?: parseNwc(saved.optString("uri"))?.address else null
        net = Net.CONNECTING
        send = unresolved.remove(next) ?: Send.Input()
        receive = Receive.Input()
        screen = Screen.HOME
        if (next == Profile.LNC) resume()
        if (!paired) {
            if (next == Profile.LNC) viewModelScope.launch(Dispatchers.IO) { runCatching { GoEngine.warm() } } // pronto prima che arrivi la frase
            return
        }
        save("profile" to next.name)
        refresh() // subito, mentre il telefono riconosce il dito
    }

    /** Il collegamento si salva solo quando il portafoglio ha risposto. Lancia un errore se non va. */
    suspend fun pair(code: String) {
        val client = if (profile == Profile.NWC) {
            Nwc(parseNwc(code) ?: throw AppError("Questo non sembra un codice Nostr Wallet Connect: deve iniziare con “nostr+walletconnect”."), null)
        } else {
            val keys = parsePhrase(code) ?: throw AppError("Questa non sembra una frase di abbinamento LNC: servono 10 parole.")
            // La frase vale una volta sola: se il nodo l'ha già accettata ma poi il filo è caduto, si riprende con le stesse chiavi.
            half?.takeIf { it.keys.phrase == keys.phrase && it.keys.host == keys.host } ?: Lnc(keys).also { half = it }
        }
        val fresh = try {
            client.balance(15_000)
        } catch (e: Exception) {
            client.close()
            throw e
        }
        if (client is Nwc) save("uri" to client.link.uri, "nip44" to client.nip44, "sat" to fresh, "at" to now())
        if (client is Lnc) save("lnc" to client.keys.toJson().put("sat", fresh).put("at", now()))
        half = null
        locked = false // appena collegato: chi lo ha fatto è già davanti all'app
        add(profile, client)
        use(profile)
    }

    /** Scollega il profilo in uso; l'altro resta com'è. */
    fun unpair() {
        wallet?.close()
        wallets.remove(profile)
        send = Send.Input()
        if (profile == Profile.LNC) saved.remove("lnc") else {
            listOf("uri", "nip44", "sat", "at", "address").forEach(saved::remove)
            switchAlerts(false)
        }
        if (wallets.isEmpty()) {
            saved = JSONObject()
            unit = Show.SAT
        }
        save()
        use(profile)
    }

    /** In background il collegamento si chiude. Durante un pagamento no: si aspetta l'esito. */
    fun sleep() {
        leftAt = now()
        if (send is Send.Paying) return
        refreshing?.cancel()
        wallet?.let(::rest)
    }

    fun wake() {
        if (profile == Profile.LNC && leftAt > 0 && send !is Send.Paying) resume()
        leftAt = 0
    }

    /** Si lascia un portafoglio: LNC resta aperto ancora un minuto, se il telefono lo tiene vivo. */
    private fun rest(client: Wallet) {
        if (client !is Lnc) return client.close()
        resting?.cancel()
        beat = now()
        resting = viewModelScope.launch {
            var left = REST_S
            while (left-- > 0) {
                delay(1_000)
                if (now() - beat > FROZEN_MS) break
                beat = now()
            }
            beat = 0
            client.close()
        }
    }

    /** Si torna su LNC: se è rimasto vivo si continua da lì, altrimenti si riapre subito, senza aspettare una risposta che non arriverà. */
    private fun resume() {
        if (resting == null) return
        resting?.cancel()
        resting = null
        if (now() - beat <= FROZEN_MS) return
        wallets[Profile.LNC]?.close()
        net = Net.CONNECTING
    }

    override fun onCleared() {
        connectivity.unregisterNetworkCallback(online)
        wallets.values.forEach(Wallet::close)
    }

    /** Rilegge il saldo: "collegato" si dice solo dopo una risposta. Se non arriva, si rifà il collegamento una volta. */
    fun refresh(): Job = refreshing?.takeIf { it.isActive } ?: viewModelScope.launch {
        val client = wallet ?: return@launch
        launch { loadPrice() }
        repeat(2) { attempt ->
            try {
                val fresh = client.balance(6_000)
                if (wallet !== client) return@launch
                sat = fresh
                satAt = now()
                save("sat" to fresh, "at" to satAt, to = memory())
                if (net != Net.ONLINE) launch { readAddress(client) }
                net = Net.ONLINE
                return@launch
            } catch (e: AppError) {
                if (wallet !== client) return@launch
                net = if (attempt == 0 && e !is Unreachable) Net.CONNECTING else Net.OFFLINE
                if (e is Unreachable) return@launch
                if (send !is Send.Paying) client.close()
            }
        }
    }.also { refreshing = it }

    private suspend fun readAddress(client: Wallet) {
        val found = try { client.address() } catch (_: AppError) { null } ?: return
        if (wallet === client && found != address) {
            address = found
            save("address" to found)
        }
    }

    /** Da mempool.space, senza account: la richiesta non contiene mai il saldo. */
    private suspend fun loadPrice() {
        if (now() - saved.optLong("eurAt") < 60_000) return
        val price = try { getJson("https://mempool.space/api/v1/prices").optDouble("EUR") } catch (_: AppError) { return }
        if (price > 0) {
            eur = price
            save("eur" to price, "eurAt" to now())
        }
    }

    fun nextUnit() {
        unit = Show.entries[(unit.ordinal + 1) % 3]
        save("hidden" to (unit == Show.HIDDEN))
    }

    /** Un importo da scrivere nell'unità in cui si sta guardando il saldo. */
    fun newAmount() = Amount(euro = unit == Show.EUR && eur != null)

    // ---------- Invia ----------

    fun openSend() {
        if (send !is Send.Paying && send !is Send.Unknown) send = Send.Input() // un esito in sospeso resta lì
        screen = Screen.SEND
    }

    fun read(text: String) {
        val now = send
        if (now is Send.Paying || now is Send.Unknown || now is Send.Input && now.busy) return
        send = Send.Input(busy = true)
        viewModelScope.launch {
            send = try { Send.Amount(findPayee(text)) } catch (e: AppError) { Send.Input(e.message!!) }
        }
    }

    fun pay(payee: Payee, amount: Long, big: Boolean) {
        if (send !is Send.Amount) return // un solo pagamento anche con un doppio tocco
        val client = wallet ?: return
        send = Send.Paying(amount)
        val start = now()
        viewModelScope.launch {
            send = try {
                val invoice = payee.invoice(amount)
                when (val outcome = client.pay(invoice, amount, big)) {
                    is Outcome.Paid -> Send.Paid(amount, outcome.feeSat, now() - start, client.ping)
                    Outcome.Unknown -> Send.Unknown(invoice, amount)
                }
            } catch (e: AppError) {
                Send.Failed(e.message!!)
            }
            screen = Screen.SEND // l'esito si mostra sempre, anche se nel frattempo si era altrove
            if (leftAt == 0L) refresh() else sleep()
        }
    }

    /** Esito rimasto in sospeso: si richiede al servizio com'è finita. */
    fun recheck(at: Send.Unknown) {
        val client = wallet ?: return
        send = at.copy(busy = true, note = "")
        viewModelScope.launch {
            send = try {
                val tx = client.lookup(at.invoice.hash)
                when {
                    tx == null || tx.state == "failed" && !tx.incoming -> Send.Failed("Il pagamento non è riuscito. Puoi riprovare.")
                    tx.state == "settled" && !tx.incoming -> Send.Paid(at.sat, tx.feeSat)
                    else -> at.copy(note = "Non c’è ancora un esito definitivo. Ricontrolla tra poco.")
                }
            } catch (e: AppError) {
                at.copy(note = e.message!!)
            }
            refresh()
        }
    }

    // ---------- Ricevi ----------

    fun openReceive() {
        if (receive !is Receive.Waiting) receive = Receive.Input()
        screen = Screen.RECEIVE
    }

    /** Il pannello è rientrato del tutto: la prossima volta si riparte da capo, a meno che la richiesta non stia ancora arrivando. */
    fun closed() {
        val now = receive
        if (now !is Receive.Input || !now.busy) receive = Receive.Input()
    }

    fun request(amount: Long, memo: String) {
        val client = wallet ?: return
        receive = Receive.Input(busy = true)
        viewModelScope.launch {
            val result = try { Receive.Waiting(client.invoice(amount, memo.trim())) } catch (e: AppError) { Receive.Input(e.message!!) }
            if (wallet === client) receive = result
        }
    }

    suspend fun watch(invoice: Invoice) {
        receive = wallet?.awaitPaid(invoice)?.let(Receive::Paid) ?: Receive.Expired
        refresh()
    }

    // ---------- Pagamenti ----------

    fun openHistory() {
        pages = wallet?.history() ?: return
        history = emptyList()
        historyEnd = false
        historyError = ""
        screen = Screen.HISTORY
    }

    /** Il prossimo pezzo di storico, quando si arriva in fondo a quello già letto. */
    suspend fun moreHistory() {
        try {
            pages()?.let { history = history + it } ?: run { historyEnd = true }
        } catch (e: AppError) {
            historyEnd = true
            historyError = e.message!!
        }
    }

    fun switchAlerts(on: Boolean) {
        alerts = on
        Alerts.set(getApplication(), on)
    }

    /** Con l'app aperta lo stato resta vero da solo. */
    suspend fun keepFresh() {
        while (true) {
            if (paired && send !is Send.Paying) refresh().join()
            delay(if (net == Net.ONLINE) 30_000 else 10_000)
        }
    }
}

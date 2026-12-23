package io.github.ramencoding.lampo

import android.app.ActivityManager
import android.app.ActivityManager.RunningAppProcessInfo
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.net.Network
import android.os.PowerManager
import android.os.Process
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import java.time.Duration

private const val MINUTE = 60_000L

/**
 * Avvisa dei pagamenti ricevuti anche con l'app chiusa. Android lascia aperto un collegamento in background
 * solo a un servizio con una notifica fissa, quindi è spento finché non lo si chiede. Sta in un processo suo:
 * quello che resta sempre acceso è il minimo, senza schermate né motore LNC.
 */
class Alerts : Service() {
    private val scope = CoroutineScope(Dispatchers.Default)
    private var job: Job? = null
    private var client: Nwc? = null

    /** Qualcosa da guardare: un avviso del servizio, un collegamento caduto, la rete tornata. */
    private val wake = Channel<Unit>(Channel.CONFLATED)
    private val online = Channel<Unit>(Channel.CONFLATED)
    private val network = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
            online.trySend(Unit)
            wake.trySend(Unit)
        }
    }

    override fun onBind(intent: Intent?) = null

    override fun onCreate() {
        super.onCreate()
        val manager = getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(NotificationChannel(LISTENING, "In ascolto", NotificationManager.IMPORTANCE_LOW).apply { setShowBadge(false) })
        manager.createNotificationChannel(NotificationChannel(RECEIVED, "Pagamenti ricevuti", NotificationManager.IMPORTANCE_HIGH))
        getSystemService(ConnectivityManager::class.java).registerDefaultNetworkCallback(network)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        startForeground(1, notification(LISTENING, "In ascolto dei pagamenti").setOngoing(true).build())
        if (job == null) job = scope.launch { listen() }
        return START_STICKY
    }

    override fun onDestroy() {
        scope.cancel()
        client?.close()
        getSystemService(ConnectivityManager::class.java).unregisterNetworkCallback(network)
        super.onDestroy()
        // Spento apposta. Si dimentica tutto: riacceso, magari per un altro collegamento, deve ripartire da capo.
        seen().edit().clear().commit()
        Process.killProcess(Process.myPid())
    }

    private suspend fun listen() {
        val saved = Vault(this).load()
        val link = parseNwc(saved.optString("uri")) ?: return stopSelf()
        // Un segnale ogni 4 minuti invece di 15 secondi: tiene vivo il collegamento e consuma pochissimo.
        val nwc = Nwc(link, saved.optBoolean("nip44", true), http.newBuilder().pingInterval(Duration.ofMinutes(4)).build())
        client = nwc
        scope.launch { nwc.activity.collect { wake.trySend(Unit) } }
        val cpu = getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "lampo:alerts").apply { setReferenceCounted(false) }
        var pause = 5_000L
        while (true) {
            cpu.acquire(20_000) // il telefono può dormire: resta sveglio il tempo di leggere e avvisare
            wake.tryReceive()
            try {
                // Si rilegge la lista invece di fidarsi del singolo avviso: così non sfugge ciò che arriva mentre manca la rete.
                announce(nwc.list(20, incoming = true).filter { it.state == "settled" })
                pause = 5_000
                cpu.release()
                withTimeoutOrNull(15 * MINUTE) { wake.receive() }
            } catch (_: AppError) {
                nwc.close()
                cpu.release()
                withTimeoutOrNull(pause) { online.receive() }
                pause = minOf(pause * 2, 5 * MINUTE)
            }
        }
    }

    private fun announce(received: List<Tx>) {
        val seen = seen().getStringSet("seen", null)
        seen().edit().putStringSet("seen", received.map { it.hash }.toSet()).apply()
        if (seen == null || isAppOpen()) return // la prima volta si prende solo nota di quelli già arrivati
        for (tx in received) if (tx.hash !in seen) {
            val private = notification(RECEIVED, "Pagamento ricevuto").build()
            val full = notification(RECEIVED, "Ricevuti ${tx.sat.grouped()} sat").setContentText(tx.memo)
                .setPublicVersion(private).setAutoCancel(true).setWhen(tx.at).setShowWhen(true).build()
            getSystemService(NotificationManager::class.java).notify(tx.hash, 2, full)
        }
    }

    private fun seen() = getSharedPreferences("seen", MODE_PRIVATE)

    /** L'app è sullo schermo: l'incasso si vede già lì, un avviso sarebbe di troppo. */
    private fun isAppOpen() = getSystemService(ActivityManager::class.java).runningAppProcesses.orEmpty()
        .any { it.processName == packageName && it.importance == RunningAppProcessInfo.IMPORTANCE_FOREGROUND }

    private fun notification(channel: String, title: String) = Notification.Builder(this, channel)
        .setSmallIcon(R.drawable.ic_bolt).setColor(0xfff7931a.toInt()).setContentTitle(title)
        .setContentIntent(PendingIntent.getActivity(this, 0, packageManager.getLaunchIntentForPackage(packageName), PendingIntent.FLAG_IMMUTABLE))

    companion object {
        private const val LISTENING = "listening"
        private const val RECEIVED = "received"

        private fun prefs(context: Context) = context.getSharedPreferences("alerts", MODE_PRIVATE)

        fun isOn(context: Context) = prefs(context).getBoolean("on", false)

        fun set(context: Context, on: Boolean) {
            prefs(context).edit().putBoolean("on", on).commit() // subito: lo legge anche l'altro processo
            sync(context)
        }

        /** Mette il servizio come lo si è lasciato: all'apertura dell'app, al riavvio del telefono, dopo un aggiornamento. */
        fun sync(context: Context) {
            val service = Intent(context, Alerts::class.java)
            if (isOn(context)) context.startForegroundService(service) else context.stopService(service)
        }
    }
}

class Restart : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) = Alerts.sync(context)
}

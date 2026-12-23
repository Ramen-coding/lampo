package io.github.ramencoding.lampo

import android.app.KeyguardManager
import android.content.Intent
import android.graphics.Color
import android.hardware.biometrics.BiometricManager.Authenticators.BIOMETRIC_WEAK
import android.hardware.biometrics.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import android.hardware.biometrics.BiometricPrompt
import android.os.Build
import android.os.Bundle
import android.os.CancellationSignal
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels

class MainActivity : ComponentActivity() {
    private val vm by viewModels<Lampo>()
    private var asking = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge(SystemBarStyle.dark(Color.TRANSPARENT), SystemBarStyle.dark(Color.TRANSPARENT))
        // Il saldo non compare nell'anteprima delle app recenti.
        if (Build.VERSION.SDK_INT >= 33) setRecentsScreenshotEnabled(false)
        else window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        if (savedInstanceState == null) vm.inbox = intent.dataString
        setContent { App(vm, ::ask) }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        intent.dataString?.let { vm.inbox = it }
    }

    override fun onStart() {
        vm.wake()
        super.onStart()
    }

    override fun onStop() {
        super.onStop()
        vm.locked = true
        vm.sleep()
    }

    /** Impronta, volto o codice del telefono. Senza un blocco schermo non c'è niente da chiedere. */
    private fun ask(title: String, onYes: () -> Unit) {
        if (asking) return
        if (!getSystemService(KeyguardManager::class.java).isDeviceSecure) {
            onYes()
            return
        }
        asking = true
        BiometricPrompt.Builder(this)
            .setTitle(title)
            .setAllowedAuthenticators(BIOMETRIC_WEAK or DEVICE_CREDENTIAL)
            .setConfirmationRequired(false)
            .build()
            .authenticate(CancellationSignal(), mainExecutor, object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                    asking = false
                    onYes()
                }

                override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                    asking = false
                }
            })
    }
}

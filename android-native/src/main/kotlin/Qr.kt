package io.github.ramencoding.lampo

import android.Manifest.permission.CAMERA
import android.content.pm.PackageManager.PERMISSION_GRANTED
import android.graphics.Bitmap
import android.util.Size
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts.RequestPermission
import androidx.camera.compose.CameraXViewfinder
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.core.SurfaceRequest
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.lifecycle.awaitInstance
import androidx.camera.viewfinder.core.ImplementationMode
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.LuminanceSource
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.ReaderException
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel
import com.google.zxing.qrcode.encoder.Encoder
import kotlinx.coroutines.awaitCancellation
import java.util.concurrent.Executors

private val SHAPE = RoundedCornerShape(28.dp)

@Composable
fun QrImage(text: String, modifier: Modifier = Modifier) {
    val image = remember(text) {
        val matrix = Encoder.encode(text, ErrorCorrectionLevel.L).matrix
        val pixels = IntArray(matrix.width * matrix.height) {
            if (matrix[it % matrix.width, it / matrix.width].toInt() == 1) 0xff000000.toInt() else -1
        }
        Bitmap.createBitmap(pixels, matrix.width, matrix.height, Bitmap.Config.ARGB_8888).asImageBitmap()
    }
    // Un pixel per modulo, ingrandito senza sfumature: nitido a ogni misura.
    Image(image, "Codice QR", modifier.background(Color.White, SHAPE).padding(20.dp).aspectRatio(1f), filterQuality = FilterQuality.None)
}

/** La fotocamera, aperta finché resta sullo schermo. */
@Composable
fun Scanner(modifier: Modifier = Modifier, onScan: (String) -> Unit) {
    val context = LocalContext.current
    val owner = LocalLifecycleOwner.current
    var allowed by remember { mutableStateOf(context.checkSelfPermission(CAMERA) == PERMISSION_GRANTED) }
    var surface by remember { mutableStateOf<SurfaceRequest?>(null) }
    val ask = rememberLauncherForActivityResult(RequestPermission()) { allowed = it }

    LaunchedEffect(allowed) {
        if (!allowed) return@LaunchedEffect ask.launch(CAMERA)
        val provider = ProcessCameraProvider.awaitInstance(context)
        val worker = Executors.newSingleThreadExecutor()
        val preview = Preview.Builder().build().apply { setSurfaceProvider { surface = it } }
        val analysis = ImageAnalysis.Builder().setResolutionSelector(
            ResolutionSelector.Builder().setResolutionStrategy(
                ResolutionStrategy(Size(1280, 720), ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER),
            ).build(),
        ).build()
        var found = false
        analysis.setAnalyzer(worker) { frame ->
            val text = frame.use(::readQr)
            if (text != null) context.mainExecutor.execute {
                if (!found) onScan(text) // la stessa immagine può essere letta più volte in un attimo
                found = true
            }
        }
        try {
            provider.bindToLifecycle(owner, CameraSelector.DEFAULT_BACK_CAMERA, preview, analysis)
            awaitCancellation()
        } finally {
            provider.unbindAll()
            worker.shutdown()
        }
    }

    Box(modifier.clip(SHAPE).background(MaterialTheme.colorScheme.surfaceContainer), Alignment.Center) {
        surface?.let { CameraXViewfinder(it, Modifier.matchParentSize(), ImplementationMode.EMBEDDED) } // si muove e si ritaglia insieme alla bolla
        if (!allowed) Text("Per inquadrare un QR serve il permesso della fotocamera.", Modifier.padding(32.dp))
    }
}

private val HINTS = mapOf(DecodeHintType.TRY_HARDER to true)

private fun readQr(frame: ImageProxy): String? {
    val plane = frame.planes[0]
    val light = ByteArray(plane.buffer.remaining()).also(plane.buffer::get)
    val source = PlanarYUVLuminanceSource(light, plane.rowStride, frame.height, 0, 0, frame.width, frame.height, false)
    return decodeQr(source) ?: decodeQr(source.invert()) // anche i QR chiari su sfondo scuro
}

fun decodeQr(source: LuminanceSource): String? = try {
    QRCodeReader().decode(BinaryBitmap(HybridBinarizer(source)), HINTS).text
} catch (_: ReaderException) {
    null
}

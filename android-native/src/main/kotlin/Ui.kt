package io.github.ramencoding.lampo

import android.Manifest.permission.POST_NOTIFICATIONS
import android.content.ClipData
import android.content.ClipboardManager
import android.content.pm.PackageManager
import android.os.Build
import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts.RequestPermission
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.SizeTransform
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.VisibilityThreshold
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.addPathNodes
import androidx.compose.ui.graphics.vector.group
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.text.SimpleDateFormat
import java.util.Locale

// ---------- aspetto ----------

/** Material 3 scuro generato dall'arancio bitcoin: superfici piene, una sopra l'altra per tono, su nero AMOLED. */
private val COLORS = darkColorScheme(
    primary = Color(0xFFF7931A), onPrimary = Color(0xFF2E1500),
    secondaryContainer = Color(0xFF4A3A2E), onSecondaryContainer = Color(0xFFFFDCC5),
    tertiary = Color(0xFF7BD88F),
    background = Color.Black, onBackground = Color(0xFFF0DFD5),
    surface = Color.Black, onSurface = Color(0xFFF0DFD5), onSurfaceVariant = Color(0xFFB8A598),
    surfaceContainerLow = Color(0xFF1C1713), surfaceContainer = Color(0xFF1C1713),
    surfaceContainerHigh = Color(0xFF221C18), surfaceContainerHighest = Color(0xFF2B241F),
    outline = Color(0xFF6B5B50), outlineVariant = Color(0xFF3A302A), error = Color(0xFFFFB4AB),
)

/** Icone Material Symbols: solo quelle che servono, dal loro tracciato. */
private fun icon(path: String) = ImageVector.Builder("", 24.dp, 24.dp, 960f, 960f)
    .group(translationY = 960f) { addPath(addPathNodes(path), fill = SolidColor(Color.Black)) }.build()

private val PASTE = icon("M200-120q-33 0-56.5-23.5T120-200v-560q0-33 23.5-56.5T200-840h167q11-35 43-57.5t70-22.5q40 0 71.5 22.5T594-840h166q33 0 56.5 23.5T840-760v560q0 33-23.5 56.5T760-120H200Zm0-80h560v-560h-80v80q0 17-11.5 28.5T640-640H320q-17 0-28.5-11.5T280-680v-80h-80v560Zm280-560q17 0 28.5-11.5T520-800q0-17-11.5-28.5T480-840q-17 0-28.5 11.5T440-800q0 17 11.5 28.5T480-760Z")
private val SCAN = icon("M120-680q-17 0-28.5-11.5T80-720v-120q0-17 11.5-28.5T120-880h120q17 0 28.5 11.5T280-840q0 17-11.5 28.5T240-800h-80v80q0 17-11.5 28.5T120-680Zm0 600q-17 0-28.5-11.5T80-120v-120q0-17 11.5-28.5T120-280q17 0 28.5 11.5T160-240v80h80q17 0 28.5 11.5T280-120q0 17-11.5 28.5T240-80H120Zm600 0q-17 0-28.5-11.5T680-120q0-17 11.5-28.5T720-160h80v-80q0-17 11.5-28.5T840-280q17 0 28.5 11.5T880-240v120q0 17-11.5 28.5T840-80H720Zm120-600q-17 0-28.5-11.5T800-720v-80h-80q-17 0-28.5-11.5T680-840q0-17 11.5-28.5T720-880h120q17 0 28.5 11.5T880-840v120q0 17-11.5 28.5T840-680ZM700-200v-60h60v60h-60Zm0-120v-60h60v60h-60Zm-60 60v-60h60v60h-60Zm-60 60v-60h60v60h-60Zm-60-60v-60h60v60h-60Zm120-120v-60h60v60h-60Zm-60 60v-60h60v60h-60Zm-60-60v-60h60v60h-60Zm40-140q-17 0-28.5-11.5T520-560v-160q0-17 11.5-28.5T560-760h160q17 0 28.5 11.5T760-720v160q0 17-11.5 28.5T720-520H560ZM240-200q-17 0-28.5-11.5T200-240v-160q0-17 11.5-28.5T240-440h160q17 0 28.5 11.5T440-400v160q0 17-11.5 28.5T400-200H240Zm0-320q-17 0-28.5-11.5T200-560v-160q0-17 11.5-28.5T240-760h160q17 0 28.5 11.5T440-720v160q0 17-11.5 28.5T400-520H240Zm20 260h120v-120H260v120Zm0-320h120v-120H260v120Zm320 0h120v-120H580v120Z")
val QR_CODE = icon("M520-120v-80h80v80h-80Zm-80-80v-200h80v200h-80Zm320-120v-160h80v160h-80Zm-80-160v-80h80v80h-80Zm-480 80v-80h80v80h-80Zm-80-80v-80h80v80h-80Zm360-280v-80h80v80h-80ZM180-660h120v-120H180v120Zm-60 20v-160q0-17 11.5-28.5T160-840h160q17 0 28.5 11.5T360-800v160q0 17-11.5 28.5T320-600H160q-17 0-28.5-11.5T120-640Zm60 460h120v-120H180v120Zm-60 20v-160q0-17 11.5-28.5T160-360h160q17 0 28.5 11.5T360-320v160q0 17-11.5 28.5T320-120H160q-17 0-28.5-11.5T120-160Zm540-500h120v-120H660v120Zm-60 20v-160q0-17 11.5-28.5T640-840h160q17 0 28.5 11.5T840-800v160q0 17-11.5 28.5T800-600H640q-17 0-28.5-11.5T600-640Zm80 520v-120h-80v-80h160v120h80v80H680ZM520-400v-80h160v80H520Zm-160 0v-80h-80v-80h240v80h-80v80h-80Zm40-200v-160h80v80h80v80H400Zm-190-90v-60h60v60h-60Zm0 480v-60h60v60h-60Zm480-480v-60h60v60h-60Z")
private val CLOSE = icon("M480-424 284-228q-11 11-28 11t-28-11q-11-11-11-28t11-28l196-196-196-196q-11-11-11-28t11-28q11-11 28-11t28 11l196 196 196-196q11-11 28-11t28 11q11 11 11 28t-11 28L536-480l196 196q11 11 11 28t-11 28q-11 11-28 11t-28-11L480-424Z")
private val CHECK = icon("m382-354 339-339q12-12 28-12t28 12q12 12 12 28.5T777-636L410-268q-12 12-28 12t-28-12L182-440q-12-12-11.5-28.5T183-497q12-12 28.5-12t28.5 12l142 143Z")
private val BOLT = icon("M360-360H236q-24 0-35.5-21.5T203-423l299-430q10-14 26-19.5t33 .5q17 6 25 21t6 32l-32 259h155q26 0 36.5 23t-6.5 43L416-100q-11 13-27 17t-31-3q-15-7-23.5-21.5T328-139l32-221Z")

/** Tre punti collegati, come nella versione per iPhone: il nodo raggiunto direttamente. */
private val NODE = ImageVector.Builder("", 24.dp, 24.dp, 24f, 24f)
    .addPath(addPathNodes("M12 5.5L5.5 17.5h13z"), stroke = SolidColor(Color.Black), strokeLineWidth = 1.8f, strokeLineJoin = StrokeJoin.Round)
    .addPath(addPathNodes("M12 2.3a3.2 3.2 0 1 0 0 6.4a3.2 3.2 0 1 0 0-6.4zM5.5 14.3a3.2 3.2 0 1 0 0 6.4a3.2 3.2 0 1 0 0-6.4zM18.5 14.3a3.2 3.2 0 1 0 0 6.4a3.2 3.2 0 1 0 0-6.4z"), fill = SolidColor(Color.Black)).build()
val CLOCK = icon("M480-120q-126 0-223-76.5T131-392q-4-15 6-27.5t27-14.5q16-2 29 6t18 24q24 90 99 147t170 57q117 0 198.5-81.5T760-480q0-117-81.5-198.5T480-760q-69 0-129 32t-101 88h70q17 0 28.5 11.5T360-600q0 17-11.5 28.5T320-560H160q-17 0-28.5-11.5T120-600v-160q0-17 11.5-28.5T160-800q17 0 28.5 11.5T200-760v54q51-64 124.5-99T480-840q75 0 140.5 28.5t114 77q48.5 48.5 77 114T840-480q0 75-28.5 140.5t-77 114q-48.5 48.5-114 77T480-120Zm40-376 100 100q11 11 11 28t-11 28q-11 11-28 11t-28-11L452-452q-6-6-9-13.5t-3-15.5v-159q0-17 11.5-28.5T480-680q17 0 28.5 11.5T520-640v144Z")
val IN = icon("M240-200q-17 0-28.5-11.5T200-240v-320q0-17 11.5-28.5T240-600q17 0 28.5 11.5T280-560v224l436-436q11-11 28-11t28 11q11 11 11 28t-11 28L336-280h224q17 0 28.5 11.5T600-240q0 17-11.5 28.5T560-200H240Z")
val OUT = icon("M680-624 244-188q-11 11-28 11t-28-11q-11-11-11-28t11-28l436-436H400q-17 0-28.5-11.5T360-720q0-17 11.5-28.5T400-760h320q17 0 28.5 11.5T760-720v320q0 17-11.5 28.5T720-360q-17 0-28.5-11.5T680-400v-224Z")

private val SWAP = icon("M320-440v-287L217-624l-57-56 200-200 200 200-57 56-103-103v287h-80ZM600-80 400-280l57-56 103 103v-287h80v287l103-103 57 56L600-80Z")

private fun dateText(at: Long): String = SimpleDateFormat("d MMM yyyy, HH:mm", Locale.ITALY).format(at)

private fun seconds(ms: Long) = "%.1f".format(Locale.ITALY, ms / 1000.0)

/** "delle 14:32" se è di oggi, altrimenti "del 20/12 alle 14:32": un saldo vecchio non deve sembrare di oggi. */
private fun whenText(at: Long): String {
    val day = SimpleDateFormat("dd/MM", Locale.ITALY)
    val time = SimpleDateFormat("HH:mm", Locale.ITALY).format(at)
    return if (day.format(at) == day.format(now())) "delle $time" else "del ${day.format(at)} alle $time"
}

// ---------- pezzi comuni ----------

/** Lavora solo con l'app in primo piano; al ritorno riparte. */
@Composable
private fun WhileVisible(key: Any?, state: Lifecycle.State = Lifecycle.State.STARTED, block: suspend () -> Unit) {
    val owner = LocalLifecycleOwner.current
    LaunchedEffect(key) { owner.repeatOnLifecycle(state) { block() } }
}

@Composable
private fun Page(title: String, content: @Composable ColumnScope.() -> Unit) =
    Column(Modifier.fillMaxSize().safeDrawingPadding().padding(24.dp, 8.dp, 24.dp, 16.dp), Arrangement.spacedBy(16.dp)) {
        Box(Modifier.height(56.dp), Alignment.CenterStart) { Text(title, style = MaterialTheme.typography.headlineSmall) }
        content()
    }

/** Il pulsante in fondo: uno per schermata, a tutta larghezza. */
@Composable
private fun MainButton(label: String, enabled: Boolean = true, busy: Boolean = false, tonal: Boolean = false, onClick: () -> Unit) {
    val modifier = Modifier.fillMaxWidth().height(60.dp)
    val content: @Composable () -> Unit = {
        if (busy) CircularProgressIndicator(Modifier.size(24.dp), strokeWidth = 3.dp) else Text(label, fontSize = 18.sp)
    }
    if (tonal) FilledTonalButton(onClick, modifier, enabled && !busy) { content() }
    else Button(onClick, modifier, enabled && !busy) { content() }
}

@Composable
private fun Muted(text: String, modifier: Modifier = Modifier) =
    Text(text, modifier, MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)

@Composable
private fun Problem(text: String) {
    if (text.isNotEmpty()) Text(text, color = MaterialTheme.colorScheme.error)
}

@Composable
private fun Sats(sat: Long) {
    Text(
        sat.grouped(), style = MaterialTheme.typography.displayLarge, fontWeight = FontWeight.SemiBold,
        maxLines = 1, autoSize = TextAutoSize.StepBased(28.sp, 57.sp),
    )
    Muted("sat")
}

/** Prende la tastiera appena [on] diventa vero. */
@Composable
private fun autoFocus(on: Boolean): FocusRequester {
    val focus = remember { FocusRequester() }
    LaunchedEffect(on) { if (on) focus.requestFocus() }
    return focus
}

/**
 * Campo importo: si scrive in sat o in euro e un tocco cambia unità, come il saldo nella Home. Sotto c'è lo stesso importo
 * nell'altra unità. Il carattere si stringe, nessuna cifra viene tagliata. [below]: a chi va, per cosa.
 */
@Composable
private fun ColumnScope.AmountField(amount: Amount, price: Double?, active: Boolean, onChange: (Amount) -> Unit, below: @Composable ColumnScope.() -> Unit = {}) =
    BoxWithConstraints(Modifier.weight(1f).fillMaxWidth(), Alignment.Center) {
        val tight = maxHeight < 112.dp // schermo piccolo con la tastiera aperta
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()), horizontalAlignment = Alignment.CenterHorizontally) {
            // Un layout solo per i due casi: passando dall'uno all'altro il campo non deve perdere la tastiera.
            Layout({ AmountParts(amount, price, active, tight, onChange) }) { (number, chip), limits ->
                val b = chip.measure(limits.copy(minWidth = 0, minHeight = 0))
                val gap = (if (tight) 12.dp else 4.dp).roundToPx()
                val a = number.measure(limits.copy(maxWidth = if (tight) maxOf(limits.maxWidth - b.width - gap, 0) else limits.maxWidth, minWidth = 0, minHeight = 0))
                val tall = if (tight) maxOf(a.height, b.height) else a.height + gap + b.height
                layout(limits.maxWidth, tall) {
                    if (tight) { a.place(0, (tall - a.height) / 2); b.place(limits.maxWidth - b.width, (tall - b.height) / 2) }
                    else { a.place((limits.maxWidth - a.width) / 2, 0); b.place((limits.maxWidth - b.width) / 2, a.height + gap) }
                }
            }
            below()
        }
    }

@Composable
private fun AmountParts(amount: Amount, price: Double?, active: Boolean, tight: Boolean, onChange: (Amount) -> Unit) {
    val focus = autoFocus(active)
    val keyboard = LocalSoftwareKeyboardController.current
    val haptics = LocalHapticFeedback.current
    val colors = MaterialTheme.colorScheme
    val hint = if (amount.euro) "Scrivi in sat" else "Scrivi in euro"
    fun flip() {
        focus.requestFocus()
        keyboard?.show()
        if (price != null) haptics.performHapticFeedback(HapticFeedbackType.SegmentTick)
        onChange(amount.flip(price))
    }
    val turn = remember(amount.euro) { Animatable(0f) } // a ogni cambio la cifra nuova sale al suo posto
    LaunchedEffect(turn) { turn.animateTo(1f, bounce(.001f)) }
    val shown = amount.shown
    val style = MaterialTheme.typography.displayLarge.copy(
        color = colors.onSurface, textAlign = TextAlign.Center, fontWeight = FontWeight.SemiBold,
        fontSize = when { tight -> if (shown.length > 6) 22.sp else 36.sp; shown.length > 9 -> 44.sp; else -> 57.sp },
        lineHeight = TextUnit.Unspecified,
    )
    Box(Modifier.graphicsLayer {
        translationY = (1 - turn.value) * 18.dp.toPx() * if (amount.euro) 1 else -1
        scaleX = .9f + .1f * turn.value
        scaleY = scaleX
        alpha = turn.value.coerceIn(0f, 1f)
    }) {
        BasicTextField(
            TextFieldValue(shown, TextRange(shown.length)),
            { onChange(amount.type(it.text, price)) },
            Modifier.fillMaxWidth().focusRequester(focus),
            textStyle = style,
            singleLine = true,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
            cursorBrush = SolidColor(colors.primary),
            decorationBox = { field ->
                Box(contentAlignment = Alignment.Center) {
                    if (shown.isEmpty()) Text("0", style = style, color = colors.outline)
                    field()
                }
            },
        )
        Box(Modifier.matchParentSize().clickable(null, null, onClickLabel = hint) { flip() })
    }
    Row(
        Modifier.clip(CircleShape).background(colors.surfaceContainerHighest).clickable(price != null, hint) { flip() }
            .animateContentSize(bounce(IntSize.VisibilityThreshold)).padding(16.dp, 8.dp),
        Arrangement.spacedBy(8.dp), Alignment.CenterVertically,
    ) {
        Text(if (amount.euro) "€" else "sat", fontWeight = FontWeight.SemiBold)
        if (price != null) {
            Icon(SWAP, null, Modifier.size(18.dp), colors.primary)
            Text(amount.other(price), color = colors.onSurfaceVariant, maxLines = 1)
        }
    }
}

/** Un codice da incollare, inquadrare o scrivere: serve per collegarsi e per pagare. [active]: apre subito la tastiera. */
@Composable
private fun ColumnScope.CodeInput(
    hint: String, action: String, error: String, busy: Boolean, start: String = "", intro: String = "", active: Boolean = false,
    onScan: () -> Unit, onSubmit: (code: String, pasted: Boolean) -> Unit,
) {
    val context = LocalContext.current
    val clipboard = context.getSystemService(ClipboardManager::class.java)
    val hasCamera = remember { context.packageManager.hasSystemFeature(PackageManager.FEATURE_CAMERA) }
    var text by rememberSaveable(start) { mutableStateOf(start) }
    var empty by remember { mutableStateOf(false) }
    fun submit(code: String, pasted: Boolean = false) {
        if (busy) return
        text = code.trim()
        empty = text.isEmpty()
        if (!empty) onSubmit(text, pasted)
    }
    val roomy = intro.isEmpty() // nella bolla il campo riempie lo spazio che c'è; con la spiegazione sopra invece si scorre, il pulsante resta intero
    Column(if (roomy) Modifier.weight(1f) else Modifier.weight(1f).verticalScroll(rememberScrollState()), Arrangement.spacedBy(16.dp)) {
        if (!roomy) Text(intro, color = MaterialTheme.colorScheme.onSurfaceVariant)
        TextField(
            text, { if (!busy) text = it }, (if (roomy) Modifier.weight(1f) else Modifier.height(120.dp)).fillMaxWidth().focusRequester(autoFocus(active)),
            placeholder = { Text(hint) },
            shape = MaterialTheme.shapes.large,
            colors = TextFieldDefaults.colors(focusedIndicatorColor = Color.Transparent, unfocusedIndicatorColor = Color.Transparent),
            keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, keyboardType = KeyboardType.Email, imeAction = ImeAction.Go),
            keyboardActions = KeyboardActions(onGo = { submit(text) }),
        )
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            SideButton(PASTE, "Incolla", !busy) { submit(clipboard.primaryClip?.getItemAt(0)?.text?.toString().orEmpty(), pasted = true) }
            if (hasCamera) SideButton(SCAN, "Inquadra", !busy, onScan)
        }
    }
    Problem(if (empty) "Negli appunti non c’è niente da incollare." else error)
    MainButton(action, text.isNotBlank(), busy) { submit(text) }
}

/** La fotocamera al posto del campo, finché non legge un QR o non si rinuncia. */
@Composable
private fun ColumnScope.ScanInput(onCancel: () -> Unit, onScan: (String) -> Unit) {
    BackHandler(onBack = onCancel)
    Scanner(Modifier.weight(1f).fillMaxWidth(), onScan)
    MainButton("Annulla", tonal = true, onClick = onCancel)
}

@Composable
private fun RowScope.SideButton(icon: ImageVector, label: String, enabled: Boolean, onClick: () -> Unit) {
    FilledTonalButton(onClick, Modifier.weight(1f).height(56.dp), enabled) {
        Icon(icon, null, Modifier.size(22.dp))
        Spacer(Modifier.width(8.dp))
        Text(label, fontSize = 16.sp)
    }
}

/** Com'è finita: una frase, l'importo se c'è, un solo pulsante. */
@Composable
private fun ColumnScope.Ending(
    title: String, note: String, action: String, sat: Long? = null, good: Boolean = false, busy: Boolean = false, onAction: () -> Unit,
) {
    val haptics = LocalHapticFeedback.current
    LaunchedEffect(title) { haptics.performHapticFeedback(if (good) HapticFeedbackType.Confirm else HapticFeedbackType.Reject) }
    Column(Modifier.weight(1f).fillMaxWidth(), Arrangement.Center, Alignment.CenterHorizontally) {
        if (good) {
            val pop = remember { Animatable(.2f) }
            LaunchedEffect(Unit) { pop.animateTo(1f, spring(.45f, 300f)) }
            Icon(CHECK, null, Modifier.size(72.dp).graphicsLayer { scaleX = pop.value; scaleY = pop.value }, MaterialTheme.colorScheme.tertiary)
        }
        Text(title, style = MaterialTheme.typography.headlineSmall, textAlign = TextAlign.Center)
        Spacer(Modifier.height(12.dp))
        if (sat != null) Sats(sat)
        Spacer(Modifier.height(8.dp))
        Muted(note)
    }
    MainButton(action, busy = busy, onClick = onAction)
}

// ---------- schermate ----------

@Composable
fun App(vm: Lampo, ask: (title: String, onYes: () -> Unit) -> Unit) = MaterialTheme(COLORS) {
    val memory = rememberSaveableStateHolder() // quello che si stava scrivendo resta anche dopo il blocco
    Surface(Modifier.fillMaxSize()) {
        when {
            !vm.ready -> Unit
            !vm.paired -> Pair(vm, ask)
            else -> {
                WhileVisible(Unit) { vm.keepFresh() }
                if (vm.locked) Lock { ask("Sblocca Lampo") { vm.locked = false } } else memory.SaveableStateProvider("app") {
                    LaunchedEffect(vm.inbox) {
                        vm.inbox?.let { vm.inbox = null; vm.openSend(); vm.read(it) }
                    }
                    val scope = rememberCoroutineScope()
                    val open = remember { Elastic(scope, if (vm.screen == Screen.HOME) 0f else 1f, .0005f) } // 0 la pillola, 1 il pannello
                    // La Home arretra appena mentre la bolla viene avanti.
                    Box(Modifier.graphicsLayer { scaleX = 1 - .05f * open.value.coerceIn(0f, 1f); scaleY = scaleX }) { Home(vm, ask) }
                    Bubble(vm, open)
                }
            }
        }
    }
}

@Composable
private fun Lock(unlock: () -> Unit) {
    WhileVisible(Unit, Lifecycle.State.RESUMED) { unlock() }
    Column(Modifier.fillMaxSize().safeDrawingPadding().padding(24.dp, 16.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Spacer(Modifier.weight(1f))
        Image(painterResource(R.mipmap.ic_launcher_foreground), null, Modifier.size(200.dp))
        Text("Lampo", style = MaterialTheme.typography.displaySmall, fontWeight = FontWeight.Bold)
        Spacer(Modifier.weight(1f))
        MainButton("Sblocca", tonal = true, onClick = unlock)
    }
}

/** NWC a sinistra, LNC a destra: un tocco e si passa all'altro. Per entrare dove si può spendere serve sempre lo sblocco. */
@Composable
private fun ProfileSwitch(vm: Lampo, enabled: Boolean, ask: (String, () -> Unit) -> Unit) {
    val context = LocalContext.current
    val next = vm.profile.other
    val slide = animateDpAsState(if (vm.profile == Profile.NWC) 0.dp else 44.dp, tween(160))
    Surface(
        {
            when {
                vm.send is Send.Paying -> Toast.makeText(context, "Pagamento in corso: potrai cambiare appena si conosce l’esito.", Toast.LENGTH_LONG).show()
                vm.isPaired(next) -> ask("Passa a ${next.name}") { vm.use(next); vm.locked = false }
                else -> vm.use(next)
            }
        },
        Modifier.semantics { contentDescription = "In uso ${vm.profile.name}, tocca per passare a ${next.name}" },
        enabled, CircleShape, MaterialTheme.colorScheme.surfaceContainerHigh,
    ) {
        Box(Modifier.padding(4.dp)) {
            Box(Modifier.offset { IntOffset(slide.value.roundToPx(), 0) }.size(44.dp, 32.dp).background(MaterialTheme.colorScheme.secondaryContainer, CircleShape))
            Row {
                Profile.entries.forEach {
                    val color = if (it == vm.profile) MaterialTheme.colorScheme.onSecondaryContainer else MaterialTheme.colorScheme.onSurfaceVariant
                    Box(Modifier.size(44.dp, 32.dp), Alignment.Center) { Icon(if (it == Profile.NWC) BOLT else NODE, null, Modifier.size(20.dp), color) }
                }
            }
        }
    }
}

/** La riga in alto: il selettore è sempre al centro, nello stesso punto anche quando c'è ancora da collegarsi. */
@Composable
private fun TopBar(vm: Lampo, ask: (String, () -> Unit) -> Unit, enabled: Boolean = true, start: @Composable () -> Unit = {}, end: @Composable () -> Unit = {}) {
    Row(Modifier.fillMaxWidth().height(48.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.weight(1f)) { start() }
        ProfileSwitch(vm, enabled, ask)
        Box(Modifier.weight(1f), Alignment.CenterEnd) { end() }
    }
}

@Composable
private fun Pair(vm: Lampo, ask: (String, () -> Unit) -> Unit) = Column(Modifier.fillMaxSize().safeDrawingPadding()) {
    var busy by remember { mutableStateOf(false) }
    Box(Modifier.padding(16.dp, 8.dp, 16.dp, 0.dp)) { TopBar(vm, ask, !busy) }
    key(vm.profile) { PairPage(vm, busy) { busy = it } }
}

@Composable
private fun PairPage(vm: Lampo, busy: Boolean, setBusy: (Boolean) -> Unit) = Page(if (vm.profile == Profile.NWC) "Collega NWC" else "Collega il tuo nodo") {
    val scope = rememberCoroutineScope()
    val clipboard = LocalContext.current.getSystemService(ClipboardManager::class.java)
    var error by rememberSaveable { mutableStateOf("") }
    var scanning by rememberSaveable { mutableStateOf(false) }
    var scanned by rememberSaveable { mutableStateOf("") }
    val nwc = vm.profile == Profile.NWC
    fun submit(code: String, pasted: Boolean) {
        if (!busy) scope.launch {
            setBusy(true)
            error = ""
            try {
                vm.pair(code)
                vm.inbox = null
                if (pasted) clipboard.clearPrimaryClip() // autorizza a spendere: non deve restare negli appunti
            } catch (e: AppError) {
                error = e.message!!
            }
            setBusy(false)
        }
    }
    if (scanning) ScanInput({ scanning = false }) { scanning = false; scanned = it; submit(it, false) } else CodeInput(
        if (nwc) "nostr+walletconnect://…" else "Dieci parole separate da spazi", "Collega", error, busy, vm.inbox ?: scanned,
        if (nwc) "Nel tuo servizio Nostr Wallet Connect (per esempio Alby Hub) crea un collegamento per Lampo, poi incolla il codice o inquadra il QR."
        else "In Lightning Terminal crea una sessione Lightning Node Connect, poi incolla la frase di abbinamento o inquadra il QR.",
        onScan = { scanning = true }, onSubmit = ::submit,
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun Home(vm: Lampo, ask: (String, () -> Unit) -> Unit) {
    val scope = rememberCoroutineScope()
    var pulling by remember { mutableStateOf(false) }
    var showLink by rememberSaveable { mutableStateOf(false) }
    // La tastiera non la tocca: si apre solo sopra i pannelli. In fondo c'è il posto della pillola.
    PullToRefreshBox(pulling, {
        scope.launch {
            pulling = true
            vm.refresh().join()
            delay(300) // la rotellina si vede anche quando la risposta è immediata
            pulling = false
        }
    }, Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.systemBars.union(WindowInsets.displayCutout)).padding(bottom = 88.dp)) {
        LazyColumn(Modifier.fillMaxSize()) {
            item {
                Column(Modifier.fillParentMaxSize().padding(16.dp, 8.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                    TopBar(vm, ask, true, { Status(vm.net) { showLink = vm.send !is Send.Paying } }) {
                        IconButton(vm::openHistory) { Icon(CLOCK, "Pagamenti") }
                    }
                    Spacer(Modifier.weight(1f))
                    Balance(vm)
                    Spacer(Modifier.weight(1f))
                }
            }
        }
    }
    if (showLink) AlertDialog(
        onDismissRequest = { showLink = false },
        title = { Text("Scollegare ${vm.profile.name}?") },
        text = {
            Text(
                if (vm.profile == Profile.NWC) "Per ricollegarti servirà un codice nuovo. Quello attuale resta valido finché non lo elimini anche nel tuo servizio NWC."
                else "Per ricollegarti dovrai creare una nuova sessione in Lightning Terminal.",
            )
        },
        dismissButton = { TextButton({ showLink = false }) { Text("Annulla") } },
        confirmButton = { TextButton({ showLink = false; vm.unpair() }) { Text("Scollega", color = MaterialTheme.colorScheme.error) } },
    )
}

@Composable
private fun Status(net: Net, onClick: () -> Unit) {
    val (color, label) = when (net) {
        Net.ONLINE -> MaterialTheme.colorScheme.tertiary to "Collegato"
        Net.CONNECTING -> MaterialTheme.colorScheme.primary to "Collego…"
        Net.OFFLINE -> MaterialTheme.colorScheme.error to "Offline"
    }
    AssistChip(onClick, { Text(label, maxLines = 1) }, shape = CircleShape, leadingIcon = { Box(Modifier.size(8.dp).background(color, CircleShape)) })
}

/** Il saldo: un tocco e passa da sat a euro a nascosto. */
@Composable
private fun Balance(vm: Lampo) {
    val sat = vm.sat
    val eur = vm.eur
    val amount = when {
        vm.unit == Show.HIDDEN -> "••••••"
        sat == null || vm.unit == Show.EUR && eur == null -> "—"
        vm.unit == Show.EUR -> euros(sat, eur!!)
        else -> sat.grouped()
    }
    val old = vm.net != Net.ONLINE
    Card(vm::nextUnit, shape = MaterialTheme.shapes.extraLarge, colors = CardDefaults.cardColors(MaterialTheme.colorScheme.surfaceContainerHigh)) {
        Column(Modifier.animateContentSize(bounce(IntSize.VisibilityThreshold)).widthIn(min = 180.dp).padding(28.dp, 20.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            Text(
                amount, maxLines = 1, autoSize = TextAutoSize.StepBased(28.sp, 68.sp), style = MaterialTheme.typography.displayLarge,
                fontWeight = FontWeight.SemiBold, color = if (old) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.onSurface,
            )
            if (vm.unit != Show.HIDDEN) Muted(if (vm.unit == Show.EUR) "€" else "sat")
        }
    }
    // Spazio fisso: la nota compare senza spostare il saldo.
    Muted(if (old && sat != null && vm.unit != Show.HIDDEN) "Saldo ${whenText(vm.satAt)}" else "", Modifier.height(40.dp).padding(top = 12.dp))
}

@Composable
private fun Toggle(label: String, note: String, on: Boolean, onChange: (Boolean) -> Unit) {
    Row(Modifier.toggleable(on, role = Role.Switch, onValueChange = onChange), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(label)
            if (note.isNotEmpty()) Text(note, color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
        }
        Switch(on, null)
    }
}

@Composable
private fun CopyButton(label: String, text: String) {
    val clipboard = LocalContext.current.getSystemService(ClipboardManager::class.java)
    var copied by remember { mutableStateOf(false) }
    MainButton(if (copied) "Copiato" else label, tonal = true) {
        clipboard.setPrimaryClip(ClipData.newPlainText("", text))
        copied = true
    }
}

// ---------- dentro la bolla ----------

/** Invia e Ricevi sono alti uguali, e ci stanno interi sopra la tastiera. */
private val FORM = 336.dp
private val OUTCOME = 400.dp
private val CAMERA = 480.dp

/** Alto [height], o quanto lascia la tastiera; sotto il minimo (telefono in orizzontale) scorre. */
@Composable
private fun Step(height: Dp, content: @Composable ColumnScope.() -> Unit) = BoxWithConstraints(Modifier.fillMaxWidth().height(height)) {
    Column(
        Modifier.verticalScroll(rememberScrollState()).height(maxOf(maxHeight, 220.dp)).padding(20.dp, 4.dp, 20.dp, 20.dp),
        Arrangement.spacedBy(16.dp), Alignment.CenterHorizontally, content,
    )
}

/** Alto quanto serve; se lo schermo è troppo basso, scorre. */
@Composable
private fun Showcase(content: @Composable ColumnScope.() -> Unit) = Column(
    Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(20.dp, 4.dp, 20.dp, 20.dp), Arrangement.spacedBy(16.dp), Alignment.CenterHorizontally, content,
)

/** Il contenuto della bolla aperta. Il titolo lo disegna la bolla, perché arriva in volo dalla pillola. */
@Composable
fun Panel(vm: Lampo, screen: Screen, close: () -> Unit) = Column {
    var scanning by rememberSaveable { mutableStateOf(false) }
    var scanned by rememberSaveable { mutableStateOf("") }
    val step: Any = when (screen) {
        Screen.SEND -> if (scanning && vm.send is Send.Input) CAMERA else vm.send
        Screen.RECEIVE -> vm.receive
        else -> screen
    }
    Row(Modifier.fillMaxWidth().height(64.dp).padding(top = 8.dp, end = 12.dp), Arrangement.End, Alignment.CenterVertically) {
        Muted(vm.profile.name)
        IconButton(close) { Icon(CLOSE, "Chiudi") }
    }
    // Da un passo all'altro la bolla cambia altezza con la stessa molla con cui si apre.
    AnimatedContent(
        step, contentKey = { if (it is Screen) it else it::class }, contentAlignment = Alignment.TopCenter, label = "passo",
        transitionSpec = { fadeIn(tween(220, 70)) togetherWith fadeOut(tween(90)) using SizeTransform { _, _ -> bounce(IntSize.VisibilityThreshold) } },
    ) {
        when (it) {
            is Send -> SendStep(vm, it, scanned, close) { scanning = true }
            is Receive -> ReceiveStep(vm, it, close)
            CAMERA -> Step(CAMERA) { ScanInput({ scanning = false }) { code -> scanning = false; scanned = code; vm.read(code) } }
            Screen.QR -> vm.address?.let { address -> AddressStep(address) }
            Screen.HISTORY -> HistoryStep(vm)
        }
    }
}

@Composable
private fun SendStep(vm: Lampo, step: Send, scanned: String, close: () -> Unit, onScan: () -> Unit) = Step(if (step is Send.Input || step is Send.Amount) FORM else OUTCOME) {
    val active = vm.screen == Screen.SEND
    when (step) {
        is Send.Input -> CodeInput("Fattura Lightning o indirizzo nome@dominio", "Continua", step.error, step.busy, scanned, active = active, onScan = onScan) { code, _ -> vm.read(code) }
        is Send.Amount -> {
            val payee = step.payee
            var amount by rememberSaveable(payee) { mutableStateOf(vm.newAmount()) }
            val fixed = payee.min == payee.max
            var big by rememberSaveable { mutableStateOf(false) }
            val sat = if (fixed) payee.min else amount.sat
            val details: @Composable ColumnScope.() -> Unit = {
                Spacer(Modifier.height(12.dp))
                if (payee.name.isNotEmpty()) Text("a ${payee.name}", textAlign = TextAlign.Center)
                if (payee.memo.isNotEmpty()) Muted(payee.memo)
                if (!fixed && payee.max < Long.MAX_VALUE) Text(
                    "Da ${payee.min.grouped()} a ${payee.max.grouped()} sat",
                    color = if (sat > 0 && sat !in payee.min..payee.max) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            if (fixed) Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()), Arrangement.Center, Alignment.CenterHorizontally) {
                Sats(sat)
                details()
            } else AmountField(amount, vm.eur, active, { amount = it }, details)
            if (vm.profile == Profile.LNC) Toggle("Pagamento grosso", "Cerca strade fino a 5 minuti invece di 1", big) { big = it }
            MainButton("Paga", sat in payee.min..payee.max) { vm.pay(payee, sat, big) }
        }
        is Send.Paying -> Column(Modifier.weight(1f).fillMaxWidth(), Arrangement.Center, Alignment.CenterHorizontally) {
            Sats(step.sat)
            Spacer(Modifier.height(32.dp))
            CircularProgressIndicator()
            Spacer(Modifier.height(16.dp))
            Muted("Pagamento in corso…\nPuoi chiudere questa schermata: prosegue da solo.")
        }
        is Send.Paid -> Ending("Pagato", receipt(step), "Fatto", step.sat, good = true, onAction = close)
        is Send.Failed -> Ending("Non inviato", step.message, "Riprova") { vm.openSend() }
        is Send.Unknown -> Ending(
            "Esito da verificare",
            step.note.ifEmpty { "Non è arrivata la conferma in tempo: il pagamento potrebbe essere riuscito. Non rifarlo finché non conosci l’esito." },
            "Controlla di nuovo", step.sat, busy = step.busy,
        ) { vm.recheck(step) }
    }
}

/** Commissione e tempi: dice se ad andare piano è il collegamento o la rete Lightning. */
private fun receipt(paid: Send.Paid) = listOfNotNull(
    paid.feeSat?.let { "Commissione ${it.grouped()} sat" },
    if (paid.ms > 0) "${seconds(paid.ms)} secondi, di cui ${seconds(paid.ping)} di collegamento" else null,
).joinToString("\n")

@Composable
private fun ReceiveStep(vm: Lampo, step: Receive, close: () -> Unit) = when (step) {
    is Receive.Input -> Step(FORM) {
        var amount by rememberSaveable { mutableStateOf(vm.newAmount()) }
        var memo by rememberSaveable { mutableStateOf("") }
        fun create() { if (amount.sat > 0 && !step.busy) vm.request(amount.sat, memo) }
        AmountField(amount, vm.eur, vm.screen == Screen.RECEIVE, { amount = it })
        Problem(step.error)
        TextField(
            memo, { memo = it.take(120) }, Modifier.fillMaxWidth(), placeholder = { Text("Descrizione (facoltativa)") }, singleLine = true,
            shape = MaterialTheme.shapes.large,
            colors = TextFieldDefaults.colors(focusedIndicatorColor = Color.Transparent, unfocusedIndicatorColor = Color.Transparent),
            keyboardOptions = KeyboardOptions(KeyboardCapitalization.Sentences, imeAction = ImeAction.Go),
            keyboardActions = KeyboardActions(onGo = { create() }),
        )
        MainButton("Crea richiesta", amount.sat > 0, step.busy) { create() }
    }
    is Receive.Waiting -> Showcase {
        WhileVisible(step.invoice) { vm.watch(step.invoice) }
        QrImage(step.invoice.text.uppercase(), Modifier.widthIn(max = 300.dp))
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Text("${step.invoice.sat.grouped()} sat", style = MaterialTheme.typography.headlineSmall)
            Muted("In attesa del pagamento")
        }
        CopyButton("Copia fattura", step.invoice.text)
    }
    is Receive.Paid -> Step(OUTCOME) { Ending("Ricevuti", "", "Fatto", step.sat, good = true, onAction = close) }
    Receive.Expired -> Step(OUTCOME) { Ending("Richiesta scaduta", "Nessuno ha pagato entro un’ora: questo QR non vale più.", "Nuova richiesta") { vm.receive = Receive.Input() } }
}

@Composable
private fun AddressStep(address: String) = Showcase {
    QrImage(remember(address) { addressQr(address) }, Modifier.widthIn(max = 300.dp))
    Text(address, style = MaterialTheme.typography.titleMedium, textAlign = TextAlign.Center)
    CopyButton("Copia indirizzo", address)
}

@Composable
private fun HistoryStep(vm: Lampo) = Column(Modifier.fillMaxSize().padding(horizontal = 20.dp)) {
    var blocked by remember { mutableStateOf(false) }
    val ask = rememberLauncherForActivityResult(RequestPermission()) { granted ->
        blocked = !granted
        vm.switchAlerts(granted)
    }
    fun toggle(on: Boolean) = if (on && Build.VERSION.SDK_INT >= 33) ask.launch(POST_NOTIFICATIONS) else vm.switchAlerts(on)
    if (vm.profile == Profile.NWC) Toggle("Avvisami quando ricevo", "", vm.alerts, ::toggle)
    if (blocked) Problem("Android blocca le notifiche di Lampo: consentile nelle impostazioni del telefono.")
    LazyColumn(Modifier.weight(1f)) {
        items(vm.history) { tx ->
            Row(Modifier.animateItem().padding(vertical = 14.dp), Arrangement.spacedBy(16.dp), Alignment.CenterVertically) {
                val color = if (tx.incoming) MaterialTheme.colorScheme.tertiary else MaterialTheme.colorScheme.onSurface
                Icon(if (tx.incoming) IN else OUT, if (tx.incoming) "Ricevuto" else "Inviato", Modifier.size(22.dp), color)
                Column(Modifier.weight(1f)) {
                    Text(tx.memo.ifBlank { if (tx.incoming) "Ricevuto" else "Inviato" }, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(dateText(tx.at), color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
                }
                Text(if (vm.unit == Show.HIDDEN) "••••" else (if (tx.incoming) "+" else "−") + tx.sat.grouped(), color = color, fontWeight = FontWeight.SemiBold)
            }
        }
        item {
            // In fondo alla lista: finché ce n'è si legge il pezzo dopo.
            if (!vm.historyEnd) Box(Modifier.fillMaxWidth().padding(24.dp), Alignment.Center) {
                LaunchedEffect(vm.history.size) { vm.moreHistory() }
                CircularProgressIndicator()
            } else if (vm.historyError.isNotEmpty()) Problem(vm.historyError)
            else if (vm.history.isEmpty()) Muted("Ancora nessun pagamento", Modifier.fillMaxWidth().padding(24.dp))
        }
    }
}

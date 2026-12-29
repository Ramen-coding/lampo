package io.github.ramencoding.lampo

import android.content.Context
import androidx.activity.compose.PredictiveBackHandler
import androidx.compose.animation.core.FiniteAnimationSpec
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.spring
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.imeAnimationSource
import androidx.compose.foundation.layout.imeAnimationTarget
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.geometry.lerp
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Outline
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.Velocity
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.util.lerp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlin.math.abs
import kotlin.math.roundToInt

/** La molla di tutto ciò che si gonfia o si sgonfia. */
fun <T> bounce(precision: T): FiniteAnimationSpec<T> = spring(.82f, 420f, precision)

/** Quanto deve essere veloce il dito, in dp al secondo, perché conti lo slancio e non il punto in cui ci si ferma. */
private const val FLICK = 500

/** Un valore mosso dal dito oppure dalla molla. La molla riparte da dove si è, con la velocità che si ha: si può cambiare idea a metà strada. */
class Elastic(private val scope: CoroutineScope, start: Float, private val precision: Float) {
    var value by mutableFloatStateOf(start)
        private set
    private var speed = 0f
    private var motion: Job? = null

    /** Segue il dito e dice di quanto si è spostato davvero. */
    fun drag(by: Float, limits: ClosedFloatingPointRange<Float> = 0f..1f): Float {
        motion?.cancel()
        speed = 0f
        val old = value
        value = (old + by).coerceIn(limits)
        return value - old
    }

    fun settle(to: Float, push: Float = speed) {
        motion?.cancel()
        speed = push
        motion = scope.launch { animate(value, to, push, bounce(precision)) { at, velocity -> value = at; speed = velocity } }
    }
}

private class Cut(private val shape: RoundRect) : Shape {
    override fun createOutline(size: Size, layoutDirection: LayoutDirection, density: Density) = Outline.Rounded(shape)
}

/** Da 0 a 1 mentre [p] va da [from] a [to]. */
private fun part(p: Float, from: Float, to: Float) = ((p - from) / (to - from)).coerceIn(0f, 1f)

/** La bolla aperta segue il dito verso il basso: lasciandola rientra nella pillola, oppure torna su. [way]: i pixel tra chiusa e aperta. */
private class Pull(private val open: Elastic, private val flick: Float) : NestedScrollConnection {
    var way = { 1f }
    var onClose = {}

    /** C'è un dito sullo schermo. Anche un campo che prende la tastiera scorre da solo per farsi vedere: quello non deve muovere la bolla. */
    var finger = false
    private var held = false

    fun drag(by: Float): Float {
        held = true
        return -open.drag(-by / way()) * way()
    }

    fun release(speed: Float) {
        held = false
        // Un colpo veloce chiude solo se la bolla si è già mossa: tornando in cima alla lista non deve scappare via.
        val up = if (abs(speed) > flick) speed < 0 || open.value > .95f else open.value > .75f
        open.settle(if (up) 1f else 0f, -speed / way())
        if (!up) onClose()
    }

    // Quando il contenuto scorre (i pagamenti), il dito chiude solo dopo essere arrivato in cima.
    override fun onPreScroll(available: Offset, source: NestedScrollSource) = if (finger && open.value < 1 && available.y < 0) Offset(0f, drag(available.y)) else Offset.Zero
    override fun onPostScroll(consumed: Offset, available: Offset, source: NestedScrollSource) =
        if (finger && available.y > 0 && source == NestedScrollSource.UserInput) Offset(0f, drag(available.y)) else Offset.Zero
    override suspend fun onPreFling(available: Velocity) = if (held) available.also { release(it.y) } else Velocity.Zero
}

/**
 * Una bolla sola: a riposo è la pillola in basso, toccandola si gonfia fino al pannello scelto, chiudendola ci rientra.
 * Invia e Ricevi stanno al centro dello spazio sopra la tastiera, il resto parte dal fondo. La pillola sta sempre appoggiata
 * sulla tastiera, così le due cose salgono e scendono insieme. Durante il movimento cambia solo il disegno.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun Bubble(vm: Lampo, open: Elastic) = BoxWithConstraints(Modifier.fillMaxSize()) {
    val colors = MaterialTheme.colorScheme
    val density = LocalDensity.current
    val direction = LocalLayoutDirection.current
    val focus = LocalFocusManager.current
    val haptics = LocalHapticFeedback.current
    val nav = WindowInsets.navigationBars
    val ime = WindowInsets.ime
    val imeFrom = WindowInsets.imeAnimationSource
    val imeTo = WindowInsets.imeAnimationTarget
    val edges = WindowInsets.systemBars.union(WindowInsets.displayCutout)

    val wanted = vm.screen != Screen.HOME
    val last = remember { arrayOf(vm.screen) }
    if (wanted) last[0] = vm.screen
    val shown = last[0] // mentre rientra si vede ancora quello che c'era
    var inside by remember { mutableStateOf(wanted) }
    LaunchedEffect(wanted) {
        if (wanted) inside = true else focus.clearFocus() // via la tastiera
        open.settle(if (wanted) 1f else 0f)
        if (!wanted) {
            snapshotFlow { open.value }.first { it <= 0 }
            inside = false
            vm.closed()
        }
    }

    // ---------- misure ----------
    var tall by remember { mutableFloatStateOf(0f) } // il pannello com'è adesso
    val height = constraints.maxHeight
    // La tastiera dei numeri è più bassa di quella delle lettere: si tiene conto della più alta già vista, così Invia e Ricevi stanno alla stessa altezza.
    val prefs = LocalContext.current.run { remember { getSharedPreferences("aspetto", Context.MODE_PRIVATE) } }
    // Girando il telefono Android dà per un attimo la misura di prima su uno schermo che è già cambiato: conta solo una misura ferma e plausibile.
    var tallest by remember(height) { mutableIntStateOf(prefs.getInt("tasti$height", 0)) }
    LaunchedEffect(height) {
        snapshotFlow { imeTo.getBottom(density) }.collectLatest {
            delay(400)
            if (it > tallest && it < height * 2 / 3) { tallest = it; prefs.edit().putInt("tasti$height", it).apply() }
        }
    }
    fun keyboard(): Int {
        val now = ime.getBottom(density)
        val whole = maxOf(imeFrom.getBottom(density), imeTo.getBottom(density), now)
        return if (now == 0) 0 else now * maxOf(tallest, whole) / whole
    }
    val left = edges.getLeft(density, direction)
    val room = constraints.maxWidth - left - edges.getRight(density, direction)
    val pillWidth = with(density) { minOf(room - 32.dp.roundToPx(), 340.dp.roundToPx()) }
    val panelWidth = with(density) { minOf(room - 24.dp.roundToPx(), 480.dp.roundToPx()) }
    val pillHeight = with(density) { 64.dp.toPx() }
    val top = with(density) { edges.getTop(this) + 8.dp.toPx() }
    fun floor(margin: Float) = height - maxOf(nav.getBottom(density), keyboard()) - margin * density.density
    fun small() = Rect(Offset(left + (room - pillWidth) / 2f, floor(16f) - pillHeight), Size(pillWidth.toFloat(), pillHeight))
    fun big(): Rect {
        val spare = maxOf(floor(12f) - top - tall, 0f)
        val centred = shown == Screen.SEND || shown == Screen.RECEIVE
        return Rect(Offset(left + (room - panelWidth) / 2f, top + if (centred) spare / 2 else spare), Size(panelWidth.toFloat(), tall))
    }
    fun way() = maxOf(small().top - big().top, 1f)
    // Arrivata in fondo la pillola molleggia intera, senza schiacciarsi.
    fun frame(): Rect = open.value.let { p -> if (p < 0) small().translate(0f, -p * way()) else lerp(small(), big(), p) }

    // ---------- gesti ----------
    val close = { vm.screen = Screen.HOME }
    val pull = remember(open, density) { Pull(open, FLICK * density.density) }
    pull.way = ::way
    pull.onClose = close
    PredictiveBackHandler(wanted) { back ->
        try {
            back.collect { open.drag(1 - it.progress * .25f - open.value) }
            close()
        } catch (e: CancellationException) {
            open.settle(1f)
            throw e
        }
    }

    // ---------- disegno ----------
    Box(
        Modifier.fillMaxSize().drawBehind { if (open.value > 0) drawRect(Color.Black, alpha = .72f * minOf(open.value, 1f)) }
            .then(if (wanted) Modifier.clickable(null, null, onClickLabel = "Chiudi", onClick = close) else Modifier),
    )
    Box(
        Modifier.fillMaxSize().graphicsLayer {
            val p = open.value.coerceIn(0f, 1f)
            // A metà strada è più tonda: da pillola a bolla, da bolla a pannello.
            shape = Cut(RoundRect(frame(), CornerRadius(32.dp.toPx() + 96.dp.toPx() * p * (1 - p))))
            clip = true
        }.background(colors.surfaceContainerHigh).nestedScroll(pull)
            .pointerInput(pull) {
                awaitPointerEventScope {
                    while (true) pull.finger = awaitPointerEvent(PointerEventPass.Initial).changes.any { it.pressed }
                }
            }
            .draggable(rememberDraggableState { pull.drag(it) }, Orientation.Vertical, wanted, onDragStopped = { pull.release(it) }),
    ) {
        var pill by remember { mutableStateOf<LayoutCoordinates?>(null) }
        val spots = remember { mutableStateMapOf<Screen, Offset>() } // dove sta ogni scritta nella pillola: da lì vola al suo posto di titolo
        @Composable
        fun RowScope.Door(screen: Screen, modifier: Modifier, onClick: () -> Unit) = Box(
            modifier.fillMaxHeight().padding(6.dp).clip(CircleShape).clickable(!wanted, screen.title, Role.Button) { haptics.performHapticFeedback(HapticFeedbackType.ContextClick); onClick() },
            Alignment.Center,
        ) {
            Title(
                screen, if (screen == Screen.QR) null else ({ 1f }),
                Modifier.onPlaced { at -> pill?.let { spots[screen] = it.localPositionOf(at, Offset(0f, at.size.height / 2f)) } }
                    .graphicsLayer { alpha = if (open.value > 0 && shown == screen) 0f else 1f },
            )
        }
        Row(
            with(density) { Modifier.size(pillWidth.toDp(), pillHeight.toDp()) }.graphicsLayer {
                val at = frame()
                translationX = at.center.x - size.width / 2
                translationY = at.top
                alpha = 1 - part(open.value, 0f, .25f)
            }.onPlaced { pill = it },
        ) {
            Door(Screen.RECEIVE, Modifier.weight(1f), vm::openReceive)
            if (vm.address != null) Door(Screen.QR, Modifier.size(72.dp)) { vm.screen = Screen.QR }
            Door(Screen.SEND, Modifier.weight(1f), vm::openSend)
        }
        if (wanted || inside) {
            Box(
                Modifier.layout { content, _ ->
                    val it = content.measure(Constraints(panelWidth, panelWidth, 0, maxOf((floor(12f) - top).roundToInt(), 0)))
                    tall = it.height.toFloat()
                    layout(it.width, it.height) { it.place(0, 0) }
                }.graphicsLayer {
                    val at = frame()
                    transformOrigin = TransformOrigin(.5f, 0f)
                    scaleX = if (size.height > 0) at.height / size.height else 1f // si gonfia tutto intero
                    scaleY = scaleX
                    translationX = at.center.x - size.width / 2
                    translationY = at.top
                    alpha = part(open.value, .2f, .6f)
                },
            ) { Panel(vm, shown, close) }
            Title(shown, { if (shown in spots && shown != Screen.QR) 1f else part(open.value, .3f, .8f) }, Modifier.graphicsLayer {
                val p = open.value
                val at = frame()
                val home = Offset(24.dp.toPx(), 36.dp.toPx())
                val spot = lerp(spots[shown] ?: home, home, p)
                transformOrigin = TransformOrigin(0f, .5f)
                scaleX = lerp(1f, 1.25f, p)
                scaleY = scaleX
                translationX = at.left + spot.x
                translationY = at.top + spot.y - size.height / 2
                alpha = if (p <= 0) 0f else if (shown in spots) 1f else part(p, .3f, .8f)
            })
        }
    }
}

/** Icona e nome: gli stessi nella pillola e in cima al pannello. [text]: quanto si vede il nome; null per avere solo l'icona. */
@Composable
private fun Title(screen: Screen, text: (() -> Float)?, modifier: Modifier) = Row(modifier, verticalAlignment = Alignment.CenterVertically) {
    screen.icon?.let { Icon(it, if (text == null) screen.title else null, Modifier.size(24.dp), MaterialTheme.colorScheme.primary) }
    if (text != null) Text(screen.title, Modifier.padding(start = 8.dp).graphicsLayer { alpha = text() }, fontSize = 18.sp, maxLines = 1)
}

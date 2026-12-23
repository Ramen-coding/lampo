import React, {useEffect, useRef} from 'react';
import {
  ActivityIndicator,
  Animated,
  Image,
  Pressable,
  PressableProps,
  StyleProp,
  StyleSheet,
  Text,
  TextInput,
  View,
  ViewStyle,
  useWindowDimensions,
} from 'react-native';
import {formatSat} from '../cache';
import type {Profile} from '../lnc/node';
import {PROFILE_NAME, otherProfile} from '../profile';
import Svg, {Circle, Path, Rect} from 'react-native-svg';
import {Glass} from './glass';
import {colors, isAndroid} from './theme';

/** Nome mostrato nell'app (unico punto da cambiare quando scegliamo il nome). */
export const APP_NAME = 'Lampo';

/**
 * Logo e nome al centro, identici alla schermata d'avvio di iOS (LaunchScreen.storyboard):
 * immagine 200×200 centrata sullo schermo intero, nome 8 punti sotto.
 * Se cambi qui, cambia anche lo storyboard, altrimenti all'apertura il logo "salta".
 */
export function BrandMark() {
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      <View style={brand.center}>
        {/* Stessa immagine dello storyboard, dal catalogo dell'app: pronta subito, niente attesa del caricamento. */}
        <Image source={{uri: 'BrandLogo'}} style={brand.logo} fadeDuration={0} />
      </View>
      <Text style={brand.name}>{APP_NAME}</Text>
    </View>
  );
}

const brand = StyleSheet.create({
  center: {...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center'},
  logo: {width: 200, height: 200},
  // metà schermo + metà logo + 8 punti di distacco
  name: {position: 'absolute', top: '50%', marginTop: 108, alignSelf: 'center', fontSize: 34, fontWeight: '700', color: '#FFFFFF'},
});

// Colori per piattaforma: vetro AMOLED su iOS, Material 3 su Android (vedi theme.ts).
export {colors, isAndroid};

export const type = {
  balance: {
    fontSize: 56,
    fontWeight: '600' as const,
    letterSpacing: -1.5,
    fontVariant: ['tabular-nums' as const],
    // Android: niente spazio extra sopra e sotto le cifre (taglierebbe i numeri grandi).
    ...(isAndroid ? {includeFontPadding: false} : null),
  },
  title: {fontSize: 22, fontWeight: '600' as const},
  body: {fontSize: 17},
  small: {fontSize: 14},
};

/**
 * Pressable con il feedback giusto per piattaforma: su iOS si rimpicciolisce appena,
 * su Android aggiunge l'onda Material (ripple) ritagliata sulla forma del pulsante.
 * `radius` è il raggio della forma, serve ad Android per ritagliare l'onda.
 */
export function Tap({
  radius,
  rippleColor = colors.ripple,
  style,
  ...rest
}: PressableProps & {radius: number; rippleColor?: string; style?: PressableProps['style']}) {
  if (!isAndroid) return <Pressable style={style} {...rest} />;
  return (
    <Pressable
      android_ripple={{color: rippleColor, foreground: true}}
      style={state => [
        {borderRadius: radius, overflow: 'hidden'} as StyleProp<ViewStyle>,
        typeof style === 'function' ? style(state) : style,
      ]}
      {...rest}
    />
  );
}

type ButtonProps = {
  label: string;
  onPress: () => void;
  variant?: 'primary' | 'secondary';
  disabled?: boolean;
  loading?: boolean;
};

export function Button({label, onPress, variant = 'primary', disabled, loading}: ButtonProps) {
  const primary = variant === 'primary';
  const content = loading ? (
    <ActivityIndicator color={primary ? colors.onAmber : colors.onFill} />
  ) : (
    <Text style={[s.buttonText, {color: primary ? colors.onAmber : colors.onFill}]}>{label}</Text>
  );
  return (
    <Tap
      radius={29}
      rippleColor={primary ? 'rgba(46,21,0,0.18)' : colors.ripple}
      accessibilityRole="button"
      onPress={onPress}
      disabled={disabled || loading}
      style={({pressed}) => [s.buttonWrap, (disabled || loading) && s.dimmed, pressed && s.pressed]}>
      {primary ? (
        <View style={[s.button, s.primary]}>{content}</View>
      ) : isAndroid ? (
        // Android: pulsante tonale Material (secondary container).
        <View style={[s.button, s.tonal]}>{content}</View>
      ) : (
        // iOS: il pulsante secondario è una capsula di vetro.
        <Glass interactive style={s.button}>
          {content}
        </Glass>
      )}
    </Tap>
  );
}

export function TextLink({label, onPress}: {label: string; onPress: () => void}) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress} hitSlop={12}>
      <Text style={[type.small, s.link]}>{label}</Text>
    </Pressable>
  );
}

/** Pillola di vetro con una parola: i comandi in alto ("Chiudi"). */
export function PillButton({label, onPress}: {label: string; onPress: () => void}) {
  return (
    <Tap radius={18} accessibilityRole="button" onPress={onPress} hitSlop={10} style={({pressed}) => pressed && s.pressed}>
      <Glass interactive style={[s.pill, isAndroid && s.tonal]}>
        <Text style={[s.pillText, {color: colors.onFill}]}>{label}</Text>
      </Glass>
    </Tap>
  );
}

/**
 * Interruttore tra i due profili, in alto nella Home: fulmine = NWC (tutti i giorni),
 * nodo = LNC (pagamenti più grossi). Tenendolo premuto si scollega il profilo attivo.
 */
export function ProfileSwitch({
  profile,
  onPress,
  onLongPress,
  disabled,
}: {
  profile: Profile;
  onPress: () => void;
  onLongPress?: () => void;
  disabled?: boolean;
}) {
  const at = profile === 'nwc' ? 0 : 1;
  const slide = useRef(new Animated.Value(at)).current;
  useEffect(() => {
    Animated.timing(slide, {toValue: at, duration: 160, useNativeDriver: true}).start();
  }, [at, slide]);
  const translateX = slide.interpolate({inputRange: [0, 1], outputRange: [0, SEGMENT]});
  const tint = (p: Profile) => (p === profile ? colors.onFill : colors.muted);
  return (
    <Tap
      radius={18}
      accessibilityRole="button"
      accessibilityLabel={`Profilo ${PROFILE_NAME[profile]}`}
      accessibilityHint={
        `Passa a ${PROFILE_NAME[otherProfile(profile)]}.` + (onLongPress ? ' Tieni premuto per scollegare.' : '')
      }
      onPress={onPress}
      onLongPress={onLongPress}
      disabled={disabled}
      hitSlop={10}
      style={({pressed}) => [pressed && s.pressed, disabled && s.dimmed]}>
      <Glass interactive style={s.switch}>
        <Animated.View style={[s.thumb, {transform: [{translateX}]}]} />
        <View style={s.segment}>
          <BoltIcon color={tint('nwc')} />
        </View>
        <View style={s.segment}>
          <NodeIcon color={tint('lnc')} />
        </View>
      </Glass>
    </Tap>
  );
}

/** Titolo della schermata, profilo in uso e pillola "Chiudi": uguale in Invia e Ricevi. */
export function ScreenHeader({title, profile, onClose}: {title: string; profile: Profile; onClose: () => void}) {
  return (
    <View style={s.header}>
      <Text style={[type.title, {color: colors.text}]}>
        {title}
        <Text style={{color: colors.muted}}> · {PROFILE_NAME[profile]}</Text>
      </Text>
      <PillButton label="Chiudi" onPress={onClose} />
    </View>
  );
}

export type LinkState = 'connecting' | 'online' | 'offline';

const STATUS: Record<LinkState, {color: string; label: (profile: Profile) => string}> = {
  online: {color: colors.green, label: p => `${PROFILE_NAME[p]} collegato`},
  connecting: {color: colors.amber, label: p => `Collegamento ${PROFILE_NAME[p]}…`},
  offline: {color: colors.red, label: p => `${PROFILE_NAME[p]} non raggiungibile`},
};

export function StatusLine({state, profile}: {state: LinkState; profile: Profile}) {
  return (
    <View style={s.status}>
      <StatusDot state={state} />
      <Text style={[type.small, {color: colors.muted}]}>{STATUS[state].label(profile)}</Text>
    </View>
  );
}

/** Profilo in uso e stato del nodo dentro una pillola di vetro (in alto nella Home). */
export function StatusPill({state, profile}: {state: LinkState; profile: Profile}) {
  return (
    <Glass style={[s.pill, s.status, s.shrink]} accessibilityLabel={STATUS[state].label(profile)}>
      <StatusDot state={state} />
      <Text style={[s.pillText, s.shrink]} numberOfLines={1}>
        {STATUS[state].label(profile)}
      </Text>
    </Glass>
  );
}

/** Il pallino di stato: mentre il nodo si collega "respira". */
function StatusDot({state}: {state: LinkState}) {
  const pulse = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    if (state !== 'connecting') {
      pulse.setValue(1);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, {toValue: 0.3, duration: 600, useNativeDriver: true}),
        Animated.timing(pulse, {toValue: 1, duration: 600, useNativeDriver: true}),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [state, pulse]);
  return <Animated.View style={[s.dot, {backgroundColor: STATUS[state].color, opacity: pulse}]} />;
}

/** Larghezza di ognuna delle due metà dell'interruttore dei profili. */
const SEGMENT = 42;

const s = StyleSheet.create({
  buttonWrap: {flex: 1},
  // Capsula: stessa forma degli ovali nella barra della Home.
  button: {
    height: 58,
    borderRadius: 29,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 20,
  },
  primary: {backgroundColor: colors.amber},
  tonal: {backgroundColor: colors.fill},
  buttonText: {fontSize: 18, fontWeight: '600'},
  dimmed: {opacity: 0.4},
  pressed: {transform: [{scale: 0.97}]},
  link: {color: colors.muted, textDecorationLine: 'underline'},
  header: {flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center'},
  pill: {height: 36, borderRadius: 18, paddingHorizontal: 14, alignItems: 'center', justifyContent: 'center'},
  // Alto come le pillole; dentro, un cursore alto 30 con raggio 15: curve concentriche.
  switch: {flexDirection: 'row', height: 36, borderRadius: 18, padding: 3},
  segment: {width: SEGMENT, height: 30, alignItems: 'center', justifyContent: 'center'},
  thumb: {position: 'absolute', left: 3, top: 3, width: SEGMENT, height: 30, borderRadius: 15, backgroundColor: colors.thumb},
  pillText: {fontSize: 15, fontWeight: '500', color: colors.text},
  status: {flexDirection: 'row', alignItems: 'center', gap: 8},
  shrink: {flexShrink: 1}, // schermi stretti: si accorcia il testo, non si esce dal bordo
  dot: {width: 8, height: 8, borderRadius: 4},
  chip: {width: 52, height: 52, borderRadius: 26, alignItems: 'center', justifyContent: 'center'},
  chipSmall: {width: 36, height: 36, borderRadius: 18}, // alto come le pillole
  amountInput: {color: colors.text, textAlign: 'center', alignSelf: 'stretch', padding: 0, textAlignVertical: 'center'},
  stage: {flex: 1, alignSelf: 'stretch'},
  stageTop: {flex: 2, justifyContent: 'flex-end'},
  stageError: {paddingBottom: 10},
  // Se lo spazio non basta (schermo basso, tastiera alta) è il campo a stringersi: mai sovrapposizioni.
  stageMain: {justifyContent: 'center', flexShrink: 1, minHeight: 64},
  stageSecond: {height: 52, marginTop: 16, justifyContent: 'center'},
  stageBottom: {flex: 1},
  error: {color: colors.red, textAlign: 'center'},
  badge: {width: 76, height: 76, borderRadius: 38, alignItems: 'center', justifyContent: 'center', marginBottom: 14},
});

/** Aspetto comune dei campi di testo (fattura, descrizione, frase di abbinamento). */
export const field = {
  borderRadius: 20,
  borderWidth: StyleSheet.hairlineWidth,
  borderColor: colors.hairline,
  backgroundColor: colors.field,
  color: colors.text,
  fontSize: 17,
  paddingHorizontal: 16,
} as const;

/**
 * La parte centrale di Invia e Ricevi: un campo grande e, sotto, una riga da 52 punti
 * (descrizione oppure Incolla e Fotocamera). Le misure sono fisse e uguali nelle due
 * schermate, così il blocco sta alla stessa altezza: a due terzi dello spazio che resta
 * sopra la tastiera, comodo per il pollice e mai coperto dai tasti.
 */
export function Stage({
  main,
  second,
  error,
}: {
  main: React.ReactNode;
  second: React.ReactNode;
  error?: string;
}) {
  // Sugli schermi bassi (iPhone SE) il campo si accorcia per lasciare posto alla tastiera.
  const {height} = useWindowDimensions();
  const mainHeight = height < 700 ? 96 : 120;
  return (
    <View style={s.stage}>
      <View style={s.stageTop}>
        {error ? (
          <Text style={[type.small, s.error, s.stageError]} numberOfLines={3}>
            {error}
          </Text>
        ) : null}
      </View>
      <View style={[s.stageMain, {height: mainHeight}]}>{main}</View>
      <View style={s.stageSecond}>{second}</View>
      <View style={s.stageBottom} />
    </View>
  );
}

/** Spunta verde in una bolla di vetro che "sboccia": pagamento inviato o ricevuto. */
export function SuccessBadge() {
  const pop = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.spring(pop, {toValue: 1, damping: 14, stiffness: 420, mass: 0.6, useNativeDriver: true}).start();
  }, [pop]);
  return (
    <Animated.View style={{transform: [{scale: pop}]}}>
      <Glass style={s.badge}>
        <Svg width={38} height={38} viewBox="0 0 24 24" fill="none">
          <Path d="M5 12.5l4.5 4.5L19 7.5" stroke={colors.green} strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" />
        </Svg>
      </Glass>
    </Animated.View>
  );
}

/** Freccia di Ricevi (verso il basso a sinistra) e di Invia (verso l'alto a destra). */
export function ArrowIcon({direction, size = 18, color = colors.text}: {direction: 'in' | 'out'; size?: number; color?: string}) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d={direction === 'out' ? 'M7 17L17 7M9 7h8v8' : 'M17 7L7 17M7 9v8h8'}
        stroke={color}
        strokeWidth={2.4}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

/** Fulmine: il profilo NWC, quello di tutti i giorni. */
export function BoltIcon({size = 18, color = colors.text}: {size?: number; color?: string}) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path d="M13.5 2.5L5 13.6h6L10.5 21.5 19 10.4h-6z" fill={color} stroke={color} strokeWidth={1.4} strokeLinejoin="round" />
    </Svg>
  );
}

/** Tre punti collegati: il profilo LNC, diretto al nodo. */
export function NodeIcon({size = 18, color = colors.text}: {size?: number; color?: string}) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path d="M12 5.5L5.5 17.5h13z" stroke={color} strokeWidth={1.8} strokeLinejoin="round" fill="none" />
      <Circle cx={12} cy={5.5} r={3.2} fill={color} />
      <Circle cx={5.5} cy={17.5} r={3.2} fill={color} />
      <Circle cx={18.5} cy={17.5} r={3.2} fill={color} />
    </Svg>
  );
}

/** Orologio con la freccia all'indietro: lo storico dei pagamenti. */
export function HistoryIcon({size = 18, color = colors.text}: {size?: number; color?: string}) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M4.5 8.2A8.5 8.5 0 1 1 3.5 12M4 3.8v4.7h4.7M12 7.5V12l3.2 2"
        stroke={color}
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

/** Icona QR (tre mirini + moduli), disegnata in SVG per restare nitida. */
export function QrIcon({size = 26, color = colors.text}: {size?: number; color?: string}) {
  const finder = (x: number, y: number) => (
    <>
      <Rect x={x + 0.75} y={y + 0.75} width={6.5} height={6.5} rx={1.5} stroke={color} strokeWidth={1.5} fill="none" />
      <Rect x={x + 2.75} y={y + 2.75} width={2.5} height={2.5} rx={0.5} fill={color} />
    </>
  );
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      {finder(2, 2)}
      {finder(14, 2)}
      {finder(2, 14)}
      <Path d="M14 14h3v3h-3zM19 14h3v3h-3zM14 19h3v3h-3zM17 17h2v2h-2zM19 19h3v3h-3z" fill={color} />
    </Svg>
  );
}

/** Icona appunti (contorno sottile). */
export function PasteIcon({size = 18, color = colors.text}: {size?: number; color?: string}) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      {/* Il contorno della tavoletta si interrompe dietro la molletta: niente riempimenti, sta bene anche sul vetro. */}
      <Path
        d="M15 4h1.5A2.5 2.5 0 0 1 19 6.5v12a2.5 2.5 0 0 1-2.5 2.5h-9A2.5 2.5 0 0 1 5 18.5v-12A2.5 2.5 0 0 1 7.5 4H9"
        stroke={color}
        strokeWidth={1.6}
        strokeLinecap="round"
      />
      <Rect x={9} y={2.5} width={6} height={3.5} rx={1.2} stroke={color} strokeWidth={1.6} />
      <Path d="M9 11h6M9 15h4" stroke={color} strokeWidth={1.6} strokeLinecap="round" />
    </Svg>
  );
}

/** Icona fotocamera (contorno sottile). */
export function CameraIcon({size = 18, color = colors.text}: {size?: number; color?: string}) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M4 8.5A2.5 2.5 0 0 1 6.5 6h1.8l1.4-2h4.6l1.4 2h1.8A2.5 2.5 0 0 1 20 8.5v9A2.5 2.5 0 0 1 17.5 20h-11A2.5 2.5 0 0 1 4 17.5z"
        stroke={color}
        strokeWidth={1.6}
        strokeLinejoin="round"
      />
      <Circle cx={12} cy={13} r={3.5} stroke={color} strokeWidth={1.6} />
    </Svg>
  );
}

/** Pulsante tondo di vetro: solo icona (l'etichetta resta per VoiceOver). */
export function ChipButton({
  label,
  icon,
  onPress,
  disabled,
  small,
}: {
  label: string;
  icon: React.ReactNode;
  onPress: () => void;
  disabled?: boolean;
  /** Alto quanto le pillole: per la riga in alto nella Home. */
  small?: boolean;
}) {
  return (
    <Tap
      radius={small ? 18 : 26}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      disabled={disabled}
      hitSlop={small ? 10 : 6}
      style={({pressed}) => [pressed && s.pressed, disabled && s.dimmed]}>
      <Glass interactive style={[s.chip, small && s.chipSmall, isAndroid && s.tonal]}>
        {icon}
      </Glass>
    </Tap>
  );
}

/**
 * Campo importo grande. Tiene in stato solo le cifre ("5000") ma mostra
 * il numero con il punto delle migliaia ("5.000"), come nel resto dell'app.
 *
 * Il campo occupa tutta la larghezza (centrato) e il carattere si riduce man mano
 * che le cifre aumentano: nessuna cifra viene mai tagliata, nemmeno su Android,
 * dove un campo che "cresce" col testo viene misurato in ritardo e taglia l'ultima cifra.
 */
export function AmountInput({value, onChange}: {value: string; onChange: (digits: string) => void}) {
  const shown = value ? formatSat(Number(value)) : '';
  const {width} = useWindowDimensions();
  // larghezza utile (margini delle schermate) e larghezza media di una cifra (~0,6 em)
  const room = width - 64;
  const chars = Math.max(shown.length, 4);
  const size = Math.max(28, Math.min(type.balance.fontSize, Math.floor(room / (chars * 0.62))));
  return (
    <TextInput
      style={[
        type.balance,
        s.amountInput,
        {fontSize: size, height: Math.round(size * 1.3), letterSpacing: -size * 0.025},
      ]}
      value={shown}
      onChangeText={t => onChange(t.replace(/\D/g, '').replace(/^0+/, '').slice(0, 10))}
      keyboardType="number-pad"
      placeholder="0"
      placeholderTextColor={colors.muted}
      keyboardAppearance="dark"
      cursorColor={colors.amber}
      selectionColor={isAndroid ? 'rgba(247,147,26,0.35)' : undefined}
      autoFocus
    />
  );
}

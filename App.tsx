import React, {useCallback, useEffect, useRef, useState} from 'react';
import {Alert, AppState, AppStateStatus, StatusBar, StyleSheet, View} from 'react-native';
import {BiometryKind, authenticate, biometryKind} from 'telecomando-biometrics';
import {SafeAreaProvider, SafeAreaView} from 'react-native-safe-area-context';
import {DarkTheme, NavigationContainer} from '@react-navigation/native';
import {createNativeStackNavigator} from '@react-navigation/native-stack';
import {SecureCredentialStore} from './src/lnc/credentialStore';
import {NwcConnection, NwcStore} from './src/lnc/nwcStore';
import * as node from './src/lnc/node';
import type {Profile} from './src/lnc/node';
import {PROFILE_NAME, otherProfile, readProfile, writeProfile} from './src/profile';
import {clearCache, readCachedBalance, writeCachedBalance} from './src/cache';
import {APP_NAME, BrandMark, LinkState, colors} from './src/components/ui';
import {Ambient} from './src/components/Ambient';
import {loadKeyboardSpace} from './src/components/KeyboardFrame';
import {PairScreen} from './src/screens/PairScreen';
import {HomeScreen} from './src/screens/HomeScreen';
import {SendScreen} from './src/screens/SendScreen';
import {ReceiveScreen} from './src/screens/ReceiveScreen';
import {HistoryScreen} from './src/screens/HistoryScreen';
import {LockScreen} from './src/screens/LockScreen';
import {isExpectedExit} from './src/lockGuard';

/** Fase dell'app: decide quale gruppo di schermate esiste. */
type Phase = 'boot' | 'pair' | 'paired';

type Routes = {
  pair: undefined;
  home: undefined;
  send: undefined;
  receive: undefined;
  history: undefined;
};

const Stack = createNativeStackNavigator<Routes>();

/** Quanto si aspetta il saldo prima di considerare caduto il collegamento e rifarlo. */
const ANSWER_TIMEOUT_MS = 6000;
/** Oltre questo tempo senza risposta la Home torna a "Collegamento al nodo…". */
const SLOW_ANSWER_MS = 1500;
/** Con l'app aperta: ogni quanto si controlla che il nodo risponda (e si aggiorna il saldo)… */
const CHECK_ONLINE_MS = 30_000;
/** …e ogni quanto si riprova da soli se non è raggiungibile. */
const RETRY_OFFLINE_MS = 15_000;

const formScreen = {animation: 'fade', animationDuration: 140} as const;

/** Galleria o permesso fotocamera: oltre questo tempo fuori dall'app si richiede comunque lo sblocco. */
const EXPECTED_EXIT_MAX_MS = 60_000;

const navTheme = {
  ...DarkTheme,
  colors: {...DarkTheme.colors, background: colors.bg, card: colors.bg, text: colors.text, border: colors.line},
};

/**
 * Ogni schermata rispetta notch e barra home, su sfondo nero.
 * `ambient` è la luce di fondo della Home: sta dietro, a tutto schermo, anche sotto notch e barra home.
 */
function Safe({children, ambient}: {children: React.ReactNode; ambient?: React.ReactNode}) {
  return (
    <View style={s.root}>
      {ambient}
      <SafeAreaView style={s.safe}>{children}</SafeAreaView>
    </View>
  );
}

export default function App() {
  const stores = useRef<{lnc: SecureCredentialStore; nwc: NwcStore} | null>(null);
  const [phase, setPhase] = useState<Phase>('boot');
  const [profile, setProfile] = useState<Profile>('lnc');
  const profileRef = useRef<Profile>('lnc');
  // Cambia a ogni passaggio di profilo e a ogni abbinamento: le risposte chieste prima non
  // contano più (il saldo di un profilo non deve mai comparire nell'altro).
  const session = useRef(0);
  const [address, setAddress] = useState('');
  const [link, setLink] = useState<LinkState>('connecting');
  const [balance, setBalance] = useState<number | null>(null);
  const [balanceAt, setBalanceAt] = useState<number | null>(null);
  const [cached, setCached] = useState(true);

  // Blocco con Face ID (impronta/volto su Android): richiesto all'apertura e ogni volta che l'app torna dal background.
  const [locked, setLockedState] = useState(true);
  const lockedRef = useRef(true);
  const setLocked = (v: boolean) => {
    lockedRef.current = v;
    setLockedState(v);
  };
  const [prompting, setPromptingState] = useState(false);
  const promptingRef = useRef(false);
  const setPrompting = (v: boolean) => {
    promptingRef.current = v;
    setPromptingState(v);
  };
  const [kind, setKind] = useState<BiometryKind>('faceID');
  // Copertura privacy: nasconde il saldo nell'anteprima del multitasking.
  const [appActive, setAppActive] = useState(AppState.currentState === 'active');
  const connecting = useRef<Promise<void> | null>(null);

  const isPaired = (p: Profile) => (p === 'lnc' && node.hasDemo()) || !!stores.current?.[p].isPaired;

  /** Da qui in poi si riparte da capo: quello che era in corso non tocca più lo schermo. */
  const newSession = () => {
    session.current++;
    connecting.current = null;
  };

  /** Rilegge il saldo dal nodo. false se il nodo non ha risposto (resta visibile quello in cache). */
  const refreshBalance = useCallback(async (): Promise<boolean> => {
    const mine = session.current;
    try {
      const sat = await node.getBalanceSat(ANSWER_TIMEOUT_MS);
      // Nodo scollegato o profilo cambiato mentre rispondeva: quel saldo non va mostrato né salvato.
      if (session.current !== mine) return false;
      setBalance(sat);
      setBalanceAt(Date.now());
      setCached(false);
      if (!node.isDemo()) writeCachedBalance(profileRef.current, sat);
      return true;
    } catch {
      return false;
    }
  }, []);

  /**
   * Porta l'app allo stato vero del nodo. "Collegato" si dice solo dopo una risposta:
   * al ritorno dal background il collegamento sembra attivo anche quando è caduto.
   * Se il nodo non risponde entro pochi secondi si rifà il collegamento da capo.
   */
  const ensureConnected = useCallback((): Promise<void> => {
    // Una sola connessione alla volta: avvio, ritorno in primo piano, tap sul saldo
    // e trascinamento possono chiederla insieme.
    if (connecting.current) return connecting.current;
    const mine = session.current;
    const current = () => session.current === mine;
    const run = (async () => {
      const st = stores.current?.[profileRef.current];
      if (!st || !isPaired(profileRef.current)) return;
      const connected = await node.isConnected();
      if (!current()) return;
      if (connected) {
        const slow = setTimeout(() => current() && setLink('connecting'), SLOW_ANSWER_MS);
        const answered = await refreshBalance();
        clearTimeout(slow);
        if (!current()) return; // scollegato o cambiato profilo nel frattempo
        if (answered) {
          setLink('online');
          return;
        }
      }
      setLink('connecting');
      let online = false;
      try {
        await node.connect(st, true);
        if (!current()) return;
        online = await refreshBalance();
      } catch {
        // resta offline: si riprova da soli tra poco
      }
      if (!current()) return;
      setLink(online ? 'online' : 'offline');
      if (!online) setCached(true); // il saldo mostrato è l'ultimo noto, con la sua ora
    })();
    const shared: Promise<void> = run.finally(() => {
      if (connecting.current === shared) connecting.current = null;
    });
    connecting.current = shared;
    return shared;
  }, [refreshBalance]);

  /** Mette in uso un profilo: il suo saldo salvato subito, poi il collegamento in background. */
  const openProfile = useCallback(
    (p: Profile) => {
      newSession();
      const mine = session.current;
      node.setProfile(p);
      profileRef.current = p;
      setProfile(p);
      setBalance(null);
      setBalanceAt(null);
      setCached(true);
      setLink('connecting');
      setAddress(p === 'nwc' ? stores.current?.nwc.connection?.address ?? '' : '');
      if (!isPaired(p)) {
        setPhase('pair');
        return;
      }
      setPhase('paired');
      if (!node.isDemo()) {
        writeProfile(p); // la prossima volta l'app si riapre qui
        readCachedBalance(p).then(c => {
          if (!c || session.current !== mine) return;
          setBalance(b => b ?? c.sat);
          setBalanceAt(t => t ?? c.at);
        });
      }
      ensureConnected();
    },
    [ensureConnected],
  );

  const unlock = useCallback(async () => {
    if (!lockedRef.current || promptingRef.current) return;
    setPrompting(true);
    const result = await authenticate(`Sblocca ${APP_NAME}`);
    setPrompting(false);
    // "unavailable": il telefono non ha né volto né codice impostati, non c'è niente da chiedere.
    if (result === 'ok' || result === 'unavailable') setLocked(false);
  }, []);

  // Avvio: mostra subito il saldo salvato, poi collega in background.
  useEffect(() => {
    loadKeyboardSpace();
    (async () => {
      const [lnc, nwc, last] = await Promise.all([SecureCredentialStore.load(), NwcStore.load(), readProfile()]);
      stores.current = {lnc, nwc};
      biometryKind().then(setKind);
      // Si riapre sull'ultimo profilo usato; se non è più abbinato, sull'altro.
      const p = !isPaired(last) && isPaired(otherProfile(last)) ? otherProfile(last) : last;
      // Tutto in parallelo, senza attese: Face ID compare subito e intanto
      // il collegamento lavora; il saldo salvato è pronto sotto il blocco.
      openProfile(p);
      if (isPaired(p)) unlock();
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // NWC avvisa da solo quando arriva un pagamento (per esempio sull'indirizzo Lightning).
  useEffect(() => node.onActivity(() => refreshBalance()), [refreshBalance]);

  // L'indirizzo Lightning può essere stato creato o cambiato nel servizio dopo l'abbinamento.
  useEffect(() => {
    if (profile !== 'nwc' || link !== 'online') return;
    const mine = session.current;
    node.readAddress().then(a => {
      if (session.current === mine) setAddress(a);
    });
  }, [profile, link]);

  // Con l'app aperta lo stato resta vero da solo: se il nodo cade ce ne si accorge, se torna
  // ci si ricollega. Durante un pagamento no: interromperebbe lo stream dell'esito.
  useEffect(() => {
    if (phase !== 'paired' || !appActive || link === 'connecting') return;
    const timer = setInterval(
      () => {
        if (!node.isPaying()) ensureConnected();
      },
      link === 'online' ? CHECK_ONLINE_MS : RETRY_OFFLINE_MS,
    );
    return () => clearInterval(timer);
  }, [phase, appActive, link, ensureConnected]);

  // Ritorno in primo piano: ricollega (iOS chiude la connessione in background) e
  // richiede il volto. "inactive" (es. il riquadro di Face ID) non blocca l'app:
  // solo il passaggio in background.
  const lastState = useRef<AppStateStatus>((AppState.currentState ?? 'active') as AppStateStatus);
  const leftAt = useRef(0);
  /** App lasciata mentre era aperto il riquadro di sblocco. */
  const leftWhilePrompting = useRef(false);
  useEffect(() => {
    const resume = () => {
      // NWC: iOS ha chiuso il collegamento in background, riaprirne uno nuovo è immediato.
      // Durante un pagamento no: è lui a seguire l'esito.
      if (!node.isPaying() && node.dropStale()) newSession();
      ensureConnected();
    };
    const sub = AppState.addEventListener('change', state => {
      const prev = lastState.current;
      lastState.current = state;
      setAppActive(state === 'active');
      // Nella schermata di abbinamento non c'è niente da proteggere (e si va avanti e indietro
      // per copiare il codice): per tornare a un profilo già abbinato serve comunque il volto.
      if (!isPaired(profileRef.current)) return;
      // Android: il PIN del telefono si apre in una schermata di sistema separata e l'app
      // risulta "in background". Mentre il riquadro di sblocco è aperto non si riblocca.
      if (promptingRef.current) {
        if (state === 'background') leftWhilePrompting.current = true;
        return;
      }
      // Galleria o permesso fotocamera aperti dall'app: si torna dove si era, senza impronta.
      // Se però si resta fuori più di un minuto (es. si passa ad altro dalla galleria) si blocca.
      if (isExpectedExit()) {
        if (state === 'background') {
          leftAt.current = Date.now();
        } else if (state === 'active') {
          resume();
          // 0 = mai uscita davvero: su iOS il permesso della fotocamera è solo un riquadro sopra l'app.
          const awayMs = leftAt.current ? Date.now() - leftAt.current : 0;
          leftAt.current = 0;
          if (awayMs > EXPECTED_EXIT_MAX_MS) {
            setLocked(true);
            unlock();
          }
        }
        return;
      }
      if (state === 'background') {
        setLocked(true);
      } else if (state === 'active' && prev === 'background') {
        resume();
        unlock();
      }
    });
    return () => sub.remove();
  }, [ensureConnected, unlock]);

  /** Tocco sull'interruttore: per entrare in un profilo già abbinato serve sempre il volto. */
  async function switchProfile() {
    if (promptingRef.current) return;
    if (node.isPaying()) {
      Alert.alert('Pagamento in corso', 'Potrai cambiare profilo appena si conosce l’esito.');
      return;
    }
    const next = otherProfile(profileRef.current);
    if (isPaired(next)) {
      leftWhilePrompting.current = false;
      setPrompting(true);
      const result = await authenticate(`Passa a ${PROFILE_NAME[next]}`);
      setPrompting(false);
      if (result !== 'ok' && result !== 'unavailable') {
        // Non riconosciuto: si resta dove si era. Se però nel frattempo si è usciti
        // dall'app, si blocca come a ogni uscita.
        if (leftWhilePrompting.current && isPaired(profileRef.current)) setLocked(true);
        return;
      }
      setLocked(false);
    }
    openProfile(next);
  }

  function pairLnc(phrase: string, serverHost: string) {
    const st = stores.current!.lnc;
    node.disconnect();
    st.beginPairing(phrase, serverHost);
    return finishPairing(st);
  }

  function pairNwc(connection: NwcConnection) {
    const st = stores.current!.nwc;
    node.disconnect();
    st.beginPairing(connection);
    return finishPairing(st);
  }

  async function finishPairing(st: SecureCredentialStore | NwcStore) {
    newSession();
    try {
      await node.connect(st);
    } catch (e) {
      node.disconnect();
      st.clear();
      throw e;
    }
    await st.commit();
    writeProfile(profileRef.current);
    setAddress(st instanceof NwcStore ? st.connection?.address ?? '' : '');
    setLocked(false); // appena abbinato: l'utente è già davanti all'app
    setLink('online');
    setPhase('paired');
    refreshBalance();
  }

  async function startDemo() {
    node.startDemo();
    setLocked(false);
    openProfile('lnc');
  }

  async function unpair() {
    const p = profileRef.current;
    const wasDemo = node.isDemo();
    newSession();
    node.disconnect();
    if (!wasDemo) {
      stores.current?.[p].clear();
      await clearCache(p);
    }
    openProfile(p); // non più abbinato: mostra la schermata per collegarlo di nuovo
  }

  return (
    <SafeAreaProvider>
      <StatusBar barStyle="light-content" />
      {phase === 'boot' ? (
        <View style={s.root}>
          <BrandMark />
        </View>
      ) : (
        <NavigationContainer theme={navTheme}>
          <Stack.Navigator
            screenOptions={{
              headerShown: false,
              statusBarStyle: 'light', // testo bianco nella barra di stato
              contentStyle: {backgroundColor: colors.bg},
              // Swipe da sinistra verso destra per tornare indietro, da tutto lo schermo.
              gestureEnabled: true,
              fullScreenGestureEnabled: true,
            }}>
            {phase === 'pair' ? (
              <Stack.Screen name="pair">
                {() => (
                  <Safe>
                    <PairScreen
                      key={profile}
                      profile={profile}
                      onPairLnc={pairLnc}
                      onPairNwc={pairNwc}
                      onSwitch={switchProfile}
                      onDemo={startDemo}
                    />
                  </Safe>
                )}
              </Stack.Screen>
            ) : (
              <>
                <Stack.Screen name="home">
                  {({navigation}) => (
                    <Safe ambient={<Ambient state={link} />}>
                      <HomeScreen
                        key={profile}
                        profile={profile}
                        address={address}
                        link={link}
                        balanceSat={balance}
                        balanceIsCached={cached}
                        balanceAt={balanceAt}
                        onRefresh={ensureConnected}
                        onPullRefresh={ensureConnected}
                        onSend={() => navigation.navigate('send')}
                        onReceive={() => navigation.navigate('receive')}
                        onHistory={() => navigation.navigate('history')}
                        onSwitch={switchProfile}
                        onUnpair={unpair}
                      />
                    </Safe>
                  )}
                </Stack.Screen>
                {/* Invia e Ricevi non scorrono: compaiono sul posto con una dissolvenza breve. */}
                <Stack.Screen name="send" options={formScreen}>
                  {({navigation}) => (
                    <Safe>
                      <SendScreen
                        profile={profile}
                        onClose={() => navigation.goBack()}
                        onPaid={refreshBalance}
                      />
                    </Safe>
                  )}
                </Stack.Screen>
                <Stack.Screen name="receive" options={formScreen}>
                  {({navigation}) => (
                    <Safe>
                      <ReceiveScreen
                        profile={profile}
                        onClose={() => navigation.goBack()}
                        onReceived={refreshBalance}
                      />
                    </Safe>
                  )}
                </Stack.Screen>
                <Stack.Screen name="history" options={formScreen}>
                  {({navigation}) => (
                    <Safe>
                      <HistoryScreen profile={profile} link={link} onClose={() => navigation.goBack()} />
                    </Safe>
                  )}
                </Stack.Screen>
              </>
            )}
          </Stack.Navigator>
        </NavigationContainer>
      )}
      {phase === 'paired' && (locked || !appActive) ? (
        <LockScreen prompting={prompting || !appActive} kind={kind} link={link} profile={profile} onUnlock={unlock} />
      ) : null}
    </SafeAreaProvider>
  );
}

const s = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  safe: {flex: 1},
});

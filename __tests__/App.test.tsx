/**
 * L'app intera: avvio, ritorno dal background, riconnessione da sola.
 * @format
 */

import React from 'react';
import {Alert, AppState} from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import App from '../App';
import {HomeScreen} from '../src/screens/HomeScreen';
import {LockScreen} from '../src/screens/LockScreen';
import {PairScreen} from '../src/screens/PairScreen';

const mockSaved: Record<string, string> = {};
jest.mock('react-native-encrypted-storage', () => ({
  getItem: jest.fn(async (k: string) => mockSaved[k] ?? null),
  setItem: jest.fn(async (k: string, v: string) => {
    mockSaved[k] = v;
  }),
  removeItem: jest.fn(async (k: string) => {
    delete mockSaved[k];
  }),
}));
const mockAuthenticate = jest.fn(async (_reason: string) => 'ok');
jest.mock('telecomando-biometrics', () => ({
  authenticate: (reason: string) => mockAuthenticate(reason),
  biometryKind: jest.fn(async () => 'faceID'),
}));
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('react-native-image-picker', () => ({launchImageLibrary: jest.fn()}));
jest.mock('@react-native-clipboard/clipboard', () => ({setString: jest.fn()}));
jest.mock('react-native-vision-camera', () => ({}));
jest.mock('../src/components/Scanner', () => ({Scanner: () => null}));
jest.mock('../src/price', () => ({
  ...jest.requireActual('../src/price'),
  fetchPrice: jest.fn(async () => null),
}));
jest.mock('@react-navigation/native', () => ({
  DarkTheme: {colors: {}},
  NavigationContainer: ({children}: any) => children,
}));
// Solo la prima schermata del gruppo: basta per provare la Home e l'abbinamento.
jest.mock('@react-navigation/native-stack', () => ({
  createNativeStackNavigator: () => ({
    Navigator: ({children}: any) => {
      const first = Array.isArray(children.props.children) ? children.props.children[0] : children;
      return first.props.children({navigation: {navigate: jest.fn(), goBack: jest.fn()}});
    },
    Screen: () => null,
  }),
}));

let mockProfile = 'lnc';
const mockNode = {
  dropStale: jest.fn(() => mockProfile === 'nwc'),
  isDemo: jest.fn(() => false),
  isPaying: jest.fn(() => false),
  isConnected: jest.fn(async () => false),
  connect: jest.fn(async (..._args: any[]) => {}),
  disconnect: jest.fn(),
  getBalanceSat: jest.fn(async () => 1000),
};
jest.mock('../src/lnc/node', () => ({
  isDemo: () => mockNode.isDemo(),
  isPaying: () => mockNode.isPaying(),
  isConnected: () => mockNode.isConnected(),
  connect: (...a: any[]) => mockNode.connect(...a),
  hasDemo: () => false,
  setProfile: (p: string) => {
    mockProfile = p;
  },
  dropStale: () => mockNode.dropStale(),
  onActivity: (fn: () => void) => {
    mockActivity = fn;
  },
  readAddress: async () => (mockProfile === 'nwc' ? 'mario@esempio.it' : ''),
  disconnect: () => mockNode.disconnect(),
  getBalanceSat: () => mockNode.getBalanceSat(),
}));

let mockActivity: () => void;
let setAppState: (state: string) => void;
let tree: ReactTestRenderer.ReactTestRenderer;
const wait = (ms: number) =>
  ReactTestRenderer.act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
const home = () => tree.root.findByType(HomeScreen).props;

beforeEach(() => {
  jest.useFakeTimers();
  Object.keys(mockSaved).forEach(k => delete mockSaved[k]);
  mockProfile = 'lnc';
  mockAuthenticate.mockReset().mockResolvedValue('ok');
  mockNode.isConnected.mockResolvedValue(false);
  mockNode.connect.mockReset().mockResolvedValue(undefined);
  mockNode.getBalanceSat.mockReset().mockResolvedValue(1000);
  mockNode.isPaying.mockReturnValue(false);
  (AppState as any).currentState = 'active';
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type: any, fn: any) => {
    setAppState = fn;
    return {remove: jest.fn()} as any;
  });
});
afterEach(async () => {
  await ReactTestRenderer.act(async () => tree.unmount());
  jest.useRealTimers();
});

async function openApp(paired = true) {
  if (paired) {
    mockSaved.lnc_credentials_v1 = JSON.stringify({remoteKey: 'r', localKey: 'l'});
  }
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(<App />);
  });
  await wait(100);
}

test('senza un nodo abbinato si apre l’abbinamento', async () => {
  await openApp(false);
  expect(tree.root.findAllByType(PairScreen)).toHaveLength(1);
  expect(mockNode.connect).not.toHaveBeenCalled();
});

test('all’apertura si collega e mostra il saldo vero', async () => {
  await openApp();
  expect(home()).toMatchObject({link: 'online', balanceSat: 1000, balanceIsCached: false});
});

test('di ritorno dal background con il collegamento morto non dice "collegato": lo rifà', async () => {
  await openApp();
  await ReactTestRenderer.act(async () => setAppState('background'));
  expect(tree.root.findAllByType(LockScreen)).toHaveLength(1);

  // LNC risulta ancora connesso, ma il nodo non risponde finché non si rifà il collegamento.
  mockNode.isConnected.mockResolvedValue(true);
  mockNode.getBalanceSat.mockImplementationOnce(
    () => new Promise((_, reject) => setTimeout(() => reject(new Error('non risponde')), 6000)),
  );
  mockNode.getBalanceSat.mockResolvedValue(2500);
  mockNode.connect.mockClear();
  await ReactTestRenderer.act(async () => setAppState('active'));
  await wait(2000);
  expect(home().link).toBe('connecting');
  await wait(5000);
  expect(mockNode.connect).toHaveBeenCalledTimes(1);
  expect(home()).toMatchObject({link: 'online', balanceSat: 2500});
});

test('nodo spento: il saldo è segnato come vecchio e si riprova da soli', async () => {
  mockNode.connect.mockRejectedValue(new Error('spento'));
  mockSaved.cached_balance_v1 = JSON.stringify({sat: 700, at: 1});
  await openApp();
  expect(home()).toMatchObject({link: 'offline', balanceSat: 700, balanceIsCached: true});

  mockNode.connect.mockResolvedValue(undefined);
  await wait(16_000);
  expect(home()).toMatchObject({link: 'online', balanceSat: 1000, balanceIsCached: false});
});

test('durante un pagamento il controllo periodico non tocca il collegamento', async () => {
  await openApp();
  mockNode.isPaying.mockReturnValue(true);
  mockNode.connect.mockClear();
  mockNode.getBalanceSat.mockClear();
  await wait(65_000);
  expect(mockNode.getBalanceSat).not.toHaveBeenCalled();
  expect(mockNode.connect).not.toHaveBeenCalled();
});

test('scollegando il nodo il saldo sparisce e non viene riscritto da una risposta in ritardo', async () => {
  await openApp();
  let answer!: (sat: number) => void;
  mockNode.isConnected.mockResolvedValue(true);
  mockNode.getBalanceSat.mockReturnValueOnce(new Promise(r => (answer = r)));
  await ReactTestRenderer.act(async () => {
    home().onRefresh();
  });
  mockNode.connect.mockClear();
  await ReactTestRenderer.act(async () => home().onUnpair());
  await ReactTestRenderer.act(async () => answer(9999));
  await wait(1000);
  expect(tree.root.findAllByType(PairScreen)).toHaveLength(1);
  expect(mockSaved.cached_balance_v1).toBeUndefined();
  expect(mockSaved.lnc_credentials_v1).toBeUndefined();
  expect(mockNode.connect).not.toHaveBeenCalled();
});

describe('due profili', () => {
  const NWC = {walletPubkey: 'a', secret: 'b', relays: ['wss://r'], address: '', encryption: 'nip44_v2'};
  const pairNwc = () => (mockSaved.nwc_credentials_v1 = JSON.stringify(NWC));
  /** Il saldo dipende dal profilo attivo, come nella realtà. */
  const twoBalances = () =>
    mockNode.getBalanceSat.mockImplementation(async () => (mockProfile === 'nwc' ? 50 : 1000));
  const tapSwitch = () =>
    ReactTestRenderer.act(async () => {
      home().onSwitch();
    });

  test('passando a NWC si chiede il volto, e cambiano saldo, stato e indirizzo', async () => {
    pairNwc();
    twoBalances();
    await openApp();
    expect(home()).toMatchObject({profile: 'lnc', balanceSat: 1000, address: ''});
    mockAuthenticate.mockClear();

    await tapSwitch();
    await wait(100);
    expect(mockAuthenticate).toHaveBeenCalledTimes(1);
    expect(mockAuthenticate).toHaveBeenCalledWith('Passa a NWC');
    expect(home()).toMatchObject({profile: 'nwc', link: 'online', balanceSat: 50, address: 'mario@esempio.it'});
    // Ogni saldo salvato resta nel suo profilo.
    expect(JSON.parse(mockSaved.cached_balance_v1).sat).toBe(1000);
    expect(JSON.parse(mockSaved.cached_balance_nwc_v1).sat).toBe(50);
  });

  test('anche tornando a LNC si chiede il volto; se non riconosciuto si resta su NWC', async () => {
    pairNwc();
    mockSaved.active_profile_v1 = 'nwc';
    await openApp();
    mockAuthenticate.mockResolvedValue('failed');
    await tapSwitch();
    await wait(100);
    expect(mockAuthenticate).toHaveBeenLastCalledWith('Passa a LNC');
    expect(home().profile).toBe('nwc');
    expect(tree.root.findAllByType(LockScreen)).toHaveLength(0);
    expect(mockSaved.active_profile_v1).toBe('nwc');
  });

  test('uscendo dall’app durante il riquadro del volto, al ritorno è bloccata', async () => {
    pairNwc();
    await openApp();
    let answer!: (r: string) => void;
    mockAuthenticate.mockReturnValueOnce(new Promise(r => (answer = r)));
    await tapSwitch();
    await ReactTestRenderer.act(async () => setAppState('background'));
    await ReactTestRenderer.act(async () => answer('cancelled'));
    mockAuthenticate.mockResolvedValue('cancelled');
    await ReactTestRenderer.act(async () => setAppState('active'));
    expect(home().profile).toBe('lnc');
    expect(tree.root.findAllByType(LockScreen)).toHaveLength(1);
  });

  test('l’app si riapre sull’ultimo profilo usato, senza toccare l’altro', async () => {
    pairNwc();
    twoBalances();
    await openApp();
    await tapSwitch();
    await wait(100);
    await ReactTestRenderer.act(async () => tree.unmount());

    mockProfile = 'lnc';
    mockNode.connect.mockClear();
    await openApp();
    expect(home()).toMatchObject({profile: 'nwc', balanceSat: 50});
    expect(mockNode.connect).toHaveBeenCalledTimes(1);
    expect(mockNode.connect.mock.calls[0][0].connection).toMatchObject(NWC);

    // …e viceversa.
    await tapSwitch();
    await wait(100);
    await ReactTestRenderer.act(async () => tree.unmount());
    await openApp();
    expect(home()).toMatchObject({profile: 'lnc', balanceSat: 1000});
  });

  test('un saldo LNC arrivato in ritardo non compare in NWC e non viene salvato lì', async () => {
    pairNwc();
    await openApp();
    let answer!: (sat: number) => void;
    mockNode.isConnected.mockResolvedValue(true);
    mockNode.getBalanceSat.mockReturnValueOnce(new Promise(r => (answer = r)));
    await ReactTestRenderer.act(async () => {
      home().onRefresh();
    });
    mockNode.getBalanceSat.mockResolvedValue(50);
    await tapSwitch();
    await wait(100);
    await ReactTestRenderer.act(async () => answer(9999));
    await wait(100);
    expect(home()).toMatchObject({profile: 'nwc', link: 'online', balanceSat: 50});
    expect(JSON.parse(mockSaved.cached_balance_nwc_v1).sat).toBe(50);
  });

  test('NWC mai collegato: si apre la schermata per farlo; per tornare a LNC serve il volto', async () => {
    await openApp();
    mockAuthenticate.mockClear();
    await tapSwitch();
    await wait(100);
    expect(mockAuthenticate).not.toHaveBeenCalled(); // di là non c'è ancora niente da proteggere
    const screen = () => tree.root.findByType(PairScreen).props;
    expect(screen().profile).toBe('nwc');
    // Uscire per copiare il codice non fa perdere la schermata.
    await ReactTestRenderer.act(async () => setAppState('background'));
    await ReactTestRenderer.act(async () => setAppState('active'));
    expect(tree.root.findAllByType(LockScreen)).toHaveLength(0);
    expect(mockSaved.active_profile_v1).toBe('lnc'); // non abbinato: non è lì che si riapre

    mockAuthenticate.mockResolvedValueOnce('failed');
    await ReactTestRenderer.act(async () => screen().onSwitch());
    expect(tree.root.findAllByType(HomeScreen)).toHaveLength(0);
    await ReactTestRenderer.act(async () => screen().onSwitch());
    await wait(100);
    expect(home().profile).toBe('lnc');
  });

  test('collegando NWC si salva il codice e si entra; se non risponde non resta niente', async () => {
    await openApp();
    await tapSwitch();
    const pair = () => tree.root.findByType(PairScreen).props.onPairNwc({...NWC});
    mockNode.connect.mockRejectedValueOnce(new Error('spento'));
    await ReactTestRenderer.act(async () => {
      await expect(pair()).rejects.toThrow('spento');
    });
    expect(mockSaved.nwc_credentials_v1).toBeUndefined();

    await ReactTestRenderer.act(async () => pair());
    await wait(100);
    expect(home()).toMatchObject({profile: 'nwc', link: 'online'});
    expect(JSON.parse(mockSaved.nwc_credentials_v1).secret).toBe('b');
    expect(mockSaved.active_profile_v1).toBe('nwc');
  });

  test('scollegando NWC resta LNC, e l’app si riapre lì', async () => {
    pairNwc();
    mockSaved.active_profile_v1 = 'nwc';
    await openApp();
    await ReactTestRenderer.act(async () => home().onUnpair());
    expect(tree.root.findByType(PairScreen).props.profile).toBe('nwc');
    expect(mockSaved.nwc_credentials_v1).toBeUndefined();
    expect(mockSaved.cached_balance_nwc_v1).toBeUndefined();
    expect(mockSaved.lnc_credentials_v1).toBeDefined();
    await ReactTestRenderer.act(async () => tree.unmount());
    await openApp();
    expect(home().profile).toBe('lnc');
  });

  test('durante un pagamento non si cambia profilo', async () => {
    pairNwc();
    await openApp();
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    mockNode.isPaying.mockReturnValue(true);
    mockAuthenticate.mockClear();
    await tapSwitch();
    expect(alert).toHaveBeenCalled();
    expect(mockAuthenticate).not.toHaveBeenCalled();
    expect(home().profile).toBe('lnc');
  });

  test('NWC avvisa di un pagamento arrivato: il saldo si aggiorna subito', async () => {
    pairNwc();
    mockSaved.active_profile_v1 = 'nwc';
    await openApp();
    mockNode.getBalanceSat.mockResolvedValue(1500);
    await ReactTestRenderer.act(async () => mockActivity());
    expect(home().balanceSat).toBe(1500);
  });
});

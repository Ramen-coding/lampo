/**
 * @format
 */

import React from 'react';
import {Image, Text} from 'react-native';
import QRCode from 'react-native-qrcode-svg';
import ReactTestRenderer from 'react-test-renderer';
import {HomeScreen} from '../src/screens/HomeScreen';
import {classifyInput} from '../src/lnc/lightningAddress';

const mockStore: Record<string, string> = {};
jest.mock('react-native-encrypted-storage', () => ({
  getItem: jest.fn(async (k: string) => mockStore[k] ?? null),
  setItem: jest.fn(async (k: string, v: string) => {
    mockStore[k] = v;
  }),
  removeItem: jest.fn(async (k: string) => {
    delete mockStore[k];
  }),
}));

jest.mock('../src/lnc/node', () => ({isDemo: () => false}));
jest.mock('@react-native-clipboard/clipboard', () => ({setString: jest.fn()}));

const mockLaunch = jest.fn();
jest.mock('react-native-image-picker', () => ({
  launchImageLibrary: (...args: unknown[]) => mockLaunch(...args),
}));

const noop = () => {};

// Le schermate aperte si chiudono a fine prova: le risposte in ritardo (es. il cambio
// in euro) non trovano più niente da aggiornare a prova finita.
const open: ReactTestRenderer.ReactTestRenderer[] = [];
afterEach(async () => {
  await ReactTestRenderer.act(async () => {
    open.splice(0).forEach(t => t.unmount());
  });
});

async function renderHome(profile: 'lnc' | 'nwc' = 'lnc', address = '') {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <HomeScreen
        profile={profile}
        address={address}
        onSwitch={noop}
        link="offline"
        balanceSat={1000}
        balanceIsCached={false}
        balanceAt={null}
        onRefresh={noop}
        onPullRefresh={async () => {}}
        onSend={noop}
        onReceive={noop}
        onHistory={noop}
        onUnpair={noop}
      />,
    );
  });
  open.push(tree);
  return tree;
}

const qrButton = (tree: ReactTestRenderer.ReactTestRenderer) =>
  tree.root.find(
    n => typeof n.props.onPress === 'function' && /QR/.test(n.props.accessibilityLabel ?? '') && n.props.hitSlop === 8,
  );

const shownQr = (tree: ReactTestRenderer.ReactTestRenderer) =>
  tree.root.findAllByType(Image).map(i => i.props.source?.uri);

beforeEach(() => {
  for (const k of Object.keys(mockStore)) delete mockStore[k];
  mockLaunch.mockReset();
});

test('il tasto QR apre la galleria la prima volta, poi mostra l’immagine salvata', async () => {
  mockLaunch.mockResolvedValue({assets: [{base64: 'QUJD', type: 'image/png'}]});
  const tree = await renderHome();
  expect(shownQr(tree)).toEqual([]);

  // Funziona anche con il nodo non raggiungibile: non apre più la fotocamera.
  expect(qrButton(tree).props.disabled).toBeFalsy();
  await ReactTestRenderer.act(async () => qrButton(tree).props.onPress());

  expect(mockLaunch).toHaveBeenCalledTimes(1);
  expect(mockLaunch.mock.calls[0][0]).toMatchObject({mediaType: 'photo', selectionLimit: 1});
  expect(shownQr(tree)).toEqual(['data:image/png;base64,QUJD']);
  expect(mockStore.home_qr_image_v1).toBe('data:image/png;base64,QUJD');

  // Alla riapertura l'immagine è ancora lì: il tasto la mostra senza riaprire la galleria.
  const again = await renderHome();
  await ReactTestRenderer.act(async () => qrButton(again).props.onPress());
  expect(mockLaunch).toHaveBeenCalledTimes(1);
  expect(shownQr(again)).toEqual(['data:image/png;base64,QUJD']);
});

test('galleria annullata: non si salva e non si mostra niente', async () => {
  mockLaunch.mockResolvedValue({didCancel: true});
  const tree = await renderHome();
  await ReactTestRenderer.act(async () => qrButton(tree).props.onPress());
  expect(shownQr(tree)).toEqual([]);
  expect(mockStore.home_qr_image_v1).toBeUndefined();
});

test('NWC con un indirizzo Lightning: il QR c’è già e porta a quell’indirizzo', async () => {
  const tree = await renderHome('nwc', 'mario@esempio.it');
  await ReactTestRenderer.act(async () => qrButton(tree).props.onPress());
  expect(mockLaunch).not.toHaveBeenCalled();
  expect(classifyInput(tree.root.findByType(QRCode).props.value)).toEqual({
    kind: 'lnurl',
    url: 'https://esempio.it/.well-known/lnurlp/mario',
  });
  expect(tree.root.findAllByType(Text).some(t => t.props.children === 'mario@esempio.it')).toBe(true);
});

test('ogni profilo ha il suo QR: quello di LNC non compare in NWC', async () => {
  mockStore.home_qr_image_v1 = 'data:image/png;base64,TE5D';
  mockLaunch.mockResolvedValue({assets: [{base64: 'TldD', type: 'image/png'}]});
  const tree = await renderHome('nwc');
  await ReactTestRenderer.act(async () => qrButton(tree).props.onPress());
  expect(shownQr(tree)).toEqual(['data:image/png;base64,TldD']);
  expect(mockStore.home_qr_image_v1).toBe('data:image/png;base64,TE5D');
  expect(mockStore.home_qr_image_nwc_v1).toBe('data:image/png;base64,TldD');
});

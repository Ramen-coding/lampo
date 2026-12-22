/**
 * Riconoscimento di fatture, indirizzi e link in Invia; ora del saldo salvato.
 * @format
 */
import {addressQr, classifyInput} from '../src/lnc/lightningAddress';
import {formatWhen} from '../src/cache';

jest.mock('react-native-encrypted-storage', () => ({}));
jest.mock('../src/lnc/node', () => ({isDemo: () => false}));

// Esempio ufficiale della specifica LUD-01.
const LNURL =
  'LNURL1DP68GURN8GHJ7UM9WFMXJCM99E3K7MF0V9CXJ0M385EKVCENXC6R2C35XVUKXEFCV5MKVV34X5EKZD3EV56NYD3HXQURZEPEXEJXXEPNXSCRVWFNV9NXZCN9XQ6XYEFHVGCXXCMYXYMNSERXFQ5FNS';
const LNURL_TEXT = 'https://service.com/api?q=3fc3645b439ce8e7f2553a69e5267081d96dcd340693afabe04be7b0ccd178df';

test.each([
  ['lnbc210u1pabc', {kind: 'invoice', invoice: 'lnbc210u1pabc'}],
  ['LIGHTNING:LNBC210U1PABC', {kind: 'invoice', invoice: 'lnbc210u1pabc'}],
  ['bitcoin:bc1qxyz?amount=0.1&lightning=LNBC1PABC', {kind: 'invoice', invoice: 'lnbc1pabc'}],
  [`bitcoin:bc1qxyz?lightning=${LNURL}`, {kind: 'lnurl', url: LNURL_TEXT}],
  [`https://negozio.it/paga?lightning=${LNURL}#x`, {kind: 'lnurl', url: LNURL_TEXT}],
  [LNURL, {kind: 'lnurl', url: LNURL_TEXT}],
  ['Mario@Esempio.it', {kind: 'address', address: 'mario@esempio.it'}],
  ['lnurlp://esempio.it/x', {kind: 'lnurl', url: 'https://esempio.it/x'}],
  ['bitcoin:bc1qxyz', {kind: 'unknown'}],
  ['bitcoin:bc1qxyz?lightning=%E0%A4%A', {kind: 'unknown'}], // codifica rotta: niente errore
  [LNURL.slice(0, -1) + 'Q', {kind: 'unknown'}], // checksum sbagliato
  ['ciao', {kind: 'unknown'}],
])('classifyInput(%s)', (text, expected) => {
  expect(classifyInput(text)).toEqual(expected);
});

test('il QR di un indirizzo Lightning è un LNURL che riporta a quell’indirizzo', () => {
  const qr = addressQr('mario.rossi+caffè@esempio.it');
  expect(qr).toMatch(/^LNURL1[0-9A-Z]+$/);
  expect(classifyInput(qr)).toEqual({
    kind: 'lnurl',
    url: 'https://esempio.it/.well-known/lnurlp/mario.rossi%2Bcaff%C3%A8',
  });
});

test('l’ora del saldo dice anche il giorno se non è di oggi', () => {
  const now = new Date(2026, 11, 22, 15, 0).getTime();
  expect(formatWhen(new Date(2026, 11, 22, 9, 5).getTime(), now)).toBe('delle 09:05');
  expect(formatWhen(new Date(2026, 11, 20, 14, 32).getTime(), now)).toBe('del 20/12 alle 14:32');
});

/**
 * Schermata dello storico, con un lettore finto.
 * @format
 */
import React from 'react';
import {Text} from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import {HistoryScreen, formatDay} from '../src/screens/HistoryScreen';
import type {HistoryItem, HistoryPage} from '../src/lnc/history';

const mockRead = jest.fn<Promise<HistoryPage>, []>();
jest.mock('react-native-encrypted-storage', () => ({}));
jest.mock('../src/lnc/node', () => ({openHistory: () => mockRead}));

const item = (n: number, extra: Partial<HistoryItem> = {}): HistoryItem => ({
  id: String(n),
  incoming: false,
  amountSat: 21_000,
  feeSat: 3,
  description: '',
  at: n * 1000,
  state: 'settled',
  ...extra,
});

let tree: ReactTestRenderer.ReactTestRenderer;
const element = (link: 'online' | 'connecting' | 'offline') => (
  <HistoryScreen profile="nwc" link={link} onClose={() => {}} />
);
const open = (link: 'online' | 'connecting' | 'offline' = 'online') =>
  ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(element(link));
  });
const flat = (c: any): string => (Array.isArray(c) ? c.map(flat).join('') : c?.props ? flat(c.props.children) : typeof c === 'string' ? c : '');
const texts = () => tree.root.findAllByType(Text).map(t => flat(t.props.children));
const press = (label: string) =>
  ReactTestRenderer.act(async () => {
    tree.root.findAll(n => n.props.label === label && n.props.onPress)[0].props.onPress();
  });

beforeEach(() => mockRead.mockReset());
afterEach(() => ReactTestRenderer.act(async () => tree.unmount()));

test('si capisce cosa è andato e cosa no', async () => {
  mockRead.mockResolvedValue({
    more: false,
    items: [
      item(5, {incoming: true, feeSat: null, description: 'Cena'}),
      item(4),
      item(3, {state: 'failed'}),
      item(2, {state: 'pending'}),
      item(1, {state: 'incomplete'}),
    ],
  });
  await open();
  const all = texts();
  expect(all).toEqual(expect.arrayContaining(['Cena', '+21.000', 'Inviato', '−21.000', '21.000']));
  expect(all.filter(t => t === '21.000')).toHaveLength(3); // senza segno: i sat non si sono mossi
  const joined = all.join('|');
  expect(joined).toContain('commissione 3');
  for (const label of ['Non riuscito', 'In corso', 'Non completato']) expect(joined).toContain(label);
  expect(joined).not.toContain('Mostra altri');
});

test('elenco vuoto', async () => {
  mockRead.mockResolvedValue({more: false, items: []});
  await open();
  expect(texts()).toContain('Ancora nessun pagamento.');
});

test('"Mostra altri" salta da solo le pagine senza niente da mostrare', async () => {
  mockRead
    .mockResolvedValueOnce({more: true, items: [item(9)]})
    .mockResolvedValueOnce({more: true, items: [item(9)]})
    .mockResolvedValueOnce({more: false, items: [item(9), item(8, {description: 'Vecchio'})]});
  await open();
  expect(texts()).not.toContain('Vecchio');
  await press('Mostra altri');
  expect(mockRead).toHaveBeenCalledTimes(3);
  expect(texts()).toContain('Vecchio');
});

test('errore: si legge e si può riprovare', async () => {
  mockRead.mockRejectedValueOnce(new Error('Il nodo non risponde.')).mockResolvedValueOnce({more: false, items: [item(1)]});
  await open();
  expect(texts()).toContain('Il nodo non risponde.');
  await press('Riprova');
  expect(texts()).toContain('Inviato');
  expect(texts()).not.toContain('Il nodo non risponde.');
});

test('aperto durante il collegamento: aspetta e poi si carica da solo', async () => {
  mockRead.mockResolvedValue({more: false, items: [item(1)]});
  await open('connecting');
  expect(mockRead).not.toHaveBeenCalled();
  await ReactTestRenderer.act(async () => tree.update(element('online')));
  expect(texts()).toContain('Inviato');
});

test('date', () => {
  const now = new Date(2026, 0, 1, 10, 0).getTime();
  expect(formatDay(new Date(2026, 0, 1, 9, 5).getTime(), now)).toBe('Oggi 09:05');
  expect(formatDay(new Date(2025, 11, 31, 23, 59).getTime(), now)).toBe('Ieri 23:59');
  expect(formatDay(new Date(2025, 11, 30, 8, 0).getTime(), now)).toBe('30/12/2025 08:00');
  expect(formatDay(new Date(2026, 0, 1, 9, 0).getTime(), new Date(2026, 5, 1).getTime())).toBe('01/01 09:00');
});

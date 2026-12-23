/**
 * Pagamenti, attese e riconnessione verso il nodo, con un modulo LNC finto.
 * @format
 */
import type {DecodedInvoice} from '../src/lnc/node';

const mockHandlers: Record<string, Set<(e: any) => void>> = {};
const mockLnd = {
  lightning: {
    channelBalance: jest.fn(),
    lookupInvoice: jest.fn(),
    decodePayReq: jest.fn(),
    listPayments: jest.fn(),
    listInvoices: jest.fn(),
  },
  router: {sendPaymentV2: jest.fn(), trackPaymentV2: jest.fn()},
};
const mockClient = {up: false, connects: 0, status: 'Not Connected', autoUp: true};

jest.mock('react-native', () => ({
  NativeModules: {LncModule: {}},
  NativeEventEmitter: class {
    addListener(name: string, fn: (e: any) => void) {
      (mockHandlers[name] ??= new Set()).add(fn);
      return {remove: () => mockHandlers[name].delete(fn)};
    }
  },
}));
jest.mock('react-native-encrypted-storage', () => ({}));
jest.mock('@lightninglabs/lnc-rn', () => ({
  __esModule: true,
  default: class {
    credentials: any;
    lnd = mockLnd;
    constructor(c: any) {
      this.credentials = c.credentialStore;
    }
    isConnected = async () => mockClient.up;
    status = async () => mockClient.status;
    connect = async () => {
      mockClient.connects++;
      if (mockClient.autoUp) mockClient.up = true;
      return '';
    };
    disconnect = () => {
      mockClient.up = false;
    };
  },
  snakeKeysToCamel: (o: any) =>
    Object.fromEntries(Object.entries(o).map(([k, v]) => [k.replace(/_(\w)/g, (_, c) => c.toUpperCase()), v])),
}));

const SEND = 'routerrpc.Router.SendPaymentV2';
const TRACK = 'routerrpc.Router.TrackPaymentV2';
const HASH = 'ab'.repeat(32);
const inv: DecodedInvoice = {
  paymentRequest: 'lnbc1test',
  paymentHash: HASH,
  amountSat: 1000,
  description: '',
  expiresAt: 0,
};
const DROPPED = 'rpc error: code = Unavailable desc = error reading from server: EOF';
const NOT_STARTED = "rpc error: code = NotFound desc = payment isn't initiated";

const emit = (name: string, result: unknown) =>
  [...(mockHandlers[name] ?? [])].forEach(fn =>
    fn({result: typeof result === 'string' ? result : JSON.stringify(result)}),
  );
const payment = (status: string, extra = {}) => ({payment_hash: HASH, status, ...extra});
/** Risposta del nodo a "a che punto è il pagamento?". */
const trackAnswers = (result: unknown) =>
  mockLnd.router.trackPaymentV2.mockImplementation(() => {
    Promise.resolve().then(() => emit(TRACK, result));
  });

const store: any = {remoteKey: 'k'};
let node: typeof import('../src/lnc/node');

beforeEach(async () => {
  jest.useFakeTimers();
  jest.resetModules();
  Object.keys(mockHandlers).forEach(k => delete mockHandlers[k]);
  [...Object.values(mockLnd.lightning), ...Object.values(mockLnd.router)].forEach(f => f.mockReset());
  Object.assign(mockClient, {up: false, connects: 0, status: 'Not Connected', autoUp: true});
  node = require('../src/lnc/node');
  await node.connect(store);
});
afterEach(() => jest.useRealTimers());

/** Fa partire il pagamento e raccoglie l'esito senza bloccare la prova. */
async function start(mode?: 'normal' | 'big') {
  const out: {value?: unknown; error?: string} = {};
  node.payInvoice(inv, 1000, mode).then(
    v => (out.value = v),
    e => (out.error = e.message),
  );
  await jest.advanceTimersByTimeAsync(0);
  return out;
}

test('pagamento riuscito: esito e commissione arrivano dallo stream', async () => {
  const out = await start();
  emit(SEND, {payment_hash: 'cd'.repeat(32), status: 'FAILED'}); // di un altro pagamento: ignorato
  emit(SEND, payment('SUCCEEDED', {fee_sat: '3'}));
  await jest.advanceTimersByTimeAsync(0);
  expect(out.value).toEqual({kind: 'paid', feeSat: 3});
  expect(node.isPaying()).toBe(false);
});

test('il collegamento cade ma LND paga lo stesso: risulta pagato, non fallito', async () => {
  const out = await start();
  trackAnswers(payment('IN_FLIGHT'));
  emit(SEND, DROPPED);
  await jest.advanceTimersByTimeAsync(5000);
  expect(out).toEqual({}); // ancora in corso: nessun errore, nessun "Riprova"

  trackAnswers(payment('SUCCEEDED', {fee_sat: '1'}));
  await jest.advanceTimersByTimeAsync(20_000);
  expect(out.value).toEqual({kind: 'paid', feeSat: 1});
});

test('l’hash si chiede a LND in base64', async () => {
  await start();
  trackAnswers(payment('SUCCEEDED'));
  emit(SEND, DROPPED);
  await jest.advanceTimersByTimeAsync(4000);
  expect(mockLnd.router.trackPaymentV2.mock.calls[0][0].paymentHash).toBe(
    'q6ur'.repeat(10) + 'q6s=', // 32 byte 0xab
  );
});

test('caduto prima dell’invio: si dice "non partito" solo dopo più conferme del nodo', async () => {
  const out = await start();
  trackAnswers(NOT_STARTED);
  emit(SEND, DROPPED);
  await jest.advanceTimersByTimeAsync(7000);
  expect(out).toEqual({});
  await jest.advanceTimersByTimeAsync(10_000);
  expect(out.error).toMatch(/non è partito/);
});

test('LND rifiuta la fattura: messaggio in italiano, subito', async () => {
  const out = await start();
  trackAnswers(NOT_STARTED);
  emit(SEND, 'rpc error: code = Unknown desc = invoice expired. Valid until 2026-01-01');
  await jest.advanceTimersByTimeAsync(4000);
  expect(out.error).toBe('Questa fattura è scaduta. Chiedine una nuova.');
});

test('fattura già pagata: non viene mostrata come un nuovo pagamento riuscito', async () => {
  const out = await start();
  trackAnswers(payment('SUCCEEDED'));
  emit(SEND, 'rpc error: code = AlreadyExists desc = invoice is already paid');
  await jest.advanceTimersByTimeAsync(4000);
  expect(out.error).toBe('Questa fattura è già stata pagata.');
});

test('nodo irraggiungibile fino alla fine: esito ignoto, mai "fallito", e si prova a ricollegarsi', async () => {
  const out = await start();
  emit(SEND, DROPPED); // da qui il nodo non risponde più
  await jest.advanceTimersByTimeAsync(5 * 60_000);
  expect(out.value).toEqual({kind: 'unknown'});
  expect(mockClient.connects).toBeGreaterThan(1);
});

test('di ritorno nell’app dopo molti minuti si chiede al nodo prima di dire "non si sa"', async () => {
  const out = await start();
  jest.setSystemTime(Date.now() + 20 * 60_000); // telefono sospeso: i timer erano fermi
  emit(SEND, DROPPED);
  await jest.advanceTimersByTimeAsync(9000);
  expect(out).toEqual({});
  trackAnswers(payment('SUCCEEDED', {fee_sat: '2'}));
  await jest.advanceTimersByTimeAsync(20_000);
  expect(out.value).toEqual({kind: 'paid', feeSat: 2});
});

test('una richiesta senza risposta scade invece di restare appesa', async () => {
  mockLnd.lightning.channelBalance.mockReturnValue(new Promise(() => {}));
  const result = node.getBalanceSat(6000).catch(e => e.message);
  await jest.advanceTimersByTimeAsync(6000);
  expect(await result).toMatch(/non risponde/);
});

test('Ricevi: una risposta persa non ferma i controlli, il pagamento si vede lo stesso', async () => {
  mockLnd.lightning.lookupInvoice.mockReturnValueOnce(new Promise(() => {}));
  mockLnd.lightning.lookupInvoice.mockResolvedValue({state: 'SETTLED', amtPaidSat: '500'});
  const settled = jest.fn();
  node.watchInvoice({paymentRequest: '', rHash: 'x'}, settled);
  await jest.advanceTimersByTimeAsync(15_000);
  expect(settled).toHaveBeenCalledWith(500);
  expect(settled).toHaveBeenCalledTimes(1);
});

test('Ricevi: la fattura annullata da LND risulta scaduta', async () => {
  mockLnd.lightning.lookupInvoice.mockResolvedValue({state: 'CANCELED'});
  const expired = jest.fn();
  node.watchInvoice({paymentRequest: '', rHash: 'x'}, jest.fn(), expired);
  await jest.advanceTimersByTimeAsync(5000);
  expect(expired).toHaveBeenCalledTimes(1);
});

test('due richieste di collegamento insieme aprono una sola connessione', async () => {
  const before = mockClient.connects;
  const both = Promise.all([node.connect(store, true), node.connect(store, true)]);
  await jest.advanceTimersByTimeAsync(1000);
  await both;
  expect(mockClient.connects).toBe(before + 1);
});

test('già abbinato: "sessione non trovata" per pochi secondi non è un fallimento', async () => {
  mockClient.autoUp = false;
  mockClient.status = 'Session Not Found';
  let state = 'attesa';
  node.connect(store, true).then(
    () => (state = 'collegato'),
    () => (state = 'errore'),
  );
  await jest.advanceTimersByTimeAsync(8000);
  expect(state).toBe('attesa');
  mockClient.up = true;
  await jest.advanceTimersByTimeAsync(1000);
  expect(state).toBe('collegato');
});

test('scollegando il nodo un tentativo in corso si ferma', async () => {
  mockClient.autoUp = false;
  const result = node.connect(store, true).catch(e => e.message);
  await jest.advanceTimersByTimeAsync(1000);
  node.disconnect();
  await jest.advanceTimersByTimeAsync(1000);
  expect(await result).toMatch(/non collegato/);
});

test('fattura da meno di 1 sat: non è a importo libero', async () => {
  mockLnd.lightning.decodePayReq.mockResolvedValue({numSatoshis: '0', numMsat: '500', timestamp: '1', expiry: '1'});
  expect((await node.decodeInvoice('lnbc1x')).amountSat).toBe(1);
  mockLnd.lightning.decodePayReq.mockResolvedValue({numSatoshis: '0', numMsat: '0', timestamp: '1', expiry: '1'});
  expect((await node.decodeInvoice('lnbc1x')).amountSat).toBe(0);
});

test('passando a NWC il tentativo LNC in corso si ferma; tornando si riapre il collegamento', async () => {
  mockClient.autoUp = false;
  const result = node.connect(store, true).catch(e => e.message);
  await jest.advanceTimersByTimeAsync(1000);
  node.setProfile('nwc');
  await jest.advanceTimersByTimeAsync(1000);
  expect(await result).toMatch(/non collegato/);
  expect(mockClient.up).toBe(false);

  node.setProfile('lnc');
  mockClient.up = true;
  mockLnd.lightning.channelBalance.mockResolvedValue({localBalance: {sat: '42'}});
  await node.connect(store);
  expect(await node.getBalanceSat()).toBe(42);
});

describe('storico', () => {
  const pay = (at: number, extra = {}) => ({
    paymentHash: `h${at}`,
    paymentRequest: `lnbc${at}`,
    creationDate: String(at),
    valueMsat: '1000500',
    feeSat: '2',
    status: 'SUCCEEDED',
    ...extra,
  });
  const invoice = (at: number, extra = {}) => ({
    addIndex: String(at),
    paymentRequest: `lnbcrt${at}`,
    creationDate: String(at),
    settleDate: String(at + 5),
    amtPaidSat: '700',
    memo: 'cena',
    state: 'SETTLED',
    ...extra,
  });
  /** Come LND: dal più recente, `max` per volta, ripartendo da prima dell'indice dato. */
  const pages = (all: any[], name: string) => async (req: any) => {
    const max = Number(req.maxPayments ?? req.numMaxInvoices);
    const end = Number(req.indexOffset) ? Number(req.indexOffset) - 1 : all.length;
    const from = Math.max(0, end - max);
    return {[name]: all.slice(from, end), firstIndexOffset: String(end > 0 ? from + 1 : 0)};
  };
  const serve = (payments: any[], invoices: any[]) => {
    mockLnd.lightning.listPayments.mockImplementation(pages(payments, 'payments'));
    mockLnd.lightning.listInvoices.mockImplementation(pages(invoices, 'invoices'));
  };

  test('unisce inviati e ricevuti dal più recente, con i falliti e quelli in corso', async () => {
    serve(
      [
        pay(100),
        pay(300, {status: 'FAILED', feeSat: '0'}),
        pay(500, {status: 'IN_FLIGHT'}),
        pay(600, {paymentRequest: '', status: 'FAILED'}), // prova di percorso: non è un pagamento
      ],
      [invoice(200), invoice(400, {state: 'OPEN'}), invoice(450, {state: 'CANCELED'})],
    );
    const page = await node.openHistory()();
    expect(page.more).toBe(false);
    expect(page.items.map(i => [i.id, i.state])).toEqual([
      ['out:h500', 'pending'],
      ['out:h300', 'failed'],
      ['in:200', 'settled'],
      ['out:h100', 'settled'],
    ]);
    expect(page.items[2]).toEqual({
      id: 'in:200',
      incoming: true,
      amountSat: 700,
      feeSat: null,
      description: 'cena',
      at: 205_000,
      state: 'settled',
    });
    expect(page.items[3]).toMatchObject({incoming: false, amountSat: 1001, feeSat: 2, at: 100_000});
    expect(mockLnd.lightning.listPayments).toHaveBeenCalledWith(
      expect.objectContaining({includeIncomplete: true, reversed: true}),
    );
  });

  test('un ribilanciamento dei canali non è né un invio né un incasso', async () => {
    serve([pay(100), pay(200, {paymentRequest: 'mia'})], [invoice(199, {paymentRequest: 'mia'})]);
    expect((await node.openHistory()()).items.map(i => i.id)).toEqual(['out:h100']);
  });

  test('pagina dopo pagina: niente si ripete, niente manca e l\'ordine è quello delle date', async () => {
    // Molti invii recenti e molti incassi vecchi: i due elenchi vanno avanti a velocità diverse.
    serve(
      Array.from({length: 65}, (_, i) => pay(1000 + i * 10)),
      Array.from({length: 50}, (_, i) => invoice(500 + i * 13)),
    );
    const read = node.openHistory();
    let before: string[] = [];
    let page = await read();
    for (let i = 0; i < 20; i++) {
      const ids = page.items.map(x => x.id);
      expect(ids.filter(id => before.includes(id))).toEqual(before); // quelle già viste restano
      const dates = page.items.map(x => x.at);
      expect(dates).toEqual([...dates].sort((a, b) => b - a));
      expect(new Set(ids).size).toBe(ids.length);
      before = ids;
      if (!page.more) break;
      page = await read();
    }
    expect(page.more).toBe(false);
    expect(before).toHaveLength(115);
  });

  test('un errore a metà si può riprovare senza perdere pezzi', async () => {
    serve([pay(100)], [invoice(200)]);
    const read = node.openHistory();
    mockLnd.lightning.listInvoices.mockRejectedValueOnce(new Error('rpc error: code = Unknown desc = permission denied'));
    await expect(read()).rejects.toThrow('non ha il permesso');
    expect((await read()).items.map(i => i.id)).toEqual(['in:200', 'out:h100']);
  });
});

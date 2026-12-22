import EncryptedStorage from 'react-native-encrypted-storage';

/**
 * Il codice di collegamento Nostr Wallet Connect, salvato nel Portachiavi (iOS) o
 * nell'archivio cifrato (Android).
 *
 * Contiene la chiave che autorizza i pagamenti, quindi vale come una password.
 * Come per LNC, si scrive su disco solo quando il servizio ha risposto (commit).
 */
const KEY = 'nwc_credentials_v1';

export type Encryption = 'nip44_v2' | 'nip04';

export type NwcConnection = {
  /** Chiave pubblica del servizio (il "portafoglio"), hex. */
  walletPubkey: string;
  /** Chiave privata di questa app per quel collegamento, hex. */
  secret: string;
  relays: string[];
  /** Lightning Address del portafoglio, se il servizio ne ha uno. */
  address: string;
  /** Cifratura capita dal servizio; null finché non lo si è chiesto. */
  encryption: Encryption | null;
};

const ADDRESS_RE = /^[a-z0-9._+-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/i;

/** Un indirizzo nome@dominio valido, oppure ''. */
export const cleanAddress = (raw: unknown): string =>
  typeof raw === 'string' && ADDRESS_RE.test(raw.trim()) ? raw.trim().toLowerCase() : '';

/**
 * Legge il codice "nostr+walletconnect://<chiave>?relay=…&secret=…&lud16=…" da testo o QR.
 * null se manca un pezzo indispensabile.
 */
export function parseNwc(raw: string): NwcConnection | null {
  const m = raw.trim().match(/nostr\+?walletconnect:(?:\/\/)?([0-9a-f]{64})\/?\?(\S+)/i);
  if (!m) return null;
  const relays: string[] = [];
  let secret = '';
  let address = '';
  for (const part of m[2].split('&')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const name = part.slice(0, eq).toLowerCase();
    let value = part.slice(eq + 1);
    try {
      value = decodeURIComponent(value);
    } catch {
      // non era codificato: si usa così com'è
    }
    if (name === 'relay' && /^wss?:\/\/[^/\s]+/i.test(value) && !relays.includes(value)) relays.push(value);
    else if (name === 'secret') secret = value.toLowerCase();
    else if (name === 'lud16') address = cleanAddress(value);
  }
  if (!relays.length || !/^[0-9a-f]{64}$/.test(secret)) return null;
  return {walletPubkey: m[1].toLowerCase(), secret, relays, address, encryption: null};
}

export class NwcStore {
  private data: NwcConnection | null = null;
  private committed = false;

  static async load(): Promise<NwcStore> {
    const store = new NwcStore();
    try {
      const raw = await EncryptedStorage.getItem(KEY);
      if (raw) {
        store.data = JSON.parse(raw);
        store.committed = true;
      }
    } catch {
      // archivio illeggibile: si riparte da zero e si rifà il collegamento
    }
    return store;
  }

  get connection() {
    return this.data;
  }

  get isPaired() {
    return this.committed && !!this.data;
  }

  beginPairing(connection: NwcConnection) {
    this.committed = false;
    this.data = {...connection};
  }

  /** Il servizio ha risposto: da qui in poi ogni modifica viene salvata. */
  async commit() {
    this.committed = true;
    await this.persist();
  }

  update(changes: Partial<Pick<NwcConnection, 'address' | 'encryption'>>) {
    if (!this.data) return;
    // Sul posto: chi sta già usando questo collegamento vede il dato nuovo senza ricominciare.
    Object.assign(this.data, changes);
    this.persist();
  }

  clear() {
    this.committed = false;
    this.data = null;
    EncryptedStorage.removeItem(KEY).catch(() => {});
  }

  private persist(): Promise<void> {
    if (!this.committed) return Promise.resolve();
    return EncryptedStorage.setItem(KEY, JSON.stringify(this.data)).catch(() => {});
  }
}

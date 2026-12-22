import EncryptedStorage from 'react-native-encrypted-storage';
import type {Profile} from './lnc/node';

/**
 * Il saldo dell'ultima sessione viene mostrato subito all'apertura,
 * mentre il nodo si ricollega in background: niente schermata d'attesa.
 * Ogni profilo ha il suo: con NWC il saldo può essere quello di un portafoglio a parte.
 */
const KEY: Record<Profile, string> = {lnc: 'cached_balance_v1', nwc: 'cached_balance_nwc_v1'};

export type CachedBalance = {sat: number; at: number};

export async function readCachedBalance(profile: Profile): Promise<CachedBalance | null> {
  try {
    const raw = await EncryptedStorage.getItem(KEY[profile]);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function writeCachedBalance(profile: Profile, sat: number) {
  const value: CachedBalance = {sat, at: Date.now()};
  EncryptedStorage.setItem(KEY[profile], JSON.stringify(value)).catch(() => {});
}

export function clearCache(profile: Profile) {
  return EncryptedStorage.removeItem(KEY[profile]).catch(() => {});
}

/** 1234567 -> "1.234.567" senza dipendere da Intl (Hermes). */
export function formatSat(n: number): string {
  return Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

export function formatTime(ms: number): string {
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

/** "delle 14:32" se è di oggi, altrimenti "del 20/12 alle 14:32": un saldo vecchio non deve sembrare di oggi. */
export function formatWhen(ms: number, now = Date.now()): string {
  const d = new Date(ms);
  if (d.toDateString() === new Date(now).toDateString()) return `delle ${formatTime(ms)}`;
  const day = `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`;
  return `del ${day} alle ${formatTime(ms)}`;
}

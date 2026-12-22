import EncryptedStorage from 'react-native-encrypted-storage';
import type {Profile} from './lnc/node';

/**
 * I due modi di usare il nodo: NWC per tutti i giorni, LNC per i pagamenti più grossi.
 * Si ricorda l'ultimo usato, che è quello con cui l'app si riapre.
 */
const KEY = 'active_profile_v1';

export const PROFILE_NAME: Record<Profile, string> = {lnc: 'LNC', nwc: 'NWC'};

export const otherProfile = (p: Profile): Profile => (p === 'lnc' ? 'nwc' : 'lnc');

export async function readProfile(): Promise<Profile> {
  try {
    return (await EncryptedStorage.getItem(KEY)) === 'nwc' ? 'nwc' : 'lnc';
  } catch {
    return 'lnc';
  }
}

export function writeProfile(p: Profile) {
  EncryptedStorage.setItem(KEY, p).catch(() => {});
}

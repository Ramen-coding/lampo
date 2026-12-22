import React, {useRef, useState} from 'react';
import {KeyboardAvoidingView, ScrollView, StyleSheet, Text, TextInput, View} from 'react-native';
import Clipboard from '@react-native-clipboard/clipboard';
import {Button, CameraIcon, ChipButton, PasteIcon, ProfileSwitch, TextLink, colors, field, type} from '../components/ui';
import {Scanner} from '../components/Scanner';
import type {Profile} from '../lnc/node';
import {NwcConnection, parseNwc} from '../lnc/nwcStore';
import {PHRASE_WORDS, parsePairing, phraseWords} from '../lnc/pairing';

type Props = {
  profile: Profile;
  onPairLnc: (phrase: string, serverHost: string) => Promise<void>;
  onPairNwc: (connection: NwcConnection) => Promise<void>;
  onSwitch: () => void;
  onDemo: () => void;
};

const TEXTS = {
  lnc: {
    title: 'Collega il tuo nodo',
    lead: 'In Lightning Terminal crea una sessione Lightning Node Connect, poi inquadra il QR o incolla la frase di abbinamento.',
    placeholder: 'dieci parole separate da spazi',
    scan: 'Inquadra il QR della sessione in Lightning Terminal',
    invalid: 'Questo non sembra un codice di abbinamento Lightning Node Connect.',
    busy: 'Collegamento al nodo… la prima volta può servire qualche secondo.',
    button: 'Collega nodo',
  },
  nwc: {
    title: 'Collega NWC',
    lead: 'Nel tuo servizio Nostr Wallet Connect (per esempio Alby Hub) crea un collegamento per Lampo, poi inquadra il QR o incolla il codice.',
    placeholder: 'nostr+walletconnect://…',
    scan: 'Inquadra il QR del collegamento NWC',
    invalid: 'Questo non sembra un codice Nostr Wallet Connect: deve iniziare con “nostr+walletconnect”.',
    busy: 'Collegamento a NWC…',
    button: 'Collega NWC',
  },
};

export function PairScreen({profile, onPairLnc, onPairNwc, onSwitch, onDemo}: Props) {
  const t = TEXTS[profile];
  const isNwc = profile === 'nwc';
  // La frase di LNC oppure il codice NWC.
  const [phrase, setPhrase] = useState('');
  const [server, setServer] = useState('');
  const [showServer, setShowServer] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const words = phraseWords(phrase).length;
  // Il QR può essere letto più volte in un attimo: un solo abbinamento alla volta.
  const pairing = useRef(false);

  async function connect(run: () => Promise<void>) {
    if (pairing.current) return;
    pairing.current = true;
    setBusy(true);
    setError('');
    try {
      await run();
    } catch (e: any) {
      setError(e?.message ?? 'Abbinamento non riuscito.');
    } finally {
      pairing.current = false;
      setBusy(false);
    }
  }

  function submit() {
    if (isNwc) {
      applyText(phrase);
      return;
    }
    const data = parsePairing(phrase);
    if (!data) {
      setError(`Servono esattamente ${PHRASE_WORDS} parole.`);
      return;
    }
    connect(() => onPairLnc(data.phrase, server.trim() || data.serverHost));
  }

  /** Testo da QR o appunti: se è valido collega subito, senza altri tocchi. */
  function applyText(raw: string, pasted = false) {
    if (isNwc) {
      const connection = parseNwc(raw);
      if (!connection) {
        setError(t.invalid);
        return;
      }
      setPhrase(raw.trim());
      connect(async () => {
        await onPairNwc(connection);
        // Il codice autorizza a spendere: una volta collegati non deve restare negli appunti.
        if (pasted) Clipboard.setString('');
      });
      return;
    }
    const data = parsePairing(raw);
    if (!data) {
      setError(t.invalid);
      return;
    }
    setPhrase(data.phrase);
    if (data.serverHost) {
      setServer(data.serverHost);
      setShowServer(true);
    }
    connect(() => onPairLnc(data.phrase, server.trim() || data.serverHost));
  }

  async function paste() {
    const text = await Clipboard.getString();
    // Se iOS non ha il permesso di incollare risponde con un testo vuoto, non con un errore.
    if (text.trim()) applyText(text, true);
    else setError('Non c’è testo da incollare. Se il telefono ha chiesto il permesso di incollare, va consentito.');
  }

  if (scanning) {
    return (
      <View style={s.root}>
        <Scanner
          busy={false}
          hint={t.scan}
          onScanned={value => {
            setScanning(false);
            applyText(value);
          }}
          onCancel={() => setScanning(false)}
        />
      </View>
    );
  }

  return (
    <KeyboardAvoidingView style={s.fill} behavior="padding">
      {/* Con la tastiera aperta non ci sta tutto: si scorre, e un tocco fuori dal campo la chiude. */}
      <ScrollView
        contentContainerStyle={s.content}
        keyboardShouldPersistTaps="handled"
        alwaysBounceVertical={false}
        showsVerticalScrollIndicator={false}>
        <View style={s.intro}>
          <View style={s.top}>
            <Text style={[type.title, s.title]}>{t.title}</Text>
            <ProfileSwitch profile={profile} onPress={onSwitch} disabled={busy} />
          </View>
          <Text style={[type.body, s.lead]}>{t.lead}</Text>
        </View>

        <TextInput
          style={s.input}
          value={phrase}
          onChangeText={setPhrase}
          placeholder={t.placeholder}
          placeholderTextColor={colors.muted}
          autoCapitalize="none"
          autoCorrect={false}
          spellCheck={false}
          autoComplete="off"
          importantForAutofill="no"
          textContentType="none"
          keyboardAppearance="dark"
          multiline
          returnKeyType="go"
          submitBehavior="blurAndSubmit"
          onSubmitEditing={submit}
          editable={!busy}
        />
        <Text style={[type.small, {color: colors.muted}]}>
          {isNwc
            ? 'Vale come una password: chi ha questo codice può spendere, fino al limite che imposti nel servizio.'
            : `${words}/${PHRASE_WORDS} parole`}
        </Text>

        <View style={s.chips}>
          <ChipButton label="Incolla" icon={<PasteIcon size={22} />} onPress={paste} disabled={busy} />
          <ChipButton
            label="Fotocamera"
            icon={<CameraIcon size={22} />}
            onPress={() => {
              setError('');
              setScanning(true);
            }}
            disabled={busy}
          />
        </View>

        {isNwc ? null : showServer ? (
          <TextInput
            style={[s.input, s.server]}
            value={server}
            onChangeText={setServer}
            placeholder="mailbox.tuodominio.it:443"
            placeholderTextColor={colors.muted}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardAppearance="dark"
            editable={!busy}
          />
        ) : (
          <TextLink label="Uso un mailbox server mio" onPress={() => setShowServer(true)} />
        )}

        {error ? <Text style={[type.small, {color: colors.red}]}>{error}</Text> : null}
        {busy ? <Text style={[type.small, {color: colors.muted}]}>{t.busy}</Text> : null}

        <View style={s.bottom}>
          {__DEV__ && !isNwc ? <TextLink label="Prova la demo (nodo fittizio)" onPress={onDemo} /> : null}
          <View style={s.row}>
            <Button
              label={t.button}
              onPress={submit}
              disabled={isNwc ? !phrase.trim() : words !== PHRASE_WORDS}
              loading={busy}
            />
          </View>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const s = StyleSheet.create({
  root: {flex: 1, padding: 24, gap: 16},
  fill: {flex: 1},
  content: {flexGrow: 1, padding: 24, paddingBottom: 0, gap: 16},
  intro: {gap: 10},
  top: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 12,
  },
  title: {color: colors.text, flexShrink: 1},
  lead: {color: colors.muted, lineHeight: 24},
  server: {minHeight: 52},
  chips: {flexDirection: 'row', gap: 20, justifyContent: 'center'},
  bottom: {gap: 20, marginTop: 'auto', alignItems: 'center'},
  row: {flexDirection: 'row', alignSelf: 'stretch'},
  input: {
    ...field,
    minHeight: 110,
    maxHeight: 150,
    paddingTop: 14,
    paddingBottom: 14,
    textAlignVertical: 'top',
  },
});

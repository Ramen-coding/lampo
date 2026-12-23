import React, {useCallback, useEffect, useRef, useState} from 'react';
import {ActivityIndicator, FlatList, StyleSheet, Text, View} from 'react-native';
import {ArrowIcon, LinkState, ScreenHeader, TextLink, colors, type} from '../components/ui';
import {Profile, openHistory} from '../lnc/node';
import type {HistoryItem, HistoryPage, HistoryReader} from '../lnc/history';
import {formatSat, formatTime} from '../cache';

type Props = {
  profile: Profile;
  link: LinkState;
  onClose: () => void;
};

/** Pagine di sole fatture mai pagate: quante se ne saltano da soli prima di fermarsi. */
const EMPTY_PAGES_MAX = 5;

/** Storico dei pagamenti: cosa è arrivato, cosa è partito e cosa non è andato. */
export function HistoryScreen({profile, link, onClose}: Props) {
  const [page, setPage] = useState<HistoryPage | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const reader = useRef<HistoryReader | null>(null);
  const busy = useRef(false);
  const closed = useRef(false);
  const shown = useRef(0);

  const load = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    setLoading(true);
    setError('');
    try {
      const read = (reader.current ??= openHistory());
      let next = await read();
      for (let i = 1; i < EMPTY_PAGES_MAX && next.more && next.items.length <= shown.current && !closed.current; i++) {
        next = await read();
      }
      shown.current = next.items.length;
      if (!closed.current) setPage(next);
    } catch (e: any) {
      if (!closed.current) setError(e?.message ?? 'Non è stato possibile leggere lo storico.');
    } finally {
      busy.current = false;
      if (!closed.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    closed.current = false;
    return () => {
      closed.current = true;
    };
  }, []);

  // Aperto mentre il nodo si sta ancora collegando: si carica da solo appena risponde.
  useEffect(() => {
    if (!shown.current && link !== 'connecting') load();
  }, [link, load]);

  const items = page?.items ?? [];
  // Sotto l'elenco, oppure al centro se non c'è ancora niente da mostrare.
  const tail = (
    <View style={s.tail}>
      {error ? <Text style={[type.small, s.error]}>{error}</Text> : null}
      {loading || (!page && !error) ? (
        <ActivityIndicator color={colors.amber} />
      ) : error ? (
        <TextLink label="Riprova" onPress={load} />
      ) : page?.more ? (
        <TextLink label="Mostra altri" onPress={load} />
      ) : items.length ? null : (
        <Text style={[type.body, s.hint]}>Ancora nessun pagamento.</Text>
      )}
    </View>
  );
  return (
    <View style={s.root}>
      <ScreenHeader title="Storico" profile={profile} onClose={onClose} />
      <FlatList
        style={s.list}
        contentContainerStyle={s.content}
        data={items}
        keyExtractor={item => item.id}
        renderItem={({item}) => <Row item={item} />}
        showsVerticalScrollIndicator={false}
        ListEmptyComponent={<View style={s.center}>{tail}</View>}
        ListFooterComponent={items.length ? tail : undefined}
      />
    </View>
  );
}

const PROBLEM: Partial<Record<HistoryItem['state'], string>> = {
  failed: 'Non riuscito',
  incomplete: 'Non completato',
  pending: 'In corso',
};

function Row({item}: {item: HistoryItem}) {
  const {incoming, state} = item;
  const settled = state === 'settled';
  const tint = !settled ? colors.muted : incoming ? colors.green : colors.text;
  const title = item.description || (incoming ? 'Ricevuto' : settled ? 'Inviato' : 'Pagamento');
  return (
    <View style={s.row} accessible>
      <View style={s.icon}>
        <ArrowIcon direction={incoming ? 'in' : 'out'} size={16} color={tint} />
      </View>
      <View style={s.text}>
        <Text style={[type.body, {color: settled ? colors.text : colors.muted}]} numberOfLines={1}>
          {title}
        </Text>
        <Text style={[type.small, s.hint, s.left]} numberOfLines={1}>
          {settled ? null : (
            <Text style={{color: state === 'pending' ? colors.amber : colors.red}}>{PROBLEM[state]} · </Text>
          )}
          {formatDay(item.at)}
          {settled && item.feeSat ? ` · commissione ${formatSat(item.feeSat)}` : ''}
        </Text>
      </View>
      <Text style={[type.body, s.amount, {color: tint}]}>
        {/* Il segno solo se i sat si sono mossi davvero. */}
        {settled ? (incoming ? '+' : '−') : ''}
        {formatSat(item.amountSat)}
      </Text>
    </View>
  );
}

/** "Oggi 14:32", "Ieri 14:32", "20/12 14:32"; l'anno solo se non è quello in corso. */
export function formatDay(ms: number, now = Date.now()): string {
  const d = new Date(ms);
  const today = new Date(now);
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  const pad = (n: number) => String(n).padStart(2, '0');
  const day =
    d.toDateString() === today.toDateString()
      ? 'Oggi'
      : d.toDateString() === yesterday.toDateString()
      ? 'Ieri'
      : `${pad(d.getDate())}/${pad(d.getMonth() + 1)}` +
        (d.getFullYear() === today.getFullYear() ? '' : `/${d.getFullYear()}`);
  return `${day} ${formatTime(ms)}`;
}

const s = StyleSheet.create({
  root: {flex: 1, padding: 24, paddingBottom: 0, gap: 12},
  list: {flex: 1},
  content: {flexGrow: 1, paddingBottom: 24},
  center: {flex: 1, alignItems: 'center', justifyContent: 'center'},
  row: {flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 64},
  icon: {width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.field},
  text: {flex: 1, gap: 2},
  amount: {fontWeight: '600', fontVariant: ['tabular-nums']},
  hint: {color: colors.muted, textAlign: 'center'},
  left: {textAlign: 'left'},
  tail: {alignItems: 'center', gap: 12, paddingVertical: 20},
  error: {color: colors.red, textAlign: 'center'},
});

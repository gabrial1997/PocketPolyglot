// BandWordsSheet — pure modal sheet listing one frequency band's words (spec 2026-07-28 §2).
// Known words are lit (Latvian + gloss); not-yet-learned words are dimmed, Latvian only —
// what's ahead stays visible but unearned. Data arrives via props (ProgressHost owns fetching);
// loading/error are explicit — never a silent empty list. NOT a card.
import React, { useMemo } from 'react';
import { View, Text, Pressable, Modal, ScrollView, ActivityIndicator, StyleSheet } from 'react-native';
import { useTheme } from '../theme/ThemeProvider';
import { fonts } from '../theme/tokens';
import type { BandWord } from '../services/index';

export type BandWordsState =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; words: BandWord[] };

export function BandWordsSheet({
  visible,
  title,
  sub,
  state,
  knownRanks,
  onClose,
  onRetry,
}: {
  visible: boolean;
  title: string;
  sub: string;
  state: BandWordsState;
  knownRanks: readonly number[];
  onClose: () => void;
  onRetry: () => void;
}): React.JSX.Element {
  const T = useTheme();
  const known = useMemo(() => new Set(knownRanks), [knownRanks]);
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable accessibilityLabel="Dismiss" onPress={onClose} style={styles.scrim} />
      <View style={[styles.sheet, { backgroundColor: T.surface }]}>
        <View style={[styles.grab, { backgroundColor: T.hair }]} />
        <Text style={[styles.title, { color: T.ink, fontFamily: fonts.headline }]}>{title}</Text>
        <Text style={[styles.sub, { color: T.sub }]}>{sub}</Text>

        {state.status === 'loading' && (
          <View style={styles.center}>
            <ActivityIndicator color={T.faint} accessibilityLabel="Loading words" />
          </View>
        )}

        {state.status === 'error' && (
          <View style={styles.center}>
            <Text style={[styles.errorText, { color: T.sub }]}>
              Couldn’t load these words right now. Check your connection and give it another try.
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={onRetry}
              style={[styles.retry, { borderColor: T.hair }]}
            >
              <Text style={[styles.retryText, { color: T.primary }]}>Try again</Text>
            </Pressable>
          </View>
        )}

        {state.status === 'ready' && (
          <ScrollView style={styles.list} showsVerticalScrollIndicator={false}>
            {state.words.map((w) => {
              const isKnown = known.has(w.rank);
              return (
                <View key={w.rank} style={styles.row}>
                  <Text style={[styles.rank, { color: T.faint }]}>{w.rank}</Text>
                  <Text
                    style={[
                      styles.lemma,
                      { color: isKnown ? T.ink : T.faint, opacity: isKnown ? 1 : 0.6 },
                    ]}
                  >
                    {w.lemma}
                  </Text>
                  {isKnown ? (
                    <Text style={[styles.gloss, { color: T.sub }]} numberOfLines={1}>
                      {w.gloss}
                    </Text>
                  ) : null}
                </View>
              );
            })}
          </ScrollView>
        )}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  scrim: { flex: 1, backgroundColor: 'rgba(0,0,0,0.35)' },
  sheet: {
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    paddingTop: 10,
    paddingHorizontal: 22,
    paddingBottom: 28,
    maxHeight: '75%',
  },
  grab: { alignSelf: 'center', width: 40, height: 4, borderRadius: 99, marginBottom: 14 },
  title: { fontSize: 24, fontWeight: '500', letterSpacing: -0.2 },
  sub: { fontSize: 13.5, marginTop: 2, marginBottom: 10 },
  center: { paddingVertical: 32, alignItems: 'center' },
  errorText: { fontSize: 14.5, lineHeight: 21, textAlign: 'center', maxWidth: 280 },
  retry: { marginTop: 14, borderWidth: 1, borderRadius: 99, paddingVertical: 8, paddingHorizontal: 18 },
  retryText: { fontSize: 14, fontWeight: '600' },
  list: { flexGrow: 0 },
  row: { flexDirection: 'row', alignItems: 'baseline', columnGap: 12, paddingVertical: 7 },
  rank: { width: 34, fontSize: 12, fontVariant: ['tabular-nums'], textAlign: 'right' },
  lemma: { fontSize: 16, fontWeight: '600', minWidth: 90 },
  gloss: { flex: 1, fontSize: 14 },
});

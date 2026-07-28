// PhrasesSheet — pure modal sheet listing the learner's unlocked phrases (spec 2026-07-28 §3).
// Data-in via props (already sorted, newest unlock first); no fetching, no loading state — the
// host holds the list because the page's stat row needs it. Coverage-framed copy, no
// celebration (the unlock chime already happened in-session). NOT a card.
import React from 'react';
import { View, Text, Pressable, Modal, ScrollView, StyleSheet } from 'react-native';
import { useTheme } from '../theme/ThemeProvider';
import { fonts } from '../theme/tokens';

export function PhrasesSheet({
  visible,
  total,
  phrases,
  onClose,
}: {
  visible: boolean;
  total: number;
  phrases: { text: string; gloss: string }[];
  onClose: () => void;
}): React.JSX.Element {
  const T = useTheme();
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable accessibilityLabel="Dismiss" onPress={onClose} style={styles.scrim} />
      <View style={[styles.sheet, { backgroundColor: T.surface }]}>
        <View style={[styles.grab, { backgroundColor: T.hair }]} />
        <Text style={[styles.title, { color: T.ink, fontFamily: fonts.headline }]}>Phrases</Text>
        <Text style={[styles.sub, { color: T.sub }]}>
          {phrases.length} of {total} unlocked
        </Text>

        {phrases.length === 0 ? (
          <Text style={[styles.empty, { color: T.sub }]}>
            Nothing here yet — phrases unlock as you learn the words inside them.
          </Text>
        ) : (
          <ScrollView style={styles.list} showsVerticalScrollIndicator={false}>
            {phrases.map((p) => (
              <View key={p.text} style={styles.row}>
                <Text style={[styles.text, { color: T.ink }]}>{p.text}</Text>
                <Text style={[styles.gloss, { color: T.sub }]}>{p.gloss}</Text>
              </View>
            ))}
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
  empty: { fontSize: 14.5, lineHeight: 21, paddingVertical: 24, maxWidth: 300 },
  list: { flexGrow: 0 },
  row: { paddingVertical: 8 },
  text: { fontSize: 16, fontWeight: '600' },
  gloss: { fontSize: 13.5, marginTop: 2 },
});

import { Pressable, StyleSheet, Text, View } from 'react-native';

import { C, F } from '@/constants/translationStyles';
import type { LibraryFilter } from '@/lib/library';

const LIBRARY_FILTERS: { value: LibraryFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'ready', label: 'Ready' },
  { value: 'in-progress', label: 'In progress' },
];

export function LibraryHeader({ filter, onFilterChange, showListTitle = true }: {
  filter: LibraryFilter;
  onFilterChange: (value: LibraryFilter) => void;
  showListTitle?: boolean;
}) {
  return (
    <View>
      <View style={s.head}>
        <Text accessibilityRole="header" style={s.title}>Library</Text>
        <Text style={s.notice}>Translations stay here for 24 hours after they finish. Download the ones you want to keep.</Text>
      </View>
      <View style={s.chips} role="group" accessibilityLabel="Filter translations">
        {LIBRARY_FILTERS.map((f) => {
          const on = f.value === filter;
          return (
            <Pressable
              key={f.value}
              accessibilityRole="button"
              accessibilityState={{ selected: on }}
              aria-pressed={on}
              onPress={() => onFilterChange(f.value)}
              style={[s.chip, on ? s.chipOn : s.chipOff]}
              testID={`library-filter-${f.value}`}
            >
              <Text style={[s.chipText, { color: on ? C.paper : C.ink }]}>{f.label}</Text>
            </Pressable>
          );
        })}
      </View>
      {showListTitle && <Text style={s.section}>YOUR TRANSLATIONS</Text>}
    </View>
  );
}

const s = StyleSheet.create({
  head: { paddingTop: 18, paddingHorizontal: 20, gap: 6 },
  title: { color: C.ink, fontFamily: F.display, fontSize: 30, letterSpacing: -0.45 },
  notice: { color: C.grey, fontFamily: F.regular, fontSize: 14, lineHeight: 20 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: 20, paddingTop: 12 },
  chip: { minHeight: 48, minWidth: 48, paddingHorizontal: 18, borderRadius: 24, alignItems: 'center', justifyContent: 'center' },
  chipOn: { backgroundColor: C.ink },
  chipOff: { backgroundColor: C.white, borderWidth: 1, borderColor: C.border },
  chipText: { fontFamily: F.medium, fontSize: 15 },
  section: { color: C.grey, fontFamily: F.medium, fontSize: 12, letterSpacing: 0.96, paddingHorizontal: 20, paddingTop: 14, paddingBottom: 4 },
});

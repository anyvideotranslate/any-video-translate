import { Pressable, StyleSheet, Text, View } from 'react-native';
import Svg, { Path, Rect } from 'react-native-svg';

import { C, F } from '@/constants/translationStyles';
import type { LibraryFilter } from '@/lib/library';

export function LibraryEmptyState({ hasFiles, filter, onTranslate, onShowAll }: {
  hasFiles: boolean;
  filter: LibraryFilter;
  onTranslate: () => void;
  onShowAll?: () => void;
}) {
  const filterName = filter === 'ready' ? 'Ready' : 'In progress';
  return (
    <View style={s.box} testID="library-empty">
      <View style={s.icon}>
        <Svg width={30} height={30} viewBox="0 0 24 24" fill="none" stroke={C.deepViolet} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
          <Rect x={4} y={5} width={16} height={11} rx={2.5} />
          <Path d="M7 19.5h10M10.5 8.8v3.4l3-1.7z" />
        </Svg>
      </View>
      <Text style={s.title}>{hasFiles ? `Nothing in ${filterName}` : 'No translations yet'}</Text>
      <Text style={s.body}>
        {hasFiles ? 'Try another filter to see your other translations.' : 'Choose a video or voice note and it will show up here.'}
      </Text>
      {hasFiles ? (
        onShowAll && filter !== 'all' ? (
          <Pressable accessibilityRole="button" onPress={onShowAll} style={[s.btn, s.outline]} testID="library-show-all">
            <Text style={[s.label, { color: C.ink }]}>Show all</Text>
          </Pressable>
        ) : null
      ) : (
        <Pressable accessibilityRole="button" onPress={onTranslate} style={({ pressed }) => [s.btn, s.main, pressed && { opacity: 0.8 }]} testID="library-go-translate">
          <Text style={[s.label, { color: C.ink }]}>Go to Translate</Text>
        </Pressable>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  box: { alignItems: 'center', paddingHorizontal: 28, paddingVertical: 40, gap: 10 },
  icon: { width: 64, height: 64, borderRadius: 32, backgroundColor: C.mist, alignItems: 'center', justifyContent: 'center', marginBottom: 6 },
  title: { color: C.ink, fontFamily: F.display, fontSize: 22, textAlign: 'center' },
  body: { color: C.grey, fontFamily: F.regular, fontSize: 15, lineHeight: 21, textAlign: 'center' },
  btn: { minHeight: 56, minWidth: 180, paddingHorizontal: 24, borderRadius: 28, alignItems: 'center', justifyContent: 'center', marginTop: 10 },
  main: { backgroundColor: C.marigold },
  outline: { borderWidth: 1.5, borderColor: C.ink },
  label: { fontFamily: F.bold, fontSize: 16 },
});

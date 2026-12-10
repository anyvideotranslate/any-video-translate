import { Pressable, Text, View } from 'react-native';
import Svg, { Path, Rect } from 'react-native-svg';

import { C, F } from '@/constants/translationStyles';
import { LANGUAGES, AFRICAN_LANGUAGES } from '@/languages';
import { mediaTypeFrom } from '@/lib/translation';
import type { QueueEntry } from '@/components/TranslationQueueItem';

export function StagedMediaCard({ entries, onRemove }: { entries: readonly QueueEntry[]; onRemove: (id: number) => void }) {
  return (
    <View style={{ gap: 8 }} testID="staged-media">
      {entries.map((entry) => {
        const language = [...LANGUAGES, ...AFRICAN_LANGUAGES].find((l) => l.code === entry.languageCode);
        const audio = mediaTypeFrom(entry.media.mimeType, entry.media.name) === 'audio';
        return (
          <View key={entry.id} testID={`staged-item-${entry.id}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, paddingRight: 4, borderRadius: 20, backgroundColor: C.paper, borderWidth: 1.5, borderColor: C.marigold }}>
            <View style={{ width: 48, height: 48, borderRadius: 14, backgroundColor: C.mist, alignItems: 'center', justifyContent: 'center' }}>
              <Svg width={24} height={24} viewBox="0 0 24 24">
                {audio
                  ? <Path d="M12 4v16M8 8v8M4 11v2M16 8v8M20 11v2" fill="none" stroke={C.deepViolet} strokeWidth={2} strokeLinecap="round" />
                  : <><Rect x={3} y={5} width={18} height={14} rx={3} fill="none" stroke={C.deepViolet} strokeWidth={1.8} /><Path d="M10 9.5v5l4.5-2.5z" fill={C.deepViolet} /></>}
              </Svg>
            </View>
            <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
              <Text numberOfLines={1} ellipsizeMode="middle" style={{ fontFamily: F.bold, fontSize: 16, color: C.ink }}>{entry.media.name}</Text>
              <Text style={{ fontFamily: F.regular, fontSize: 13, color: C.body }}>Ready to translate</Text>
              <Text numberOfLines={1} style={{ fontFamily: F.regular, fontSize: 13, color: C.body }}>Into {language?.name ?? entry.languageCode}</Text>
            </View>
            <Pressable accessibilityRole="button" accessibilityLabel={`Remove ${entry.media.name}`} onPress={() => onRemove(entry.id)} testID={`remove-staged-${entry.id}`} style={({ pressed }) => ({ width: 48, height: 48, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.6 : 1 })}>
              <Svg width={20} height={20} viewBox="0 0 24 24"><Path d="M6 6l12 12M18 6L6 18" fill="none" stroke={C.ink} strokeWidth={2} strokeLinecap="round" /></Svg>
            </Pressable>
          </View>
        );
      })}
    </View>
  );
}

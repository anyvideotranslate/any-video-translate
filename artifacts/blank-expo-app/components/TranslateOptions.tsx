import { Pressable, Text, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import { C, F } from '@/constants/translationStyles';

export const SUBS_FACTOR = 1.25;
export const SUBONLY_FACTOR = 0.5;
export function optionFactor(subtitlesOnly: boolean, addSubtitles: boolean) {
  return subtitlesOnly ? SUBONLY_FACTOR : addSubtitles ? SUBS_FACTOR : 1;
}

const STOPS = Array.from({ length: 11 }, (_, i) => i * 5);

export function TranslateOptions({ subtitlesOnly, onSubtitlesOnly, voiceAvailable, languageName, addSubtitles, onAddSubtitles, originalAudioPercent, onOriginalAudioPercent, disabled, audioOnly = false, subtitleStyleText, onOpenSubtitleStyle }: {
  subtitlesOnly: boolean; onSubtitlesOnly: (b: boolean) => void; voiceAvailable: boolean; languageName: string;
  addSubtitles: boolean; onAddSubtitles: (b: boolean) => void;
  originalAudioPercent: number; onOriginalAudioPercent: (n: number) => void; disabled?: boolean; audioOnly?: boolean;
  /** e.g. "Bottom · Medium"; the row shows whenever subtitles are on. */
  subtitleStyleText?: string; onOpenSubtitleStyle?: () => void;
}) {
  // Audio files are always dubbed: subtitles need a picture to burn into.
  const subs = !audioOnly && (subtitlesOnly || !voiceAvailable);
  const pct = originalAudioPercent;
  const set = (n: number) => onOriginalAudioPercent(Math.max(0, Math.min(50, n)));
  const Seg = ({ on, title, onPress, off, id }: { on: boolean; title: string; onPress: () => void; off?: boolean; id: string }) => (
    <Pressable testID={id} accessibilityRole="radio" accessibilityState={{ checked: on, disabled: !!off }} disabled={off} onPress={onPress}
      style={{ flex: 1, minHeight: 48, borderRadius: 999, paddingVertical: 10, paddingHorizontal: 6, alignItems: 'center', justifyContent: 'center', backgroundColor: on ? C.ink : 'transparent', opacity: off && !on ? 0.5 : 1 }}>
      <Text style={{ fontFamily: F.bold, fontSize: 16, color: on ? C.paper : C.body }}>{title}</Text>
    </Pressable>
  );
  return (
    <View testID="translate-options" style={{ gap: 12 }}>
      <Text style={{ fontFamily: F.bold, fontSize: 16, color: C.body }}>How do you want it?</Text>
      <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', backgroundColor: C.paper, borderRadius: 999, padding: 5, gap: 4 }}>
        <Seg id="opt-dub" on={!subs} title="Dub" off={disabled || !voiceAvailable} onPress={() => onSubtitlesOnly(false)} />
        {!audioOnly && <Seg id="opt-subs-only" on={subs} title="Subtitles only" off={disabled} onPress={() => onSubtitlesOnly(true)} />}
      </View>
      {audioOnly && <Text testID="audio-note" style={{ fontFamily: F.regular, fontSize: 14, color: C.body }}>Audio file: subtitles aren’t available.</Text>}
      {audioOnly && !voiceAvailable && <Text testID="audio-needs-voice" accessibilityRole="alert" style={{ fontFamily: F.medium, fontSize: 14, color: C.alert }}>This audio can only be dubbed, and there is no {languageName} voice yet. Choose a language with a voice to continue.</Text>}
      {!voiceAvailable && !audioOnly && <Text style={{ fontFamily: F.regular, fontSize: 14, color: C.body }}>No voice available for {languageName} yet. You'll get the original audio with translated subtitles.</Text>}
      <View style={{ borderTopWidth: 1, borderTopColor: C.line, paddingTop: 14, gap: 10 }}>
        {!audioOnly && (subs || addSubtitles) && !!onOpenSubtitleStyle && (
          <Pressable testID="subtitle-style-row" accessibilityRole="button" accessibilityLabel={`Subtitle style: ${subtitleStyleText ?? 'Bottom · Medium'}. Change`} disabled={disabled} onPress={onOpenSubtitleStyle}
            style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', minHeight: 44, gap: 6, opacity: pressed || disabled ? 0.6 : 1 })}>
            <Text style={{ flex: 1, fontFamily: F.regular, fontSize: 16, color: C.body }}>Subtitle style: <Text style={{ fontFamily: F.bold, color: C.ink }}>{subtitleStyleText ?? 'Bottom · Medium'}</Text></Text>
            <Svg width={18} height={18} viewBox="0 0 24 24"><Path d="M9 6l6 6-6 6" fill="none" stroke={C.ink} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" /></Svg>
          </Pressable>
        )}
        {!subs ? (
          <>
            {!audioOnly && <Pressable testID="also-subs" accessibilityRole="checkbox" accessibilityState={{ checked: addSubtitles, disabled: !!disabled }} disabled={disabled} onPress={() => onAddSubtitles(!addSubtitles)}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44 }}>
              <View style={{ width: 22, height: 22, borderRadius: 6, borderWidth: 2, borderColor: addSubtitles ? C.ink : '#C9BFB2', backgroundColor: addSubtitles ? C.ink : 'transparent', alignItems: 'center', justifyContent: 'center' }}>
                {addSubtitles && <Svg width={14} height={14} viewBox="0 0 24 24"><Path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke={C.paper} strokeWidth={3.5} strokeLinecap="round" strokeLinejoin="round" /></Svg>}
              </View>
              <Text style={{ flex: 1, fontFamily: F.regular, fontSize: 17, color: C.ink }}>Also add {languageName} subtitles</Text>
            </Pressable>}
            <Text style={{ fontFamily: F.bold, fontSize: 16, color: C.body }}>Original sound <Text style={{ color: C.ink }}>({pct}%)</Text></Text>
            <View testID="original-sound" accessible accessibilityRole="adjustable" accessibilityLabel="Original sound" accessibilityValue={{ min: 0, max: 50, now: pct, text: `${pct}%` }}
              accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
              onAccessibilityAction={(e) => { if (disabled) return; set(pct + (e.nativeEvent.actionName === 'increment' ? 5 : -5)); }}
              style={{ flexDirection: 'row', height: 44, alignItems: 'center' }}>
              {STOPS.map((v, i) => (
                <Pressable key={v} disabled={disabled} onPress={() => set(v)} style={{ flex: 1, height: 44, justifyContent: 'center' }}>
                  <View style={{ height: 8, backgroundColor: v <= pct && pct > 0 ? C.marigold : C.line, borderTopLeftRadius: i === 0 ? 4 : 0, borderBottomLeftRadius: i === 0 ? 4 : 0, borderTopRightRadius: i === 10 ? 4 : 0, borderBottomRightRadius: i === 10 ? 4 : 0 }} />
                  {v === pct && <View style={{ position: 'absolute', alignSelf: 'center', width: 26, height: 26, borderRadius: 13, backgroundColor: C.white, borderWidth: 3, borderColor: C.marigold }} />}
                </Pressable>
              ))}
            </View>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
              <Text style={{ fontFamily: F.regular, fontSize: 13, color: C.body }}>0%</Text>
              <Text style={{ fontFamily: F.regular, fontSize: 13, color: C.body }}>50%</Text>
            </View>
            <Text style={{ fontFamily: pct === 0 ? F.medium : F.regular, fontSize: 14, color: pct === 0 ? C.deepViolet : C.body }}>{pct === 0 ? 'Original sound off' : 'Hear original sound faintly also.'}</Text>
          </>
        ) : (
          <>
            <Text style={{ fontFamily: F.regular, fontSize: 14, color: C.body }}>The video keeps its original sound. Subtitles appear in: <Text style={{ fontFamily: F.bold, color: C.ink }}>{languageName}</Text></Text>
            <Text style={{ fontFamily: F.regular, fontSize: 14, color: C.body }}>Burned into the video, so they play everywhere.</Text>
          </>
        )}
      </View>
    </View>
  );
}

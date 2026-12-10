import { useEffect, useState } from 'react';
import { Image, Modal, Pressable, Text, View } from 'react-native';

import { C, F } from '@/constants/translationStyles';
import { type TokenGetter } from '@/lib/auth';
import { DEFAULT_SUBTITLE_STYLE, type SubtitleStyle } from '@/lib/subtitleStyle';
import { subtitleSampleAsset } from '@/lib/subtitleSamples';


/** Local six-style sample atlas: exact final-renderer text without video reads. */
export function SubtitleStyleSheet({ visible, initial, frameUrl, getToken, languageCode = 'en', onCancel, onApply }: {
  visible: boolean; initial?: SubtitleStyle; frameUrl?: string | null; getToken?: TokenGetter; sampleText?: string; languageCode?: string;
  onCancel: () => void; onApply: (s: SubtitleStyle) => void;
}) {
  const [style, setStyle] = useState<SubtitleStyle>(initial ?? DEFAULT_SUBTITLE_STYLE);
  const [boxW, setBoxW] = useState(320);
  useEffect(() => { if (visible) setStyle(initial ?? DEFAULT_SUBTITLE_STYLE); }, [visible, initial]);
  const pw = boxW, ph = boxW * 9 / 16;
  const column = { small: 0, medium: 1, large: 2 }[style.size];
  const row = style.position === 'middle' ? 1 : 0;
  const Pill = ({ on, label, size, onPress }: { on: boolean; label: string; size?: number; onPress: () => void }) => (
    <Pressable accessibilityRole="radio" accessibilityState={{ checked: on }} onPress={onPress}
      style={{ flex: 1, minHeight: 44, borderRadius: 12, borderWidth: 1.5, borderColor: on ? C.ink : C.line, backgroundColor: on ? C.ink : C.white, alignItems: 'center', justifyContent: 'center' }}>
      <Text style={{ fontFamily: F.bold, fontSize: size ?? 15, color: on ? C.paper : C.ink }}>{label}</Text>
    </Pressable>
  );
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onCancel} statusBarTranslucent>
      <Pressable accessibilityLabel="Close subtitle style" onPress={onCancel} style={{ flex: 1, backgroundColor: 'rgba(27,18,41,0.45)' }} />
      <View accessibilityViewIsModal style={{ backgroundColor: C.paper, borderTopLeftRadius: 26, borderTopRightRadius: 26, paddingHorizontal: 18, paddingTop: 10, paddingBottom: 26, width: '100%', maxWidth: 520, alignSelf: 'center' }}>
        <View style={{ width: 40, height: 5, borderRadius: 3, backgroundColor: '#D9CFC2', alignSelf: 'center', marginBottom: 12 }} />
        <Text accessibilityRole="header" style={{ fontFamily: F.display, fontSize: 18, color: C.ink, marginBottom: 10 }}>Subtitle style</Text>
        <View onLayout={(e) => { const w = Math.round(e.nativeEvent.layout.width); if (w && w !== boxW) setBoxW(w); }}
          style={{ width: '100%', alignItems: 'center', backgroundColor: '#140D20', borderRadius: 14, overflow: 'hidden' }}>
          <View accessibilityLabel="Subtitle sample on a dark-blue background" style={{ width: pw, height: ph, overflow: 'hidden', backgroundColor: '#243560' }}>
            <Image source={subtitleSampleAsset(languageCode)} resizeMode="stretch"
              style={{ position: 'absolute', top: -row * ph, left: -column * pw, width: pw * 3, height: ph * 2 }} />
          </View>
        </View>
        <Text style={{ fontFamily: F.bold, fontSize: 12, letterSpacing: 0.7, color: C.deepViolet, marginTop: 12, marginBottom: 6 }}>POSITION</Text>
        <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', gap: 8 }}>
          <Pill on={style.position === 'bottom'} label="Bottom" onPress={() => setStyle((s) => ({ ...s, position: 'bottom' }))} />
          <Pill on={style.position === 'middle'} label="Middle" onPress={() => setStyle((s) => ({ ...s, position: 'middle' }))} />
        </View>
        <Text style={{ fontFamily: F.bold, fontSize: 12, letterSpacing: 0.7, color: C.deepViolet, marginTop: 12, marginBottom: 6 }}>SIZE</Text>
        <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', gap: 8 }}>
          <Pill on={style.size === 'small'} label="Small" size={12} onPress={() => setStyle((s) => ({ ...s, size: 'small' }))} />
          <Pill on={style.size === 'medium'} label="Medium" size={15} onPress={() => setStyle((s) => ({ ...s, size: 'medium' }))} />
          <Pill on={style.size === 'large'} label="Large" size={19} onPress={() => setStyle((s) => ({ ...s, size: 'large' }))} />
        </View>
        <Pressable testID="use-subtitle-style" accessibilityRole="button" onPress={() => onApply(style)}
          style={({ pressed }) => ({ marginTop: 16, minHeight: 46, borderRadius: 23, backgroundColor: C.marigold, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.75 : 1 })}>
          <Text style={{ fontFamily: F.bold, fontSize: 16, color: C.ink }}>Use this style</Text>
        </Pressable>
      </View>
    </Modal>
  );
}

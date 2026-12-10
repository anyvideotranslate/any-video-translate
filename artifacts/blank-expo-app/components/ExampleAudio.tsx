import { useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';
import { useEffect } from 'react';
import { Pressable, Text, View } from 'react-native';

import { C, F } from '@/constants/translationStyles';

export function ExampleAudio() {
  const original = useAudioPlayer(require('../assets/audio/example-original.wav'));
  const translated = useAudioPlayer(require('../assets/audio/example-translated.wav'));
  const originalStatus = useAudioPlayerStatus(original);
  const translatedStatus = useAudioPlayerStatus(translated);
  useEffect(() => () => { original.pause(); translated.pause(); }, [original, translated]);
  const toggle = (which: 'original' | 'translated') => {
    const player = which === 'original' ? original : translated;
    const other = which === 'original' ? translated : original;
    const playing = which === 'original' ? originalStatus.playing : translatedStatus.playing;
    other.pause();
    if (playing) player.pause();
    else { if (player.currentTime >= player.duration && player.duration > 0) void player.seekTo(0); player.play(); }
  };
  return (
    <View style={{ paddingHorizontal: 27, paddingTop: 22, paddingBottom: 40 }}>
      <View style={{ borderWidth: 1, borderColor: C.border, borderRadius: 20, padding: 20 }}>
        <Text style={{ fontFamily: F.mono, fontSize: 11, letterSpacing: 1.4, color: C.deepViolet }}>A SOUND PREVIEW</Text>
        <Text style={{ fontFamily: F.display, fontSize: 23, color: C.ink, marginTop: 10 }}>Hear the idea.</Text>
        <Text style={{ fontFamily: F.regular, color: C.grey, fontSize: 13, lineHeight: 20, marginTop: 8 }}>These are placeholder tones to preview the player, not real speech or a translation.</Text>
        {([
          ['original', 'Original · placeholder tone', originalStatus.playing],
          ['translated', 'Translated · placeholder tone', translatedStatus.playing],
        ] as const).map(([id, label, playing]) => <Pressable key={id} accessibilityRole="button" accessibilityLabel={`${playing ? 'Pause' : 'Play'} ${label}`} onPress={() => toggle(id)} style={{ flexDirection: 'row', alignItems: 'center', minHeight: 54, borderRadius: 14, backgroundColor: C.greyMist, paddingHorizontal: 14, marginTop: 10, gap: 12 }}>
          <Text style={{ color: C.violet, fontFamily: F.bold, fontSize: 17, width: 19 }}>{playing ? 'Ⅱ' : '▶'}</Text>
          <Text style={{ color: C.ink, fontFamily: F.medium, fontSize: 13, flex: 1 }}>{label}</Text>
        </Pressable>)}
      </View>
    </View>
  );
}
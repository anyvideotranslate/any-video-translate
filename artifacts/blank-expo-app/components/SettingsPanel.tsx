import { BuildLabel } from '@/components/BuildLabel';
import { AuthDiagnosticPanel } from '@/components/AuthDiagnosticPanel';
import { Pressable, ScrollView, Text, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import { C, F } from '@/constants/translationStyles';
import type { AudioMode } from '@/lib/translation';

const options: { mode: AudioMode; label: string; detail: string }[] = [
  { mode: 'mute', label: 'Muted', detail: 'Hear only the translated voice.' },
  { mode: 'overlay', label: 'Softly underneath', detail: 'Keep the original sound quietly in the background.' },
];

export function SettingsPanel({ onBack, languageName, audioMode, preferencesReady, onPickLanguage, onAudioModeChange }: {
  onBack?: () => void;
  languageName: string;
  audioMode: AudioMode;
  preferencesReady: boolean;
  onPickLanguage: () => void;
  onAudioModeChange: (mode: AudioMode) => void;
}) {
  const dim = preferencesReady ? 1 : 0.55;
  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ flexGrow: 1, width: '100%', maxWidth: 520, alignSelf: 'center', paddingHorizontal: 16, paddingTop: onBack ? 10 : 18, paddingBottom: 28, gap: 16 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
        {onBack ? <Pressable accessibilityRole="button" accessibilityLabel="Back to previous screen" onPress={onBack} style={{ width: 48, height: 48, justifyContent: 'center', alignItems: 'center' }}>
          <Svg width={24} height={24} viewBox="0 0 24 24"><Path d="M19 12H5m7-7-7 7 7 7" fill="none" stroke={C.ink} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" /></Svg>
        </Pressable> : null}
        <Text accessibilityRole="header" style={{ flex: 1, paddingHorizontal: onBack ? 0 : 4, fontFamily: F.display, fontSize: 30, letterSpacing: -0.45, color: C.ink }}>Settings</Text>
      </View>

      <View style={{ gap: 6 }}>
        <Text accessibilityRole="header" style={{ paddingHorizontal: 6, fontFamily: F.medium, fontSize: 12, letterSpacing: 0.96, color: C.grey }}>PREFERENCES</Text>
        <View style={{ borderRadius: 20, backgroundColor: C.white, overflow: 'hidden' }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Default Translation Language, ${preferencesReady ? languageName : 'loading'}`}
            accessibilityState={{ disabled: !preferencesReady }}
            aria-disabled={!preferencesReady}
            disabled={!preferencesReady}
            onPress={onPickLanguage}
            testID="settings-language"
            style={{ minHeight: 60, paddingHorizontal: 16, paddingVertical: 8, flexDirection: 'row', alignItems: 'center', gap: 12, opacity: dim }}
          >
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={{ fontFamily: F.regular, fontSize: 16, color: C.ink }}>Default Translation Language</Text>
              <Text numberOfLines={1} style={{ fontFamily: F.regular, fontSize: 14, color: C.grey }}>{preferencesReady ? languageName : 'Loading…'}</Text>
            </View>
            <Svg width={16} height={16} viewBox="0 0 24 24"><Path d="M9 6l6 6-6 6" fill="none" stroke={C.grey} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" /></Svg>
          </Pressable>
        </View>
      </View>

      <View style={{ gap: 6 }} accessibilityRole="radiogroup" accessibilityLabel="Original sound">
        <Text accessibilityRole="header" style={{ paddingHorizontal: 6, fontFamily: F.medium, fontSize: 12, letterSpacing: 0.96, color: C.grey }}>ORIGINAL SOUND</Text>
        <View style={{ borderRadius: 20, backgroundColor: C.white, overflow: 'hidden' }}>
          {options.map(({ mode, label, detail }, i) => {
            const checked = audioMode === mode;
            return (
              <Pressable
                key={mode}
                accessibilityRole="radio"
                accessibilityLabel={label}
                accessibilityHint={detail}
                 accessibilityState={{ checked, disabled: !preferencesReady }}
                aria-checked={checked}
                 aria-disabled={!preferencesReady}
                disabled={!preferencesReady}
                onPress={() => onAudioModeChange(mode)}
                testID={`audio-mode-${mode}`}
                style={{ minHeight: 64, paddingHorizontal: 16, paddingVertical: 10, flexDirection: 'row', alignItems: 'center', gap: 12, borderTopWidth: i ? 1 : 0, borderTopColor: C.line, backgroundColor: checked ? C.mist : C.white, opacity: dim }}
              >
                <View style={{ width: 24, height: 24, borderRadius: 12, borderWidth: 2, borderColor: checked ? C.ink : C.grey, alignItems: 'center', justifyContent: 'center' }}>
                  {checked ? <View style={{ width: 12, height: 12, borderRadius: 6, backgroundColor: C.ink }} /> : null}
                </View>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={{ fontFamily: F.bold, fontSize: 16, color: C.ink }}>{label}</Text>
                  <Text style={{ fontFamily: F.regular, fontSize: 14, color: C.grey, marginTop: 1 }}>{detail}</Text>
                </View>
              </Pressable>
            );
          })}
        </View>
      </View>

      <View style={{ gap: 6 }}>
        <Text accessibilityRole="header" style={{ paddingHorizontal: 6, fontFamily: F.medium, fontSize: 12, letterSpacing: 0.96, color: C.grey }}>SUBTITLES</Text>
        <View style={{ borderRadius: 20, backgroundColor: C.white, padding: 16, gap: 8 }}>
          <View style={{ minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={{ fontFamily: F.regular, fontSize: 16, color: C.ink }}>Subtitles</Text>
              <Text style={{ fontFamily: F.regular, fontSize: 14, color: C.grey }}>Off · Coming soon</Text>
            </View>
            <View
              testID="settings-subtitles"
              accessible
              accessibilityRole="switch"
              accessibilityLabel="Subtitles, off, coming soon"
              accessibilityState={{ checked: false, disabled: true }}
              aria-checked={false}
              aria-disabled
              style={{ width: 48, height: 30, borderRadius: 15, padding: 3, backgroundColor: '#D9CFC2', opacity: 0.6, justifyContent: 'center' }}
            >
              <View style={{ width: 24, height: 24, borderRadius: 12, backgroundColor: C.white }} />
            </View>
          </View>
          <Text style={{ fontFamily: F.regular, fontSize: 13, lineHeight: 20, color: C.grey }}>Subtitle support is not yet available.</Text>
        </View>
      </View>

      <Text style={{ fontFamily: F.regular, fontSize: 13, lineHeight: 20, color: C.grey, paddingHorizontal: 6 }}>
        Saved on this device and used for your next translation. Original sound is chosen here, not when you confirm a video.
      </Text>
      <AuthDiagnosticPanel />
      <BuildLabel />
    </ScrollView>
  );
}

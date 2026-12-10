import { Pressable, ScrollView, Text, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import Logo from '@/avt-design/logo.svg';
import { C, F } from '@/constants/translationStyles';
import type { AudioMode } from '@/lib/translation';
import { CreditsPanel } from '@/components/CreditsPanel';

export type InfoPage = 'Home' | 'Account' | 'Credits' | 'Settings' | 'Help' | 'Privacy' | 'Terms';

export function BrandLogo() {
  return <Logo width={36} height={36} accessibilityLabel="Any Video Translate logo" />;
}

export function BrandHeader({ onBack }: { onBack?: () => void }) {
  return (
    <View style={{ minHeight: 66, marginTop: 8, flexDirection: 'row', alignItems: 'center', gap: 7 }}>
      {onBack && <Pressable accessibilityRole="button" accessibilityLabel="Back to previous screen" onPress={onBack} style={{ width: 42, height: 48, alignItems: 'flex-start', justifyContent: 'center' }}>
        <Svg width={24} height={24} viewBox="0 0 24 24"><Path d="M19 12H5m7-7-7 7 7 7" fill="none" stroke={C.ink} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></Svg>
      </Pressable>}
      <BrandLogo />
      <Text style={{ flex: 1, color: C.ink, fontFamily: F.bold, fontSize: 13, letterSpacing: -0.35 }} numberOfLines={1}>Any Video Translate</Text>
    </View>
  );
}

const panelCopy: Record<Exclude<InfoPage, 'Home'>, { heading: string; body: string }> = {
  Account: { heading: 'Your account', body: 'Sign in to keep minutes linked to your account.' },
  Credits: { heading: 'Minutes', body: '' },
  Settings: { heading: 'Make it yours', body: 'Choose how the original sound plays alongside translated speech. This setting is saved on this device.' },
  Help: { heading: 'Here to help', body: 'Add a video or voice note, pick a language, then listen to the result. You can add more files while one is translating. If a file cannot be opened, try another audio or video format.' },
  Privacy: { heading: 'Your privacy', body: 'The app uploads the files you choose for translation. Finished files remain on the server for up to 24 hours after completion, or until you remove them with X. A full privacy policy is not available in this build.' },
  Terms: { heading: 'Terms of use', body: 'Terms of use are not available in this build. Please do not rely on this screen as a legal agreement.' },
};

export function InfoPanel({ page, onBack, audioMode, onAudioModeChange, accountEmail, onSignIn, onSignOut, onPurchased }: {
  page: Exclude<InfoPage, 'Home'>;
  onBack: () => void;
  audioMode: AudioMode;
  onAudioModeChange: (mode: AudioMode) => void;
  accountEmail?: string | null;
  onSignIn?: () => void;
  onSignOut?: () => void;
  onPurchased?: () => void;
}) {
  if (page === 'Credits') {
    return (
      <ScrollView contentContainerStyle={{ flexGrow: 1, paddingBottom: 24, width: '100%', maxWidth: 520, alignSelf: 'center' }}>
        <CreditsPanel onSignIn={onSignIn} onBack={onBack} onPurchased={onPurchased} />
      </ScrollView>
    );
  }
  const content = panelCopy[page];
  return (
    <ScrollView contentContainerStyle={{ flexGrow: 1, paddingHorizontal: 27, paddingBottom: 36, width: '100%', maxWidth: 520, alignSelf: 'center' }}>
      <BrandHeader onBack={onBack} />
      <View style={{ paddingTop: 65 }}>
        <Text style={{ color: C.deepViolet, fontFamily: F.mono, fontSize: 11, letterSpacing: 1.5, textTransform: 'uppercase' }}>{page}</Text>
        <Text style={{ color: C.ink, fontFamily: F.display, fontSize: 40, lineHeight: 49, marginTop: 16 }}>{content.heading}</Text>
        {content.body ? <Text style={{ color: C.body, fontFamily: F.regular, fontSize: 16, lineHeight: 27, marginTop: 18 }}>{content.body}</Text> : null}
        {page === 'Account' && (
          <View style={{ backgroundColor: C.mist, borderRadius: 20, padding: 22, marginTop: 27 }}>
            <Text style={{ color: C.ink, fontFamily: F.bold, fontSize: 16 }}>{accountEmail || 'Not signed in'}</Text>
            <Text style={{ color: C.body, fontFamily: F.regular, fontSize: 14, lineHeight: 22, marginTop: 8 }}>
              {accountEmail ? 'Your account keeps your minutes available across devices.' : 'Sign in or create an account to receive and keep minutes.'}
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={accountEmail ? onSignOut : onSignIn}
              style={{ minHeight: 50, paddingHorizontal: 18, borderRadius: 25, backgroundColor: accountEmail ? C.paper : C.violet, alignSelf: 'flex-start', justifyContent: 'center', marginTop: 18 }}
            >
              <Text style={{ color: accountEmail ? C.ink : C.paper, fontFamily: F.bold, fontSize: 14 }}>{accountEmail ? 'Sign out' : 'Sign in or create account'}</Text>
            </Pressable>
          </View>
        )}
        {page === 'Settings' && (
          <View style={{ marginTop: 32 }}>
            <Text style={{ color: C.deepViolet, fontFamily: F.mono, fontSize: 11, letterSpacing: 1.5 }}>ORIGINAL AUDIO</Text>
            {([
              { mode: 'mute', label: 'Mute Original Audio', detail: 'Hear only the translated voice.' },
              { mode: 'overlay', label: 'Overlay Original Audio', detail: 'Keep the original sound softly underneath.' },
            ] as const).map(({ mode, label, detail }) => {
              const checked = audioMode === mode;
              return (
                <Pressable
                  key={mode}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked }}
                  accessibilityLabel={label}
                  testID={`audio-mode-${mode}`}
                  onPress={() => onAudioModeChange(mode)}
                  style={{ flexDirection: 'row', alignItems: 'center', minHeight: 80, gap: 14, padding: 15, marginTop: 12, borderWidth: 1.5, borderRadius: 18, borderColor: checked ? C.violet : C.border, backgroundColor: checked ? C.activeMist : C.paper }}
                >
                  <View style={{ width: 24, height: 24, borderWidth: 2, borderRadius: 6, borderColor: checked ? C.violet : C.grey, backgroundColor: checked ? C.violet : C.paper, alignItems: 'center', justifyContent: 'center' }}>
                    {checked && <Text style={{ color: C.paper, fontFamily: F.bold, fontSize: 15, lineHeight: 20 }}>✓</Text>}
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={{ color: C.ink, fontFamily: F.bold, fontSize: 15 }}>{label}</Text>
                    <Text style={{ color: C.body, fontFamily: F.regular, fontSize: 13, marginTop: 3 }}>{detail}</Text>
                  </View>
                </Pressable>
              );
            })}
            <Text style={{ color: C.grey, fontFamily: F.regular, fontSize: 12, lineHeight: 19, marginTop: 14 }}>Select one option. Changes apply to your next translation.</Text>
          </View>
        )}
      </View>
    </ScrollView>
  );
}

import { useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { GoogleSignInButton } from './GoogleSignInButton';
import { C, F } from '@/constants/translationStyles';

type Props = {
  visible: boolean;
  onContinueGuest: () => void;
  onEmail: () => void;
  onSignedIn: () => void;
};

export function WelcomeBackSheet({ visible, onContinueGuest, onEmail, onSignedIn }: Props) {
  const insets = useSafeAreaInsets();
  const [busy, setBusy] = useState(false);
  return (
    <Modal visible={visible} transparent animationType="slide" statusBarTranslucent
      onRequestClose={() => { if (!busy) onContinueGuest(); }}>
      <View style={s.backdrop}>
        <View style={[s.sheet, { paddingBottom: 24 + insets.bottom }]} accessibilityViewIsModal>
          <View style={s.handle} />
          <Text accessibilityRole="header" style={s.title}>Welcome back</Text>
          <GoogleSignInButton visible={visible} primary onSuccess={onSignedIn} onBusyChange={setBusy}
            friendlyRetry />
          <Pressable onPress={onEmail} disabled={busy} accessibilityRole="button" style={s.email}>
            <Text style={s.emailText}>Sign in with email</Text>
          </Pressable>
          <Pressable onPress={onContinueGuest} disabled={busy} accessibilityRole="button" style={s.guest}>
            <Text style={s.guestText}>Continue without signing in</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

const s = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(25,16,28,0.4)', justifyContent: 'flex-end' },
  sheet: { backgroundColor: C.paper, borderTopLeftRadius: 28, borderTopRightRadius: 28, padding: 24 },
  handle: { width: 36, height: 4, borderRadius: 2, backgroundColor: C.line, alignSelf: 'center', marginBottom: 24 },
  title: { fontFamily: F.display, color: C.ink, fontSize: 30, textAlign: 'center', marginBottom: 26 },
  email: { minHeight: 52, justifyContent: 'center', alignItems: 'center', borderWidth: 1, borderColor: C.line, borderRadius: 14, marginTop: 12 },
  emailText: { fontFamily: F.bold, color: C.ink, fontSize: 15 },
  guest: { padding: 16, alignItems: 'center', marginTop: 8 },
  guestText: { fontFamily: F.regular, color: C.body, fontSize: 13, textDecorationLine: 'underline' },
});

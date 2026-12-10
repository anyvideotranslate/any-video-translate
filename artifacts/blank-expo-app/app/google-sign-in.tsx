import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useAuth } from '@clerk/expo';

import { GoogleSignInButton } from '@/components/GoogleSignInButton';
import { C, F } from '@/constants/translationStyles';

// The embedded preview opens this same-origin page in a standalone browser tab.
// Its normal redirect flow and /sso-callback own authentication from here.
export default function GoogleSignInPage() {
  const router = useRouter();
  const { isLoaded, isSignedIn } = useAuth();

  return (
    <View style={{ flex: 1, justifyContent: 'center', padding: 28, backgroundColor: C.paper }}>
      <View style={{ width: '100%', maxWidth: 460, alignSelf: 'center' }}>
        <Text style={{ color: C.deepViolet, fontFamily: F.mono, fontSize: 11, letterSpacing: 1.5 }}>
          ANY VIDEO TRANSLATE
        </Text>
        <Text style={{ color: C.ink, fontFamily: F.display, fontSize: 34, marginTop: 16 }}>
          {isSignedIn ? 'You’re already signed in' : 'Continue with Google'}
        </Text>
        <Text style={{ color: C.body, fontFamily: F.regular, fontSize: 15, lineHeight: 24, marginTop: 14 }}>
          {isSignedIn
            ? 'Your account is available in this browser tab. Continue to the app to use it.'
            : 'Google sign-in runs outside the embedded phone preview. Continue below, then return to the app automatically after signing in.'}
        </Text>
        {!isLoaded ? (
          <ActivityIndicator color={C.violet} style={{ marginTop: 24 }} />
        ) : !isSignedIn ? (
          <GoogleSignInButton visible onSuccess={() => router.replace('/')} />
        ) : null}
        <Pressable
          accessibilityRole="button"
          onPress={() => router.replace('/')}
          style={{ minHeight: 48, alignItems: 'center', justifyContent: 'center', marginTop: 18 }}
        >
          <Text style={{ color: C.deepViolet, fontFamily: F.bold, fontSize: 15 }}>
            {isSignedIn ? 'Continue to the app' : 'Back to the app / use email'}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}
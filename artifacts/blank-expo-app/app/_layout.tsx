import React, { useEffect } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { useFonts } from 'expo-font';
import { AnekLatin_400Regular, AnekLatin_500Medium, AnekLatin_600SemiBold, AnekLatin_700Bold } from '@expo-google-fonts/anek-latin';
import { AnekTamil_400Regular, AnekTamil_700Bold } from '@expo-google-fonts/anek-tamil';
import { AnekDevanagari_400Regular, AnekDevanagari_700Bold } from '@expo-google-fonts/anek-devanagari';
import { AnekMalayalam_400Regular, AnekMalayalam_700Bold } from '@expo-google-fonts/anek-malayalam';
import { AnekTelugu_400Regular, AnekTelugu_700Bold } from '@expo-google-fonts/anek-telugu';
import { AnekKannada_400Regular, AnekKannada_700Bold } from '@expo-google-fonts/anek-kannada';
import { AnekBangla_400Regular, AnekBangla_700Bold } from '@expo-google-fonts/anek-bangla';
import { AnekGujarati_400Regular, AnekGujarati_700Bold } from '@expo-google-fonts/anek-gujarati';
import { AnekGurmukhi_400Regular, AnekGurmukhi_700Bold } from '@expo-google-fonts/anek-gurmukhi';
import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import Constants from 'expo-constants';
import { ClerkProvider } from '@clerk/expo';
import { tokenCache } from '@clerk/expo/token-cache';
import { C, F } from '@/constants/translationStyles';
import { Text, View } from 'react-native';

// Prevent the splash screen from auto-hiding before asset loading is complete.
SplashScreen.preventAutoHideAsync();

const queryClient = new QueryClient();
function scopedTestCache(cache: NonNullable<typeof tokenCache>) {
  return {
    getToken: (key: string) => cache.getToken(`avt_unpublished_${key}`),
    saveToken: (key: string, value: string) => cache.saveToken(`avt_unpublished_${key}`, value),
    clearToken: async (key: string) => { await cache.clearToken?.(`avt_unpublished_${key}`); },
  };
}
const developmentTestCache = tokenCache ? scopedTestCache(tokenCache) : undefined;

function RootLayoutNav() {
  return (
    <Stack screenOptions={{ headerBackTitle: 'Back' }}>
      <Stack.Screen name="index" options={{ headerShown: false }} />
      <Stack.Screen name="google-sign-in" options={{ headerShown: false }} />
    </Stack>
  );
}

export default function RootLayout() {
  const [fontsLoaded, fontError] = useFonts({
    AnekLatin_400Regular, AnekLatin_500Medium, AnekLatin_600SemiBold, AnekLatin_700Bold,
    AnekTamil_400Regular, AnekTamil_700Bold, AnekDevanagari_400Regular, AnekDevanagari_700Bold,
    AnekMalayalam_400Regular, AnekMalayalam_700Bold, AnekTelugu_400Regular, AnekTelugu_700Bold,
    AnekGujarati_400Regular, AnekGujarati_700Bold, AnekGurmukhi_400Regular, AnekGurmukhi_700Bold,
    AnekLatin_SemiExpandedBold: require('../assets/fonts/AnekLatin-SemiExpanded-Bold.ttf'),
    AnekKannada_400Regular, AnekKannada_700Bold, AnekBangla_400Regular, AnekBangla_700Bold,
  });

  useEffect(() => {
    if (fontsLoaded || fontError) {
      SplashScreen.hideAsync();
    }
  }, [fontsLoaded, fontError]);

  if (!fontsLoaded && !fontError) return null;

  const clerkPublishableKey =
    Constants.expoConfig?.extra?.clerkPublishableKey ??
    process.env.EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY ??
    '';

  if (!clerkPublishableKey) {
    return (
      <SafeAreaProvider>
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 28, backgroundColor: C.paper }}>
          <Text style={{ color: C.ink, fontFamily: F.bold, fontSize: 20, textAlign: 'center' }}>Sign-in configuration unavailable</Text>
          <Text style={{ color: C.body, fontFamily: F.regular, fontSize: 15, lineHeight: 23, textAlign: 'center', marginTop: 12 }}>
            The Clerk publishable key was not included in this app build. Rebuild the Expo app with its configured Clerk key.
          </Text>
        </View>
      </SafeAreaProvider>
    );
  }

  return (
    <SafeAreaProvider>
      <ErrorBoundary>
        <ClerkProvider
          publishableKey={clerkPublishableKey}
          proxyUrl={Constants.expoConfig?.extra?.unpublishedTestBuild ? undefined : Constants.expoConfig?.extra?.clerkProxyUrl ?? process.env.EXPO_PUBLIC_CLERK_PROXY_URL}
          tokenCache={Constants.expoConfig?.extra?.unpublishedTestBuild ? developmentTestCache : tokenCache}
        >
          <QueryClientProvider client={queryClient}>
            <GestureHandlerRootView style={{ flex: 1 }}>
              <KeyboardProvider>
                <RootLayoutNav />
              </KeyboardProvider>
            </GestureHandlerRootView>
          </QueryClientProvider>
        </ClerkProvider>
      </ErrorBoundary>
    </SafeAreaProvider>
  );
}

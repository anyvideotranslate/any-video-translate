import AsyncStorage from '@react-native-async-storage/async-storage';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';

// Installation-wide, deliberately not versioned or keyed by account.
export const ONBOARDING_SEEN_KEY = 'avt.android.onboarding.seen';

export function useAndroidOnboarding(authLoaded: boolean, signedIn: boolean) {
  const [ready, setReady] = useState(Platform.OS !== 'android');
  const [sessionVisible, setSessionVisible] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bypassed = useRef(false);
  const persist = useCallback(() => {
    void AsyncStorage.setItem(ONBOARDING_SEEN_KEY, '1').then(() => setError(null)).catch(() => {
      setError('Your first-launch preference could not be saved. Onboarding may appear again when you reopen the app.');
    });
  }, []);
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    let active = true;
    void AsyncStorage.getItem(ONBOARDING_SEEN_KEY).then(value => {
      if (active) setSessionVisible(value !== '1' && !bypassed.current);
    }).catch(() => {
      if (active) {
        setError('Your first-launch preference could not be read.');
        setSessionVisible(!bypassed.current);
      }
    }).finally(() => { if (active) setReady(true); });
    return () => { active = false; };
  }, []);
  const finish = useCallback(() => {
    if (Platform.OS !== 'android') return;
    bypassed.current = true;
    setSessionVisible(false);
    persist();
  }, [persist]);
  useEffect(() => {
    if (Platform.OS === 'android' && authLoaded && signedIn) finish();
  }, [authLoaded, signedIn, finish]);
  return {
    ready, error, onViewed: persist, finish,
    visible: Platform.OS === 'android' && ready && authLoaded && !signedIn && sessionVisible,
  };
}

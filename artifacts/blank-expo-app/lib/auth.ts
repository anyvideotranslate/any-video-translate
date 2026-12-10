import { useCallback, useRef } from 'react';
import * as Application from 'expo-application';
import { Platform } from 'react-native';
import { withDeadline } from '@/lib/requestDeadline';

export type TokenGetter = () => Promise<string | null>;

export function useStableTokenGetter(getToken: TokenGetter): TokenGetter {
  const getTokenRef = useRef(getToken);
  getTokenRef.current = getToken;
  return useCallback(() => getTokenRef.current(), []);
}

export async function bearerHeaders(getToken: TokenGetter): Promise<Record<string, string>> {
  const token = await withDeadline(getToken(), 20_000, 'Sign-in verification took too long. Please try again.');
  if (!token) throw new Error('Sign in to continue. Your translation and minutes are linked to your account.');
  const id=Platform.OS==='android'?Application.getAndroidId():null;
  const device:Record<string,string>=id?{'X-Trial-Device':id}:{};
  if (token.startsWith('avtguest.')) return { ...device, 'X-Guest-Token': token, 'X-Billing-Unit-Version': '2' };
  return { ...device, Authorization: `Bearer ${token}`, 'X-Billing-Unit-Version': '2' };
}
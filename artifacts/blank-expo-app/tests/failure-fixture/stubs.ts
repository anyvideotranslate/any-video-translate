// Fixture-only stand-ins. Never used by the app build; real auth stays in the app.
export const useAuth = () => ({ isLoaded: true, isSignedIn: true, userId: 'fixture-user', getToken: async () => 'fixture-token' });
export const useTranslationTokenGetter = (getToken: () => Promise<string | null>) => getToken;
export class File { constructor(public uri: string) {} get size() { return 0; } }
export const UploadType = { MULTIPART: 1 };
// expo-linear-gradient stand-in for the fixture only: same props, first color as a flat background.
import { createElement } from 'react';
import { View } from 'react-native';
export const LinearGradient = ({ colors, style, children }: { colors: string[]; style?: object; children?: unknown }) =>
  createElement(View, { style: [style, { backgroundColor: colors[1] ?? colors[0] }] }, children as never);
export const nativeApplicationVersion = 'fixture'; export const applicationId = 'fixture';

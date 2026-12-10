import { Text } from 'react-native';
import * as Application from 'expo-application';
import Constants from 'expo-constants';
import { C, F } from '@/constants/translationStyles';

export function BuildLabel() {
  const version = Application.nativeApplicationVersion ?? Constants.expoConfig?.version ?? '1.0.3';
  const build = Application.nativeBuildVersion ?? String(Constants.expoConfig?.android?.versionCode ?? 'preview');
  return <Text testID="app-build-label" style={{ textAlign: 'center', fontFamily: F.regular, fontSize: 12, color: C.grey, paddingVertical: 12 }}>v{version} (build {build}){Constants.expoConfig?.extra?.unpublishedTestBuild ? '\nTest server · development accounts' : ''}</Text>;
}

import { useState } from 'react';
import { Alert, Pressable, Share, Text } from 'react-native';
import Constants from 'expo-constants';
import { translationDiagnosticReport } from '@/lib/translationDiagnostics';
import { C, F } from '@/constants/translationStyles';

export function TranslationDiagnosticsButton() {
  const [busy, setBusy] = useState(false);
  if (Constants.expoConfig?.extra?.unpublishedTestBuild !== true) return null;
  return <Pressable accessibilityRole="button" disabled={busy} testID="share-translation-diagnostics"
    style={{ padding: 16, alignItems: 'center' }}
    onPress={() => {
      setBusy(true);
      void translationDiagnosticReport().then(message => Share.share({ title: 'Build 18 diagnostics', message }))
        .catch(() => Alert.alert('Could not share diagnostics', 'Please try again.'))
        .finally(() => setBusy(false));
    }}>
    <Text style={{ fontFamily: F.medium, color: C.deepViolet }}>{busy ? 'Preparing diagnostic log…' : 'Share build 18 diagnostics'}</Text>
  </Pressable>;
}

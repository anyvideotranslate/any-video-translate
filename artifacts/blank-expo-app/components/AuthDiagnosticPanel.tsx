import { useEffect, useState } from 'react';
import { Pressable, Share, Text, View } from 'react-native';
import { readAuthDiagnostics, flushAuthDiagnostics } from '@/lib/authDiagnostics';
import { C, F } from '@/constants/translationStyles';

export function AuthDiagnosticPanel() {
  const [records, setRecords] = useState<Awaited<ReturnType<typeof readAuthDiagnostics>>>([]);
  useEffect(() => { void readAuthDiagnostics().then(setRecords); void flushAuthDiagnostics(); }, []);
  if (!records.length) return null;
  return <View style={{ padding: 16, gap: 8 }}>
    <Text style={{ fontFamily: F.bold, color: C.ink }}>Sign-in diagnostics</Text>
    <Text style={{ fontFamily: F.regular, color: C.grey }}>Tap a reference to share its error codes and step. No tokens, email addresses or account details are included.</Text>
    {records.slice().reverse().map(record => <Pressable accessibilityRole="button" key={record.reference}
      onPress={() => { void Share.share({ message: JSON.stringify(record, null, 2) }); }} style={{ paddingVertical: 10 }}>
      <Text style={{ fontFamily: F.medium, color: C.deepViolet }}>{record.reference}</Text>
      <Text style={{ fontFamily: F.regular, color: C.grey }}>{record.step} · {record.oauthStatus} · {record.clerkCodes.join(', ')}</Text>
    </Pressable>)}
  </View>;
}

import { useState, useRef, useEffect } from 'react';
import { View, Text, TextInput, Pressable } from 'react-native';
import { useAuth } from '@clerk/expo';
import { bearerHeaders } from '@/lib/auth';
import { apiBase, messageFromResponse } from '@/lib/translation';
import { notifyMinutesChanged } from '@/lib/credits';
export default function TesterCodeForm() {
  const {getToken,userId} = useAuth();
  const currentOwner = useRef(userId); currentOwner.current = userId;
  const [code,setCode] = useState(''), [message,setMessage] = useState(''), [busy,setBusy] = useState(false);
  useEffect(() => {setCode('');setMessage('');setBusy(false);}, [userId]);
  async function redeem() {
    if (busy || !code.trim() || !userId) return;
    const owner = userId;
    setBusy(true); setMessage('');
    try {
      const headers = await bearerHeaders(getToken);
      if (currentOwner.current !== owner) return;
      const response = await fetch(`${apiBase().replace(/\/translation\/?$/, '')}/credits/redeem-tester`,
        {method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({code,expectedUserId:owner})});
      const text = await response.text();
      if (currentOwner.current !== owner) return;
      if (!response.ok) throw new Error(messageFromResponse(text) ?? 'Code could not be checked.');
      const result = JSON.parse(text);
      setMessage(result.redeemed ? '30:00 tester bonus added. Expires in 30 days.' : 'Already redeemed. No second grant.');
      setCode(''); notifyMinutesChanged();
    } catch (error) { if(currentOwner.current===owner)setMessage(error instanceof Error ? error.message : 'Code could not be checked.'); }
    finally { if(currentOwner.current===owner)setBusy(false); }
  }
  return <View style={{padding:16,gap:10}}>
    <Text>Redeem a tester code</Text>
    <TextInput accessibilityLabel="Tester code" value={code} onChangeText={setCode} maxLength={80}
      autoCapitalize="characters" style={{backgroundColor:'#fff',padding:12,borderRadius:8}} />
    <Pressable accessibilityRole="button" disabled={busy || !code.trim()} onPress={redeem} style={{padding:12}}>
      <Text>{busy ? 'Checking…' : 'Redeem code'}</Text>
    </Pressable>
    {!!message && <Text accessibilityRole="alert">{message}</Text>}
  </View>;
}

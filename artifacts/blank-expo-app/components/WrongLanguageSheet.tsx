import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import { C, F } from '@/constants/translationStyles';
import { LANGUAGES } from '@/languages';
import { bearerHeaders, type TokenGetter } from '@/lib/auth';
import { apiBase } from '@/lib/translation';
import { boundedFetch, withTimeout } from '@/lib/subtitleStyle';

/**
 * Same contract as the website: POST /jobs/{id}/correct {source_lang} once per video,
 * free redo; returns the replacement {job_id}. Never retried automatically.
 */
export function WrongLanguageSheet({ visible, jobId, detectedName, getToken, isCurrentOwner, onClose, onCorrected }: {
  visible: boolean; jobId: string; detectedName: string | null; getToken: TokenGetter;
  isCurrentOwner: () => boolean; onClose: () => void; onCorrected: (newJobId: string, sourceCode: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [src, setSrc] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { if (visible) { setQuery(''); setSrc(''); setError(null); } }, [visible, jobId]);
  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    return LANGUAGES.filter((l) => !q || l.name.toLowerCase().includes(q) || (l.native ?? '').toLowerCase().includes(q) || l.code.toLowerCase().startsWith(q));
  }, [query]);
  const submit = async () => {
    if (!src || busy) return;
    setBusy(true); setError(null);
    try {
      const headers = await withTimeout(bearerHeaders(getToken), 20_000, 'Sign in again and retry.');
      if (!isCurrentOwner()) throw new Error('Your account changed. Nothing was changed.');
      const r = await boundedFetch(`${apiBase()}/jobs/${encodeURIComponent(jobId)}/correct`, {
        method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ source_lang: src }),
      }, 30_000, 'The server did not answer in time. Check the Library before trying again.');
      let body: { job_id?: string; error?: string; detail?: string } = {};
      try { body = await r.json(); } catch { /* empty */ }
      if (!r.ok || !body.job_id) {
        const m = body.error ?? body.detail;
        throw new Error(typeof m === 'string' && m ? m : r.status === 401 || r.status === 403 ? 'Sign in again and retry.' : r.status === 409 ? 'This video was already corrected once.' : 'That didn’t work. Please try again.');
      }
      if (!isCurrentOwner()) return;
      onCorrected(body.job_id, src);
    } catch (e) {
      if (alive.current) setError(e instanceof Error ? e.message : 'That didn’t work. Please try again.');
    } finally { if (alive.current) setBusy(false); }
  };
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={() => { if (!busy) onClose(); }} statusBarTranslucent>
      <Pressable accessibilityLabel="Close" onPress={() => { if (!busy) onClose(); }} style={{ flex: 1, backgroundColor: 'rgba(27,18,41,0.45)' }} />
      <View accessibilityViewIsModal style={{ backgroundColor: C.paper, borderTopLeftRadius: 26, borderTopRightRadius: 26, paddingHorizontal: 18, paddingTop: 10, paddingBottom: 24, maxHeight: '80%', width: '100%', maxWidth: 520, alignSelf: 'center' }}>
        <View style={{ width: 40, height: 5, borderRadius: 3, backgroundColor: '#D9CFC2', alignSelf: 'center', marginBottom: 12 }} />
        <Text accessibilityRole="header" style={{ fontFamily: F.display, fontSize: 18, color: C.ink }}>Wrong language detected</Text>
        <Text style={{ fontFamily: F.regular, fontSize: 14, lineHeight: 20, color: C.grey, marginTop: 6 }}>
          We heard {detectedName || 'another language'}. Tell us what is really spoken and we will redo it at no extra cost. You can do this once per video.
        </Text>
        <TextInput value={query} onChangeText={setQuery} placeholder="Search languages" placeholderTextColor={C.grey} accessibilityLabel="Search languages" editable={!busy}
          style={{ marginTop: 12, minHeight: 46, borderRadius: 14, borderWidth: 1.5, borderColor: C.border, backgroundColor: C.white, paddingHorizontal: 14, fontFamily: F.regular, fontSize: 16, color: C.ink }} />
        <ScrollView style={{ marginTop: 8, maxHeight: 280 }} keyboardShouldPersistTaps="handled" accessibilityRole="radiogroup">
          {list.map((l) => (
            <Pressable key={l.code} accessibilityRole="radio" accessibilityState={{ checked: src === l.code, disabled: busy }} disabled={busy} onPress={() => setSrc(l.code)}
              style={{ flexDirection: 'row', alignItems: 'center', minHeight: 46, paddingHorizontal: 10, borderRadius: 12, backgroundColor: src === l.code ? C.mist : 'transparent' }}>
              <Text style={{ flex: 1, fontFamily: src === l.code ? F.bold : F.regular, fontSize: 15, color: C.ink }}>{l.name}{l.native && l.native !== l.name ? `  ·  ${l.native}` : ''}</Text>
              {src === l.code && <Svg width={18} height={18} viewBox="0 0 24 24"><Path d="M5 12l5 5 9-10" fill="none" stroke={C.ink} strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" /></Svg>}
            </Pressable>
          ))}
          {list.length === 0 && <Text style={{ fontFamily: F.regular, fontSize: 14, color: C.grey, padding: 10 }}>No language matches “{query}”.</Text>}
        </ScrollView>
        {!!error && <Text accessibilityRole="alert" style={{ fontFamily: F.regular, fontSize: 14, color: C.alert, marginTop: 8 }}>{error}</Text>}
        <View style={{ flexDirection: 'row', gap: 10, marginTop: 14 }}>
          <Pressable accessibilityRole="button" disabled={busy} onPress={onClose}
            style={{ flex: 1, minHeight: 46, borderRadius: 23, borderWidth: 1.5, borderColor: C.ink, alignItems: 'center', justifyContent: 'center', opacity: busy ? 0.5 : 1 }}>
            <Text style={{ fontFamily: F.bold, fontSize: 16, color: C.ink }}>Cancel</Text>
          </Pressable>
          <Pressable testID="wrong-language-redo" accessibilityRole="button" accessibilityState={{ disabled: !src || busy }} disabled={!src || busy} onPress={() => { void submit(); }}
            style={{ flex: 1, minHeight: 46, borderRadius: 23, backgroundColor: C.marigold, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 8, opacity: !src || busy ? 0.6 : 1 }}>
            {busy && <ActivityIndicator color={C.ink} />}
            <Text style={{ fontFamily: F.bold, fontSize: 16, color: C.ink }}>{busy ? 'Starting…' : 'Redo it'}</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

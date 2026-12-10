import { Pressable, Text, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import { C, F } from '@/constants/translationStyles';
import type { JobStatus } from '@/lib/translation';
import { MEDIA_GONE_MESSAGE, failureMessage, supportReference } from '@/lib/translationFailure';

/** Friendly failed-translation screen. Never shows provider or HTTP text. */
export function TranslationFailurePanel({ jobId, status, retrying, notice, onRetry, onStartNew, onBack }: {
  jobId: string;
  status: Pick<JobStatus, 'billing_released' | 'support_reference' | 'billing_refunded' | 'consumed_minutes' | 'media_available' | 'expires_at'>;
  retrying: boolean;
  notice: string | null;
  onRetry: () => void;
  onStartNew: () => void;
  onBack?: () => void;
}) {
  const fields = { job_id: jobId, billing_released: status.billing_released, billing_refunded: status.billing_refunded, consumed_minutes: status.consumed_minutes, support_reference: status.support_reference };
  // Same-file retry needs the stored original; after deletion only Start a new one remains.
  const mediaGone = status.media_available === false || (status.expires_at != null && status.expires_at <= Date.now() / 1000);
  const retryOff = retrying || mediaGone;
  return (
    <View testID="translation-failure" style={{ flex: 1, padding: 27, paddingTop: onBack ? 60 : 27, gap: 16 }}>
      {onBack && (
        <Pressable accessibilityRole="button" accessibilityLabel="Back to Home" onPress={onBack} style={{ width: 44, height: 48, justifyContent: 'center' }}>
          <Svg width={24} height={24} viewBox="0 0 24 24"><Path d="M19 12H5m7-7-7 7 7 7" fill="none" stroke={C.ink} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></Svg>
        </Pressable>
      )}
      <Text style={{ color: C.ink, fontFamily: F.bold, fontSize: 25 }}>We couldn't finish this translation</Text>
      <View accessibilityRole="alert" style={{ backgroundColor: C.mist, borderRadius: 18, padding: 18, gap: 8 }}>
        <Text style={{ color: C.ink, fontFamily: F.bold, fontSize: 17, lineHeight: 24 }}>{failureMessage(fields)}</Text>
        <Text style={{ color: C.grey, fontFamily: F.regular, fontSize: 14 }}>If you contact support, mention this reference:</Text>
        {/* Own line, single line: the reference must never break after "AVT-". */}
        <Text testID="support-ref" selectable numberOfLines={1} style={{ fontFamily: F.bold, color: C.ink, fontSize: 16, letterSpacing: 0.6 }}>{supportReference(fields)}</Text>
      </View>
      {notice && <Text accessibilityRole="text" style={{ color: C.ink, fontFamily: F.regular, fontSize: 14, backgroundColor: C.greyMist, borderRadius: 14, padding: 14 }}>{notice}</Text>}
      <Pressable accessibilityRole="button" accessibilityState={{ disabled: retryOff, busy: retrying }} disabled={retryOff} onPress={onRetry}
        style={({ pressed }) => ({ backgroundColor: C.marigold, borderRadius: 999, minHeight: 52, alignItems: 'center', justifyContent: 'center', opacity: retryOff ? 0.5 : pressed ? 0.85 : 1 })}>
        <Text style={{ color: C.ink, fontFamily: F.bold, fontSize: 17 }}>{retrying ? 'Starting again…' : 'Try again'}</Text>
      </Pressable>
      <Pressable accessibilityRole="button" disabled={retrying} onPress={onStartNew}
        style={({ pressed }) => ({ borderWidth: 1, borderColor: C.border, backgroundColor: C.white, borderRadius: 999, minHeight: 52, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.85 : 1 })}>
        <Text style={{ color: C.ink, fontFamily: F.bold, fontSize: 17 }}>Start a new one</Text>
      </Pressable>
      <Text testID="retry-hint" style={{ color: C.grey, fontFamily: F.regular, fontSize: 13 }}>{mediaGone ? MEDIA_GONE_MESSAGE : 'Try again uses the same file, language and settings. No new upload needed.'}</Text>
    </View>
  );
}

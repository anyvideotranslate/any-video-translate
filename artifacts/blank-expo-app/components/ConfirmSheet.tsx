import { useEffect, useState } from 'react';
import { Modal, Platform, Pressable, ScrollView, Text, View, useWindowDimensions } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { C, F, scriptFont } from '@/constants/translationStyles';
import type { Language } from '@/languages';
import type { QueueEntry } from '@/components/TranslationQueueItem';
import type { Prepared } from '@/lib/previews';
import { isTrialLimitMessage } from '@/lib/trialLimit';
import { ratePrefix } from '@/lib/ratePrefix';

type Detail = { durationSeconds: number | null; sizeBytes: number | null; error: string | null };

function fmtDuration(s: number) {
  const t = Math.round(s);
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), sec = t % 60;
  const p = (n: number) => String(n).padStart(2, '0');
  return h ? `${h}:${p(m)}:${p(sec)}` : `${m}:${p(sec)}`;
}
function fmtSize(b: number) {
  return b >= 1048576 ? `${(b / 1048576).toFixed(b >= 10485760 ? 0 : 1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`;
}

export function ConfirmSheet(p: {
  visible: boolean;
  entries: readonly QueueEntry[];
  details: Readonly<Record<number, Detail>>;
  metadataLoading: boolean;
  language: Language;
  sourceLanguage?: string;
  sourceCode?: string;
  detectedLanguageName?: string | null;
  onPickSource?: () => void;
  prepared: readonly (Prepared | undefined)[];
  checking: boolean;
  requoting: boolean;
  prepError: string | null;
  pendingPreparations?: readonly {preview_id:string;filename:string}[];
  onCancelPending?: () => void;
  allPrepared: boolean;
  onCheck: () => void;
  onCancelCheck: () => void;
  onRetryQuote: () => void;
  audioMode: 'overlay' | 'mute';
  onAudioModeChange: (m: 'overlay' | 'mute') => void;
  subtitlesOnly: boolean;
  /** Options now live on the home screen (TranslateOptions); hide the obsolete sound/subtitle controls. */
  hideOptions?: boolean;
  addSubtitles: boolean;
  onAddSubtitlesChange: (on: boolean) => void;
  availableMinutes: number | null;
  unlimited?: boolean;
  balanceLoading: boolean;
  balanceError: string | null;
  signedIn: boolean;
  onClose: () => void;
  onDismiss: () => void;
  onPickLanguage: () => void;
  onConfirm: () => void;
  onOpenCredits: () => void;
  onRetryBalance: () => void;
  onChangeSelection?: () => void;
}) {
  const { height } = useWindowDimensions();
  const [correcting, setCorrecting] = useState(false);
  const firstName = p.entries[0]?.media.name;
  useEffect(() => { if (!p.visible) setCorrecting(false); }, [p.visible]);
  useEffect(() => { setCorrecting(false); }, [firstName]);
  const insets = useSafeAreaInsets();
  const sheetHeight = Math.max(240, Math.min(height * 0.85, height - insets.top - 16));
  const durations = p.entries.map((e) => p.details[e.id]?.durationSeconds ?? null);
  const effMode = p.subtitlesOnly ? 'overlay' : p.audioMode;
  const quotes = p.prepared.map((x) => x?.quote);
  const ready = p.allPrepared && !p.requoting && quotes.every(Boolean);
  const total = ready ? quotes.reduce((n, x) => n + x!.minutes, 0) : null;
  const serverUnlimited = ready && quotes.every((x) => x!.unlimited);
  const serverCanTranslate = ready && quotes.every((x) => x!.can_translate);
  const insufficient = ready && !serverUnlimited && !serverCanTranslate;
  const getMore = insufficient;
  const label = p.checking ? 'Checking cost…' : !ready ? (p.requoting ? 'Updating cost…' : 'Check cost') : getMore ? 'Buy minutes' : 'Translate';
  const totalDur = durations.every((d) => d != null) && durations.length ? durations.reduce((n, d) => n + (d as number), 0) : null;
  const quoteAvail = ready && quotes.every((x) => typeof x!.available === 'number') ? Math.min(...quotes.map((x) => x!.available as number)) : null;
  const have = quoteAvail ?? p.availableMinutes;
  const clock = (n: number) => `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`;
  const costLineBase = `This video costs ${total === null ? '…' : clock(total)}${totalDur !== null && totalDur < 5 ? ' (5-second minimum)' : ''} · You have ${serverUnlimited || p.unlimited ? 'unlimited minutes' : have === null ? '…' : clock(have)}`;
  const lang = p.language;
  const mults = ready ? Array.from(new Set(quotes.map((x) => x!.multiplier))) : [];
  const rateName = `${lang.name} ${p.subtitlesOnly ? 'subtitles' : 'voice'}${p.sourceCode && p.sourceCode !== 'auto' && p.sourceLanguage ? ` from ${p.sourceLanguage}` : ''}${p.addSubtitles && !p.subtitlesOnly ? ' with subtitles' : ''}`;
  const prefix = mults.length === 1 ? ratePrefix(mults[0], rateName) : '';
  const fromLabel = (!p.sourceCode || p.sourceCode === 'auto') ? (p.detectedLanguageName ? `${p.detectedLanguageName} (detected)` : 'Detect automatically') : (p.sourceLanguage ?? '');
  const detectedLabel = (!p.sourceCode || p.sourceCode === 'auto') ? (p.detectedLanguageName ?? 'Unknown') : (p.sourceLanguage ?? 'Unknown');
  const Pair = ({ k, v, onPress, testID }: { k: string; v: string; onPress?: () => void; testID: string }) => (
    <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={`${k} ${v}. Change`} onPress={onPress} disabled={!onPress}
      style={{ minHeight: 60, borderRadius: 18, borderWidth: 1.5, borderColor: C.marigold, backgroundColor: C.white, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
      <Text style={{ fontFamily: F.regular, fontSize: 17, color: C.grey }}>{k}</Text>
      <Text style={{ flex: 1, fontFamily: F.bold, fontSize: 19, color: C.ink }} numberOfLines={1}>{v}</Text>
      <Svg width={22} height={22} viewBox="0 0 24 24"><Path d="M6 9l6 6 6-6" stroke={C.ink} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" fill="none" /></Svg>
    </Pressable>
  );
  const isEn = lang.native === 'English';

  const Row = ({ k, v, last, onPress, testID, font, a11y }: { k: string; v: string; last?: boolean; onPress?: () => void; testID?: string; font?: string; a11y?: string }) => {
    const inner = (
      <>
        <Text style={{ flex: 1, fontFamily: F.regular, fontSize: 15, color: C.grey }}>{k}</Text>
        <Text style={{ flexShrink: 1, textAlign: 'right', fontFamily: font ?? F.medium, fontSize: 16, color: C.ink }}>{v}</Text>
        {onPress && <Svg width={18} height={18} viewBox="0 0 24 24"><Path d="M9 6l6 6-6 6" stroke={C.grey} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" fill="none" /></Svg>}
      </>
    );
    const st = { minHeight: 56, paddingHorizontal: 16, paddingVertical: 8, flexDirection: 'row' as const, alignItems: 'center' as const, gap: 10, borderBottomWidth: last ? 0 : 1, borderBottomColor: C.line };
    return onPress
      ? <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={a11y ?? `${k}, ${v}`} onPress={onPress} style={st}>{inner}</Pressable>
      : <View style={st} accessible accessibilityLabel={`${k}, ${v}`}>{inner}</View>;
  };

  const primaryPress = getMore ? p.onOpenCredits : !ready ? p.onCheck : p.onConfirm;
  const disabled = p.entries.length === 0 || p.checking || p.requoting;

  return (
    <Modal visible={p.visible} transparent animationType={Platform.OS === 'android' ? 'fade' : 'slide'} onRequestClose={p.onClose} onDismiss={p.onDismiss} statusBarTranslucent>
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'flex-end' }}>
        <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={p.onClose} style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(36,23,58,0.55)' }} />
        <View
          testID="confirm-sheet"
          accessibilityViewIsModal
          role="dialog"
          aria-modal
          style={{ width: '100%', maxWidth: 520, height: sheetHeight, paddingTop: 10, paddingHorizontal: 20, borderTopLeftRadius: 28, borderTopRightRadius: 28, backgroundColor: C.paper, shadowColor: C.ink, shadowOpacity: 0.2, shadowRadius: 32, shadowOffset: { width: 0, height: -8 }, elevation: 16 }}
        >
          <View style={{ alignSelf: 'center', width: 40, height: 5, borderRadius: 3, backgroundColor: '#D9CFC2' }} />
          <View style={{ marginTop: 6, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <Text accessibilityRole="header" style={{ flex: 1, fontFamily: F.display, fontSize: 24, letterSpacing: -0.36, color: C.ink }}>Check before translating</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="Close confirmation" onPress={p.onClose} style={{ width: 48, height: 48, alignItems: 'center', justifyContent: 'center' }}>
              <Svg width={22} height={22} viewBox="0 0 24 24"><Path d="M6 6l12 12M18 6L6 18" stroke={C.ink} strokeWidth={2} strokeLinecap="round" /></Svg>
            </Pressable>
          </View>
          <ScrollView style={{ flex: 1 }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 12 }}>
            <View style={{ marginTop: 14, gap: 10 }}>
              {p.entries.map((e) => {
                const d = p.details[e.id];
                const bits = [d?.durationSeconds != null ? fmtDuration(d.durationSeconds) : null, d?.sizeBytes != null ? fmtSize(d.sizeBytes) : null].filter(Boolean);
                const meta = bits.length ? bits.join(' · ') : p.metadataLoading ? 'Reading file details…' : 'Length will be checked when it uploads';
                return (
                  <View key={e.id} testID={`confirm-file-${e.id}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
                    <View style={{ width: 56, height: 56, borderRadius: 16, backgroundColor: C.mist, alignItems: 'center', justifyContent: 'center' }}>
                      <Svg width={26} height={26} viewBox="0 0 24 24"><Path d="M8 5.5v13l11-6.5z" fill={C.ink} /></Svg>
                    </View>
                    <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                      <Text numberOfLines={2} ellipsizeMode="middle" style={{ fontFamily: F.bold, fontSize: 18, color: C.ink }}>{e.media.name}</Text>
                      <Text style={{ fontFamily: F.regular, fontSize: 14, color: C.grey }}>{meta}</Text>
                      {!!d?.error && <Text style={{ fontFamily: F.regular, fontSize: 13, color: C.alert }}>{d.error}</Text>}
                    </View>
                  </View>
                );
              })}
            </View>

            {(ready || p.requoting || p.prepared.some(Boolean)) && (
              correcting ? (
              <View testID="confirm-pair" style={{ marginTop: 18, gap: 10 }}>
                <Pair testID="confirm-pair-from" k="From:" v={fromLabel} onPress={p.onPickSource} />
                <Pair testID="confirm-pair-to" k="To:" v={lang.name} onPress={p.onPickLanguage} />
              </View>
              ) : (
              <View testID="confirm-detected" style={{ marginTop: 14, gap: 2 }}>
                <Text testID="confirm-detected-language" style={{ fontFamily: F.regular, fontSize: 14, color: C.alert }}>Detected - {detectedLabel}</Text>
                <Pressable testID="confirm-change-language" accessibilityRole="link" accessibilityLabel="Change language if not correct" onPress={() => setCorrecting(true)} style={{ minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' }}>
                  <Text style={{ fontFamily: F.medium, fontSize: 14, color: C.alert, textDecorationLine: 'underline' }}>Change language if not correct</Text>
                </Pressable>
              </View>
              )
            )}
            <View style={{ marginTop: 18, borderRadius: 20, backgroundColor: C.white, overflow: 'hidden', display: p.prepared.some(Boolean) ? 'none' : 'flex' }}>
              <Row k="Spoken language" v={p.sourceLanguage ?? 'Detect automatically'} onPress={p.onPickSource} />
              <Pressable testID="confirm-language" accessibilityRole="button" accessibilityLabel={`Translate into, ${lang.name}. Change`} onPress={p.onPickLanguage} style={{ minHeight: 56, paddingHorizontal: 16, paddingVertical: 8, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <Text style={{ flex: 1, fontFamily: F.regular, fontSize: 15, color: C.grey }}>Translate into</Text>
                <View style={{ flexShrink: 1, alignItems: 'flex-end' }}>
                  <Text style={{ fontFamily: F.bold, fontSize: 17, color: C.ink }}>{lang.name}{p.subtitlesOnly ? <Text style={{ fontFamily: F.regular, fontSize: 14, color: '#9C8B7A' }}> (Subtitles only)</Text> : null}</Text>
                  {!isEn && <Text style={{ fontFamily: scriptFont(lang.code), fontSize: 13, color: C.grey }}>{lang.native}</Text>}
                </View>
                <Svg width={18} height={18} viewBox="0 0 24 24"><Path d="M9 6l6 6-6 6" stroke={C.grey} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" fill="none" /></Svg>
              </Pressable>
            </View>

            <View style={{ marginTop: 14, gap: 8, display: p.hideOptions ? 'none' : 'flex' }}>
              <Text style={{ fontFamily: F.regular, fontSize: 15, color: C.grey }}>Original sound</Text>
              <View style={{ flexDirection: 'row', gap: 8 }} accessibilityRole="radiogroup">
                {([['mute', 'Off'], ['overlay', 'Softly underneath']] as const).map(([m, l]) => {
                  const on = effMode === m;
                  return (
                    <Pressable key={m} testID={`confirm-sound-${m}`} accessibilityRole="radio" accessibilityState={{ checked: on, disabled: p.subtitlesOnly }} disabled={p.subtitlesOnly} onPress={() => p.onAudioModeChange(m)}
                      style={{ flex: 1, minHeight: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 8, backgroundColor: on ? C.mist : C.white, borderWidth: on ? 1.5 : 1, borderColor: on ? C.marigold : C.line, opacity: p.subtitlesOnly ? 0.6 : 1 }}>
                      <Text style={{ fontFamily: F.bold, fontSize: 15, color: C.ink }}>{p.subtitlesOnly && m === 'overlay' ? 'Full volume' : l}</Text>
                    </Pressable>
                  );
                })}
              </View>
              <Pressable testID="confirm-subtitles" accessibilityRole="checkbox" accessibilityState={{ checked: p.addSubtitles, disabled: p.subtitlesOnly }} disabled={p.subtitlesOnly} onPress={() => p.onAddSubtitlesChange(!p.addSubtitles)}
                style={{ minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                <View style={{ width: 24, height: 24, borderRadius: 6, borderWidth: 2, borderColor: C.ink, backgroundColor: p.addSubtitles ? C.marigold : 'transparent', alignItems: 'center', justifyContent: 'center', opacity: p.subtitlesOnly ? 0.6 : 1 }}>
                  {p.addSubtitles && <Svg width={14} height={14} viewBox="0 0 24 24"><Path d="M5 12l5 5 9-10" stroke={C.ink} strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" fill="none" /></Svg>}
                </View>
                <Text style={{ flex: 1, fontFamily: F.medium, fontSize: 16, color: C.ink }}>Add subtitles in {lang.name}</Text>
              </Pressable>
              {p.subtitlesOnly && <Text style={{ fontFamily: F.regular, fontSize: 14, color: C.grey }}>No voice available for this language yet. You'll get the original audio with translated subtitles.</Text>}
            </View>

            <View style={{ marginTop: 14, padding: 14, paddingHorizontal: 16, borderRadius: 18, backgroundColor: C.mist, gap: 4 }} accessibilityLiveRegion={insufficient ? "assertive" : "polite"}>
              {ready ? (
                <>
                  <Text testID="confirm-cost" accessibilityRole={insufficient ? "alert" : undefined} style={{ fontFamily: F.bold, fontSize: 17, color: insufficient ? C.alert : C.ink }}>
                    {prefix + costLineBase}
                  </Text>
                </>
              ) : p.prepError ? (
                <View style={{ gap: 4 }}>
                  <Text style={{ fontFamily: F.regular, fontSize: 14, color: C.alert }}>{p.prepError}</Text>
                  {isTrialLimitMessage(p.prepError) ? (
                  <Pressable testID="confirm-trial-buy" accessibilityRole="button" accessibilityLabel="Buy minutes" onPress={p.onOpenCredits} style={{ minHeight: 48, justifyContent: 'center' }}>
                    <Text style={{ fontFamily: F.bold, fontSize: 15, color: C.deepViolet }}>Buy minutes</Text>
                  </Pressable>
                  ) : (
                  <Pressable accessibilityRole="button" accessibilityLabel="Try again" onPress={p.prepared.some(Boolean) ? p.onRetryQuote : p.onCheck} style={{ minHeight: 48, justifyContent: 'center' }}>
                    <Text style={{ fontFamily: F.bold, fontSize: 15, color: C.deepViolet }}>Try again</Text>
                  </Pressable>
                  )}
                </View>
              ) : p.checking ? (
                <View style={{ gap: 4 }}>
                  <Text style={{ fontFamily: F.regular, fontSize: 15, color: C.ink }}>Checking the spoken language and cost. This can take a little while.</Text>
                  <Pressable accessibilityRole="button" accessibilityLabel="Cancel check" onPress={p.onCancelCheck} style={{ minHeight: 48, justifyContent: 'center' }}>
                    <Text style={{ fontFamily: F.bold, fontSize: 15, color: C.deepViolet }}>Cancel</Text>
                  </Pressable>
                </View>
              ) : (
                <Text style={{ fontFamily: F.regular, fontSize: 15, color: C.ink }}>{p.requoting ? 'Updating the cost…' : 'Tap Check cost to see the price.'}</Text>
              )}
              {p.signedIn && !ready && (p.balanceLoading ? (
                <Text style={{ fontFamily: F.regular, fontSize: 14, color: C.deepViolet }}>Checking your minutes…</Text>
              ) : p.balanceError ? (
                <View style={{ gap: 4 }}>
                  <Text style={{ fontFamily: F.regular, fontSize: 14, color: C.alert }}>Could not check your minutes. {p.balanceError}</Text>
                  <Pressable testID="confirm-retry-balance" accessibilityRole="button" accessibilityLabel="Try checking minutes again" onPress={p.onRetryBalance} style={{ minHeight: 48, justifyContent: 'center' }}>
                    <Text style={{ fontFamily: F.bold, fontSize: 15, color: C.deepViolet }}>Try again</Text>
                  </Pressable>
                </View>
              ) : p.unlimited ? (
                <Text style={{ fontFamily: F.regular, fontSize: 14, color: C.deepViolet }}>Unlimited owner testing · No minutes deducted.</Text>
              ) : p.availableMinutes !== null ? (
                <Text style={{ fontFamily: F.regular, fontSize: 14, color: C.deepViolet }}>You have {clock(p.availableMinutes)} available.{insufficient ? ' That is not enough for this.' : ''}</Text>
              ) : null)}
            </View>

              {!!p.pendingPreparations?.length && <View style={{gap:8}}>
                {p.pendingPreparations.map(file=><Text key={file.preview_id} style={{fontFamily:F.regular,color:C.ink}}>Prepared file: {file.filename}</Text>)}
                <Pressable accessibilityRole="button" onPress={p.onCancelPending} style={{minHeight:44,justifyContent:'center'}}>
                  <Text style={{fontFamily:F.bold,color:C.deepViolet}}>Cancel it</Text>
                </Pressable>
              </View>}
          </ScrollView>
            <Text style={{ fontFamily: F.regular, fontSize: 14, color: C.grey, textAlign: 'center', marginVertical: 8 }}>
              Deleted automatically 24 hours after it’s finished.
            </Text>
            <Pressable
              testID={getMore ? 'confirm-get-minutes' : 'confirm-translate'}
              accessibilityRole="button"
              accessibilityLabel={label}
              accessibilityState={{ disabled }}
              disabled={disabled}
              onPress={primaryPress}
              style={({ pressed }) => ({ marginTop: 6, marginBottom: Math.max(insets.bottom, 12) + 12, height: 56, borderRadius: 28, backgroundColor: C.marigold, alignItems: 'center', justifyContent: 'center', opacity: disabled ? 0.5 : pressed ? 0.85 : 1 })}
            >
              <Text style={{ fontFamily: F.bold, fontSize: 17, color: C.ink }}>{label}</Text>
            </Pressable>
        </View>
      </View>
    </Modal>
  );
}

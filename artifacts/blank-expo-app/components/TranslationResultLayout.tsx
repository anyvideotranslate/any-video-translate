import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native';
import Svg, { Circle, Path } from 'react-native-svg';

import { C, F } from '@/constants/translationStyles';
import type { FeedbackReason } from '@/lib/translation';
import type { RatingFeedback } from '@/lib/useRatingFeedback';
import { clock, formatTranscript } from '@/lib/transcript';
import * as Clipboard from 'expo-clipboard';
import { SaveToast } from '@/components/SaveToast';

async function copyTranscriptText(text: string) {
  if (await Clipboard.setStringAsync(text) === false) throw new Error('Clipboard unavailable. Please try again.');
}

const REASONS: { key: FeedbackReason; label: string }[] = [
  { key: 'wrong_words', label: 'Wrong words' },
  { key: 'voice_sounds_off', label: 'Voice sounds off' },
  { key: 'wrong_language', label: 'Wrong language' },
  { key: 'out_of_sync', label: 'Out of sync' },
  { key: 'other', label: 'Other' },
];

function expiryText(expiresAt: number | null | undefined): string {
  if (!expiresAt) return 'Kept for 24 hours · download to keep it';
  const mins = Math.max(0, Math.ceil((expiresAt * 1000 - Date.now()) / 60000));
  const left = mins >= 60 ? `${Math.floor(mins / 60)} h ${mins % 60} min` : `${mins} min`;
  return `Kept for 24 hours (${left} left) · download to keep it`;
}

export type DownloadOption = { key: string; icon: 'video' | 'audio' | 'subs' | 'text'; label: string; hint: string; onChangeStyle?: () => void };
const ICON: Record<DownloadOption['icon'], ReactNode> = {
  video: <><Path d="M5 5h9a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z" /><Path d="M16 10l5-3v10l-5-3z" /></>,
  audio: <><Path d="M9 18V5l11-2v13" /><Circle cx="6" cy="18" r="3" /><Circle cx="17" cy="16" r="3" /></>,
  subs: <><Path d="M5 5h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z" /><Path d="M7 13h4M13 13h4M7 16h10" /></>,
  text: <><Path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" /><Path d="M14 3v6h6M8 13h8M8 17h6" /></>,
};



export function TranslationResultLayout({
  video, mediaName, metaChip, metaDetail, onWrongLanguage, modeToggle, downloadOptions, onPickDownload, busyLabel, sharing, notice,
  onBack, onShare, expiresAt, feedback, onDelete, onTranslateAnother, transcript, audioOnly = false, copyText = copyTranscriptText, belowVideo, progress,
}: {
  copyText?: (text: string) => Promise<unknown>;
  audioOnly?: boolean;
  onTranslateAnother?: () => void;
  /** null while loading; [] when the job has no transcript lines. */
  transcript?: readonly { start: number; text: string }[] | null;
  expiresAt?: number | null;
  feedback: RatingFeedback;
  onDelete: () => void;
  sharing: boolean;
  onShare: () => void;
  video: ReactNode;
  mediaName: string;
  metaChip: string;
  metaDetail: string;
  onWrongLanguage?: () => void;
  /** Translation/Original switch: dubbed results only. */
  modeToggle?: ReactNode;
  belowVideo?: ReactNode;
  downloadOptions: DownloadOption[];
  onPickDownload: (key: string) => void;
  /** Non-null while an export runs (e.g. "Preparing subtitles… 12s"). */
  busyLabel: string | null;
  progress?: string | null;
  notice: { text: string; error: boolean } | null;
  onBack: () => void;
}) {
  const busy = !!busyLabel || sharing;
  const [sheet, setSheet] = useState(false);
  const [choices, setChoices] = useState(false);
  const [other, setOther] = useState(false);
  const [comment, setComment] = useState('');
  const fb = feedback.saved;
  const seenCount = useRef(feedback.submitCount);
  useEffect(() => {
    if (feedback.submitCount === seenCount.current) return;
    seenCount.current = feedback.submitCount;
    setChoices(false); setOther(false); setComment('');
  }, [feedback.submitCount]);
  const locked = feedback.pending;
  const [copy, setCopy] = useState<{ state: 'idle' | 'copied' | 'error'; msg?: string }>({ state: 'idle' });
  const copyGen = useRef(0);
  useEffect(() => {
    copyGen.current += 1; setCopy({ state: 'idle' });
    return () => { copyGen.current += 1; };
  }, [transcript]);
  const onCopy = async () => {
    if (!copyText || !transcript?.length) return;
    const gen = ++copyGen.current;
    try {
      await copyText(formatTranscript(transcript));
      if (gen === copyGen.current) setCopy({ state: 'copied' });
    } catch {
      if (gen === copyGen.current) setCopy({ state: 'error', msg: 'Clipboard unavailable. Please try again.' });
    }
  };
  const win = useWindowDimensions();
  const [areaW, setAreaW] = useState(0);
  // Explicit 16:9 box from the measured width, capped so short phones keep Download visible.
  const measuredW = areaW || Math.min(win.width, 520) - 36;
  const videoH = audioOnly ? 200 : Math.round(Math.max(150, Math.min(measuredW * 9 / 16, win.height * 0.34)));
  const stroke = { fill: 'none', stroke: C.ink, strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;
  return (
    <View style={s.root}>
      <View style={s.top}>
        <Pressable accessibilityRole="button" accessibilityLabel="Back to Home" onPress={onBack} style={s.back} hitSlop={6}>
          <Svg width={22} height={22} viewBox="0 0 24 24"><Path d="M15 5l-7 7 7 7" {...stroke} strokeWidth={2} /></Svg>
        </Pressable>
        <Text style={s.title} numberOfLines={1} ellipsizeMode="middle">{mediaName}</Text>
      </View>
      <ScrollView style={s.scroll} contentContainerStyle={s.content}>
        <View testID="result-video-area" onLayout={(e) => { const w = Math.round(e.nativeEvent.layout.width); if (w && w !== areaW) setAreaW(w); }}
          style={[s.videoArea, { height: videoH }, audioOnly && { backgroundColor: C.white, borderWidth: 1, borderColor: C.line, paddingHorizontal: 14 }]}>
          {video}
        </View>
        {belowVideo}
        <View style={s.meta}>
          <Text style={s.chip}>{metaChip}</Text>
          <Text style={s.metaText}>{metaDetail}</Text>
          {onWrongLanguage && <Text accessibilityRole="button" onPress={onWrongLanguage} style={s.wrong}>Wrong language?</Text>}
        </View>
        {modeToggle}
        <View style={s.actions}>
          <Pressable testID="result-download" accessibilityRole="button" accessibilityLabel="Download options" accessibilityState={{ disabled: busy }} disabled={busy}
            onPress={() => setSheet(true)} style={({ pressed }) => [s.save, (pressed || busy) && { opacity: 0.7 }]}>
            <Svg width={20} height={20} viewBox="0 0 24 24"><Path d="M12 4v11M7 10l5 5 5-5M5 20h14" {...stroke} strokeWidth={2.2} /></Svg>
            <Text style={s.saveText} numberOfLines={1}>{busyLabel ?? 'Download'}</Text>
            {!busyLabel && <Svg width={16} height={16} viewBox="0 0 24 24"><Path d="M6 9l6 6 6-6" {...stroke} strokeWidth={2.2} /></Svg>}
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel={sharing ? 'Sharing' : 'Share translated file'} accessibilityState={{ disabled: busy }} disabled={busy}
            onPress={onShare} style={({ pressed }) => [s.share, (pressed || busy) && { opacity: 0.6 }]}>
            <Svg width={20} height={20} viewBox="0 0 24 24" {...stroke}>
              <Circle cx="18" cy="5" r="2.5" /><Circle cx="6" cy="12" r="2.5" /><Circle cx="18" cy="19" r="2.5" />
              <Path d="M8.2 10.8l7.6-4.4M8.2 13.2l7.6 4.4" />
            </Svg>
          </Pressable>
        </View>
        {!!progress && <Text accessibilityLiveRegion="polite" style={[s.keep, { color: C.deepViolet }]}>{progress}</Text>}
        <Text style={s.keep}>{expiryText(expiresAt)} · <Text accessibilityRole="link" accessibilityLabel="Delete this translation now" onPress={onDelete} style={s.deleteLink}>Delete now</Text></Text>
        {notice?.error && <Text accessibilityRole="alert" style={[s.status, { color: C.alert }]}>{notice.text}</Text>}
        {transcript !== undefined && (
          <View testID="result-transcript" style={s.card}>
            <View style={s.cardHead}>
              <Text style={s.cardTitle}>Transcript</Text>
              {!!copyText && !!transcript?.length && (
                <Pressable testID="copy-transcript" accessibilityRole="button" accessibilityLabel={copy.state === 'copied' ? 'Copied' : 'Copy transcript'} onPress={onCopy} hitSlop={10}>
                  <Text style={s.copy}>{copy.state === 'copied' ? 'Copied' : 'Copy'}</Text>
                </Pressable>
              )}
            </View>
            {transcript === null ? <Text style={s.status}>Loading transcript…</Text> : transcript.length === 0 ? <Text style={s.status}>Transcript unavailable for this translation.</Text> : null}
            {copy.state === 'error' && <Text accessibilityRole="alert" style={[s.status, { color: C.alert }]}>Couldn’t copy: {copy.msg}</Text>}
            {transcript?.map((l, i) => (
              <Text key={i} selectable style={s.line}><Text style={{ color: C.grey }}>{clock(l.start)}  </Text>{l.text}</Text>
            ))}
          </View>
        )}
        <View style={s.foot}>
          <View style={s.thumbs}>
            <Text style={s.footText}>Rate</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="Good translation" accessibilityState={{ disabled: locked, selected: fb?.rating === 'good' }} disabled={locked} hitSlop={5}
              onPress={() => { setChoices(false); setOther(false); feedback.submit({ rating: 'good' }); }}
              style={[s.thumb, fb?.rating === 'good' && { backgroundColor: C.leafTint, borderColor: C.leaf }, locked && { opacity: 0.6 }]}>
              <Svg width={17} height={17} viewBox="0 0 24 24" {...stroke}><Path d="M7 11v9H4v-9h3zM7 11l4-7c1.5 0 2.5 1.2 2.2 2.7L12.7 9H19a2 2 0 0 1 2 2.4l-1.3 6.5A2 2 0 0 1 17.8 20H7" /></Svg>
            </Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel="Translation needs work" accessibilityState={{ disabled: locked, selected: choices || fb?.rating === 'needs_work' }} disabled={locked} hitSlop={5}
              onPress={() => setChoices((v) => !v)}
              style={[s.thumb, (choices || fb?.rating === 'needs_work') && { backgroundColor: C.mist, borderColor: C.marigold }, locked && { opacity: 0.6 }]}>
              <Svg width={17} height={17} viewBox="0 0 24 24" {...stroke}><Path d="M7 13V4H4v9h3zM7 13l4 7c1.5 0 2.5-1.2 2.2-2.7L12.7 15H19a2 2 0 0 0 2-2.4l-1.3-6.5A2 2 0 0 0 17.8 4H7" /></Svg>
            </Pressable>
          </View>
          {onTranslateAnother && (
            <Pressable testID="result-translate-another" accessibilityRole="button" accessibilityLabel="Translate another" onPress={onTranslateAnother}
              style={({ pressed }) => [s.another, pressed && { opacity: 0.7 }]}>
              <Svg width={14} height={14} viewBox="0 0 24 24" {...stroke} strokeWidth={2.4}><Path d="M12 5v14M5 12h14" /></Svg>
              <Text style={s.anotherText}>Translate another</Text>
            </Pressable>
          )}
        </View>
        {choices && (
          <View style={s.chips}>
            {REASONS.map((r) => (
              <Pressable key={r.key} accessibilityRole="button" accessibilityState={{ disabled: locked, selected: r.key === 'other' && other }} disabled={locked}
                onPress={() => { if (r.key === 'other') setOther(true); else feedback.submit({ rating: 'needs_work', reason: r.key }); }}
                style={[s.chipBtn, r.key === 'other' && other && { backgroundColor: C.mist }, locked && { opacity: 0.6 }]}>
                <Text style={s.chipText}>{r.label}</Text>
              </Pressable>
            ))}
          </View>
        )}
        {choices && other && (
          <View>
            <TextInput accessibilityLabel="Tell us more (optional)" placeholder="Tell us more (optional)" placeholderTextColor={C.grey} value={comment} onChangeText={(v) => setComment(v.slice(0, 300))} maxLength={300} multiline editable={!locked} style={s.input} />
            <Pressable accessibilityRole="button" accessibilityLabel="Send feedback" disabled={locked} accessibilityState={{ disabled: locked }}
              onPress={() => { const c = comment.trim(); feedback.submit(c ? { rating: 'needs_work', reason: 'other', comment: c } : { rating: 'needs_work', reason: 'other' }); }}
              style={[s.send, locked && { opacity: 0.6 }]}>
              <Text style={s.saveText}>{locked ? 'Sending…' : 'Send'}</Text>
            </Pressable>
          </View>
        )}
        {locked && <Text style={s.fbStatus}>Saving…</Text>}
        {feedback.loadError && !fb && <Text style={s.fbStatus}>Previous feedback could not be loaded; you can still send a rating.</Text>}
        {!!feedback.error && <Text accessibilityRole="alert" style={[s.fbStatus, { color: C.alert }]}>{feedback.error} Tap a choice to retry.</Text>}
        {!!fb && !locked && !feedback.error && !choices && <Text accessibilityLiveRegion="polite" style={s.fbStatus}>Thanks for the feedback</Text>}
      </ScrollView>
      <Modal visible={sheet} transparent animationType="slide" onRequestClose={() => setSheet(false)} statusBarTranslucent>
        <Pressable accessibilityLabel="Close download options" onPress={() => setSheet(false)} style={{ flex: 1, backgroundColor: 'rgba(27,18,41,0.45)' }} />
        <View accessibilityViewIsModal style={s.sheet}>
          <View style={s.grab} />
          <Text accessibilityRole="header" style={s.sheetTitle}>Download</Text>
          {downloadOptions.map((o, i) => (
            <View key={o.key} style={[s.opt, i === downloadOptions.length - 1 && { borderBottomWidth: 0 }]}>
              <Pressable testID={`download-${o.key}`} accessibilityRole="button" accessibilityLabel={`${o.label}. ${o.hint}`}
                onPress={() => { setSheet(false); onPickDownload(o.key); }} style={({ pressed }) => [s.optMain, pressed && { opacity: 0.6 }]}>
                <View style={s.optIcon}><Svg width={19} height={19} viewBox="0 0 24 24" {...stroke} stroke={C.deepViolet}>{ICON[o.icon]}</Svg></View>
                <View style={{ flex: 1 }}>
                  <Text style={s.optLabel}>{o.label}</Text>
                  {!o.onChangeStyle && <Text style={s.optHint}>{o.hint}</Text>}
                </View>
              </Pressable>
              {o.onChangeStyle && (
                <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', marginLeft: 50, marginTop: -6 }}>
                  <Text style={[s.optHint, { marginTop: 0 }]}>{o.hint} · </Text>
                  <Pressable testID="change-style" accessibilityRole="button" accessibilityLabel="Change subtitle style" hitSlop={12}
                    onPress={() => { setSheet(false); o.onChangeStyle?.(); }} style={{ minHeight: 32, justifyContent: 'center' }}>
                    <Text style={[s.optHint, { marginTop: 0 }]}>Change style</Text>
                  </Pressable>
                </View>
              )}
            </View>
          ))}
        </View>
      </Modal>
      <SaveToast notice={notice} />
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, width: '100%', maxWidth: 520, alignSelf: 'center', backgroundColor: C.paper },
  top: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingTop: 6, paddingBottom: 6 },
  back: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  title: { flex: 1, color: C.ink, fontFamily: F.bold, fontSize: 15, paddingRight: 12 },
  videoArea: { width: '100%', overflow: 'hidden', borderRadius: 18, backgroundColor: '#140D20', justifyContent: 'center' },
  scroll: { flex: 1, backgroundColor: C.paper },
  content: { paddingHorizontal: 18, paddingBottom: 28 },
  meta: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6, marginTop: 12 },
  chip: { backgroundColor: C.white, borderWidth: 1, borderColor: C.line, borderRadius: 12, paddingHorizontal: 9, paddingVertical: 3, overflow: 'hidden', color: C.ink, fontFamily: F.bold, fontSize: 13 },
  metaText: { color: C.grey, fontFamily: F.regular, fontSize: 13 },
  wrong: { marginLeft: 'auto', color: C.deepViolet, fontFamily: F.bold, fontSize: 13, textDecorationLine: 'underline', paddingVertical: 6 },
  actions: { marginTop: 14, flexDirection: 'row', gap: 10 },
  save: { flex: 1, height: 46, borderRadius: 23, backgroundColor: C.marigold, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingHorizontal: 12 },
  share: { width: 46, height: 46, borderRadius: 23, borderWidth: 1.5, borderColor: C.ink, backgroundColor: C.white, alignItems: 'center', justifyContent: 'center' },
  saveText: { color: C.ink, fontFamily: F.bold, fontSize: 16 },
  keep: { marginTop: 10, color: C.grey, fontFamily: F.regular, fontSize: 12, textAlign: 'center' },
  deleteLink: { color: C.alert, fontFamily: F.medium, textDecorationLine: 'underline' },
  card: { marginTop: 14, backgroundColor: C.white, borderWidth: 1, borderColor: C.line, borderRadius: 16, paddingHorizontal: 14, paddingVertical: 12, gap: 6 },
  cardHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  cardTitle: { color: C.ink, fontFamily: F.bold, fontSize: 14 },
  copy: { color: C.deepViolet, fontFamily: F.bold, fontSize: 13 },
  line: { color: C.ink, fontFamily: F.regular, fontSize: 14, lineHeight: 20 },
  foot: { marginTop: 18, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' },
  footText: { color: C.grey, fontFamily: F.regular, fontSize: 13 },
  thumbs: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  thumb: { width: 36, height: 36, borderRadius: 18, borderWidth: 1, borderColor: C.line, backgroundColor: C.white, alignItems: 'center', justifyContent: 'center' },
  another: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 36, paddingHorizontal: 12, borderRadius: 18, borderWidth: 1.5, borderColor: C.ink },
  anotherText: { color: C.ink, fontFamily: F.bold, fontSize: 13 },
  fbStatus: { color: C.grey, fontFamily: F.regular, fontSize: 14, lineHeight: 20, marginTop: 8 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
  chipBtn: { minHeight: 44, paddingHorizontal: 14, borderRadius: 22, borderWidth: 1.5, borderColor: C.border, justifyContent: 'center' },
  chipText: { color: C.ink, fontFamily: F.medium, fontSize: 15 },
  input: { marginTop: 12, minHeight: 72, borderRadius: 16, borderWidth: 1.5, borderColor: C.border, padding: 12, color: C.ink, fontFamily: F.regular, fontSize: 16, textAlignVertical: 'top' },
  send: { marginTop: 10, minHeight: 46, borderRadius: 23, backgroundColor: C.marigold, alignItems: 'center', justifyContent: 'center' },
  status: { color: C.grey, fontFamily: F.regular, fontSize: 13, lineHeight: 20, marginTop: 8 },
  sheet: { backgroundColor: C.paper, borderTopLeftRadius: 26, borderTopRightRadius: 26, paddingHorizontal: 18, paddingTop: 10, paddingBottom: 26, width: '100%', maxWidth: 520, alignSelf: 'center' },
  grab: { width: 40, height: 5, borderRadius: 3, backgroundColor: '#D9CFC2', alignSelf: 'center', marginBottom: 12 },
  sheetTitle: { color: C.ink, fontFamily: F.display, fontSize: 18, marginBottom: 4 },
  opt: { flexDirection: 'row', alignItems: 'center', borderBottomWidth: 1, borderBottomColor: C.line },
  optMain: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 11, paddingHorizontal: 4, minHeight: 56 },
  optIcon: { width: 36, height: 36, borderRadius: 12, backgroundColor: C.mist, alignItems: 'center', justifyContent: 'center' },
  optLabel: { color: C.ink, fontFamily: F.bold, fontSize: 15 },
  optHint: { color: C.grey, fontFamily: F.regular, fontSize: 12, marginTop: 1 },
  changeStyle: { color: C.deepViolet, fontFamily: F.bold, fontSize: 13, textDecorationLine: 'underline' },
});

import { LinearGradient } from 'expo-linear-gradient';
import { useEffect, useRef, useState } from 'react';
import { fmtClock, progressHighWater, isFinishing, repairNote, sourceDuration, stageLabel, stageSeconds, stageSteps } from '@workspace/api-client-react/translation-progress';
import { Animated, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Path } from 'react-native-svg';

import type { Language } from '@/languages';
import type { JobStatus, MediaFile } from '@/lib/translation';
import { C, F } from '@/constants/translationStyles';

const RANGES: [number, number][] = [[0, 20], [20, 35], [35, 45], [45, 88], [88, 100]];
const STEPS = ['Uploading', 'Listening', 'Translating', 'Recording voices', 'Finishing'];
const STAGE_INDEX: Record<string, number> = { uploading: 0, extracting: 1, transcribing: 1, translating: 2, dubbing: 3, mixing: 4, settling: 4 };

export function TranslationProgressPanel({ media, language, percent, stage, status, onCancel, onBack, onTranslateAnother, currentStage }: {
  status?: JobStatus | null;
  currentStage?: string | null;
  media: MediaFile;
  language: Language;
  percent: number;
  stage: string;
  onCancel: () => void;
  onBack: () => void;
  onTranslateAnother: () => void;
}) {
  const progressRef = useRef({ key: '', value: 0 });
  progressRef.current = progressHighWater(progressRef.current, status?.job_id ?? media.uri, status);
  const p = status ? progressRef.current.value : Math.max(0, Math.min(99, percent));
  const animatedProgress = useRef(new Animated.Value(p)).current;
  useEffect(() => {
    const animation = Animated.timing(animatedProgress, { toValue: p, duration: 600, useNativeDriver: false });
    animation.start();
    return () => animation.stop();
  }, [p, animatedProgress]);
  const [now, setNow] = useState(() => Date.now() / 1000);
  const createdAt = status?.created_at;
  useEffect(() => {
    if (typeof createdAt !== 'number' || !Number.isFinite(createdAt)) return;
    setNow(Date.now() / 1000);
    const timer = setInterval(() => setNow(Date.now() / 1000), 1000);
    return () => clearInterval(timer);
  }, [createdAt]);
  const found = RANGES.findIndex(([, hi]) => p < hi);
  const fallback = found === -1 ? RANGES.length - 1 : found;
  const mapped = currentStage ? STAGE_INDEX[currentStage] : undefined;
   const queued = currentStage === 'queued' || (!currentStage && stage.startsWith('Waiting in queue'));
  // active: -1 means no processing row is active (queued); upload counts as done.
  const index = queued ? -1 : mapped ?? fallback;
  const doneBefore = queued ? 1 : index;
  const stepLabel = index >= 0 ? STEPS[index] : 'Waiting to start';
  const rows = status ? stageSteps(status) : STEPS.map((label, i) => ({
    key: label, label, state: i < doneBefore ? 'done' : i === index ? 'active' : 'waiting',
    done: null, total: null,
  }));
  const lines = status?.transcript?.slice(0, 4) ?? [];

  return (
    <View style={s.root}>
      <View style={s.header}>
        <Pressable accessibilityRole="button" accessibilityLabel="Back to Home" onPress={onBack} style={s.back}>
          <Svg width={24} height={24} viewBox="0 0 24 24"><Path d="M15 5l-7 7 7 7" fill="none" stroke={C.ink} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></Svg>
        </Pressable>
        <Text accessibilityRole="header" style={s.title}>Translating</Text>
      </View>
      <ScrollView contentContainerStyle={s.main} showsVerticalScrollIndicator={false}>
        <View style={s.fileRow}>
          <LinearGradient colors={['#6E4A2E', '#C98B4B', '#3D2763']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={s.thumb}>
            <View style={s.play}>
              <Svg width={13} height={13} viewBox="0 0 24 24"><Path d="M8 5.5v13l11-6.5z" fill={C.ink} /></Svg>
            </View>
          </LinearGradient>
          <View style={s.fileText}>
            <Text numberOfLines={1} ellipsizeMode="middle" style={s.fileName}>{media.name}</Text>
            <Text numberOfLines={1} style={s.fileSub}>Into {language.name}</Text>
          </View>
        </View>
        <Text accessibilityLiveRegion="polite" style={s.stage}>{status ? status.queue_notice || stageLabel(status.stage) : stage}</Text>
        <Text testID="translation-timeline" style={s.step}>{status
          ? `${isFinishing(status) ? `Translated through ${fmtClock(status.completed_duration_sec ?? 0)} of ${fmtClock(sourceDuration(status))} · ` : ''}${p}%`
          : `${index >= 0 ? `Step ${index + 1} of ${STEPS.length} · ` : ''}${p}%`}</Text>
        <View
          accessible
          accessibilityRole="progressbar"
          accessibilityLabel={status ? 'Overall translation progress' : `${p} percent complete, ${stepLabel}`}
          accessibilityValue={{ min: 0, max: 100, now: p }}
          style={s.bar}
        >
          {status ? <View style={s.seg}><Animated.View style={[s.fill, { width: animatedProgress.interpolate({ inputRange: [0, 100], outputRange: ['0%', '100%'] }) }]} /></View> : RANGES.map(([lo, hi], i) => {
            const f = Math.max(0, Math.min(1, (p - lo) / (hi - lo)));
            return <View key={lo} style={s.seg}><View style={[s.fill, { width: `${f * 100}%` }]} /></View>;
          })}
        </View>
        <View style={s.list} accessibilityRole="list">
          {rows.map((row) => {
            const done = row.state === 'done';
            const active = row.state === 'active';
            const seconds = status ? stageSeconds(status, row.key) : null;
            const label = `${row.label}${row.done != null && row.total ? ` ${Math.min(row.done, row.total)}/${row.total}` : ''}${seconds != null && done && seconds >= 1 ? ` (${fmtClock(seconds)})` : ''}`;
            return (
              <View
                key={row.key}
                testID={`progress-stage-${row.key}`}
                accessible
                accessibilityLabel={`${label}, ${done ? 'done' : active ? 'in progress' : 'upcoming'}`}
                accessibilityState={{ selected: active }}
                style={[s.row, active && s.rowActive]}
              >
                <Svg width={24} height={24} viewBox="0 0 24 24">
                  {done ? (
                    <>
                      <Circle cx={12} cy={12} r={11} fill={C.leaf} />
                      <Path d="M7 12.5l3.2 3.2L17 9" fill="none" stroke={C.white} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                    </>
                  ) : active ? (
                    <>
                      <Circle cx={12} cy={12} r={10.5} fill="none" stroke={C.marigold} strokeWidth="2" />
                      <Circle cx={12} cy={12} r={5} fill={C.marigold} />
                    </>
                  ) : (
                    <Circle cx={12} cy={12} r={10.5} fill="none" stroke={C.line} strokeWidth="2" />
                  )}
                </Svg>
                <Text style={[s.rowLabel, active && s.rowLabelActive, !done && !active && s.rowLabelMuted]}>{label}</Text>
              </View>
            );
          })}
        </View>
        {!!status && !!repairNote(status) && <Text style={s.detail}>{repairNote(status)}</Text>}
        {!status?.stop_requested && (
          <Text testID="translation-running" style={s.detail}>
            {typeof createdAt === 'number' && Number.isFinite(createdAt) ? `Running for ${fmtClock(Math.max(0, now - createdAt))}. ` : ''}
            You can leave this page. The translation keeps going and shows up in your library.
          </Text>
        )}
        {lines.length > 0 && (
          <View testID="transcript-preview" style={{ marginTop: 20, gap: 8 }}>
            <Text style={{ fontFamily: F.bold, color: C.ink, fontSize: 17 }}>Transcript preview</Text>
            {lines.map((line, i) => <Text key={i} style={{ fontFamily: F.regular, color: C.ink, fontSize: 16, lineHeight: 23 }}>
              <Text style={{ color: C.grey }}>{fmtClock(line.start)} </Text>{line.text}
            </Text>)}
          </View>
        )}
        <View style={{ flexGrow: 1, minHeight: 24 }} />
        <Pressable accessibilityRole="button" onPress={onTranslateAnother} style={({ pressed }) => [s.btn, pressed && { opacity: 0.6 }]}>
          <Text style={s.btnLabel}>Translate another while you wait</Text>
        </Pressable>
        <Pressable accessibilityRole="button" onPress={onCancel} style={({ pressed }) => [s.cancel, pressed && { opacity: 0.6 }]}>
          <Text style={s.cancelLabel}>Cancel translation</Text>
        </Pressable>
      </ScrollView>
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, width: '100%', maxWidth: 520, alignSelf: 'center' },
  header: { height: 64, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 6 },
  back: { width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center' },
  title: { color: C.ink, fontFamily: F.display, fontSize: 20, letterSpacing: -0.3 },
  main: { flexGrow: 1, paddingHorizontal: 20, paddingTop: 8, paddingBottom: 24 },
  fileRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  thumb: { width: 52, height: 52, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  play: { width: 28, height: 28, borderRadius: 14, backgroundColor: 'rgba(255,255,255,0.85)', alignItems: 'center', justifyContent: 'center' },
  fileText: { flex: 1, minWidth: 0, gap: 2 },
  fileName: { color: C.ink, fontFamily: F.bold, fontSize: 16 },
  fileSub: { color: C.grey, fontFamily: F.regular, fontSize: 14 },
  list: { marginTop: 20, gap: 4 },
  row: { minHeight: 48, borderRadius: 14, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 14 },
  rowActive: { backgroundColor: C.mist },
  rowLabel: { color: C.ink, fontFamily: F.regular, fontSize: 16 },
  rowLabelActive: { fontFamily: F.bold },
  rowLabelMuted: { color: C.grey },
   stage: { marginTop: 20, color: C.ink, fontFamily: F.medium, fontSize: 15 },
   detail: { marginTop: 16, color: C.grey, fontFamily: F.regular, fontSize: 16, lineHeight: 23 },
   step: { marginTop: 20, color: C.grey, fontFamily: F.regular, fontSize: 15 },
  bar: { marginTop: 16, flexDirection: 'row', gap: 6 },
  seg: { flex: 1, height: 8, borderRadius: 4, backgroundColor: C.line, overflow: 'hidden' },
  fill: { height: 8, backgroundColor: C.marigold },
  btn: { height: 56, borderRadius: 28, borderWidth: 1.5, borderColor: C.ink, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 },
  btnLabel: { color: C.ink, fontFamily: F.bold, fontSize: 17, textAlign: 'center' },
  cancel: { minHeight: 48, marginTop: 6, alignItems: 'center', justifyContent: 'center' },
  cancelLabel: { color: C.deepViolet, fontFamily: F.bold, fontSize: 15 },
});

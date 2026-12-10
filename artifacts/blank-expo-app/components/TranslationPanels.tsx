import { useEvent } from 'expo';
import { fetchWithRetry as fetch } from '@/lib/resilientRequest';
import { activeCue, captionsVisible, parseVtt, type CaptionKind, type Cue } from '@/lib/captions';
import { exportCaptionFile } from '@/lib/captionExport';
import { useVideoPlayer, VideoView, type VideoSource } from 'expo-video';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, Text, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import { LANGUAGES, type Language } from '@/languages';
import { apiBase, type JobStatus, type MediaFile } from '@/lib/translation';
import { translationStyles as styles } from '@/constants/translationStyles';
import { saveTranslatedFile, shareTranslatedFile } from '@/lib/translationExport';
import { C, F } from '@/constants/translationStyles';
import { TranslationResultLayout } from '@/components/TranslationResultLayout';
import { TranslationProgressPanel } from '@/components/TranslationProgressPanel';
import { useAuth } from '@clerk/expo';
import { bearerHeaders } from '@/lib/auth';
import { useTranslationTokenGetter } from '@/lib/guestTrial';
import type { RatingFeedback } from '@/lib/useRatingFeedback';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { SubtitleStyleSheet } from '@/components/SubtitleStyleSheet';
import { DEFAULT_SUBTITLE_STYLE, exportStyledSubtitleVideo, isSubtitleStyle, loadSubtitleStyle, saveSubtitleStyle, subtitleStyleLabel, type SubtitleStyle } from '@/lib/subtitleStyle';
import type { DownloadOption } from '@/components/TranslationResultLayout';
import { AudioResultPlayback, type PlaybackResume } from '@/components/AudioResultPlayback';
import { WrongLanguageSheet } from '@/components/WrongLanguageSheet';

function PreviewFallback() {
  return (
    <Text style={[styles.videoError, { top: 64 }]}>
      Preview unavailable. Your translation is ready. You can still Download or Share it below.
    </Text>
  );
}

// Keep native player failures separate from the completed job and export controls.
// The hook owns player disposal; never call into a released player during cleanup.
function ResultPlayback({ source, cues, captionsOn, resume = null, onState }: { source: VideoSource; cues: readonly Cue[]; captionsOn: boolean; resume?: PlaybackResume; onState?: (t: number, playing: boolean) => void }) {
  const player = useVideoPlayer(source);
  const [now, setNow] = useState(0);
  const onStateRef = useRef(onState); onStateRef.current = onState;
  const resumeRef = useRef(resume);
  const applied = useRef(false);
  useEffect(() => {
    try { player.timeUpdateEventInterval = 0.25; } catch { /* player released */ }
    const sub = player.addListener('timeUpdate', (e) => { setNow(e.currentTime); let playing = false; try { playing = player.playing; } catch { /* released */ } onStateRef.current?.(e.currentTime, playing); });
    const sub2 = player.addListener('playingChange', (e) => { let t = 0; try { t = player.currentTime; } catch { /* released */ } onStateRef.current?.(t, e.isPlaying); });
    return () => { try { sub.remove(); sub2.remove(); } catch { /* released */ } };
  }, [player]);
  const cue = captionsOn ? activeCue(cues, now) : null;
  const { status, error } = useEvent(player, 'statusChange', { status: player.status });
  const [playError, setPlayError] = useState(false);
  useEffect(() => {
    const r = resumeRef.current;
    if (r) return; // a resumed switch starts once the new source is ready
    try { player.play(); } catch { setPlayError(true); }
  }, [player]);
  useEffect(() => {
    const r = resumeRef.current;
    if (!r || applied.current || status !== 'readyToPlay') return;
    applied.current = true;
    try { player.currentTime = r.t; if (!r.paused) player.play(); } catch { setPlayError(true); }
  }, [player, status]);
  return (
    <>
      <VideoView player={player} style={styles.video} contentFit="contain" nativeControls surfaceType="textureView" />
      {cue && (
        <View pointerEvents="none" style={{ position: 'absolute', left: 12, right: 12, bottom: 64, alignItems: 'center' }}>
          <View style={{ maxWidth: '100%', paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, backgroundColor: 'rgba(20,12,32,0.82)' }}>
            {cue.lines.map((line, i) => (
              <Text key={i} style={{ color: '#FAF6F0', fontSize: 16, lineHeight: 22, textAlign: 'center' }}>{line}</Text>
            ))}
          </View>
        </View>
      )}
      {(playError || status === 'error') && (
        <Text style={[styles.videoError, { top: 64 }]}>
          {error?.message || 'Preview unavailable. You can still Download or Share your translation below.'}
        </Text>
      )}
    </>
  );
}

export function PrimaryButton({
  label,
  onPress,
  disabled = false,
  outline = false,
  plus = false,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  outline?: boolean;
  plus?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        outline ? styles.buttonOutline : styles.buttonSolid,
        (pressed || disabled) && styles.buttonDim,
      ]}
    >
      {plus && <Text style={styles.buttonPlus}>+</Text>}
      <Text style={[styles.buttonLabel, outline && styles.buttonOutlineLabel]}>{label}</Text>
    </Pressable>
  );
}

export function StatusLine({ children, error = false }: { children: string; error?: boolean }) {
  return (
    <Text accessibilityRole={error ? 'alert' : undefined} style={[styles.statusLine, error && styles.errorText]}>
      {children}
    </Text>
  );
}

function stageLabel(stage: string): string {
  const labels: Record<string, string> = {
    queued: 'Preparing your file',
    extracting: 'Listening to the speech',
    transcribing: 'Listening to the speech',
    translating: 'Translating the words',
    dubbing: 'Recording the new voices',
    mixing: 'Finishing your video…',
    settling: 'Finishing your video…',
  };
  return labels[stage] ?? 'Working on your translation';
}

export function ProgressPanel({
  media,
  language,
  percent,
  stage,
  onCancel,
  onBack,
  onTranslateAnother,
  currentStage,
  status,
}: {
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
  return <TranslationProgressPanel media={media} language={language} percent={percent} stage={stage} status={status} onCancel={onCancel} onBack={onBack} onTranslateAnother={onTranslateAnother} currentStage={currentStage} />;
}

export function StoppingPanel({ media, failed, onRetry, onBack }: {
  media: MediaFile;
  failed: boolean;
  onRetry: () => void;
  onBack: () => void;
}) {
  return (
    <View style={styles.flowPanel}>
      <View style={styles.flowTop}>
        <Pressable accessibilityRole="button" accessibilityLabel="Back to Home" onPress={onBack} style={{ width: 44, height: 48, justifyContent: 'center' }}>
          <Svg width={24} height={24} viewBox="0 0 24 24"><Path d="M19 12H5m7-7-7 7 7 7" fill="none" stroke={C.ink} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></Svg>
        </Pressable>
        <Text style={styles.eyebrow}>CANCELLING</Text>
        <Text style={styles.flowHeadline}>Stopping the translation</Text>
        <Text numberOfLines={1} style={styles.fileName}>{media.name}</Text>
      </View>
      <View style={styles.progressCenter}>
        {!failed && <ActivityIndicator size="large" />}
        <Text style={styles.currentStage}>
          {failed
            ? 'The server has not confirmed cancellation. Check your connection and retry.'
            : 'Removing the active task before another file can begin…'}
        </Text>
      </View>
      {failed && <View style={styles.flowFooter}><PrimaryButton label="Retry cancellation" onPress={onRetry} outline /></View>}
    </View>
  );
}

export function ResultPanel({
  ownerKey,
  jobId,
  language,
  mediaName,
  resultUrl,
  onBack,
  expiresAt,
  feedback,
  onDelete,
  onTranslateAnother,
  onCorrected,
}: {
  /** Wrong-language redo accepted: replace this queue entry's job (free, once per video). */
  onCorrected?: (newJobId: string, sourceCode: string) => void;
  onTranslateAnother?: () => void;
  expiresAt?: number | null;
  feedback: RatingFeedback;
  onDelete: () => void;
  ownerKey: string;
  jobId: string;
  language: Language;
  mediaName: string;
  resultUrl: string;
  onBack: () => void;
}) {
  const { getToken: clerkGetToken, userId, isLoaded } = useAuth();
  const getToken = useTranslationTokenGetter(clerkGetToken, userId);
  const currentOwnerKeyRef = useRef<string | null>(null);
  currentOwnerKeyRef.current = isLoaded ? userId ? `user:${userId}` : 'guest' : null;
  const [source, setSource] = useState<VideoSource | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [sharing, setSharing] = useState(false);
  const exportInFlight = useRef(false);
  const resultBlob = useRef<{ ownerKey: string; resultUrl: string; blob: Blob } | null>(null);
  const [downloadNotice, setDownloadNotice] = useState<{ text: string; error: boolean } | null>(null);
  const [playbackError, setPlaybackError] = useState('');
  const [meta, setMeta] = useState<JobStatus | null>(null);
  const [audioOnly,setAudioOnly]=useState(false);
  const [previewFallback,setPreviewFallback]=useState(false);
  const [cues, setCues] = useState<Cue[]>([]);
  const [transcript, setTranscript] = useState<{ start: number; text: string }[] | null>(null);
  const [captionChoice, setCaptionChoice] = useState<boolean | null>(null);
  const [captionBusy, setCaptionBusy] = useState<CaptionKind | null>(null);
  const hasSubs = !!(meta && (meta.add_subtitles || meta.subtitles_only));
  const captionsOn = captionsVisible(meta, captionChoice);
  const [kind, setKind] = useState<'result' | 'original'>('result');
  const posRef = useRef({ t: 0, playing: false });
  const [resume, setResume] = useState<PlaybackResume>(null);
  const [wrongOpen, setWrongOpen] = useState(false);
  const onPlayState = (t: number, playing: boolean) => { posRef.current = { t, playing }; };
  const [subStyle, setSubStyle] = useState<SubtitleStyle>(DEFAULT_SUBTITLE_STYLE);
  const [styleOpen, setStyleOpen] = useState(false);
  const [styledBusy, setStyledBusy] = useState(false);
  const [renderStart, setRenderStart] = useState(0);
  const [tick, setTick] = useState(0);
  useEffect(() => { let alive = true; void loadSubtitleStyle(ownerKey).then((v) => { if (alive) setSubStyle(v); }); return () => { alive = false; }; }, [ownerKey]);
  useEffect(() => { if (!styledBusy) return; const t = setInterval(() => setTick((n) => n + 1), 1000); return () => clearInterval(t); }, [styledBusy]);
  const exportStyled = async (st: SubtitleStyle, action: 'save' | 'share' = 'save') => {
    if (exportInFlight.current || ownerKey !== currentOwnerKeyRef.current) return;
    exportInFlight.current = true; setStyledBusy(true); setRenderStart(Date.now()); setDownloadNotice(null);
    try {
      const stem = mediaName.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'video';
      const text = await exportStyledSubtitleVideo(jobId, st, `${stem}-${language.code}-subtitled.mp4`, getToken, () => ownerKey === currentOwnerKeyRef.current, action);
      if (ownerKey === currentOwnerKeyRef.current) setDownloadNotice({ text, error: false });
    } catch (e) {
      if (ownerKey === currentOwnerKeyRef.current) setDownloadNotice({ text: `Couldn't download the video with subtitles. ${e instanceof Error ? e.message : 'Please try again.'} Tap Download to retry.`, error: true });
    } finally { exportInFlight.current = false; if (ownerKey === currentOwnerKeyRef.current) setStyledBusy(false); }
  };

  // Job metadata and WebVTT use the same owner headers as the video; failures never block playback.
  useEffect(() => {
    let active = true;
    setMeta(null); setCues([]); setTranscript(null); setCaptionChoice(null); setKind('result'); setResume(null); posRef.current = { t: 0, playing: false };
    void (async () => {
      try {
        const headers = await bearerHeaders(getToken);
        const base = `${apiBase()}/jobs/${encodeURIComponent(jobId)}`;
        const status = await fetch(base, { headers, quiet: true });
        if (!status.ok) { if (active) setTranscript([]); return; }
        const m = (await status.json()) as JobStatus;
        if (!active || ownerKey !== currentOwnerKeyRef.current) return;
        setMeta(m);
        setTranscript((Array.isArray(m.transcript) ? m.transcript : []).filter((l) => l && typeof l.text === 'string' && Number.isFinite(l.start)).map((l) => ({ start: l.start, text: l.text })));
        if (m.add_subtitles || m.subtitles_only) {
          const vtt = await fetch(`${base}/captions`, { headers, quiet: true });
          if (vtt.ok && active && ownerKey === currentOwnerKeyRef.current) setCues(parseVtt(await vtt.text()));
        }
      } catch { if (active) setTranscript((t) => t ?? []); /* captions are optional */ }
    })();
    return () => { active = false; };
  }, [getToken, jobId, ownerKey, userId]);

  const exportCaptions = async (kind: CaptionKind) => {
    if (exportInFlight.current || ownerKey !== currentOwnerKeyRef.current) return;
    exportInFlight.current = true; setCaptionBusy(kind); setDownloadNotice(null);
    try {
      const text = await exportCaptionFile(kind, jobId, mediaName, getToken, () => ownerKey === currentOwnerKeyRef.current);
      if (ownerKey === currentOwnerKeyRef.current) setDownloadNotice({ text, error: false });
    } catch (e) {
      if (ownerKey === currentOwnerKeyRef.current) setDownloadNotice({ text: e instanceof Error ? e.message : 'Could not export the file.', error: true });
    } finally { exportInFlight.current = false; if (ownerKey === currentOwnerKeyRef.current) setCaptionBusy(null); }
  };

  useEffect(() => {
    let active = true;
    let objectUrl: string | null = null;
    if(!previewFallback)resultBlob.current = null;
    const loadResult = async () => {
      setPlaybackError('');
      setSource(null);
      try {
        const headers = await bearerHeaders(getToken);
        if (!active || ownerKey !== currentOwnerKeyRef.current) return;
        const metadata=await fetch(`${apiBase()}/jobs/${encodeURIComponent(jobId)}`,{headers});
        if(!metadata.ok)throw new Error('Could not verify this result’s media format.');
        const info=await metadata.json() as JobStatus;
        if(!active||ownerKey!==currentOwnerKeyRef.current)return;
        setAudioOnly(info.audio_only===true);
        setMeta(info);
        const playbackUrl=kind==='original'&&!info.subtitles_only?`${apiBase()}/jobs/${encodeURIComponent(jobId)}/original`:info.audio_only&&previewFallback?`${apiBase()}/jobs/${encodeURIComponent(jobId)}/preview`:resultUrl;
        if (Platform.OS === 'web') {
          const response = await fetch(playbackUrl, { headers });
          if (!response.ok) throw new Error('Please try again in a moment.');
          const blob = await response.blob();
          if (!active || ownerKey !== currentOwnerKeyRef.current) return;
          if(!previewFallback&&kind==='result')resultBlob.current = { ownerKey, resultUrl, blob };
          objectUrl = URL.createObjectURL(blob);
          setSource({ uri: objectUrl });
        } else {
          if (!active || ownerKey !== currentOwnerKeyRef.current) return;
          setSource({ uri: playbackUrl, contentType: 'progressive', headers });
        }
      } catch (loadError) {
        if (active && ownerKey === currentOwnerKeyRef.current) {
          setPlaybackError(loadError instanceof Error ? loadError.message : "The translated video couldn't be opened.");
        }
      }
    };
    void loadResult();
    return () => {
      active = false;
      if(!previewFallback)resultBlob.current = null;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [getToken, ownerKey, resultUrl, userId, isLoaded,jobId,previewFallback,kind]);

  const onExport = async (action: 'save' | 'share') => {
    if (exportInFlight.current || ownerKey !== currentOwnerKeyRef.current) return;
    if(!meta){setDownloadNotice({text:'The media format is still loading. Try again in a moment.',error:true});return;}
    exportInFlight.current = true;
    if (action === 'save') setDownloading(true);
    else setSharing(true);
    setDownloadNotice(null);
    try {
      const loaded = resultBlob.current;
      const text = await (action === 'save' ? saveTranslatedFile : shareTranslatedFile)({
        resultUrl,
        sourceName: mediaName,
        languageName:language.name,
        format:meta,
        jobId,
        getToken,
        shouldContinue: () => ownerKey === currentOwnerKeyRef.current,
        webBlob: loaded?.ownerKey === ownerKey && loaded.resultUrl === resultUrl ? loaded.blob : undefined,
      });
      if (ownerKey === currentOwnerKeyRef.current) setDownloadNotice({ text, error: false });
    } catch (downloadError) {
      if (ownerKey === currentOwnerKeyRef.current) {
        setDownloadNotice({
          text: downloadError instanceof Error ? downloadError.message : `Could not ${action} the translated file.`,
          error: true,
        });
      }
    } finally {
      exportInFlight.current = false;
      if (ownerKey === currentOwnerKeyRef.current) {
        setDownloading(false);
        setSharing(false);
      }
    }
  };

  const langLabel = (code?: string | null) => {
    if (!code || code === 'auto') return null;
    const base = code.split('-')[0];
    return LANGUAGES.find((l) => l.code === code)?.name ?? LANGUAGES.find((l) => l.code.split('-')[0] === base)?.name ?? code;
  };
  const srcName = langLabel(meta?.detected_language) ?? langLabel(meta?.source_lang) ?? 'Original';
  const isDub = !!meta && !meta.subtitles_only;
  const mins = meta?.duration_sec ? `${Math.floor(meta.duration_sec / 60)}:${String(Math.round(meta.duration_sec % 60)).padStart(2, '0')}` : null;
  const mode = meta ? (meta.subtitles_only ? 'Subtitles' : audioOnly ? 'Audio' : 'Dub') : '';
  const options: DownloadOption[] = meta ? [
    ...(isDub ? [{ key: 'result', icon: audioOnly ? 'audio' as const : 'video' as const, label: `${audioOnly ? 'Audio' : 'Video'} · ${language.name} translation`, hint: Platform.OS === 'android' ? `Saved to ${audioOnly ? 'Music' : 'Gallery'}` : (meta.output_extension ?? 'mp4').toUpperCase() }] : []),
    ...(!audioOnly ? [{ key: 'subtitled', icon: 'subs' as const, label: 'Video with subtitles', hint: subtitleStyleLabel(subStyle), onChangeStyle: () => setStyleOpen(true) }] : []),
    { key: 'text', icon: 'text' as const, label: 'Subtitles as text (.txt)', hint: 'All translated lines' },
  ] : [];
  const elapsed = styledBusy ? Math.max(0, Math.round((Date.now() - renderStart) / 1000)) + tick * 0 : 0;
  const busyLabel = styledBusy ? `Preparing… ${elapsed}s` : downloading ? 'Downloading…' : captionBusy ? 'Preparing…' : null;
  const switchKind = (k: 'result' | 'original') => {
    if (k === kind) return;
    setResume({ t: posRef.current.t, paused: !posRef.current.playing });
    setPreviewFallback(false); setKind(k);
  };
  const canCorrect = !!userId && !!onCorrected && !!meta && !meta.partial && !meta.correction_used;

  return (
    <>
    <TranslationResultLayout
      audioOnly={audioOnly}
      mediaName={mediaName}
      metaChip={`${srcName} → ${language.name}`}
      metaDetail={[mins, mode].filter(Boolean).join(' · ')}
      onWrongLanguage={canCorrect ? () => setWrongOpen(true) : undefined}
      sharing={sharing}
      notice={downloadNotice}
      onBack={onBack}
      expiresAt={expiresAt}
      feedback={feedback}
      onDelete={onDelete}
      onTranslateAnother={onTranslateAnother}
      transcript={transcript}
      busyLabel={busyLabel}
      progress={styledBusy ? `Adding ${subtitleStyleLabel(subStyle).toLowerCase()} subtitles. No new translation, no charge.` : null}
      downloadOptions={options}
      onPickDownload={(k) => {
        if (k === 'result') void onExport('save');
        else if (k === 'subtitled') void exportStyled(subStyle);
        else void exportCaptions('text');
      }}
      onShare={() => { if (meta?.subtitles_only) void exportStyled(subStyle, 'share'); else void onExport('share'); }}
      modeToggle={isDub ? (
        <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', marginTop: 12, backgroundColor: C.white, borderWidth: 1, borderColor: C.line, borderRadius: 14, padding: 3 }}>
          {(['result', 'original'] as const).map((k) => (
            <Pressable key={k} accessibilityRole="radio" accessibilityState={{ checked: kind === k }} onPress={() => switchKind(k)}
              style={{ flex: 1, minHeight: 38, borderRadius: 11, alignItems: 'center', justifyContent: 'center', backgroundColor: kind === k ? C.ink : 'transparent' }}>
              <Text style={{ fontFamily: F.bold, fontSize: 13, color: kind === k ? C.paper : C.grey }}>{k === 'result' ? `${language.name} translation` : 'Original'}</Text>
            </Pressable>
          ))}
        </View>
      ) : undefined}
      belowVideo={hasSubs && !audioOnly && kind === 'result' ? (
        <Pressable accessibilityRole="switch" accessibilityLabel="Subtitles" accessibilityState={{ checked: captionsOn }} onPress={() => setCaptionChoice(!captionsOn)} hitSlop={6}
          style={{ alignSelf: 'flex-start', marginTop: 8, minHeight: 32, justifyContent: 'center' }}>
          <Text style={{ fontFamily: F.medium, fontSize: 13, color: C.deepViolet, textDecorationLine: 'underline' }}>Subtitles: {captionsOn ? 'On' : 'Off'}</Text>
        </Pressable>
      ) : undefined}
      video={(
        <>
          {source ? (
            <ErrorBoundary key={`${ownerKey}:${resultUrl}:${kind}`} FallbackComponent={PreviewFallback}>
              {audioOnly ? <View style={{width:'100%',gap:6}}>
                <AudioResultPlayback source={source} resume={resume} onState={onPlayState} onUnsupported={()=>{
                  if(!previewFallback&&kind==='result')setPreviewFallback(true);
                  else setPlaybackError('The preview could not play. You can still Download or Share the original-format audio.');
                }} />
                {previewFallback&&<Text style={{color:C.grey,fontSize:12}}>M4A preview · Download and Share keep the original audio format.</Text>}
              </View> : <ResultPlayback source={source} cues={kind === 'result' ? cues : []} captionsOn={captionsOn && kind === 'result'} resume={resume} onState={onPlayState} />}
            </ErrorBoundary>
          ) : !playbackError ? <ActivityIndicator color={audioOnly ? C.ink : C.paper} /> : null}
          {!!playbackError && <Text style={[styles.videoError, { top: 16 }]}>{playbackError}</Text>}
        </>
      )}
    />
    {canCorrect && (
      <WrongLanguageSheet visible={wrongOpen} jobId={jobId} detectedName={langLabel(meta?.detected_language)} getToken={getToken}
        isCurrentOwner={() => ownerKey === currentOwnerKeyRef.current}
        onClose={() => setWrongOpen(false)}
        onCorrected={(nid, code) => { setWrongOpen(false); onCorrected?.(nid, code); }} />
    )}
    <SubtitleStyleSheet visible={styleOpen} initial={subStyle} getToken={getToken} languageCode={language.code} frameUrl={`${apiBase()}/jobs/${encodeURIComponent(jobId)}/frame`}
      sampleText={transcript?.find((l) => l.text.trim())?.text.slice(0, 60)}
      onCancel={() => setStyleOpen(false)}
      onApply={(st) => { setStyleOpen(false); if (isSubtitleStyle(st)) { setSubStyle(st); void saveSubtitleStyle(ownerKey, st); void exportStyled(st); } }} />
    </>
  );
}

export function progressStage(status: JobStatus | null): string {
  if (status?.queue_notice) return status.queue_notice;
  return stageLabel(status?.stage ?? 'queued');
}
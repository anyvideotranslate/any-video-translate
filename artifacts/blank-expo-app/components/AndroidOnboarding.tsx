import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Modal, View, Text, Pressable, ScrollView, StyleSheet, useWindowDimensions, Animated, Easing, ActivityIndicator,
  type NativeScrollEvent, type NativeSyntheticEvent,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Svg, { Path, Circle, Rect } from 'react-native-svg';
import { useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';
import { C, F, scriptFont } from '../constants/translationStyles';
import { DEMO_LANGS, FEATURES, LANG_CYCLE_MS, SPEAKER_CYCLE_MS, MAIN_WAVE, MALE_WAVE, FEMALE_WAVE } from './onboardingData';

type Props = { visible: boolean; onViewed: () => void; onStart: () => void; starting?: boolean; error?: string | null };
const PAGES = 3;
const AMBER = '#F4A62A';
const SOFT = '#FCEBCB';
const LINE = '#ECE4D9';
const MUTED = '#6B6274';

/* ---------- moving waveform ---------- */
function Bar({ h, delay, live, color }: { h: number; delay: number; live: boolean; color: string }) {
  const v = useRef(new Animated.Value(0.6)).current;
  useEffect(() => {
    if (!live) { v.stopAnimation(); Animated.timing(v, { toValue: 0.6, duration: 200, useNativeDriver: true }).start(); return; }
    const loop = Animated.loop(Animated.sequence([
      Animated.delay(delay),
      Animated.timing(v, { toValue: 1.15, duration: 550, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
      Animated.timing(v, { toValue: 0.35, duration: 550, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [live, delay, v]);
  return <Animated.View style={{ width: 4, height: h, borderRadius: 2, backgroundColor: color, transform: [{ scaleY: v }] }} />;
}
function Wave({ bars, live, color = AMBER }: { bars: number[]; live: boolean; color?: string }) {
  return (
    <View style={s.wave} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {bars.map((h, i) => (
        <Bar key={i} h={h} live={live} color={color}
          delay={i % 5 === 4 ? 450 : i % 3 === 2 ? 300 : i % 2 === 1 ? 150 : 0} />
      ))}
    </View>
  );
}

function SpeakerIcon() {
  return (
    <Svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke={C.ink} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      <Path d="M4 10v4h3.5l4.5 4V6L7.5 10z" /><Path d="M16 9.5a3.5 3.5 0 0 1 0 5" /><Path d="M18.5 7a7 7 0 0 1 0 10" />
    </Svg>
  );
}
function PauseIcon() {
  return <Svg width={14} height={14} viewBox="0 0 24 24" fill={C.ink}><Rect x={6} y={5} width={4} height={14} rx={1} /><Rect x={14} y={5} width={4} height={14} rx={1} /></Svg>;
}

/* ---------- Page 1 ---------- */
function WelcomePage({ active }: { active: boolean }) {
  const [idx, setIdx] = useState(0);
  const [wantPlay, setWantPlay] = useState(false);
  const fade = useRef(new Animated.Value(1)).current;
  const idxRef = useRef(0);
  idxRef.current = idx;
  const player = useAudioPlayer(DEMO_LANGS[0].audio);
  const status = useAudioPlayerStatus(player);
  const playing = wantPlay && status.playing;

  const stop = useCallback(() => {
    setWantPlay(false);
    try { player.pause(); player.seekTo(0); } catch { /* released */ }
  }, [player]);

  useEffect(() => { if (!active) stop(); }, [active, stop]);
  useEffect(() => { if (wantPlay && status.didJustFinish) stop(); }, [status.didJustFinish, wantPlay, stop]);

  const crossTo = useCallback((next: number) => {
    Animated.timing(fade, { toValue: 0, duration: 180, useNativeDriver: true }).start(() => {
      setIdx(next);
      Animated.timing(fade, { toValue: 1, duration: 180, useNativeDriver: true }).start();
    });
  }, [fade]);

  useEffect(() => {
    if (!active || wantPlay) return;
    const t = setInterval(() => crossTo((idxRef.current + 1) % DEMO_LANGS.length), LANG_CYCLE_MS);
    return () => clearInterval(t);
  }, [active, wantPlay, crossTo]);

  const play = (i: number) => {
    try { player.replace(DEMO_LANGS[i].audio); player.seekTo(0); player.play(); setWantPlay(true); } catch { setWantPlay(false); }
  };
  const select = (i: number) => {
    if (i === idx) return;
    const was = wantPlay;
    try { player.pause(); } catch { /* noop */ }
    crossTo(i);
    if (was) play(i);
  };
  const cur = DEMO_LANGS[idx];
  const loading = wantPlay && !status.playing && !status.isLoaded;

  return (
    <>
      <Text style={s.h1} accessibilityRole="header">Any video.{'\n'}<Text style={s.mark}>Your language.</Text>{'\n'}A real voice.</Text>
      <View style={s.chips} accessibilityRole="tablist">
        {DEMO_LANGS.map((l, i) => (
          <Pressable key={l.code} onPress={() => select(i)} accessibilityRole="tab" accessibilityState={{ selected: i === idx }}
            accessibilityLabel={l.name} testID={`onboarding-lang-${l.code}`} style={[s.chip, i === idx && s.chipOn]}>
            <Text style={[s.chipText, { fontFamily: scriptFont(l.code, true) }]}>{l.label}</Text>
          </Pressable>
        ))}
      </View>
      <View style={s.card}>
        <Svg style={StyleSheet.absoluteFill} viewBox="0 0 300 236" preserveAspectRatio="xMidYMid slice">
          <Rect width={300} height={236} fill="#2F1D3D" />
          <Circle cx={150} cy={60} r={95} fill="#4A2C4F" opacity={0.7} />
        </Svg>
        <Svg width={74} height={84} viewBox="0 0 74 84" style={s.face}>
          <Rect x={0} y={0} width={74} height={84} rx={36} fill="#D9A273" />
          <Path d="M0 36 A37 36 0 0 1 74 36 L74 22 L0 22 Z" fill="#2A1A3D" />
          <Rect x={0} y={0} width={74} height={22} rx={11} fill="#2A1A3D" />
        </Svg>
        <Pressable testID="onboarding-demo-play" onPress={() => (wantPlay ? stop() : play(idx))} style={s.listen}
          accessibilityRole="button" accessibilityLabel={wantPlay ? `Pause ${cur.name}` : `Play ${cur.name}`}>
          {wantPlay ? <PauseIcon /> : <SpeakerIcon />}
          <Text style={s.listenText}>{loading ? 'Loading' : wantPlay ? 'Pause' : 'Tap to hear it'}</Text>
        </Pressable>
        <Animated.View style={{ opacity: fade }}>
          <Text style={s.np}>NOW PLAYING IN {cur.name.toUpperCase()}</Text>
          <Text style={[s.line, { fontFamily: scriptFont(cur.code, true), textAlign: cur.rtl ? 'right' : 'left', writingDirection: cur.rtl ? 'rtl' : 'ltr' }]}>
            “{cur.text}”
          </Text>
        </Animated.View>
        <Wave bars={MAIN_WAVE} live={active} />
      </View>
    </>
  );
}

/* ---------- Page 2 ---------- */
function Rise({ delay, run, children }: { delay: number; run: boolean; children: React.ReactNode }) {
  const v = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!run) { v.setValue(0); return; }
    const a = Animated.timing(v, { toValue: 1, duration: 500, delay, easing: Easing.out(Easing.ease), useNativeDriver: true });
    a.start();
    return () => a.stop();
  }, [run, delay, v]);
  return <Animated.View style={{ opacity: v, transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [14, 0] }) }] }}>{children}</Animated.View>;
}
function MicIcon() {
  return <Svg width={20} height={20} viewBox="0 0 24 24" fill="none" stroke={C.ink} strokeWidth={2} strokeLinecap="round"><Rect x={9} y={3} width={6} height={11} rx={3} /><Path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></Svg>;
}
function PairIcon() {
  return <Svg width={20} height={20} viewBox="0 0 24 24" fill="none" stroke={C.ink} strokeWidth={2} strokeLinecap="round"><Circle cx={8} cy={7} r={3} /><Circle cx={16} cy={7} r={3} /><Path d="M3 20c0-4 2-6 5-6s5 2 5 6M11 20c0-4 2-6 5-6s5 2 5 6" /></Svg>;
}
function CardIcon() {
  return <Svg width={20} height={20} viewBox="0 0 24 24" fill="none" stroke={C.ink} strokeWidth={2} strokeLinecap="round"><Rect x={3} y={6} width={18} height={12} rx={2} /><Path d="M3 10h18M4 4l16 16" /></Svg>;
}
function PersonIcon({ female, size }: { female?: boolean; size: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      {female && <Path d="M5 13c0-7 3-10 7-10s7 3 7 10z" fill="#2A1A3D" />}
      <Circle cx={12} cy={10} r={5} fill="#D9A273" />
      {!female && <Path d="M7 9c0-3 2-5 5-5s5 2 5 5c-2-1-6-2-10 0z" fill="#2A1A3D" />}
      <Path d="M4 23c0-5 4-7 8-7s8 2 8 7z" fill={female ? AMBER : '#4A2C4F'} />
    </Svg>
  );
}
function Feat({ icon, title, sub }: { icon: React.ReactNode; title: string; sub: string }) {
  return (
    <View style={s.feat}>
      <View style={s.featIcon}>{icon}</View>
      <View style={{ flex: 1 }}><Text style={s.featTitle}>{title}</Text><Text style={s.featSub}>{sub}</Text></View>
    </View>
  );
}
function Speaker({ female, talk }: { female?: boolean; talk: boolean }) {
  const v = useRef(new Animated.Value(talk ? 1 : 0)).current;
  useEffect(() => { Animated.timing(v, { toValue: talk ? 1 : 0, duration: 250, useNativeDriver: true }).start(); }, [talk, v]);
  return (
    <Animated.View style={{ opacity: v.interpolate({ inputRange: [0, 1], outputRange: [0.55, 1] }), transform: [{ scale: v.interpolate({ inputRange: [0, 1], outputRange: [1, 1.04] }) }] }}>
      <View style={[s.bub, female && s.bubR, talk && s.bubTalk]}>
        <View style={s.av}><PersonIcon female={female} size={20} /></View>
        <Text style={[s.bubText, female && { color: C.paper, textAlign: 'right' }]}>{female ? 'Female voice' : 'Male voice'}</Text>
        <Wave bars={female ? FEMALE_WAVE : MALE_WAVE} live={talk} />
      </View>
    </Animated.View>
  );
}
function VoicesPage({ active }: { active: boolean }) {
  const [t, setT] = useState(0);
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => setT((x) => x ^ 1), SPEAKER_CYCLE_MS);
    return () => clearInterval(id);
  }, [active]);
  return (
    <>
      <Text style={[s.h2, { fontSize: 28 }]} accessibilityRole="header">Voices that sound like a native</Text>
      <Text style={[s.p, { fontSize: 16, marginTop: 10 }]}>Not a flat, robotic read-out.</Text>
      <View style={{ marginTop: 4 }}>
        <Rise delay={150} run={active}><Feat icon={<MicIcon />} {...FEATURES.accent} /></Rise>
        <Rise delay={550} run={active}><Feat icon={<PairIcon />} {...FEATURES.gender} /></Rise>
        <Rise delay={900} run={active}>
          <View style={s.sub}>
            <Speaker talk={t === 0} />
            <Speaker female talk={t === 1} />
          </View>
        </Rise>
        <Rise delay={1400} run={active}><Feat icon={<CardIcon />} {...FEATURES.price} /></Rise>
      </View>
    </>
  );
}

/* ---------- Page 3 ---------- */
function TryPage() {
  return (
    <>
      <Text style={[s.h2, { marginTop: 8 }]} accessibilityRole="header">Try it free:{'\n'}5 minutes on us</Text>
      <Text style={[s.p, { fontSize: 16 }]}>No credit card needed. No sign-up needed.</Text>
    </>
  );
}

export function AndroidOnboarding({ visible, onViewed, onStart, starting, error }: Props) {
  const { width } = useWindowDimensions();
  const [page, setPage] = useState(0);
  const scrollRef = useRef<ScrollView>(null);
  const viewedRef = useRef(false);
  const onViewedRef = useRef(onViewed);
  onViewedRef.current = onViewed;

  useEffect(() => {
    if (visible && !viewedRef.current) { viewedRef.current = true; onViewedRef.current(); }
  }, [visible]);

  const goTo = (i: number) => {
    setPage(i);
    scrollRef.current?.scrollTo({ x: i * width, animated: true });
  };
  useEffect(() => { scrollRef.current?.scrollTo({ x: page * width, animated: false }); }, [width]); // eslint-disable-line react-hooks/exhaustive-deps

  const onEnd = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const i = Math.round(e.nativeEvent.contentOffset.x / Math.max(1, width));
    if (i !== page) setPage(Math.max(0, Math.min(PAGES - 1, i)));
  };

  return (
    <Modal visible={visible} animationType="fade" onRequestClose={() => { if (page > 0) goTo(page - 1); }} statusBarTranslucent>
      <SafeAreaView style={s.root} edges={['top', 'bottom', 'left', 'right']}>
        <ScrollView ref={scrollRef} horizontal pagingEnabled showsHorizontalScrollIndicator={false}
          onScroll={onEnd} scrollEventThrottle={32} onMomentumScrollEnd={onEnd} style={{ flex: 1 }} keyboardShouldPersistTaps="handled">
          {[0, 1, 2].map((i) => (
            <ScrollView key={i} testID={`onboarding-page-${i}`} style={{ width }} contentContainerStyle={s.pageInner}
              accessibilityElementsHidden={page !== i} importantForAccessibility={page === i ? 'auto' : 'no-hide-descendants'}>
              <View style={s.pageMax}>
                {i === 0 ? <WelcomePage active={visible && page === 0} /> : i === 1 ? <VoicesPage active={visible && page === 1} /> : <TryPage />}
              </View>
            </ScrollView>
          ))}
        </ScrollView>
        <View style={s.footer}>
          <View style={s.dots}>
            {[0, 1, 2].map((i) => (
              <Pressable key={i} testID={`onboarding-dot-${i}`} onPress={() => goTo(i)} hitSlop={8} style={s.dotHit}
                accessibilityRole="button" accessibilityLabel={`Go to page ${i + 1} of ${PAGES}`} accessibilityState={{ selected: page === i }}>
                <View style={[s.dot, page === i && s.dotOn]} />
              </Pressable>
            ))}
          </View>
          {page < PAGES - 1 ? (
            <Pressable testID="onboarding-next" onPress={() => goTo(page + 1)} accessibilityRole="button" accessibilityLabel="Next"
              style={({ pressed }) => [s.primary, pressed && { opacity: 0.85 }]}>
              <Text style={s.primaryText}>Next</Text>
            </Pressable>
          ) : (
            <>
              {error ? <View style={s.error} accessibilityLiveRegion="polite">
                <Text style={s.errorText}>Let’s try that again</Text>
                <Text style={s.errorText}>{error}</Text>
                <Pressable onPress={onStart} disabled={!!starting} accessibilityRole="button"
                  accessibilityLabel="Try again" style={{ padding: 10 }}>
                  <Text style={[s.errorText, { fontFamily: F.bold }]}>Try again</Text>
                </Pressable>
              </View> : null}
              <Pressable testID="onboarding-start" onPress={onStart} disabled={!!starting} accessibilityRole="button"
                accessibilityState={{ busy: !!starting, disabled: !!starting }}
                style={({ pressed }) => [s.primary, (pressed || starting) && { opacity: 0.85 }]}>
                {starting ? <ActivityIndicator color={C.ink} /> : <Text style={s.primaryText}>Start translating</Text>}
              </Pressable>
            </>
          )}
        </View>
      </SafeAreaView>
    </Modal>
  );
}

export default AndroidOnboarding;

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.paper },
  pageInner: { flexGrow: 1, alignItems: 'center', paddingHorizontal: 26, paddingTop: 48, paddingBottom: 16 },
  pageMax: { width: '100%', maxWidth: 480 },
  h1: { color: C.ink, fontFamily: F.display, fontSize: 36, lineHeight: 38, letterSpacing: -0.7, marginTop: 8 },
  mark: { backgroundColor: SOFT },
  h2: { color: C.ink, fontFamily: F.display, fontSize: 30, lineHeight: 33 },
  p: { color: MUTED, fontFamily: F.regular, fontSize: 17, lineHeight: 24, marginTop: 14 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 7, marginTop: 18 },
  chip: { height: 36, paddingHorizontal: 12, borderRadius: 18, borderWidth: 1.5, borderColor: LINE, backgroundColor: C.white, justifyContent: 'center' },
  chipOn: { backgroundColor: AMBER, borderColor: AMBER },
  chipText: { color: C.ink, fontSize: 14 },
  card: { marginTop: 20, borderRadius: 24, overflow: 'hidden', height: 236, padding: 18, justifyContent: 'flex-end' },
  face: { position: 'absolute', top: 20, left: '50%', marginLeft: -37 },
  listen: { position: 'absolute', top: 14, left: 14, flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: C.paper, borderRadius: 18, paddingHorizontal: 11, minHeight: 34 },
  listenText: { color: C.ink, fontFamily: F.bold, fontSize: 12.5 },
  np: { color: C.paper, opacity: 0.7, fontFamily: F.bold, fontSize: 11, letterSpacing: 0.9 },
  line: { color: C.paper, fontSize: 16, lineHeight: 22, marginTop: 4 },
  wave: { flexDirection: 'row', gap: 4, alignItems: 'center', marginTop: 10, minHeight: 30 },
  feat: { flexDirection: 'row', gap: 12, alignItems: 'flex-start', marginTop: 16 },
  featIcon: { width: 36, height: 36, borderRadius: 12, backgroundColor: SOFT, alignItems: 'center', justifyContent: 'center' },
  featTitle: { color: C.ink, fontFamily: F.bold, fontSize: 16, lineHeight: 20 },
  featSub: { color: MUTED, fontFamily: F.regular, fontSize: 14, lineHeight: 19, marginTop: 1 },
  sub: { marginTop: 10, marginLeft: 48, paddingLeft: 12, borderLeftWidth: 2, borderLeftColor: LINE, gap: 7 },
  bub: { flexDirection: 'row', alignItems: 'center', gap: 9, backgroundColor: C.white, borderWidth: 1, borderColor: LINE, borderRadius: 14, paddingVertical: 4, paddingHorizontal: 10 },
  bubR: { flexDirection: 'row-reverse', backgroundColor: C.ink, borderColor: C.ink },
  bubTalk: { borderWidth: 3, borderColor: AMBER, paddingVertical: 2, paddingHorizontal: 8 },
  av: { width: 28, height: 28, borderRadius: 14, backgroundColor: SOFT, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  bubText: { flex: 1, color: C.ink, fontFamily: F.bold, fontSize: 13 },
  footer: { paddingHorizontal: 26, paddingBottom: 20, width: '100%', maxWidth: 528, alignSelf: 'center' },
  dots: { flexDirection: 'row', justifyContent: 'center', marginTop: 10, marginBottom: 10 },
  dotHit: { minWidth: 28, minHeight: 28, alignItems: 'center', justifyContent: 'center' },
  dot: { width: 7, height: 7, borderRadius: 4, backgroundColor: '#D9CFC2' },
  dotOn: { width: 22, backgroundColor: C.ink },
  primary: { height: 54, borderRadius: 27, backgroundColor: AMBER, alignItems: 'center', justifyContent: 'center' },
  primaryText: { color: C.ink, fontFamily: F.display, fontSize: 17 },
  error: { backgroundColor: C.greyMist, borderRadius: 16, padding: 12, marginBottom: 10 },
  errorText: { color: C.body, fontFamily: F.regular, fontSize: 13.5, textAlign: 'center', lineHeight: 20 },
});

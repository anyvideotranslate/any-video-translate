import { Pressable, Text, View, useWindowDimensions } from 'react-native';
import { useState } from 'react';
import Svg, { Circle, Path } from 'react-native-svg';
import { LinearGradient } from 'expo-linear-gradient';

import { C, F, scriptFont } from '@/constants/translationStyles';
import { BrandLogo } from '@/components/BrandChrome';
import { CreditsChip } from '@/components/CreditsChip';
import { AccountButton } from '@/components/AccountButton';
import type { Language } from '@/languages';
import { useWelcomeMinutes } from '@/hooks/useWelcomeMinutes';
import { StagedMediaCard } from '@/components/StagedMediaCard';
import type { QueueEntry } from '@/components/TranslationQueueItem';
import { TranslateOptions } from '@/components/TranslateOptions';

export type TranslateOptionsState = {
  subtitlesOnly: boolean; addSubtitles: boolean; originalAudioPercent: number; voiceAvailable: boolean;
  onSubtitlesOnly: (b: boolean) => void; onAddSubtitles: (b: boolean) => void; onOriginalAudioPercent: (n: number) => void;
  subtitleStyleText?: string; onOpenSubtitleStyle?: () => void;
};

export function TranslateHomeHeader({ onOpenCredits, onOpenAccount, onSignIn, creditsRefreshKey }: {
  onOpenCredits: () => void;
  onOpenAccount: () => void;
  onSignIn: () => void;
  creditsRefreshKey: string;
}) {
  const { width } = useWindowDimensions();
  const brandFontSize = width < 340 ? 14 : 16;
  // No safe-area inset here: the parent owns top padding.
  return (
    <View testID="translate-home-header" style={{ paddingHorizontal: 20, paddingTop: 8, paddingBottom: 6, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
      <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 48 }}>
        <BrandLogo />
        <Text accessibilityRole="header" numberOfLines={1} style={{ flex: 1, fontFamily: F.display, fontSize: brandFontSize, lineHeight: 20, letterSpacing: -0.2, color: C.ink }}>Any Video Translate</Text>
      </View>
      <CreditsChip onOpenCredits={onOpenCredits} onSignIn={onSignIn} refreshKey={creditsRefreshKey} />
      <AccountButton onPress={onOpenAccount} />
    </View>
  );
}

export function TranslateHome({ language, onPickLanguage, onPickMedia, picking, pickDisabled, hasStaged, onStart, stagedEntries, onRemoveStaged, costReady = false, needsTopUp = false, onTopUp, options, priceLine, priceNotes, optionsDisabled, preparing = false, sourceLabel, onPickSource, prepError, onChooseAgain, audioOnly = false, noSpeech = false, detectedName = null, missingMinutesLabel = null, progressText = null, needsSource = false, sourceChoices = [], onChooseSource }: {
  /** Likely spoken languages when detection is uncertain; one tap sets the source and requotes. */
  sourceChoices?: readonly { code: string; label: string }[];
  onChooseSource?: (code: string) => void;
  /** "Uploading… 42%" then "Checking language…". */
  progressText?: string | null;
  /** Detection was inconclusive: Translate stays disabled until the user picks the spoken language. */
  needsSource?: boolean;
  /** e.g. "1:29"; computed by caller from quote/balance. */
  missingMinutesLabel?: string | null;
  detectedName?: string | null;
  audioOnly?: boolean;
  noSpeech?: boolean;
  options?: TranslateOptionsState;
  priceLine?: string | null;
  priceNotes?: readonly string[];
  optionsDisabled?: boolean;
  preparing?: boolean;
  sourceLabel?: string;
  onPickSource?: () => void;
  prepError?: string | null;
  onChooseAgain?: () => void;
  costReady?: boolean;
  needsTopUp?: boolean;
  onTopUp?: () => void;
  onChangeSelection?: () => void;
  stagedEntries: readonly QueueEntry[];
  onRemoveStaged: (id: number) => void;
  language: Language;
  onPickLanguage: () => void;
  onPickMedia: () => void;
  picking: boolean;
  pickDisabled: boolean;
  hasStaged: boolean;
  onStart: () => void | Promise<void>;
  /** @deprecated header moved to TranslateHomeHeader; accepted for compatibility. */
  onOpenCredits?: () => void;
  onSignIn?: () => void;
  creditsRefreshKey?: string;
  onOpenAccount?: () => void;
}) {
  const welcome = useWelcomeMinutes();
  const needsVoice = audioOnly && !!options && !options.voiceAvailable;
  const [starting,setStarting] = useState(false);
  const startLabel = starting ? 'Starting translation…' : progressText ? progressText : preparing ? 'Checking language…' : needsSource ? 'Choose the spoken language' : (needsTopUp || costReady) ? 'Translate' : 'Try again';
  const startBlocked = starting || preparing || !!progressText || needsSource || noSpeech || needsVoice || needsTopUp;
  const region = language.name.match(/^(.+?) \((.+)\)$/);
  const languageTitle = region?.[1] ?? language.name;
  const languageDetail = region?.[2] ?? (language.native !== language.name ? language.native : '');
  return (
    <View style={{ flexGrow: 1 }}>
      <View style={{ flexGrow: 1, justifyContent: 'flex-start', paddingHorizontal: 16, paddingTop: 8, paddingBottom: 44 }}>
        <View style={{ borderRadius: 28, overflow: 'hidden', padding: 20, gap: 16, backgroundColor: C.mist, borderWidth: 1, borderColor: C.border }}>
          <Svg width={220} height={220} viewBox="0 0 220 220" style={{ position: 'absolute', right: -70, top: -80, opacity: 0.35 }} pointerEvents="none">
            {[40, 70, 100].map((r) => <Circle key={r} cx={110} cy={110} r={r} fill="none" stroke={C.marigold} strokeWidth={1.5} />)}
          </Svg>
          {hasStaged && stagedEntries.length > 0 ? (
            <StagedMediaCard entries={stagedEntries} onRemove={onRemoveStaged} />
          ) : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Choose a video or voice note"
            accessibilityState={{ disabled: pickDisabled || hasStaged }}
            disabled={pickDisabled || hasStaged}
            onPress={onPickMedia}
            testID="choose-media"
            style={({ pressed }) => ({ alignSelf: 'stretch', opacity: hasStaged ? 0.5 : pressed ? 0.92 : 1 })}
          >
            {/* Real native gradient View (no SVG percent sizing, which rendered 0-width/clipped on native). */}
            <LinearGradient testID="upload-gradient" colors={['#24173A', '#3D2763']} start={{ x: 0.33, y: 0 }} end={{ x: 0.67, y: 1 }}
              style={{ alignSelf: 'stretch', minHeight: 214, borderRadius: 24, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', gap: 12, paddingVertical: 32, paddingHorizontal: 30 }}>
              <View testID="upload-dashed" pointerEvents="none" style={{ position: 'absolute', top: 10, left: 10, right: 10, bottom: 10, borderWidth: 2, borderStyle: 'dashed', borderColor: 'rgba(244,166,42,0.6)', borderRadius: 16 }} />
              <View style={{ width: 56, height: 56, borderRadius: 28, backgroundColor: C.marigold, alignItems: 'center', justifyContent: 'center' }}>
                <Svg width={26} height={26} viewBox="0 0 24 24"><Path d="M12 5v14M5 12h14" fill="none" stroke={C.ink} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" /></Svg>
              </View>
              <Text style={{ fontFamily: F.bold, fontSize: 18, color: '#FAF6F0', textAlign: 'center' }}>{picking ? 'Opening files…' : 'Choose a video or voice note'}</Text>
              <Text style={{ fontFamily: F.regular, fontSize: 14, color: 'rgba(250,246,240,0.75)', textAlign: 'center' }}>From your gallery or files</Text>
            </LinearGradient>
          </Pressable>
          )}
          {onPickSource && (
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
              <Text style={{ fontFamily: F.bold, fontSize: 17, color: C.ink, minWidth: 52 }}>From:</Text>
              <Pressable accessibilityRole="button" accessibilityLabel={`Spoken language: ${sourceLabel ?? 'Detect automatically'}`} onPress={onPickSource} testID="source-language-picker"
                style={{ minHeight: 48, paddingLeft: 16, paddingRight: 12, borderRadius: 24, backgroundColor: C.paper, borderWidth: 1, borderColor: C.line, flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 1 }}>
                <Text numberOfLines={1} style={{ fontFamily: F.bold, fontSize: 16, color: C.ink, flexShrink: 1 }}>{sourceLabel ?? 'Detect automatically'}</Text>
                <Svg width={18} height={18} viewBox="0 0 24 24"><Path d="M6 9l6 6 6-6" fill="none" stroke={C.ink} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" /></Svg>
              </Pressable>
            </View>
          )}
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
            {onPickSource ? <Text style={{ fontFamily: F.bold, fontSize: 17, color: C.ink, minWidth: 52 }}>To:</Text> : <Text style={{ fontFamily: F.regular, fontSize: 15, color: C.body }}>Translate into</Text>}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Target language: ${language.name}`}
              onPress={onPickLanguage}
              testID="target-language-picker"
              style={{ minHeight: 48, paddingLeft: 16, paddingRight: 12, borderRadius: 24, backgroundColor: C.paper, borderWidth: 1, borderColor: C.marigold, flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 1 }}
            >
              <Text numberOfLines={1} style={{ fontFamily: F.bold, fontSize: 16, color: C.ink, flexShrink: 1 }}>{languageTitle}</Text>
              {!!languageDetail && <Text numberOfLines={1} style={{ fontFamily: scriptFont(language.code), fontSize: 13, flexShrink: 1, color: C.body }}>{languageDetail}</Text>}
              <Svg width={18} height={18} viewBox="0 0 24 24"><Path d="M6 9l6 6 6-6" fill="none" stroke={C.ink} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" /></Svg>
            </Pressable>
          </View>
          {options && (
            <View style={{ backgroundColor: C.white, borderRadius: 22, padding: 16 }}>
              <TranslateOptions subtitlesOnly={options.subtitlesOnly} onSubtitlesOnly={options.onSubtitlesOnly} voiceAvailable={options.voiceAvailable} languageName={languageTitle}
                addSubtitles={options.addSubtitles} onAddSubtitles={options.onAddSubtitles} originalAudioPercent={options.originalAudioPercent} onOriginalAudioPercent={options.onOriginalAudioPercent} disabled={optionsDisabled || starting} audioOnly={audioOnly}
                subtitleStyleText={options.subtitleStyleText} onOpenSubtitleStyle={options.onOpenSubtitleStyle} />
            </View>
          )}
          {hasStaged && noSpeech && (
            <View testID="no-speech" accessibilityRole="alert" style={{ backgroundColor: C.white, borderRadius: 18, padding: 14, borderWidth: 1, borderColor: C.alert }}>
              <Text style={{ fontFamily: F.regular, fontSize: 15, color: C.alert }}>This video has no speech to translate</Text>
            </View>
          )}
          {hasStaged && !noSpeech && !needsVoice && !needsSource && !!priceLine && (
            <View testID="instant-quote" accessibilityLiveRegion="polite" style={{ backgroundColor: C.mist, borderWidth: 1, borderColor: C.marigold, borderRadius: 18, paddingVertical: 14, paddingHorizontal: 16, gap: 2 }}>
              <Text style={{ fontFamily: F.bold, fontSize: 17, color: C.ink }}>{priceLine}</Text>
              {(priceNotes ?? []).map((n) => <Text key={n} style={{ fontFamily: F.regular, fontSize: 14, color: C.body }}>{n}</Text>)}
              {!!detectedName && (
                <View testID="detected-source" style={{ marginTop: 6, gap: 2 }}>
                  <Text style={{ fontFamily: F.regular, fontSize: 14, color: C.body }}>Detected: {detectedName}</Text>
                  {onPickSource && (
                    <Pressable testID="not-detected-language" accessibilityRole="link" accessibilityLabel={`Not ${detectedName}? Choose the correct language`} onPress={onPickSource} disabled={starting} style={{ minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' }}>
                      <Text style={{ fontFamily: F.medium, fontSize: 14, color: C.deepViolet, textDecorationLine: 'underline' }}>Not {detectedName}? Choose the correct language</Text>
                    </Pressable>
                  )}
                </View>
              )}
            </View>
          )}
          {needsTopUp && (
            <Text testID="insufficient-minutes" accessibilityLiveRegion="polite" style={{ fontFamily: F.medium, fontSize: 15, lineHeight: 22, color: C.alert }}>
              {missingMinutesLabel ? `Not enough minutes (${missingMinutesLabel} more needed). ` : 'Not enough minutes. '}
              <Text testID="top-up" accessibilityRole="link" accessibilityLabel="Top up to continue" onPress={onTopUp} style={{ fontFamily: F.bold, color: C.alert, textDecorationLine: 'underline' }}>Top up</Text>
              {' to continue.'}
            </Text>
          )}
          {!!prepError && !needsTopUp && (
            <View testID="prep-error" style={{ backgroundColor: C.white, borderRadius: 18, padding: 14, gap: 10, borderWidth: 1, borderColor: C.alert }}>
              <Text style={{ fontFamily: F.regular, fontSize: 15, color: C.alert }}>{prepError}</Text>
              {onChooseAgain && /choose the file again/i.test(prepError) && (
                <Pressable testID="choose-again" accessibilityRole="button" onPress={onChooseAgain} style={{ minHeight: 48, borderRadius: 24, borderWidth: 1.5, borderColor: C.ink, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 }}>
                  <Text style={{ fontFamily: F.bold, fontSize: 16, color: C.ink }}>Please choose the file again</Text>
                </Pressable>
              )}
            </View>
          )}
          {hasStaged && needsSource && (
            <View testID="choose-source" accessibilityLiveRegion="polite" style={{ backgroundColor: C.white, borderRadius: 18, padding: 14, gap: 10, borderWidth: 1, borderColor: C.marigold }}>
              <Text style={{ fontFamily: F.bold, fontSize: 16, color: C.ink }}>Which language is spoken?</Text>
              <Text style={{ fontFamily: F.regular, fontSize: 14, color: C.body }}>We couldn’t tell for sure. Pick one and we’ll show the cost.</Text>
              {onChooseSource && sourceChoices.map((c) => (
                <Pressable key={c.code} testID={`source-candidate-${c.code}`} accessibilityRole="button" accessibilityLabel={`Spoken language: ${c.label}`} disabled={starting} onPress={() => onChooseSource(c.code)}
                  style={({ pressed }) => ({ minHeight: 48, borderRadius: 24, borderWidth: 1.5, borderColor: C.ink, backgroundColor: pressed ? C.mist : C.paper, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 })}>
                  <Text numberOfLines={1} style={{ fontFamily: F.bold, fontSize: 16, color: C.ink }}>{c.label}</Text>
                </Pressable>
              ))}
              <Pressable testID="choose-another-source" accessibilityRole="button" accessibilityLabel="Choose another spoken language" disabled={starting} onPress={onPickSource}
                style={{ minHeight: 48, borderRadius: 24, borderWidth: 1, borderColor: C.line, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 }}>
                <Text style={{ fontFamily: F.bold, fontSize: 16, color: C.ink }}>{sourceChoices.length ? 'Choose another' : 'Choose the spoken language'}</Text>
              </Pressable>
            </View>
          )}
          {hasStaged && (
            <Pressable accessibilityRole="button" accessibilityLabel={startLabel} accessibilityState={{ disabled: startBlocked }} disabled={startBlocked} onPress={async()=>{
              if(startBlocked) return;
              if(costReady) setStarting(true);
              try {await onStart();} finally {setStarting(false);}
            }} testID={costReady ? 'translate-start' : 'check-cost'} style={{ height: 56, borderRadius: 28, backgroundColor: C.marigold, alignItems: 'center', justifyContent: 'center', opacity: startBlocked && !starting && !preparing && !progressText ? 0.5 : 1 }}>
              <Text style={{ fontFamily: F.bold, fontSize: 17, color: C.ink }}>{startLabel}</Text>
            </Pressable>
          )}
          {hasStaged && <Text style={{fontFamily:F.regular,fontSize:14,color:C.grey,textAlign:'center'}}>Deleted automatically 24 hours after it’s finished.</Text>}
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <Svg width={18} height={18} viewBox="0 0 24 24"><Path d="M8.2 10.8l7.6-4.4M8.2 13.2l7.6 4.4" fill="none" stroke={C.deepViolet} strokeWidth={1.8} strokeLinecap="round" /><Circle cx={18} cy={5} r={2.5} fill="none" stroke={C.deepViolet} strokeWidth={1.8} /><Circle cx={6} cy={12} r={2.5} fill="none" stroke={C.deepViolet} strokeWidth={1.8} /><Circle cx={18} cy={19} r={2.5} fill="none" stroke={C.deepViolet} strokeWidth={1.8} /></Svg>
            <Text style={{ flex: 1, fontFamily: F.regular, fontSize: 14, color: C.body }}>Got it on WhatsApp? Tap Share and pick this app.</Text>
          </View>
        </View>
      </View>
      <View testID="translate-fine-print" style={{ paddingHorizontal: 20, paddingTop: 8, alignItems: 'center' }}>
        {!welcome.loading && welcome.minutes === null && <Text style={{ fontFamily: F.regular, fontSize: 12, lineHeight: 18, color: C.grey, textAlign: 'center' }}>Welcome minutes unavailable right now</Text>}
      </View>
    </View>
  );
}

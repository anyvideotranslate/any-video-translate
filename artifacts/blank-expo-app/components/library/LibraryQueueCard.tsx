import { Pressable, StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Path, Rect } from 'react-native-svg';
import { LinearGradient } from 'expo-linear-gradient';

import { C, F } from '@/constants/translationStyles';

export type LibraryQueueCardProps = {
  id: number | string;
  fileName: string;
  languageName: string;
  kind: 'audio' | 'video';
  statusLabel: string;
  percent?: number;
  showProgress?: boolean;
  isResult: boolean;
  /** Remaining time derived from the server expiry, not a sample duration. */
  readyBadgeText?: string;
  isFailed: boolean;
  isStaged: boolean;
  isStopping: boolean;
  canRetry: boolean;
  cancelDisabled?: boolean;
  downloading?: boolean;
  downloadNotice?: string | null;
  failedNotice?: string | null;
  /** Charged seconds and non-1x rate, e.g. "0:24 · Yorùbá 4×". */
  chargeText?: string | null;
  /** Authoritative failure wording; replaces the generic "Failed ·" prefix. */
  failureText?: string | null;
  supportRef?: string | null;
  onWatch: () => void;
  onRetry: () => void;
  onCancel: () => void;
  onDownload: () => void;
  onShare: () => void;
  sharing?: boolean;
};

const stroke = { fill: 'none', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;

export function LibraryQueueCard(p: LibraryQueueCardProps) {
  const canDownload = p.isResult && !p.downloading && !p.sharing;
  const meta = `Into ${p.languageName}`;
  return (
    <View style={s.row} testID={`queue-item-${p.id}`}>
      <View style={s.columns}>
        {p.kind === 'audio' ? (
          <View style={[s.thumb, { backgroundColor: C.mist }]}>
            <Svg width={26} height={26} viewBox="0 0 24 24" stroke={C.deepViolet} {...stroke} strokeWidth={1.8}>
              <Rect x={9} y={3.5} width={6} height={11} rx={3} />
              <Path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" />
            </Svg>
          </View>
        ) : (
          <LinearGradient colors={['#6E4A2E', '#C98B4B', '#3D2763']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={s.thumb}>
            <View style={s.play}>
              <Svg width={13} height={13} viewBox="0 0 24 24"><Path d="M8 5.5v13l11-6.5z" fill={C.ink} /></Svg>
            </View>
          </LinearGradient>
        )}
        <View style={s.info}>
          <Pressable
            accessibilityRole={p.isStaged ? undefined : 'button'}
            accessibilityLabel={p.isResult ? `Watch ${p.fileName}` : `View translation for ${p.fileName}`}
            accessibilityState={{ disabled: p.isStaged }}
            disabled={p.isStaged}
            onPress={p.onWatch}
            style={s.nameBtn}
          >
            <Text numberOfLines={1} ellipsizeMode="middle" style={s.name}>{p.fileName}</Text>
          </Pressable>
          <Text numberOfLines={1} style={s.meta}>{meta}</Text>
          {p.chargeText ? <Text testID={`charge-${p.id}`} numberOfLines={1} style={[s.meta, { fontVariant: ['tabular-nums'] }]}>{p.chargeText}</Text> : null}
          {p.showProgress && (
            <View style={s.progressRow}>
              <View style={s.track}><View style={[s.fill, { width: `${p.percent ?? 0}%` }]} /></View>
              <Text style={s.pct}>{p.percent ?? 0}%</Text>
            </View>
          )}
          {p.isResult ? (
            <View style={{ flexDirection: 'row' }}>
              <Text style={s.badge}>{p.readyBadgeText ?? 'Ready to watch'}</Text>
            </View>
          ) : (
            <Text style={[s.status, p.isFailed && { color: C.alert }, p.isStopping && !p.isFailed && { color: C.deepViolet }]}>
              {p.failureText ? p.failureText : p.isFailed ? `Failed · ${p.statusLabel}` : p.statusLabel}
            </Text>
          )}
          {p.supportRef && (
            <Text style={[s.meta, { fontSize: 12 }]}>Reference <Text testID={`ref-${p.id}`} style={{ fontFamily: F.bold, color: C.ink }}>{p.supportRef}</Text></Text>
          )}
        </View>
        {p.isResult && (
          <Pressable accessibilityRole="button" accessibilityLabel={`Watch ${p.fileName}`} onPress={p.onWatch} style={({ pressed }) => [s.watch, pressed && { opacity: 0.8 }]} testID={`watch-queue-item-${p.id}`}>
            <Svg width={20} height={20} viewBox="0 0 24 24"><Path d="M8 5.5v13l11-6.5z" fill={C.ink} /></Svg>
          </Pressable>
        )}
      </View>
      <View style={s.actions}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Download ${p.fileName}`}
          accessibilityState={{ disabled: !canDownload }}
          aria-disabled={!canDownload}
          disabled={!canDownload}
          onPress={p.onDownload}
          style={s.action}
          testID={`download-queue-item-${p.id}`}
        >
          <Svg width={21} height={21} viewBox="0 0 24 24"><Path d="M12 3v13m-5-5 5 5 5-5M4 20h16" stroke={p.isResult ? C.ink : C.border} {...stroke} /></Svg>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Share ${p.fileName}`}
          accessibilityState={{ disabled: !canDownload }}
          aria-disabled={!canDownload}
          disabled={!canDownload}
          onPress={p.onShare}
          style={s.action}
          testID={`share-queue-item-${p.id}`}
        >
          <Svg width={21} height={21} viewBox="0 0 24 24" stroke={canDownload ? C.ink : C.border} {...stroke}>
            <Circle cx={18} cy={5} r={3} />
            <Circle cx={6} cy={12} r={3} />
            <Circle cx={18} cy={19} r={3} />
            <Path d="M8.6 13.5l6.8 4M15.4 6.5l-6.8 4" />
          </Svg>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Restart translation for ${p.fileName}`}
          accessibilityState={{ disabled: !p.canRetry }}
          aria-disabled={!p.canRetry}
          disabled={!p.canRetry}
          onPress={p.onRetry}
          style={s.action}
          testID={`retry-queue-item-${p.id}`}
        >
          <Svg width={21} height={21} viewBox="0 0 24 24"><Path d="M20 6v5h-5M20 11a8 8 0 1 0 1 4M20 11a8 8 0 0 0-14-5" stroke={p.canRetry ? C.ink : C.border} {...stroke} /></Svg>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Cancel or remove ${p.fileName}`}
          accessibilityState={{ disabled: !!p.cancelDisabled }}
          aria-disabled={!!p.cancelDisabled}
          disabled={p.cancelDisabled}
          onPress={p.onCancel}
          style={({ pressed }) => [s.action, (pressed || p.cancelDisabled) && { opacity: 0.5 }]}
          testID={`cancel-queue-item-${p.id}`}
        >
          <Svg width={20} height={20} viewBox="0 0 24 24"><Path d="M6 6l12 12M18 6 6 18" stroke={C.ink} {...stroke} /></Svg>
        </Pressable>
      </View>
      {p.failedNotice ? <Text style={s.notice}>{p.failedNotice}</Text> : null}
      {p.sharing ? <Text style={s.notice}>Sharing…</Text> : null}
      {p.downloading ? <Text style={s.notice}>Opening download…</Text> : null}
      {p.downloadNotice ? <Text accessibilityRole="alert" style={s.notice}>{p.downloadNotice}</Text> : null}
    </View>
  );
}

const s = StyleSheet.create({
  row: { padding: 12, borderRadius: 20, backgroundColor: C.white, marginBottom: 10 },
  columns: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  thumb: { width: 60, height: 60, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  play: { width: 28, height: 28, borderRadius: 14, backgroundColor: 'rgba(255,255,255,0.85)', alignItems: 'center', justifyContent: 'center' },
  info: { flex: 1, minWidth: 0, gap: 5 },
  nameBtn: { minHeight: 48, justifyContent: 'center' },
  name: { color: C.ink, fontFamily: F.bold, fontSize: 16 },
  meta: { color: C.grey, fontFamily: F.regular, fontSize: 13 },
  progressRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  track: { flex: 1, maxWidth: 120, height: 6, borderRadius: 3, backgroundColor: C.border, overflow: 'hidden' },
  fill: { height: 6, backgroundColor: C.marigold },
  pct: { color: C.deepViolet, fontFamily: F.medium, fontSize: 13, fontVariant: ['tabular-nums'] },
  badge: { flexShrink: 1, paddingHorizontal: 10, paddingVertical: 4, borderRadius: 12, backgroundColor: C.leafTint, color: C.leaf, fontFamily: F.bold, fontSize: 12, lineHeight: 17, overflow: 'hidden' },
  status: { color: C.grey, fontFamily: F.regular, fontSize: 13, lineHeight: 18 },
  watch: { width: 48, height: 48, borderRadius: 24, backgroundColor: C.marigold, alignItems: 'center', justifyContent: 'center' },
  actions: { flexDirection: 'row', justifyContent: 'flex-end' },
  action: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  notice: { color: C.grey, fontFamily: F.regular, fontSize: 13, lineHeight: 18, marginTop: 4 },
});

import { ActivityIndicator, Pressable, Text, View } from 'react-native';

import { C, F } from '@/constants/translationStyles';
import type { CreditHistory, HistoryItem } from '@/lib/credits';
import TesterCodeForm from './TesterCodeForm';

export interface CreditsLayoutPack {
  id: string;
  minutes: number;
  price?: string;
  perMinute?: string;
  enabled: boolean;
}

export interface CreditsLayoutProps {
  balance: number | null;
  unlimited?: boolean;
  balanceBusy: boolean;
  balanceError: string;
  reserved: number;
  paidBalance?: number | null;
  bonusGrants?: { minutes: number; remainingMinutes: number; expiresAt: string | null; message: string }[];
  accountEmail?: string;
  signedIn: boolean;
  authLoading: boolean;
  packs: CreditsLayoutPack[];
  selectedPackId: string;
  onSelectPack: (id: string) => void;
  purchasingId: string | null;
  onBuy: () => void;
  storeMessage: string;
  storeLoading: boolean;
  history?: { data: CreditHistory | null; error: string; loading: boolean } | null;
  onRetryHistory?: () => void;
}

const cream70 = 'rgba(250,246,240,0.7)';

function Skeleton({ width, height, light }: { width: number; height: number; light?: boolean }) {
  return <View style={{ width, height, borderRadius: height / 2, backgroundColor: light ? 'rgba(250,246,240,0.18)' : C.line }} />;
}

export function CreditsLayout(p: CreditsLayoutProps) {
  const selected = p.packs.find((k) => k.id === p.selectedPackId);
  const purchasing = p.purchasingId !== null;
  const canBuy = !p.unlimited && !!selected && selected.enabled && !!selected.price && !purchasing;
  const loadingBalance = p.authLoading || (p.signedIn && p.balanceBusy && p.balance === null);
  const hasBalance = p.signedIn && p.balance !== null;
  const reserved = hasBalance ? p.reserved : 0;

  let buyLabel = 'Choose a pack';
  if (purchasing) buyLabel = 'Processing…';
  else if (selected) {
    buyLabel = selected.price
      ? `Buy ${selected.minutes} minutes · ${selected.price}`
      : p.storeLoading ? `Buy ${selected.minutes} minutes` : `Buy ${selected.minutes} minutes · price not shown yet`;
  }

  return (
    <View style={{ width: '100%', paddingHorizontal: 16, paddingTop: 12 }}>
      <Text accessibilityRole="header" style={{ color: C.ink, fontFamily: F.display, fontSize: 30, letterSpacing: -0.45, paddingHorizontal: 4, paddingTop: 6 }}>Minutes</Text>

      <View testID="credits-balance" style={{ marginTop: 14, padding: 20, borderRadius: 26, backgroundColor: C.ink, minHeight: 132, justifyContent: 'center' }}>
        <Text style={{ color: cream70, fontFamily: F.regular, fontSize: 14 }}>{hasBalance ? 'You have' : 'Your balance'}</Text>
        {loadingBalance ? (
          <View style={{ marginTop: 14, gap: 10 }} accessibilityLabel="Loading your balance">
            <Skeleton width={110} height={44} light />
            <Skeleton width={190} height={12} light />
          </View>
        ) : p.signedIn && p.unlimited ? (
          <>
            <Text style={{ color: C.marigold, fontFamily: F.display, fontSize: 34, lineHeight: 42, marginTop: 6 }}>Unlimited testing</Text>
            <Text style={{ color: cream70, fontFamily: F.regular, fontSize: 14, lineHeight: 21 }}>Owner access · No minutes deducted. Provider usage still incurs charges.</Text>
            {(p.bonusGrants ?? []).filter((g) => g.remainingMinutes > 0).map((g, i) => {
              const exp = g.expiresAt ? new Date(g.expiresAt) : null;
              return (
                <View key={i} style={{ marginTop: 10 }}>
                  <Text style={{ color: C.paper, fontFamily: F.medium, fontSize: 14, lineHeight: 20 }}>{g.message}</Text>
                  <Text style={{ color: cream70, fontFamily: F.regular, fontSize: 13, lineHeight: 19 }}>{clock(g.remainingMinutes)} remaining · {exp ? `expires ${Number.isNaN(exp.getTime()) ? g.expiresAt : exp.toLocaleDateString()}` : 'non-expiring'} · used first</Text>
                </View>
              );
            })}
            {typeof p.paidBalance === 'number' && (p.bonusGrants ?? []).length > 0 && <Text style={{ color: cream70, fontFamily: F.regular, fontSize: 13, marginTop: 8 }}>{clock(p.paidBalance)} standard minutes (non-expiring)</Text>}
            {!!p.accountEmail && <Text numberOfLines={1} style={{ color: cream70, fontFamily: F.regular, fontSize: 13, marginTop: 4 }}>{p.accountEmail}</Text>}
          </>
        ) : hasBalance ? (
          <>
            <View style={{ flexDirection: 'row', alignItems: 'baseline', flexWrap: 'wrap', gap: 8, marginTop: 2 }}>
              <Text style={{ color: C.marigold, fontFamily: F.display, fontSize: 56, lineHeight: 64, letterSpacing: -0.8, fontVariant: ['tabular-nums'] }}>{clock(p.balance!)}</Text>
              <Text style={{ color: C.paper, fontFamily: F.medium, fontSize: 18 }}>minutes</Text>
            </View>
            {!!p.accountEmail && <Text numberOfLines={1} style={{ color: cream70, fontFamily: F.regular, fontSize: 13, marginTop: 4 }}>{p.accountEmail}</Text>}
          </>
        ) : !p.signedIn ? (
          <>
            <Text style={{ color: C.paper, fontFamily: F.display, fontSize: 22, lineHeight: 28, marginTop: 6 }}>Sign in to see your minutes</Text>
            <Text style={{ color: cream70, fontFamily: F.regular, fontSize: 14, lineHeight: 21, marginTop: 6 }}>Your balance lives with your account. Sign in from the Me tab to see it and top up.</Text>
          </>
        ) : (
          <>
            <Text style={{ color: C.paper, fontFamily: F.display, fontSize: 22, lineHeight: 28, marginTop: 6 }}>Balance not loaded yet</Text>
            {!!p.accountEmail && <Text numberOfLines={1} style={{ color: cream70, fontFamily: F.regular, fontSize: 13, marginTop: 4 }}>{p.accountEmail}</Text>}
          </>
        )}
        {!!p.balanceError && (
          <Text accessibilityRole="alert" style={{ marginTop: 10, color: '#FFD9D6', fontFamily: F.regular, fontSize: 14, lineHeight: 21 }}>{p.balanceError}</Text>
        )}
        {reserved > 0 && (
          <Text style={{ marginTop: 10, color: cream70, fontFamily: F.regular, fontSize: 13, lineHeight: 20 }}>
            {clock(reserved)} minutes reserved for unfinished translations. They are not charged yet.
          </Text>
        )}
        <Text style={{ marginTop: 10, color: cream70, fontFamily: F.regular, fontSize: 13 }}>Standard minutes never expire. Bonus minutes expire after 30 days.</Text>
      </View>

      <Text style={{ marginTop: 26, marginBottom: 12, paddingHorizontal: 4, color: C.grey, fontFamily: F.bold, fontSize: 12, letterSpacing: 1, textTransform: 'uppercase' }}>One-time minute packs</Text>
      <View accessibilityRole="radiogroup" role="radiogroup" accessibilityLabel="Minute packs" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
        {p.packs.map((k) => {
          const on = k.id === p.selectedPackId;
          const dim = !k.enabled;
          return (
            <Pressable
              key={k.id}
              accessibilityRole="radio"
              accessibilityState={{ checked: on, disabled: purchasing }}
              accessibilityLabel={`${k.minutes} minutes${k.price ? `, ${k.price}` : ''}`}
              aria-checked={on}
              aria-disabled={purchasing}
              role="radio"
              testID={`credit-pack-${k.id}`}
              disabled={purchasing}
              onPress={() => p.onSelectPack(k.id)}
              style={({ pressed }) => ({
                flexBasis: '47%', flexGrow: 1, minWidth: 130, minHeight: 124,
                padding: on ? 17 : 18, paddingTop: 18, borderRadius: 20,
                borderWidth: on ? 2 : 1, borderColor: on ? C.marigold : C.line,
                backgroundColor: on ? C.mist : C.white,
                opacity: pressed ? 0.8 : dim && !on ? 0.75 : 1,
                alignItems: 'flex-start', gap: 2,
              })}
            >
              <Text style={{ color: C.ink, fontFamily: F.display, fontSize: 32, lineHeight: 38, letterSpacing: -0.5, fontVariant: ['tabular-nums'] }}>{k.minutes}</Text>
              <Text style={{ color: C.grey, fontFamily: F.regular, fontSize: 13 }}>minutes</Text>
              {(k.minutes === 60 || k.minutes === 400) && <Text style={{ color: C.ink, fontFamily: F.bold, fontSize: 12, marginTop: 4 }}>{k.minutes === 60 ? 'Most popular' : 'Best value'}</Text>}
              <View style={{ marginTop: 10, minHeight: 24, justifyContent: 'center' }}>
                {k.price
                  ? <Text style={{ color: C.ink, fontFamily: F.bold, fontSize: 18 }}>{k.price}</Text>
                  : p.storeLoading
                    ? <Skeleton width={70} height={16} />
                    : <Text style={{ color: C.grey, fontFamily: F.regular, fontSize: 13 }}>Price not available</Text>}
              </View>
              {!!k.perMinute && <Text style={{ color: C.grey, fontFamily: F.regular, fontSize: 12 }}>{k.perMinute} / minute</Text>}
            </Pressable>
          );
        })}
      </View>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel={buyLabel}
        accessibilityState={{ disabled: !canBuy, busy: purchasing }}
        aria-disabled={!canBuy}
        testID="credits-buy"
        disabled={!canBuy}
        onPress={p.onBuy}
        style={({ pressed }) => ({
          marginTop: 16, minHeight: 56, borderRadius: 28, paddingHorizontal: 20, paddingVertical: 10,
          backgroundColor: C.marigold, opacity: !canBuy ? 0.5 : pressed ? 0.85 : 1,
          flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10,
        })}
      >
        {purchasing && <ActivityIndicator color={C.ink} />}
        <Text style={{ color: C.ink, fontFamily: F.bold, fontSize: 17, textAlign: 'center', flexShrink: 1 }}>{buyLabel}</Text>
      </Pressable>

      {!!p.storeMessage && (
        <View testID="credits-store-message" accessibilityRole="alert" style={{ marginTop: 14, padding: 14, borderRadius: 18, backgroundColor: C.white, borderWidth: 1, borderColor: C.line }}>
          <Text style={{ color: C.ink, fontFamily: F.regular, fontSize: 14, lineHeight: 21 }}>{p.storeMessage}</Text>
        </View>
      )}
      <Text style={{ marginTop: 14, paddingHorizontal: 4, color: C.grey, fontFamily: F.regular, fontSize: 13, lineHeight: 20 }}>
        One-time purchases through Google Play. Prices come from the store for your region.
      </Text>
      <Text testID="credits-no-subscription" style={{ marginTop: 12, paddingHorizontal: 4, color: C.ink, fontFamily: F.medium, fontSize: 14, lineHeight: 21 }}>
        No subscription needed. Buy minutes when you need them, and use them at your own pace.
      </Text>
      {p.signedIn && <TesterCodeForm />}
      {p.signedIn && <HistorySection history={p.history ?? null} onRetry={p.onRetryHistory} />}
    </View>
  );
}

const STATUS_COLORS: Record<HistoryItem['status'], { bg: string; fg: string }> = {
  Completed: { bg: '#E3F0E1', fg: '#1F5130' },
  Failed: { bg: '#F8DDDD', fg: '#7A1F1F' },
  Cancelled: { bg: C.line, fg: C.ink },
  Refunded: { bg: C.mist, fg: C.ink },
};

function signed(n: number) {
  return `${n > 0 ? '+' : n < 0 ? '−' : ''}${clock(Math.abs(n))}`;
}
function clock(n: number) { return `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`; }
function fmtDate(s: string) {
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? s : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

function HistorySection({ history, onRetry }: { history: { data: CreditHistory | null; error: string; loading: boolean } | null; onRetry?: () => void }) {
  return (
    <View testID="credits-history" style={{ marginTop: 28 }}>
      <Text accessibilityRole="header" style={{ marginBottom: 12, paddingHorizontal: 4, color: C.grey, fontFamily: F.bold, fontSize: 12, letterSpacing: 1, textTransform: 'uppercase' }}>History</Text>
      {!history || history.loading ? (
        <View accessibilityLabel="Loading history" style={{ gap: 8 }}>
          {[0, 1, 2].map((i) => <View key={i} style={{ height: 62, borderRadius: 18, backgroundColor: C.line }} />)}
        </View>
      ) : history.error ? (
        <View accessibilityRole="alert" style={{ padding: 14, borderRadius: 18, backgroundColor: C.white, borderWidth: 1, borderColor: C.line, gap: 6 }}>
          <Text style={{ color: C.alert, fontFamily: F.regular, fontSize: 14, lineHeight: 21 }}>Could not load your history. {history.error}</Text>
          {onRetry && <Pressable testID="credits-history-retry" accessibilityRole="button" onPress={onRetry} style={{ minHeight: 44, justifyContent: 'center' }}><Text style={{ color: C.deepViolet, fontFamily: F.bold, fontSize: 15 }}>Try again</Text></Pressable>}
        </View>
      ) : history.data ? (
        <>
          {!history.data.purchaseHistoryAvailable && (
            <Text testID="credits-purchase-history-unavailable" style={{ marginBottom: 10, padding: 12, borderRadius: 16, backgroundColor: C.mist, color: C.ink, fontFamily: F.regular, fontSize: 14, lineHeight: 20 }}>Purchase records are not available right now. Your balance above is up to date.</Text>
          )}
          {history.data.items.length === 0 ? (
            <View testID="credits-history-empty" style={{ padding: 22, borderRadius: 20, borderWidth: 1.5, borderStyle: 'dashed', borderColor: C.line, alignItems: 'center', gap: 4 }}>
              <Text style={{ color: C.ink, fontFamily: F.bold, fontSize: 16 }}>Nothing here yet</Text>
              <Text style={{ color: C.grey, fontFamily: F.regular, fontSize: 14, textAlign: 'center' }}>Purchases, translations and refunds will show up here.</Text>
            </View>
          ) : (
            <View style={{ borderRadius: 20, backgroundColor: C.white, overflow: 'hidden' }}>
              {history.data.items.map((it, i) => {
                const st = STATUS_COLORS[it.status];
                return (
                  <View key={`${it.reference}-${i}`} testID="credits-history-row" accessible accessibilityLabel={`${signed(it.minutes)} · ${it.description}, ${it.status}, ${fmtDate(it.date)}, reference ${it.reference}`}
                    style={{ paddingHorizontal: 16, paddingVertical: 12, borderTopWidth: i ? 1 : 0, borderTopColor: C.line, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                    <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                      <Text style={{ color: C.ink, fontFamily: F.bold, fontSize: 15 }}>{it.description}</Text>
                      <Text style={{ color: C.grey, fontFamily: F.regular, fontSize: 12 }}>{fmtDate(it.date)} · Ref {it.reference}</Text>
                      <View style={{ alignSelf: 'flex-start', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 8, backgroundColor: st.bg }}>
                        <Text style={{ color: st.fg, fontFamily: F.bold, fontSize: 12 }}>{it.status}</Text>
                      </View>
                    </View>
                    <Text style={{ color: it.minutes > 0 ? '#1F5130' : C.ink, fontFamily: F.bold, fontSize: 17, fontVariant: ['tabular-nums'] }}>{signed(it.minutes)}</Text>
                  </View>
                );
              })}
            </View>
          )}
        </>
      ) : null}
    </View>
  );
}

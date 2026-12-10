import Constants from 'expo-constants';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';
import Purchases, { type PurchasesPackage } from 'react-native-purchases';
import { useAuth, useUser } from '@clerk/expo';
import { GuestTrialPanel } from '@/components/GuestTrialPanel';
import { transferGuestAccount } from '@/lib/guestAccount';

import { CreditsLayout } from '@/components/CreditsLayout';
import { confirmPurchasedMinutes, ensureStarterMinutes, getCreditHistory, getCredits, notifyMinutesChanged, subscribeMinutes, type BonusGrant, type CreditHistory } from '@/lib/credits';
import { useStableTokenGetter } from '@/lib/auth';
import { getAccount } from '@/lib/account';
import { productIds, minutesForProduct, packageProductId, storePerMinute, type ProductId } from '@/lib/minutePacks';
import { finalAndroidBillingKey, selectedOffering } from '@/lib/nativeAppIdentity';

let purchasesConfigured = false;
let purchasesUserId: string | null = null;
let purchasesApiKey: string | null = null;
let purchasesIdentityQueue: Promise<void> = Promise.resolve();

function setRevenueCatIdentity(userId: string, apiKey: string, isCurrent: () => boolean): Promise<boolean> {
  const transition = purchasesIdentityQueue.catch(() => {}).then(async () => {
    if (!isCurrent()) return false;
    if (!purchasesConfigured) {
      Purchases.configure({ apiKey, appUserID: userId });
      purchasesConfigured = true;
      purchasesApiKey = apiKey;
      purchasesUserId = userId;
      return isCurrent();
    }
    if (purchasesApiKey !== apiKey) {
      throw new Error('The configured Google Play billing key changed. Restart the app to load the new configuration.');
    }
    if (purchasesUserId !== userId) {
      await Purchases.logIn(userId);
      // Track the SDK's actual identity even if this owner switched while
      // RevenueCat was resolving; the next gated transition will correct it.
      purchasesUserId = userId;
    }
    return isCurrent();
  });
  purchasesIdentityQueue = transition.then(() => {}, () => {});
  return transition;
}

async function requireActiveAccount(getToken: ReturnType<typeof useStableTokenGetter>, expectedUserId: string): Promise<void> {
  const account = await getAccount(getToken);
  if (account.userId !== expectedUserId) {
    throw new Error('Your account changed while checking minutes. Reopen Minutes to try again.');
  }
  if (account.status !== 'active') {
    throw new Error(account.status === 'deleting'
      ? 'Account deletion is still being processed. Minutes and purchase actions are unavailable.'
      : 'This account is no longer active. Sign in with an active account to manage minutes.');
  }
}

function revenueCatApiKey(): string | undefined {
  const finalKey = finalAndroidBillingKey();
  if (finalKey) return finalKey;
  const androidKey = process.env.EXPO_PUBLIC_REVENUECAT_ANDROID_API_KEY?.trim();
  const testKey = process.env.EXPO_PUBLIC_REVENUECAT_TEST_API_KEY?.trim();
  return __DEV__ ? testKey || androidKey : androidKey;
}

function responseMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

export function CreditsPanel({ onSignIn, onBack, onPurchased }: { onSignIn?: () => void; onBack?: () => void; onPurchased?: () => void }) {
  const { isLoaded, isSignedIn } = useAuth();
  if (isLoaded && !isSignedIn) return <GuestTrialPanel onSignIn={onSignIn} onBack={onBack} />;
  return <AccountCreditsPanel onPurchased={onPurchased} />;
}

function AccountCreditsPanel({onPurchased}: {onPurchased?: () => void}) {
  const { getToken: clerkGetToken, isLoaded, isSignedIn, userId } = useAuth();
  const getToken = useStableTokenGetter(clerkGetToken);
  const { user } = useUser();
  const activeOwnerId = isLoaded && isSignedIn && userId ? userId : null;
  const authSessionRef = useRef({ ownerId: activeOwnerId, generation: 0 });
  if (authSessionRef.current.ownerId !== activeOwnerId) {
    authSessionRef.current = { ownerId: activeOwnerId, generation: authSessionRef.current.generation + 1 };
  }
  const currentOwnerRef = useRef<string | null>(activeOwnerId);
  currentOwnerRef.current = activeOwnerId;
  const sessionGeneration = authSessionRef.current.generation;
  const [gateSession, setGateSession] = useState<number | null>(null);
  const gateReady = !!activeOwnerId && gateSession === sessionGeneration;
  const [balance, setBalance] = useState<number | null>(null);
  const [unlimited, setUnlimited] = useState(false);
  const [reserved, setReserved] = useState(0);
  const [paidBalance, setPaidBalance] = useState<number | null>(null);
  const [bonusGrants, setBonusGrants] = useState<BonusGrant[]>([]);
  const [balanceSession, setBalanceSession] = useState<number | null>(null);
  const [balanceBusy, setBalanceBusy] = useState(false);
  const [balanceError, setBalanceError] = useState('');
  const [storePackages, setStorePackages] = useState<Partial<Record<ProductId, PurchasesPackage>>>({});
  const [storeMessage, setStoreMessage] = useState('');
  const [storeReady, setStoreReady] = useState(false);
  const [purchasingId, setPurchasingId] = useState<ProductId | null>(null);
  const [selectedPackId, setSelectedPackId] = useState<ProductId>('avt_minutes_60b');
  const [history, setHistory] = useState<{ session: number; data: CreditHistory | null; error: string; loading: boolean } | null>(null);
  const [historyRefresh, setHistoryRefresh] = useState(0);
  useEffect(() => { setSelectedPackId('avt_minutes_60b'); }, [activeOwnerId]);

  const isCurrentOwner = useCallback((ownerId: string, generation: number) =>
    currentOwnerRef.current === ownerId &&
    authSessionRef.current.ownerId === ownerId &&
    authSessionRef.current.generation === generation, []);

  const verifyAccountPolicy = useCallback(async (ownerId: string, generation: number): Promise<boolean> => {
    try {
      await requireActiveAccount(getToken, ownerId);
    } catch (error) {
      if (isCurrentOwner(ownerId, generation)) {
        setGateSession(null);
        setBalanceSession(generation);
        setBalanceError(responseMessage(error, 'Could not verify account access for minutes.'));
      }
      throw error;
    }
    if (!isCurrentOwner(ownerId, generation)) return false;
    setGateSession(generation);
    return true;
  }, [getToken, isCurrentOwner]);

  const refreshBalance = useCallback(async () => {
    const ownerId = activeOwnerId;
    const generation = authSessionRef.current.generation;
    if (!ownerId || !isCurrentOwner(ownerId, generation)) return;
    setBalanceBusy(true);
    setBalanceError('');
    setBalanceSession(generation);
    try {
      if (!await verifyAccountPolicy(ownerId, generation) || !isCurrentOwner(ownerId, generation)) return;
      const result = await getCredits(getToken);
      if (!isCurrentOwner(ownerId, generation)) return;
      setBalance(result.available);
      setUnlimited(result.unlimited);
      setReserved(result.reserved);
      setPaidBalance(result.paidBalance);
      setBonusGrants(result.bonusGrants);
      return result;
    } catch (error) {
      if (isCurrentOwner(ownerId, generation)) {
        setBalanceError(responseMessage(error, 'Could not load your account balance.'));
      }
    } finally {
      if (isCurrentOwner(ownerId, generation)) setBalanceBusy(false);
    }
  }, [activeOwnerId, getToken, isCurrentOwner, verifyAccountPolicy]);

  useEffect(() => subscribeMinutes(() => {
    void refreshBalance();
    setHistoryRefresh(n => n + 1);
  }), [refreshBalance]);

  useEffect(() => {
    const ownerId = activeOwnerId;
    const generation = authSessionRef.current.generation;
    setGateSession(null);
    setBalanceSession(null);
    setBalance(null);
    setReserved(0);
    setBalanceError('');
    setBalanceBusy(false);
    if (!ownerId) {
      setBalance(null);
      setBalanceError('');
      return;
    }
    let active = true;
    const load = async () => {
      setBalanceBusy(true);
      setBalanceError('');
      try {
        if (!await verifyAccountPolicy(ownerId, generation) || !isCurrentOwner(ownerId, generation)) return;
        if (Platform.OS === 'android') {
          if (!await verifyAccountPolicy(ownerId, generation) || !isCurrentOwner(ownerId, generation)) return;
          await transferGuestAccount(getToken);
          if (!isCurrentOwner(ownerId, generation)) return;
        }
        if (!await verifyAccountPolicy(ownerId, generation) || !isCurrentOwner(ownerId, generation)) return;
        const result = await getCredits(getToken);
        if (active && isCurrentOwner(ownerId, generation)) {
          setBalance(result.available);
          setUnlimited(result.unlimited);
          setReserved(result.reserved);
          setPaidBalance(result.paidBalance);
          setBonusGrants(result.bonusGrants);
          setBalanceSession(generation);
        }
      } catch (error) {
        if (active && isCurrentOwner(ownerId, generation)) {
          setBalanceSession(generation);
          setBalanceError(responseMessage(error, 'Could not load your account balance.'));
        }
      } finally {
        if (active && isCurrentOwner(ownerId, generation)) setBalanceBusy(false);
      }
    };
    void load();
    return () => { active = false; };
  }, [activeOwnerId, getToken, isCurrentOwner, verifyAccountPolicy]);

  useEffect(() => {
    let active = true;
    const ownerId = activeOwnerId;
    const generation = authSessionRef.current.generation;
    const apiKey = revenueCatApiKey();
    const expoGo = Constants.executionEnvironment === 'storeClient';

    setStorePackages({});
    setStoreReady(false);
    setStoreMessage('');
    const loadStore = async () => {
      if (Platform.OS !== 'android') {
        setStoreMessage('Google Play top-ups are available in the Android app.');
        return;
      }
      if (!isLoaded) return;
      if (!ownerId) {
        setStoreMessage('Sign in to see available Google Play top-ups.');
        return;
      }
      if (!apiKey) {
        setStoreMessage('Google Play purchases are unavailable because this build has no RevenueCat Android key.');
        return;
      }
      try {
        if (!await verifyAccountPolicy(ownerId, generation) || !isCurrentOwner(ownerId, generation)) return;
        if (expoGo) {
          if (active && isCurrentOwner(ownerId, generation)) {
            setStoreMessage('Google Play billing is unavailable in Expo Go. Install the Android app to buy minutes.');
          }
          return;
        }
        if (!active || !isCurrentOwner(ownerId, generation)) return;
        if (!await setRevenueCatIdentity(ownerId, apiKey, () => isCurrentOwner(ownerId, generation)) ||
            !active || !isCurrentOwner(ownerId, generation)) return;
        const offerings = await Purchases.getOfferings();
        if (!active || !isCurrentOwner(ownerId, generation)) return;
        const packages: Partial<Record<ProductId, PurchasesPackage>> = {};
        for (const item of selectedOffering(offerings)?.availablePackages ?? []) {
          const id = packageProductId(item);
          if (id && item.product.priceString) {
            storePerMinute(item.product.price, item.product.currencyCode, minutesForProduct[id]);
            packages[id] = item;
          }
        }
        setStorePackages(packages);
        setStoreReady(true);
        if (!Object.keys(packages).length) {
          setStoreMessage('No Google Play products are currently available. Try again later.');
        }
      } catch (error) {
        if (active && isCurrentOwner(ownerId, generation)) {
          setStoreMessage(responseMessage(error, 'Google Play products could not be loaded.'));
        }
      }
    };
    void loadStore();
    return () => { active = false; };
  }, [activeOwnerId, isLoaded, isCurrentOwner, verifyAccountPolicy]);

  useEffect(() => {
    const ownerId = activeOwnerId;
    const generation = authSessionRef.current.generation;
    if (!ownerId) { setHistory(null); return; }
    let active = true;
    setHistory({ session: generation, data: null, error: '', loading: true });
    void getCreditHistory(getToken).then((data) => {
      if (active && isCurrentOwner(ownerId, generation)) setHistory({ session: generation, data, error: '', loading: false });
    }).catch((error: unknown) => {
      if (active && isCurrentOwner(ownerId, generation)) setHistory({ session: generation, data: null, error: responseMessage(error, 'Could not load your minutes history.'), loading: false });
    });
    return () => { active = false; };
  }, [activeOwnerId, getToken, isCurrentOwner, historyRefresh]);

  const buy = async (id: ProductId) => {
    const item = storePackages[id];
    const ownerId = activeOwnerId;
    const generation = authSessionRef.current.generation;
    if (!ownerId || !item || !storeReady || !gateReady || purchasingId ||
        !isCurrentOwner(ownerId, generation) || gateSession !== generation) return;
    setPurchasingId(id);
    setStoreMessage('');
    try {
      if (!await verifyAccountPolicy(ownerId, generation) || !isCurrentOwner(ownerId, generation)) return;
      if (!(await getCredits(getToken)).financialReady)
        throw new Error('We’re upgrading billing. Translations will be back in a few minutes.');
      if (!isCurrentOwner(ownerId, generation)) return;
      const apiKey = revenueCatApiKey();
      if (!apiKey) throw new Error('RevenueCat is not configured for this build.');
      if (!await setRevenueCatIdentity(ownerId, apiKey, () => isCurrentOwner(ownerId, generation)) ||
          !isCurrentOwner(ownerId, generation)) return;
      // A new account's queued logIn must not change the SDK wallet while an
      // existing account's Google Play checkout is still in progress.
      const purchase = purchasesIdentityQueue.catch(() => {}).then(async () => {
        if (!isCurrentOwner(ownerId,generation) || purchasesUserId!==ownerId)
          throw new Error('Your account changed before checkout. Reopen Minutes to try again.');
        await Purchases.purchasePackage(item);
      });
      purchasesIdentityQueue = purchase.then(() => {}, () => {});
      await purchase;
      if (!isCurrentOwner(ownerId, generation)) return;
      await confirmPurchasedMinutes(getToken);
      const confirmedBalance = await refreshBalance();
      if (!confirmedBalance) throw new Error('Your purchase completed, but the balance could not be verified. Refresh Minutes before translating.');
      setHistoryRefresh((n) => n + 1);
      notifyMinutesChanged();
      if (isCurrentOwner(ownerId, generation)) {
        setStoreMessage('Google Play confirmed the purchase. Your server balance has been refreshed.');
        onPurchased?.();
      }
    } catch (error) {
      const code = (error as { userCancelled?: boolean } | null)?.userCancelled;
      if (isCurrentOwner(ownerId, generation) && !code) {
        setStoreMessage(responseMessage(error, 'Purchase could not be completed.'));
      }
    } finally {
      if (isCurrentOwner(ownerId, generation)) setPurchasingId(null);
    }
  };

  const currentBalance = gateReady && balanceSession === sessionGeneration ? balance : null;
  const currentBalanceError = balanceSession === sessionGeneration ? balanceError : '';
  const currentReserved = currentBalance === null ? 0 : reserved;
  const email = user?.id === activeOwnerId ? user.primaryEmailAddress?.emailAddress : undefined;
  return (
    <CreditsLayout
      balance={currentBalance}
      unlimited={currentBalance !== null && unlimited}
      balanceBusy={balanceBusy}
      balanceError={currentBalanceError}
      reserved={currentReserved}
      paidBalance={currentBalance === null ? null : paidBalance}
      bonusGrants={currentBalance === null ? [] : bonusGrants}
      accountEmail={email}
      signedIn={!!activeOwnerId}
      authLoading={!isLoaded}
      packs={productIds.map((id) => ({
        id,
        minutes: minutesForProduct[id],
        price: storePackages[id]?.product.priceString,
        perMinute: storePackages[id] ? storePerMinute(storePackages[id]!.product.price,
          storePackages[id]!.product.currencyCode, minutesForProduct[id]) : undefined,
        enabled: !!storePackages[id] && storeReady && gateReady && gateSession === sessionGeneration && !purchasingId,
      }))}
      selectedPackId={selectedPackId}
      onSelectPack={(id) => {
        const valid = productIds.find((candidate) => candidate === id);
        if (valid && !purchasingId) setSelectedPackId(valid);
      }}
      purchasingId={purchasingId}
      onBuy={() => { void buy(selectedPackId); }}
      storeMessage={storeMessage}
      history={history && history.session === sessionGeneration ? history : null}
      onRetryHistory={() => setHistoryRefresh((n) => n + 1)}
      storeLoading={!isLoaded || (Platform.OS === 'android' && !!activeOwnerId && !storeReady && !storeMessage)}
    />
  );
}
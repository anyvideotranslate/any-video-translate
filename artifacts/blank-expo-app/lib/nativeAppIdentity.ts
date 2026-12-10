import Constants from 'expo-constants';
import type { PurchasesOfferings, PurchasesOffering } from 'react-native-purchases';

export function nativeAuthScheme(): string {
  return Constants.expoConfig?.extra?.nativeAuthScheme ?? 'any-video-translate';
}

export function finalAndroidBillingKey(): string | undefined {
  if (Constants.expoConfig?.extra?.androidAppVariant !== 'final') return undefined;
  const key = Constants.expoConfig.extra.revenueCatAndroidApiKey;
  if (typeof key !== 'string' || !key.startsWith('goog_')) {
    throw new Error('Final Android Google Play billing is not configured.');
  }
  return key;
}

export function selectedOffering(offerings: PurchasesOfferings): PurchasesOffering | null {
  if (Constants.expoConfig?.extra?.androidAppVariant !== 'final') return offerings.current;
  const id = Constants.expoConfig.extra.revenueCatOffering;
  if (typeof id !== 'string' || !offerings.all[id]) {
    throw new Error('The final Android minute-pack offering is unavailable. Sharetest products will not be used.');
  }
  return offerings.all[id];
}

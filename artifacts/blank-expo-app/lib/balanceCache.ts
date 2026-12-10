import AsyncStorage from '@react-native-async-storage/async-storage';
import { apiBase } from './translation';
export type DisplayBalance = { owner: string; value: number; unlimited: boolean };
const key = (owner: string) => `avt.display-balance.v1.${apiBase()}.${owner}`;
/** Presentation only. Never used to authorize translation or purchases. */
export async function readDisplayBalance(owner: string): Promise<DisplayBalance | null> {
  try {
    const value = JSON.parse(await AsyncStorage.getItem(key(owner)) ?? 'null');
    return value?.owner === owner && Number.isSafeInteger(value.value) && value.value >= 0
      && typeof value.unlimited === 'boolean' ? value : null;
  } catch { return null; }
}
export async function saveDisplayBalance(value: DisplayBalance) {
  try { await AsyncStorage.setItem(key(value.owner), JSON.stringify(value)); } catch { /* Display cache only. */ }
}

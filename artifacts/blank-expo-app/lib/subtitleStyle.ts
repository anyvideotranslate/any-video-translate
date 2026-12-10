import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';
import { File } from 'expo-file-system';
import * as Sharing from 'expo-sharing';

import { bearerHeaders, type TokenGetter } from '@/lib/auth';
import { apiBase } from '@/lib/translation';
import { nativeExportDownload } from '@/lib/nativeExportDownload';
import { mediaStoreSave } from '@/lib/mediaStoreSave';

export type SubPosition = 'bottom' | 'middle';
export type SubSize = 'small' | 'medium' | 'large';
export type SubtitleStyle = { position: SubPosition; size: SubSize };
export const DEFAULT_SUBTITLE_STYLE: SubtitleStyle = { position: 'bottom', size: 'medium' };

const key = (ownerKey: string | null | undefined) => `avt.subtitleStyle.${ownerKey ?? 'guest'}`;
export function isSubtitleStyle(v: unknown): v is SubtitleStyle {
  const o = v as SubtitleStyle | null;
  return !!o && (o.position === 'bottom' || o.position === 'middle') && (o.size === 'small' || o.size === 'medium' || o.size === 'large');
}
/** Last style chosen for this owner on this device (default Bottom · Medium). */
export async function loadSubtitleStyle(ownerKey: string | null | undefined): Promise<SubtitleStyle> {
  try { const v = JSON.parse((await AsyncStorage.getItem(key(ownerKey))) ?? 'null'); return isSubtitleStyle(v) ? v : DEFAULT_SUBTITLE_STYLE; }
  catch { return DEFAULT_SUBTITLE_STYLE; }
}
export async function saveSubtitleStyle(ownerKey: string | null | undefined, s: SubtitleStyle) {
  try { await AsyncStorage.setItem(key(ownerKey), JSON.stringify(s)); } catch { /* preference only */ }
}
/** Burned-in text height as a share of the VIDEO height (matches the renderer). */
export const SUBTITLE_SIZE_RATIO: Record<SubSize, number> = { small: 0.035, medium: 0.045, large: 0.060 };

/** Rejects after `ms` so no awaited token/request can stall past a deadline. */
export function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(message)), Math.max(0, ms));
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}
/** Single-attempt fetch (never replays a POST) aborted after `ms`. */
export async function boundedFetch(url: string, init: RequestInit, ms: number, message: string): Promise<Response> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), Math.max(0, ms));
  try { return await globalThis.fetch(url, { ...init, signal: ctrl.signal }); }
  catch (e) { throw new Error((e as Error)?.name === 'AbortError' ? message : 'Check your connection and retry.'); }
  finally { clearTimeout(t); }
}

export function subtitleStyleLabel(s: SubtitleStyle) {
  return `${s.position === 'bottom' ? 'Bottom' : 'Middle'} · ${s.size[0].toUpperCase()}${s.size.slice(1)}`;
}

type RenderStatus = { render_id: string; status: 'rendering' | 'ready' | 'failed'; error?: string };
const LIMIT_MS = 120_000;
const CHANGED = 'Your account changed before the file could be exported.';

/** Free re-render of the burned-in subtitle video with a style, bounded polling, then save. */
export async function exportStyledSubtitleVideo(jobId: string, style: SubtitleStyle, fileName: string, getToken: TokenGetter, shouldContinue: () => boolean, action: 'save' | 'share' = 'save'): Promise<string> {
  if (!shouldContinue()) throw new Error(CHANGED);
  const base = `${apiBase()}/jobs/${encodeURIComponent(jobId)}/subtitle-renders`;
  const json = async (r: Response) => {
    if (!r.ok) {
      let m = '';
      try { const j = await r.json(); m = j?.error ?? j?.detail ?? ''; } catch { /* ignore */ }
      throw new Error(r.status === 410 ? 'This file has expired after 24 hours.' : r.status === 401 || r.status === 403 ? 'Sign in again and retry.' : typeof m === 'string' && m ? m : `Please try again (${r.status}).`);
    }
    return (await withTimeout(r.json(), 20000, 'Checking the subtitle export took too long. Please retry.')) as RenderStatus;
  };
  const started = Date.now();
  const SLOW = 'The subtitled video is taking longer than expected. Please try again.';
  const left = () => LIMIT_MS - (Date.now() - started);
  const budget = () => Math.min(20_000, Math.max(1000, left()));
  const headersNow = () => withTimeout(bearerHeaders(getToken), budget(), SLOW);
  let st = await json(await boundedFetch(base, { method: 'POST', headers: { ...(await headersNow()), 'Content-Type': 'application/json' }, body: JSON.stringify(style) }, budget(), SLOW));
  while (st.status === 'rendering') {
    if (!shouldContinue()) throw new Error(CHANGED);
    if (left() <= 0) throw new Error(SLOW);
    await new Promise((r) => setTimeout(r, Math.min(2000, Math.max(0, left()))));
    if (left() <= 0) throw new Error(SLOW);
    st = await json(await boundedFetch(`${base}/${encodeURIComponent(st.render_id)}`, { headers: await headersNow() }, budget(), SLOW));
  }
  if (st.status !== 'ready') throw new Error(st.error || 'The subtitled video could not be made. Please try again.');
  if (!shouldContinue()) throw new Error(CHANGED);
  const url = `${base}/${encodeURIComponent(st.render_id)}/download`;
  if (Platform.OS === 'web') {
    const r = await boundedFetch(url, { headers: await withTimeout(bearerHeaders(getToken), 20_000, 'Sign in again and retry.') }, 180_000, 'The download took too long. Check your connection and retry.');
    if (!r.ok) throw new Error(`Please try again (${r.status}).`);
    const blob = new Blob([await withTimeout(r.blob(), 180000, 'The download took too long. Please retry.')], { type: 'video/mp4' });
    if (!shouldContinue()) throw new Error(CHANGED);
    if (action === 'share') {
      const file = new globalThis.File([blob], fileName, { type: 'video/mp4' });
      if (!navigator.canShare?.({ files: [file] })) throw new Error('This browser cannot share videos directly. Use Download and share the saved file.');
      await navigator.share({ files: [file], title: fileName });
      return 'Share sheet opened.';
    }
    const u = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = u; a.download = fileName; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(u), 60_000);
    return 'Your browser download has started.';
  }
  let timedOut = false;
  const dest: File = await withTimeout(nativeExportDownload(url, getToken, () => !timedOut && shouldContinue(), fileName), 180_000, 'The download took too long. Check your connection and retry.')
    .catch((e) => { timedOut = true; throw e; });
  if (!shouldContinue()) { if (dest.exists) dest.delete(); throw new Error(CHANGED); }
   if (Platform.OS === 'android' && action === 'save') return mediaStoreSave(dest.uri, fileName, 'video/mp4');
  try { await Sharing.shareAsync(dest.uri, { mimeType: 'video/mp4', UTI: 'public.mpeg-4', dialogTitle: 'Save video with subtitles' }); }
  catch { throw new Error('The file downloaded, but the save dialog could not open. Try again.'); }
   return action === 'share' ? 'Share sheet opened. Choose an app to send your video.' : 'Choose a destination in the save/share sheet to keep a copy. Nothing is kept unless you pick one.';
}

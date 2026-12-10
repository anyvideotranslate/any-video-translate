import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { bearerHeaders, type TokenGetter } from '@/lib/auth';
import { createPreview, deletePreview, recoverPreview, heartbeatPreview, selectionKey, type Prepared, type Selection, type PrepProgress } from '@/lib/previews';
import { orphaned, prepareAll } from '@/lib/preparationFlow';
import { pendingPreparations, cancelPendingPreparations, type PendingPreparation } from '@/lib/previews';
import type { QueueEntry } from '@/components/TranslationQueueItem';
import { normalizeForTracks } from '@/lib/preparationKey';

const selOf = (e: QueueEntry): Selection => ({ target: e.languageCode, source: e.sourceLanguage ?? 'auto', addSubtitles: !!e.addSubtitles, audioMode: e.audioMode,
  subtitlesOnly:e.subtitlesOnly,originalAudioPercent:e.originalAudioPercent, audioOnly:!!e.audioOnly });
const serverSelection = (e: QueueEntry, p?: Prepared): Selection =>
  normalizeForTracks(selOf(e), p?.quote.has_video !== undefined && p.quote.has_audio !== undefined
    ? { has_video: p.quote.has_video, has_audio: p.quote.has_audio } : null);

/**
 * Server-side preparation for staged entries. Staging starts as soon as a file is picked (active owner), and
 * server preparation (language detection) follows the upload automatically. Nothing here ever starts a job.
 * A prepared id belongs to one staged entry and one owner; it is re-quoted when selections change and deleted
 * when the entry is removed. consume() hands the id to the job without deleting it.
 */
export function usePreparation(staged: readonly QueueEntry[], ownerKey: string | null, getToken: TokenGetter, active = true) {
  const [prepared, setPrepared] = useState<Record<number, Prepared>>({});
  const [checking, setChecking] = useState(false);
  const [requoting, setRequoting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending,setPending] = useState<PendingPreparation[]>([]);
  const [progress, setProgress] = useState<PrepProgress | null>(null);
  const checkingRef = useRef(false);
  const [stopped, setStopped] = useState(false);
  const preparedRef = useRef(prepared); preparedRef.current = prepared;
  const getTokenRef = useRef(getToken); getTokenRef.current = getToken;
  const ownerRef = useRef(ownerKey); ownerRef.current = ownerKey;
  const cancelRef = useRef<(() => void) | null>(null);
  const cancelled = useRef(false);
  const seq = useRef(0);
  const [tick, setTick] = useState(0);
  // Headers used when each preview was created, so it can be deleted even after the owner has changed.
  const headersFor = useRef(new Map<string, Record<string, string>>());
  const removePrepared = useCallback((p: Prepared) => {
    const h = headersFor.current.get(p.previewId);
    headersFor.current.delete(p.previewId);
    if (h) deletePreview(p.previewId, h);
  }, []);
  useEffect(() => () => { // unmount: delete everything not yet accepted by a translation
    cancelled.current = true; cancelRef.current?.(); seq.current += 1;
    Object.values(preparedRef.current).forEach(removePrepared);
  }, [removePrepared]);
  const headers = useCallback(() => bearerHeaders(() => getTokenRef.current()), []);
  useEffect(()=>{
    if (!active || !ownerKey) return;
    const pulse=()=>{
      if (AppState.currentState!=='active') return;
      void headers().then(h=>Promise.all(Object.values(preparedRef.current).map(p=>heartbeatPreview(p.previewId,h))))
        .catch(()=>{}); // Missing copies are recovered from local media on the next explicit action.
    };
    pulse();
    const timer=setInterval(pulse,60_000);
    const sub=AppState.addEventListener('change',s=>{if(s==='active')pulse();});
    return ()=>{clearInterval(timer);sub.remove();};
  },[active,ownerKey,headers]);
  useEffect(()=>{
    let live=true;
    setPending([]);
    if(error) void headers().then(pendingPreparations).then(items=>{if(live)setPending(items);}).catch(()=>{});
    return ()=>{live=false;};
  },[error,ownerKey,headers]);
  const cancelPending = useCallback(async()=>{
    try {
      await cancelPendingPreparations(await headers());
      setPending([]); setPrepared({}); setError(null);
    } catch {setError('Could not cancel yet. Check your connection and press Cancel it again.');}
  },[headers]);

  useEffect(() => { // owner switch: delete the previous owner's held copies with their own headers
    Object.values(preparedRef.current).forEach(removePrepared);
    preparedRef.current = {};
    setPrepared({}); setError(null); setChecking(false); setRequoting(false); cancelled.current = true; cancelRef.current?.();
    seq.current += 1;
  }, [ownerKey, removePrepared]);

  useEffect(() => { // removed entries drop their prepared copy
    const stale = orphaned(preparedRef.current, staged.map((e) => e.id));
    if (!stale.length) return;
    stale.forEach(([, p]) => removePrepared(p));
    setPrepared((prev) => { const n = { ...prev }; stale.forEach(([id]) => delete n[id]); return n; });
  }, [staged, removePrepared]);

  useEffect(() => { // selection change: server re-quote
    const owner = ownerKey;
    const todo = staged.filter((e) => preparedRef.current[e.id] && preparedRef.current[e.id]!.key !== selectionKey(serverSelection(e, preparedRef.current[e.id])));
    if (!todo.length) return;
    const my = ++seq.current;
    setRequoting(true); setError(null);
    void (async () => {
      try {
        const h = await headers();
        const results = await Promise.all(todo.map(async (e) => {
          const prior=preparedRef.current[e.id]!;
          const p=await recoverPreview(prior,e.media,serverSelection(e,prior),h,c=>{cancelRef.current=c;});
          headersFor.current.set(p.previewId,h);
          return [e.id,p] as const;
        }));
        if (my !== seq.current || ownerRef.current !== owner) return;
        setPrepared((prev) => { const n = { ...prev }; results.forEach(([id, p]) => { if (n[id]) n[id] = p; }); return n; });
      } catch (e) { if (my === seq.current) setError(e instanceof Error ? e.message : 'Could not update the cost.'); }
      finally { if (my === seq.current) setRequoting(false); }
    })();
  // A preparation can finish AFTER the selection-change effect already ran.
  // Its arrival must re-check the selection too, or the old quote stays forever.
  }, [staged, prepared, ownerKey, headers, tick]);

  const check = useCallback(async () => {
    const owner = ownerRef.current;
    if (!owner) return;
    if (checkingRef.current) return;
    checkingRef.current = true; setStopped(false);
    cancelled.current = false; setChecking(true); setError(null); setProgress(null);
    try {
      const h = await headers();
      if (cancelled.current || ownerRef.current !== owner) return;
      const made = await prepareAll(staged, {
        create: async (e) => {
          const prior=preparedRef.current[e.id];
          const onCancel=(c:()=>void)=>{cancelRef.current=c;};
          const p = prior ? await recoverPreview(prior,e.media,serverSelection(e,prior),h,onCancel)
            : await createPreview(e.media,selOf(e),h,onCancel,true,(pr)=>{ if (!cancelled.current && ownerRef.current===owner) setProgress(pr); });
          headersFor.current.set(p.previewId, h);
          return p;
        },
        remove: removePrepared,
        isStale: () => cancelled.current || ownerRef.current !== owner,
      });
      if (made.size) setPrepared((prev) => { const n = { ...prev }; made.forEach((p, e) => { n[e.id] = p; }); return n; });
    } catch (e) {
      if (!cancelled.current) setError(e instanceof Error ? e.message : 'Could not check this file.');
    } finally { cancelRef.current = null; checkingRef.current = false; setChecking(false); setProgress(null); }
  }, [staged, headers, removePrepared]);

  // Background: upload starts on pick and preparation follows; a failure waits for an explicit retry.
  useEffect(() => {
    if (!active || !ownerKey || error || stopped || checkingRef.current) return;
    if (!staged.some((e) => !preparedRef.current[e.id])) return;
    void check();
  }, [active, ownerKey, staged, error, stopped, checking, check]);

  const cancelCheck = useCallback(() => { setStopped(true); cancelled.current = true; cancelRef.current?.(); }, []);
  const consume = useCallback((id: number) => {
    const p = preparedRef.current[id];
    if (p) headersFor.current.delete(p.previewId); // accepted by a translation: it may expire, never delete
    setPrepared((prev) => { const n = { ...prev }; delete n[id]; return n; });
    return p;
  }, []);
  const retry = useCallback(() => { setError(null); setTick((n) => n + 1); }, []);
  const verify = useCallback(async () => {
    const owner = ownerRef.current;
    const held = {...preparedRef.current};
    const my = ++seq.current;
    setRequoting(true);
    try {
      const h = await headers();
      const fresh: Record<number,Prepared> = {};
      let matches=true, previousTotal=0, nextTotal=0;
      for(const entry of staged) {
        const prior=held[entry.id];
        if(!prior) return null;
        const next=await recoverPreview(prior,entry.media,serverSelection(entry,prior),h,c=>{cancelRef.current=c;});
        headersFor.current.set(next.previewId,h);
        if(my!==seq.current || ownerRef.current!==owner) return null;
        const a=prior.quote,b=next.quote;
        previousTotal += a.minutes; nextTotal += b.minutes;
        if(a.minutes!==b.minutes || a.multiplier!==b.multiplier ||
          a.detected_language!==b.detected_language || a.source_lang!==b.source_lang ||
          a.target_lang!==b.target_lang || !b.can_translate) matches=false;
        fresh[entry.id]=next;
      }
      preparedRef.current=fresh; setPrepared(fresh); setError(null);
      return {matches,prepared:fresh,previousTotal,nextTotal};
    } catch(e) {
      if(my===seq.current) setError(e instanceof Error?e.message:'Could not verify this quote.');
      return null;
    } finally {if(my===seq.current) setRequoting(false);}
  },[staged,headers]);
  const entries = staged.map((e) => prepared[e.id]);
  const allPrepared = staged.length > 0 && entries.every((p, i) => !!p && p.key === selectionKey(serverSelection(staged[i]!, p)));
  const restore=useCallback((id:number,p:Prepared)=>{
    preparedRef.current={...preparedRef.current,[id]:p};
    setPrepared(preparedRef.current);setError(null);
    void headers().then(h=>headersFor.current.set(p.previewId,h));
  },[headers]);
  return { prepared, allPrepared, checking, progress, stopped, requoting, error, check, cancelCheck, consume, retry, pending, cancelPending, verify, restore };
}

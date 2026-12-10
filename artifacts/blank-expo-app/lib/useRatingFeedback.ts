import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchWithRetry as fetch } from './resilientRequest';

import { bearerHeaders, type TokenGetter } from '@/lib/auth';
import { apiBase, postJobRating, type FeedbackBody, type FeedbackRating, type FeedbackReason } from '@/lib/translation';

export type RatingFeedback = {
  saved: FeedbackBody | null;
  pending: boolean;
  error: string | null;
  loadError: boolean;
  /** Increments only after a successful local submit (never for the initial GET). */
  submitCount: number;
  submit: (body: FeedbackBody) => void;
};

type State = { scope: string; saved: FeedbackBody | null; pending: boolean; error: string | null; loadError: boolean; count: number };
const fresh = (scope: string): State => ({ scope, saved: null, pending: false, error: null, loadError: false, count: 0 });

// State is scoped to owner + job; a different owner/job reads as untouched.
export function useRatingFeedback(ownerKey: string, jobId: string | null, getToken: TokenGetter, currentOwner: { current: string | null }): RatingFeedback {
  const scope = `${ownerKey}:${jobId ?? ''}`;
  const [state, setState] = useState<State>(() => fresh(scope));
  const inFlight = useRef(false);
  const cur = state.scope === scope ? state : fresh(scope);
  const getTokenRef = useRef(getToken);
  getTokenRef.current = getToken;
  const loadedScope = useRef<string | null>(null);
  const ownerNow = currentOwner.current;
  useEffect(() => {
    if (!jobId || ownerKey !== ownerNow || loadedScope.current === scope) return;
    loadedScope.current = scope;
    let active = true;
    let finished = false;
    void (async () => {
      try {
        const headers = await bearerHeaders(getTokenRef.current);
        const response = await fetch(`${apiBase()}/jobs/${encodeURIComponent(jobId)}/rating`, { headers });
        if (!response.ok) throw new Error('feedback unavailable');
        const json = await response.json() as { feedback: { rating: FeedbackRating; reason: FeedbackReason | null; comment: string | null } | null };
        if (!active || ownerKey !== currentOwner.current) return;
        finished = true;
        const f = json?.feedback;
        if (!f) return;
        const body: FeedbackBody = { rating: f.rating, ...(f.reason ? { reason: f.reason } : {}), ...(f.comment ? { comment: f.comment } : {}) };
        // Never overwrite a local submit that is pending or already succeeded.
        setState((s) => {
          const base = s.scope === scope ? s : fresh(scope);
          return base.pending || base.count > 0 ? base : { ...base, saved: body, loadError: false };
        });
      } catch {
        if (!active || ownerKey !== currentOwner.current) return;
        finished = true;
        setState((s) => ({ ...(s.scope === scope ? s : fresh(scope)), loadError: true }));
      }
    })();
    return () => { active = false; if (!finished && loadedScope.current === scope) loadedScope.current = null; };
  }, [scope, jobId, ownerKey, ownerNow, currentOwner]);
  const submit = useCallback((body: FeedbackBody) => {
    if (!jobId || inFlight.current || ownerKey !== currentOwner.current) return;
    inFlight.current = true;
    setState((s) => ({ ...(s.scope === scope ? s : fresh(scope)), pending: true, error: null }));
    void (async () => {
      try {
        const headers = await bearerHeaders(getTokenRef.current);
        if (ownerKey !== currentOwner.current) throw new Error('Signed-in account changed. Try again.');
        await postJobRating(jobId, body, headers);
        setState((s) => (s.scope === scope ? { ...s, saved: body, pending: false, error: null, count: s.count + 1 } : s));
      } catch (e) {
        setState((s) => (s.scope === scope ? { ...s, pending: false, error: e instanceof Error ? e.message : 'Could not save your feedback. Try again.' } : s));
      } finally { inFlight.current = false; }
    })();
  }, [scope, jobId, ownerKey, currentOwner]);
  return { saved: cur.saved, pending: cur.pending, error: cur.error, loadError: cur.loadError, submitCount: cur.count, submit };
}

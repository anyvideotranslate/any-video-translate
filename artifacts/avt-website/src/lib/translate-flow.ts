// Pure helpers for the web upload flow. No network, no provider calls.

export type InstantQuote = { minutes: number; multiplier?: number; available?: number; unlimited?: boolean; can_translate?: boolean; reason?: string; translation_minutes?: number; subtitle_minutes?: number };
export type ExactQuote = InstantQuote & { preparation_complete?: boolean; requires_source_confirmation?: boolean; source_candidates?: { code: string; probability: number }[]; detected_language?: string | null; source_lang?: string; target_lang?: string; subtitles_only?: boolean; preview_id?: string };

export type QuoteRequest = { duration_sec: number; source_lang: string; target_lang: string; add_subtitles: boolean };

/** Body for POST /api/web/quote. "auto" is passed through: the server prices it at the normal source rate. */
export function instantQuoteBody(durationSec: number, source: string, target: string, subs: boolean): QuoteRequest {
  return { duration_sec: Math.max(0, Number(durationSec) || 0), source_lang: source || "auto", target_lang: target, add_subtitles: !!subs };
}
export const instantQuoteKey = (b: QuoteRequest) => `${b.duration_sec.toFixed(3)}|${b.source_lang}|${b.target_lang}|${b.add_subtitles}`;

export type UploadStage = "authenticating" | "uploading" | "checking";
export function uploadStageLabel(stage: UploadStage, pct: number | null): string {
  if (stage === "authenticating") return "Signing the upload in...";
  if (stage === "uploading") return `Uploading… ${pct ?? 0}%`;
  return "Checking language…";
}

export type ClientTiming = {
  metadata_ms?: number; quote_visible_ms?: number; upload_ms?: number;
  preparation_ms?: number; confirmation_ms?: number;
  duration_sec?: number; size_mb?: number; ext?: string;
};
const round = (n: number) => Math.max(0, Math.round(n));
/** Builds a PII-free timing record (no filename, no path). */
export function clientTiming(marks: Partial<Record<"picked" | "metadata" | "quote" | "uploadStart" | "uploadEnd" | "prepared" | "confirmed", number>>, meta: { duration_sec?: number | null; size?: number; name?: string } = {}): ClientTiming {
  const d = (a?: number, b?: number) => (a != null && b != null && b >= a ? round(b - a) : undefined);
  const out: ClientTiming = {
    metadata_ms: d(marks.picked, marks.metadata),
    quote_visible_ms: d(marks.picked, marks.quote),
    upload_ms: d(marks.uploadStart, marks.uploadEnd),
    preparation_ms: d(marks.uploadEnd, marks.prepared),
    confirmation_ms: d(marks.prepared, marks.confirmed),
  };
  if (meta.duration_sec != null) out.duration_sec = Math.round(meta.duration_sec * 10) / 10;
  if (meta.size != null) out.size_mb = Math.round((meta.size / 1048576) * 10) / 10;
  const ext = meta.name?.match(/\.([a-z0-9]{1,5})$/i)?.[1]?.toLowerCase();
  if (ext) out.ext = ext;
  for (const k of Object.keys(out) as (keyof ClientTiming)[]) if (out[k] === undefined) delete out[k];
  return out;
}

import { formatPackPrice, type PriceCurrency } from "./price-format.ts";
export type PricingData = { currency: string; packs: { minutes: number; amount: number; currency: string }[] };
const CURRENCIES = ["USD", "EUR", "GBP", "INR"];
export const STANDARD_PACK_MINUTES = 15;
/** Credit value of N minutes at the standard 15-minute pack rate, in the server's currency. Null if data is unusable. */
export function creditValue(minutes: number, pricing: PricingData | null | undefined): string | null {
  if (!pricing || !CURRENCIES.includes(pricing.currency) || !Array.isArray(pricing.packs)) return null;
  const p = pricing.packs.find((x) => x && x.minutes === STANDARD_PACK_MINUTES && x.currency === pricing.currency);
  if (!p || !Number.isFinite(p.amount) || p.amount <= 0 || !Number.isFinite(minutes) || minutes < 0) return null;
  return formatPackPrice((p.amount * minutes) / STANDARD_PACK_MINUTES, p.currency as PriceCurrency);
}
export const CREDIT_VALUE_NOTE = "Money shown is the value at the 15-minute pack rate, not a new card charge. Other packs have different per-minute prices.";

/** 32 hex characters, random, generated on the client. */
export function newPreparationId(rand: (a: Uint8Array) => Uint8Array = (a) => crypto.getRandomValues(a)): string {
  return Array.from(rand(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
}
export const PREP_STAGE_LABEL: Record<string, string> = {
  file_checks: "Checking the file",
  extracting: "Extracting the audio",
  transcribing: "Listening to detect the spoken language",
  quote: "Working out the exact cost",
};
/** Inconclusive automatic detection: the user must choose the spoken language and requote. Never guessed. */
export function needsSourceChoice(q: ExactQuote | null | undefined, source: string): boolean {
  if (!q || source !== "auto") return false;
  return q.requires_source_confirmation === true || (q.preparation_complete === true && !q.detected_language);
}
/** Top valid, available candidates (deduped, ranked), at most `max`. Pure. */
export function topSourceCandidates(list: unknown, available: readonly string[], max = 3): string[] {
  if (!Array.isArray(list)) return [];
  const ok = new Set(available); const seen = new Set<string>();
  return (list as { code: string; probability: number }[])
    .filter((c) => c && typeof c.code === "string" && Number.isFinite(c.probability) && ok.has(c.code))
    .sort((a, b) => b.probability - a.probability)
    .filter((c) => (seen.has(c.code) ? false : (seen.add(c.code), true)))
    .slice(0, max).map((c) => c.code);
}
export const prepStageLabel = (s: string | null | undefined) => (s && PREP_STAGE_LABEL[s]) || "Receiving the file on the server";

// ---------------------------------------------------------------------------
// Background staging + explicit Translate controller. Framework-free so it can
// be tested in node. Every async completion is checked against a generation
// token so stale uploads/responses never trigger requests or jobs.

export type FlowSettings = { target_lang: string; source_lang: string; add_subtitles: boolean; audio_mode: "mute" | "overlay"; subtitles_only?: boolean; original_audio_percent?: number; subtitle_position?: "bottom" | "middle"; subtitle_size?: "small" | "medium" | "large" };
export type StagedFile = { preview_id: string; duration_sec?: number; stage?: string };
export type FlowDeps = {
  stage: (file: File, preparationId: string, signal: AbortSignal, onProgress: (pct: number) => void) => Promise<StagedFile>;
  prepare: (previewId: string, s: FlowSettings, signal: AbortSignal) => Promise<ExactQuote>;
  requote: (previewId: string, s: FlowSettings, signal: AbortSignal) => Promise<ExactQuote>;
  drop: (previewId: string) => void | Promise<void>;
  startJob: (previewId: string, s: FlowSettings, q: ExactQuote) => Promise<{ job_id: string }>;
  heartbeat?: (previewId: string) => Promise<unknown>;
  newId?: () => string;
  timeouts?: Partial<Record<"upload" | "prepare" | "quote" | "start", number>>;
};
export type UploadStatus = "idle" | "uploading" | "staged" | "stopped" | "error";
export type FlowPhase = "idle" | "preparing" | "requoting" | "confirm" | "starting" | "error" | "uncertain";
export type FlowState = {
  upload: UploadStatus; pct: number | null; uploadErr: string | null; previewId: string | null;
  phase: FlowPhase; exact: ExactQuote | null; approved: InstantQuote | null; err: string | null; jobId: string | null;
};
const statusOf = (e: unknown) => (e as { status?: number })?.status;
const isAbort = (e: unknown) => (e as Error)?.name === "AbortError" || (e as Error)?.message === "Stopped.";
const abortErr = () => Object.assign(new Error("Stopped."), { name: "AbortError" });

/** Includes authentication time and stalled transports, even if they ignore AbortSignal. */
export async function bounded<T>(task: () => Promise<T>, ctl: AbortController, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort: () => void = () => {};
  const stopped = new Promise<never>((_, reject) => {
    abort = () => reject(abortErr());
    if (ctl.signal.aborted) abort();
    else ctl.signal.addEventListener("abort", abort, { once: true });
    timer = setTimeout(() => { reject(new Error(message)); ctl.abort(); }, ms);
    (timer as unknown as { unref?: () => void }).unref?.();
  });
  try { if (ctl.signal.aborted) throw abortErr(); return await Promise.race([stopped, task()]); }
  finally { clearTimeout(timer); ctl.signal.removeEventListener("abort", abort); }
}

/** Exact price differs from the approved one in any way (total or rate). */
export function priceChanged(approved: InstantQuote | null | undefined, exact: ExactQuote | null | undefined): boolean {
  if (!approved || !exact) return false;
  if (approved.minutes !== exact.minutes) return true;
  if (approved.multiplier != null && exact.multiplier != null && approved.multiplier !== exact.multiplier) return true;
  return false;
}

/** Compatibility with the frozen website consumer; refreshed prices stay silent. */
export function repricingMessage(..._args: unknown[]): null { return null; }

export class TranslateFlow {
  state: FlowState = { upload: "idle", pct: null, uploadErr: null, previewId: null, phase: "idle", exact: null, approved: null, err: null, jobId: null };
  private gen = 0;
  private file: File | null = null;
  private upCtl: AbortController | null = null;
  private upPromise: Promise<StagedFile> | null = null;
  private opCtl: AbortController | null = null;
  private preparedFor: string | null = null; // preview id that has been prepared (STT done)
  private listeners = new Set<() => void>();
  private deps: FlowDeps;
  constructor(deps: FlowDeps) { this.deps = deps; }
  private wait<T>(op: "upload" | "prepare" | "quote" | "start", ctl: AbortController, task: () => Promise<T>) {
    const defaults = { upload: 180000, prepare: 90000, quote: 15000, start: 30000 };
    const labels = { upload: "The upload took too long. Check your connection and retry.",
      prepare: "Checking the spoken language took too long. Please retry.",
      quote: "The cost could not be verified in time. Your detected language is saved. Please retry.",
      start: "The start request took too long. Check your Library before trying again." };
    return bounded(task, ctl, this.deps.timeouts?.[op] ?? defaults[op], labels[op]);
  }
  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
  getState = () => this.state;
  private set(p: Partial<FlowState>) { this.state = { ...this.state, ...p }; this.listeners.forEach((f) => f()); }
  get locked() { return this.state.phase === "preparing" || this.state.phase === "starting"; }
  async keepAlive() {
    const id = this.state.previewId;
    if (!id || this.locked || !this.deps.heartbeat) return;
    try { await this.wait("quote", new AbortController(), () => this.deps.heartbeat!(id)); }
    catch (error) {
      if (this.state.previewId !== id) return;
      if ([404,410].includes(statusOf(error) ?? 0)) {
        this.upPromise = null; this.preparedFor = null;
        this.set({upload:"stopped",previewId:null});
      }
    }
  }

  private async exactFor(s: FlowSettings, g: number, ctl: AbortController, retry = true): Promise<{id:string;exact:ExactQuote}> {
    if (!this.file) throw new Error("Please choose the file again");
    try {
      const up = this.state.upload;
      const staged = await (this.upPromise && (up === "uploading" || up === "staged") ? this.upPromise : this.beginStage());
      if (g !== this.gen || ctl.signal.aborted) throw abortErr();
      const id = staged.preview_id;
      const prepared = this.preparedFor === id;
      const exact = await this.wait(prepared ? "quote" : "prepare", ctl, () =>
        prepared ? this.deps.requote(id,s,ctl.signal) : this.deps.prepare(id,s,ctl.signal));
      if (g !== this.gen || ctl.signal.aborted) throw abortErr();
      this.preparedFor = exact.preparation_complete === false ? null : id;
      return {id,exact};
    } catch (error) {
      if (retry && [404,410].includes(statusOf(error) ?? 0) && g === this.gen && !ctl.signal.aborted) {
        this.upPromise = null; this.preparedFor = null;
        this.set({upload:"stopped",previewId:null,phase:"preparing",err:null,uploadErr:null});
        return this.exactFor(s,g,ctl,false);
      }
      if ((error as Error)?.name === "NotFoundError" || (error as Error)?.name === "NotReadableError")
        throw new Error("Please choose the file again");
      throw error;
    }
  }

  /** Choosing a valid file starts staging immediately (no transcription, no charge). */
  select(file: File) { this.reset(); this.file = file; this.beginStage(); }
  remove() { this.reset(); this.file = null; }
  dispose() { this.reset(); this.file = null; }

  private reset() {
    this.gen++;
    this.upCtl?.abort(); this.opCtl?.abort();
    this.upCtl = null; this.opCtl = null; this.upPromise = null; this.preparedFor = null;
    const id = this.state.previewId;
    if (id) void Promise.resolve(this.deps.drop(id)).catch(() => {});
    this.set({ upload: "idle", pct: null, uploadErr: null, previewId: null, phase: "idle", exact: null, approved: null, err: null, jobId: null });
  }

  private beginStage(): Promise<StagedFile> {
    const file = this.file;
    if (!file) return Promise.reject(new Error("No file."));
    const g = this.gen;
    const ctl = new AbortController(); this.upCtl = ctl;
    this.set({ upload: "uploading", pct: 0, uploadErr: null, previewId: null });
    const pid = (this.deps.newId ?? newPreparationId)();
    const p = this.wait("upload", ctl, () => this.deps.stage(file, pid, ctl.signal, (pct) => { if (g === this.gen && this.upCtl === ctl) this.set({ pct }); })
      .then((r) => {
        // Even an abort-ignoring transport can finish after our deadline. Drop
        // its late server copy instead of leaking a prepared upload.
        if (g !== this.gen || ctl.signal.aborted) {
          if (r?.preview_id) void Promise.resolve(this.deps.drop(r.preview_id)).catch(() => {});
          throw abortErr();
        }
        return r;
      }))
      .then((r) => {
        if (g !== this.gen || ctl.signal.aborted) { if (r?.preview_id) void Promise.resolve(this.deps.drop(r.preview_id)).catch(() => {}); throw abortErr(); }
        this.set({ upload: "staged", pct: null, previewId: r.preview_id });
        return r;
      }, (e) => {
        if (g === this.gen && this.upCtl === ctl) this.set({ upload: isAbort(e) ? "stopped" : "error", pct: null, uploadErr: isAbort(e) ? "Upload stopped. Nothing was charged." : (e as Error).message });
        throw e;
      });
    p.catch(() => {});
    this.upPromise = p;
    return p;
  }

  private quoteSeq = 0;
  /**
   * Settings changed: the old exact quote is invalid immediately. With settings and an already
   * prepared copy, the server requotes from the prepared transcript (no new upload, no job, no charge).
   * Otherwise the old quote is dropped (staged copy kept).
   */
  settingsChanged(s?: FlowSettings) {
    if (this.locked || this.state.phase === "uncertain") return;
    const id = this.state.previewId;
    const ph = this.state.phase;
    if (s && id && this.preparedFor === id && (ph === "confirm" || ph === "requoting" || ph === "error")) { void this.requoteNow(id, s); return; }
    if (ph === "confirm" || ph === "error" || ph === "requoting") { this.quoteSeq++; this.opCtl?.abort(); this.set({ phase: "idle", exact: null, err: null }); }
  }
  private async requoteNow(id: string, s: FlowSettings) {
    const seq = ++this.quoteSeq; const g = this.gen;
    this.opCtl?.abort();
    const ctl = new AbortController(); this.opCtl = ctl;
    this.set({ phase: "requoting", exact: null, err: null, approved: null });
    try {
      let exact: ExactQuote;
      try { exact = await this.wait("quote", ctl, () => this.deps.requote(id, s, ctl.signal)); }
      catch(error) {
        if (![404,410].includes(statusOf(error) ?? 0)) throw error;
        this.upPromise=null; this.preparedFor=null;
        this.set({phase:"preparing",upload:"stopped",previewId:null});
        exact=(await this.exactFor(s,g,ctl)).exact;
      }
      if (seq !== this.quoteSeq || g !== this.gen || ctl.signal.aborted) return;
      this.set({ phase: "confirm", exact });
    } catch (e) {
      if (seq !== this.quoteSeq || g !== this.gen || isAbort(e)) return;
      // A quote never performs recognition. Keep the owned prepared copy and
      // source evidence on temporary failure; retry the quote, not detection.
      if (this.preparedFor === id && ![404,410].includes(statusOf(e) ?? 0)) {
        this.set({ phase: "error", err: (e as Error).message, exact: null });
      } else this.fail(g, e);
    }
  }

  /** Check cost: wait for the staged upload, prepare (detect language) and show the exact quote. Never starts a job. */
  async checkCost(s: FlowSettings): Promise<void> {
    if (!this.file || this.locked || this.state.phase === "uncertain" || this.state.phase === "requoting") return;
    const g = this.gen; const seq = ++this.quoteSeq;
    const ctl = new AbortController(); this.opCtl = ctl;
    this.set({ phase: "preparing", err: null, exact: null, approved: null });
    try {
      const {id,exact} = await this.exactFor(s,g,ctl);
      if (g !== this.gen || seq !== this.quoteSeq || ctl.signal.aborted) return;
      this.preparedFor = exact.preparation_complete === false ? null : id;
      this.set({ phase: "confirm", exact });
    } catch (e) { this.fail(g, e); }
  }

  /** Upload finished and settings are valid: prepare once automatically. Never starts a job. */
  autoPrepare(s: FlowSettings): void {
    if (!this.file || this.state.upload !== "staged" || this.state.phase !== "idle" || this.state.exact || this.state.err) return;
    if (!s.target_lang) return;
    if (this.preparedFor === this.state.previewId && this.state.previewId) {
      void this.requoteNow(this.state.previewId, s);
      return;
    }
    void this.checkCost(s);
  }

  /** Explicit Translate. Waits for the running upload, prepares, then starts or asks for new-cost consent. */
  async translate(s: FlowSettings, approved: InstantQuote | null): Promise<void> {
    if (!this.file || this.locked || this.state.phase === "confirm" || this.state.phase === "uncertain") return;
    const g = this.gen;
    const ctl = new AbortController(); this.opCtl = ctl;
    this.set({ phase: "preparing", err: null, exact: null, approved });
    try {
      const {id,exact} = await this.exactFor(s,g,ctl);
      if (g !== this.gen || ctl.signal.aborted) return;
      this.preparedFor = exact.preparation_complete === false ? null : id;
      if (exact.can_translate === false || needsSourceChoice(exact, s.source_lang)) { this.set({ phase: "confirm", exact }); return; }
      if (!approved) { this.set({ phase: "confirm", exact }); return; }
      await this.launch(g, id, s, exact);
    } catch (e) { this.fail(g, e); }
  }

  /** Translate using the current server-verified cost, without a repricing step. */
  async confirm(s: FlowSettings): Promise<void> {
    const { phase, exact, previewId } = this.state;
    if (phase !== "confirm" || !exact || exact.can_translate === false || needsSourceChoice(exact, s.source_lang)) return;
    const g = this.gen;
    this.opCtl = new AbortController();
    const recover = async () => {
      this.upPromise=null; this.preparedFor=null;
      this.set({phase:"preparing",upload:"stopped",previewId:null,err:null});
      const fresh=await this.exactFor(s,g,this.opCtl!);
      if(g!==this.gen || this.opCtl?.signal.aborted)return;
       if (fresh.exact.can_translate===false || needsSourceChoice(fresh.exact,s.source_lang)) this.set({phase:"confirm",exact:fresh.exact,approved:null});
      else await this.launch(g,fresh.id,s,fresh.exact);
    };
    if(!previewId || this.state.upload!=="staged") {
      try {await recover();}catch(error){this.fail(g,error);}
      return;
    }
    try { await this.launch(g, previewId, s, exact); } catch (e) {
      if (g !== this.gen) return;
      if ([404,410].includes(statusOf(e) ?? 0)) {
        try {await recover();}catch(error){this.fail(g,error);}
        return;
      }
      // Only a confirmed server rejection is safe to recheck. Never replay an
      // ambiguous /jobs response, which could already represent a charged job.
      if (statusOf(e) === 409) {
        try {
          const fresh = await this.wait("quote", this.opCtl, () => this.deps.requote(previewId, s, this.opCtl!.signal));
          if (g !== this.gen) return;
          if (needsSourceChoice(fresh,s.source_lang) ||
              fresh.can_translate === false) {
            this.set({phase:"confirm",exact:fresh,approved:null});
            return;
          }
          await this.launch(g,previewId,s,fresh);
          return;
        } catch (quoteError) { this.fail(g,quoteError); return; }
      }
      this.fail(g, e);
    }
  }

  private async launch(g: number, id: string, s: FlowSettings, exact: ExactQuote) {
    this.set({ phase: "starting", exact });
    let r: { job_id: string };
    try { r = await this.wait("start", this.opCtl ?? new AbortController(), () => this.deps.startJob(id, s, exact)); }
    catch (e) {
      if (g !== this.gen) return;
      if (typeof statusOf(e) === "number") throw e; // explicit server rejection: safe to retry
      // Network/unknown outcome: the job may be running and charged. Fail closed, never resubmit.
      this.set({ phase: "uncertain", err: "We lost the connection while starting your translation. It may already be running. Check your Library before trying again." });
      return;
    }
    if (g !== this.gen) return;
    this.upPromise = null; this.preparedFor = null;
    this.set({ phase: "idle", jobId: r.job_id, previewId: null, upload: "idle" });
  }

  private fail(g: number, e: unknown) {
    if (g !== this.gen) return;
    const st = statusOf(e);
    // The server deletes a staged copy when preparation fails, and 404/410 means it expired.
    // Treat the stage as gone (best-effort delete) so a retry uploads again.
    const id = this.state.previewId;
    if (id) void Promise.resolve(this.deps.drop(id)).catch(() => {});
    this.preparedFor = null; this.upPromise = null;
    this.set({ upload: "stopped", previewId: null, pct: null, phase: "error",
      err: st === 404 || st === 410 ? "Please choose the file again" : isAbort(e) ? "Stopped. Nothing was charged." : (e as Error).message });
  }

  /** Cancel the background upload, or the explicit preparation (deletes the staged copy, stopping detection). */
  cancel() {
    if (this.state.phase === "starting" || this.state.phase === "uncertain") return;
    if (this.state.phase === "preparing" || this.state.phase === "confirm" || this.state.phase === "requoting") {
      this.gen++; this.quoteSeq++;
      this.opCtl?.abort(); this.upCtl?.abort();
      const id = this.state.previewId;
      if (id) void Promise.resolve(this.deps.drop(id)).catch(() => {});
      this.upPromise = null; this.preparedFor = null;
      this.set({ phase: "idle", exact: null, err: "Stopped. Nothing was charged.", upload: "stopped", pct: null, previewId: null, uploadErr: null });
      return;
    }
    if (this.state.upload === "uploading") { this.upCtl?.abort(); }
  }
  /** Retry a stopped/failed background upload. */
  retryUpload() { if (!this.file || this.locked || this.state.phase === "uncertain") return; if (this.state.upload === "stopped" || this.state.upload === "error") { this.gen++; this.beginStage(); } }
}

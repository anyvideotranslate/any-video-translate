import { useAuth } from "@clerk/react";
import { useCallback, useRef } from "react";
import { bounded } from "./translate-flow";

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}
import { trialLimitMessageFromBody } from "./trial-limit";
export async function readError(res: Response): Promise<string> {
  try {
    const j = await res.json();
    const trial = trialLimitMessageFromBody(j);
    if (trial) return trial;
    const m = j?.error ?? j?.detail ?? j?.message;
    if (typeof m === "string") {
      const oldShortage = /^This video needs (\d+) credits?\.\s*You have (\d+) available\.?$/.exec(m.trim());
      return oldShortage ? `Not enough minutes: needs ${oldShortage[1]}, you have ${oldShortage[2]}` : m.replace(/\bcredits\b/gi, "minutes");
    }
    if (m && typeof m.message === "string") return m.message.replace(/\bcredits\b/gi, "minutes");
  } catch { /* ignore */ }
  return `Request failed (${res.status})`;
}
export type Api = <T>(path: string, init?: RequestInit & { json?: unknown }) => Promise<T>;

export function useApi(): { api: Api; token: () => Promise<string | null> } {
  const { getToken } = useAuth();
  const ref = useRef(getToken);
  ref.current = getToken;
  const token = useCallback(() => ref.current(), []);
  const api = useCallback<Api>(async (path, init = {}) => {
    if (!/^\/api(?:\/|$)/.test(path)) throw new Error("API requests must use a relative /api/ URL.");
    const ctl = new AbortController();
    const cancel = () => ctl.abort();
    if (init.signal?.aborted) cancel();
    else init.signal?.addEventListener("abort", cancel, { once: true });
    try { return await bounded(async () => {
    let body = init.body;
    if (init.json !== undefined) body = JSON.stringify(init.json);
    const send = (t: string | null) => {
      const headers = new Headers(init.headers);
      if (t) headers.set("Authorization", `Bearer ${t}`);
      headers.set("Accept", "application/json");
      headers.set("X-Billing-Unit-Version", "2");
      if (init.json !== undefined) headers.set("Content-Type", "application/json");
      // Clerk authorizes the app request; Replit's private-preview/deployment
      // gate separately requires the browser's same-origin access cookie.
      return fetch(path, { ...init, signal: ctl.signal, body, headers, credentials: "include" });
    };
    let res = await send(await ref.current());
    if (res.status === 401) {
      const fresh = await ref.current({ skipCache: true });
      if (fresh) res = await send(fresh);
    }
    // Never replay mutations after a network/5xx error: they may be accepted.
    if (!res.ok) throw new ApiError(res.status, await readError(res));
    if (res.status === 204) return undefined as never;
    const text = await res.text();
    return (text ? JSON.parse(text) : undefined) as never;
    }, ctl, /\/previews\/[^/]+\/prepare$/.test(path) ? 90000 : 30000,
    "This request took too long. Please check your connection and retry.");
    } finally { init.signal?.removeEventListener("abort", cancel); }
  }, []);
  return { api, token };
}

import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import SiteHeader from "@/components/home/SiteHeader";
import CallToAction from "@/components/home/CallToAction";
import SiteFooter from "@/components/home/SiteFooter";
import NoticeBar from "@/components/home/NoticeBar";
import { matchesLanguage } from "@/lib/language-search";
import { englishLabelFor } from "@/lib/language-label";

type Lang = { code: string; name: string; native: string; region: string; voiceAvailable: boolean };
type Data = { languages: Lang[]; regions: string[] };
// Presentation order from the reference, NOT a supported-language list.
// Membership and voice icons always come from /api/languages; additional
// configured languages are appended rather than hidden.
const REFERENCE_ORDER = ["en", "es", "fr", "de", "pt", "it", "nl", "pl", "sv", "tr", "ru", "uk",
  "ar", "zh", "ja", "ko", "id", "vi", "th", "fa", "he", "tl",
  "hi", "ta", "te", "ml", "kn", "bn", "mr", "gu", "pa", "ur", "or", "as", "ne",
  "yo", "ha", "ig", "sw", "am", "zu", "af", "rw"];
const displayRank = (code: string) => {
  const index = REFERENCE_ORDER.indexOf(code);
  return index < 0 ? REFERENCE_ORDER.length : index;
};
const FONT = "'Anek Latin','Anek Tamil','Anek Devanagari','Anek Malayalam','Anek Telugu','Anek Kannada','Anek Bangla','Anek Gujarati','Anek Gurmukhi',system-ui,sans-serif";

async function load(signal?: AbortSignal): Promise<Data> {
  const r = await fetch("/api/languages", { signal, credentials: "include", headers: { Accept: "application/json" } });
  if (!r.ok) throw new Error("Request failed (" + r.status + ")");
  const j = await r.json();
  if (!j || !Array.isArray(j.languages) || !Array.isArray(j.regions)) throw new Error("Unexpected response");
  const ok = j.languages.every((l: Lang) => l && typeof l.code === "string" && typeof l.name === "string" && typeof l.native === "string" && typeof l.region === "string" && typeof l.voiceAvailable === "boolean");
  if (!ok) throw new Error("Unexpected response");
  return j as Data;
}

const VoiceSupportIcon = ({ s }: { s: number }) => (
  <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true" focusable="false" style={{ pointerEvents: "none" }}>
    <path d="M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4" />
  </svg>
);
const wrap = { width: "100%", maxWidth: 1200, margin: "0 auto", padding: "0 clamp(20px, 5vw, 64px)", boxSizing: "border-box" as const };

export default function Languages() {
  const [q, setQ] = useState("");
  useEffect(() => { document.title = "Languages | Any Video Translate"; }, []);
  const { data, error, isPending, isFetching, refetch } = useQuery({ queryKey: ["languages"], queryFn: ({ signal }) => load(signal), retry: false });

  const sections = useMemo(() => {
    if (!data) return [];
    const names: string[] = [];
    [...data.regions, ...data.languages.map((l) => l.region)].forEach((r) => { if (!names.some((n) => n.toLowerCase() === r.toLowerCase())) names.push(r); });
    const build = (voice: boolean) => ({
      voice,
      groups: names.map((n) => ({ name: n, items: data.languages.filter((l) => l.voiceAvailable === voice && l.region.toLowerCase() === n.toLowerCase() && matchesLanguage(l, q)).sort((x, y) => displayRank(x.code) - displayRank(y.code) || x.name.localeCompare(y.name)) })).filter((g) => g.items.length > 0),
    });
    return [build(true), build(false)];
  }, [data, q]);
  const total = sections.reduce((a, s) => a + s.groups.reduce((c, g) => c + g.items.length, 0), 0);
  const searching = q.trim() !== "";

  return (
    <div className="avt-root">
      <SiteHeader />
      <main>
        <section style={{ padding: "clamp(48px, 7vw, 88px) 0 clamp(28px, 4vw, 44px)" }}>
          <div style={wrap}>
            <h1 style={{ margin: 0, fontSize: "clamp(42px, 5.5vw, 72px)", lineHeight: 1, fontWeight: 700, fontStretch: "112%", letterSpacing: "-0.02em" }}>Languages</h1>
            <p style={{ margin: "18px 0 0", maxWidth: 680, fontSize: "clamp(18px, 1.8vw, 21px)", lineHeight: 1.55, color: "#6B6274" }}>
              You can translate videos from any of these languages. We detect the spoken language automatically.
            </p>
          </div>
        </section>
        <section style={{ padding: "0 0 clamp(56px, 8vw, 96px)" }}>
          <div style={{ ...wrap, display: "flex", flexDirection: "column", gap: 36 }}>
            <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "12px 24px", padding: "18px 22px", borderRadius: 20, background: "#FFFFFF" }}>
              <label style={{ flex: "1 1 280px", minWidth: 0, boxSizing: "border-box", height: 50, padding: "0 16px", borderRadius: 25, background: "#FAF6F0", display: "flex", alignItems: "center", gap: 10, color: "#6B6274" }}>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5" /><path d="M16 16l4 4" /></svg>
                <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search in any language" aria-label="Search languages" style={{ flexGrow: 1, minWidth: 0, border: 0, outline: "none", background: "transparent", fontFamily: FONT, fontSize: 17, color: "#24173A" }} />
                {searching && (
                  <button type="button" aria-label="Clear search" onClick={() => setQ("")} style={{ width: 44, height: 44, margin: "0 -10px 0 0", border: 0, background: "transparent", color: "#24173A", cursor: "pointer", fontSize: 22 }}>×</button>
                )}
              </label>
            </div>
            <p role="status" aria-live="polite" style={{ margin: "-18px 0 0", fontSize: 16, color: "#6B6274" }}>
              {data && searching ? (total === 0 ? "No languages found" : total + (total === 1 ? " language found" : " languages found")) : ""}
            </p>
            {isPending && <p role="status" style={{ margin: 0, fontSize: 18, color: "#6B6274" }}>Loading languages…</p>}
            {error && (
              <div role="alert" style={{ padding: 22, borderRadius: 20, background: "#FFFFFF", border: "1px solid #ECE4D9" }}>
                <p style={{ margin: "0 0 14px", fontSize: 18 }}>We couldn’t load the language list.</p>
                <button type="button" onClick={() => refetch()} disabled={isFetching} style={{ height: 48, minWidth: 44, padding: "0 24px", borderRadius: 24, border: "1.5px solid #24173A", background: "transparent", color: "#24173A", fontFamily: FONT, fontSize: 16, fontWeight: 700, cursor: "pointer" }}>Try again</button>
              </div>
            )}
            {data && searching && total === 0 && (
              <p style={{ margin: 0, fontSize: 18, color: "#6B6274" }}>No languages match “{q.trim()}”. Try another spelling or a language code.</p>
            )}
            {data && !(searching && total === 0) && sections.map((sec) => {
              if (sec.groups.length === 0 && searching) return null;
              const title = sec.voice ? "Translated and spoken" : "Subtitles only";
              const sid = sec.voice ? "lang-voice" : "lang-subs";
              return (
                <div key={sid} style={{ display: "flex", flexDirection: "column", gap: 22 }}>
                  <h2 id={sid} style={{ margin: 0, fontSize: 32, fontWeight: 700, fontStretch: "112%", letterSpacing: "-0.02em" }}>{title}</h2>
                  {sec.groups.length === 0 && <p style={{ margin: 0, fontSize: 17, color: "#6B6274" }}>No languages in this section yet.</p>}
                  {sec.groups.map((g) => {
                    const hid = sid + "-" + g.name.replace(/\W+/g, "-").toLowerCase();
                    return (
                      <div key={g.name} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                        <h3 id={hid} style={{ margin: 0, fontSize: 20, fontWeight: 700, color: "#6B6274" }}>{g.name}</h3>
                        <ul className="avt-language-list" aria-labelledby={hid} style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexWrap: "wrap", gap: 10 }}>
                          {g.items.map((l) => (
                            <li key={l.code} title={l.name} style={{ minHeight: 46, maxWidth: "100%", padding: "8px 14px 8px 18px", borderRadius: 23, background: sec.voice ? "#FCEBCB" : "#FFFFFF", border: "1px solid " + (sec.voice ? "#F4A62A" : "#ECE4D9"), display: "inline-flex", alignItems: "center", gap: 8, boxSizing: "border-box" }}>
                              <span style={{ display: "flex", flexWrap: "wrap", alignItems: "baseline", columnGap: 6, minWidth: 0, flex: "0 1 auto" }}>
                                <bdi dir="auto" lang={l.code} style={{ fontSize: 19, fontWeight: 600, overflowWrap: "anywhere" }}>{l.native}</bdi>
                                {(() => { const en = englishLabelFor(l); return en ? <span lang="en" dir="ltr" style={{ fontSize: 19, fontWeight: 600, overflowWrap: "anywhere", unicodeBidi: "isolate" }}>({en})</span> : null; })()}
                              </span>
                              {sec.voice && (
                                <span role="img" aria-label="Voice available" title="Voice available" style={{ display: "flex", color: "#8A5300", flexShrink: 0 }}><VoiceSupportIcon s={18} /></span>
                              )}
                            </li>
                          ))}
                        </ul>
                      </div>
                    );
                  })}
                </div>
              );
            })}
            {data && (
              <p style={{ margin: 0, fontSize: 17, color: "#6B6274" }}>
                Can’t see yours? <a href="mailto:hello@anyvideotranslate.com" style={{ display: "inline-block", minHeight: 44, lineHeight: "44px" }}>Tell us</a> and we’ll look into it.
              </p>
            )}
          </div>
        </section>
        <CallToAction />
      </main>
      <SiteFooter />
      <NoticeBar />
    </div>
  );
}

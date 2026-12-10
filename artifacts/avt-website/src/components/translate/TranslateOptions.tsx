import "./translate-options.css";

export type OutputKind = "dub" | "subs";

export default function TranslateOptions({ kind, setKind, voiceAvailable, langName, alsoSubs, setAlsoSubs, pct, setPct, disabled, audioOnly }: {
  kind: OutputKind; setKind: (k: OutputKind) => void; voiceAvailable: boolean; langName: string;
  alsoSubs: boolean; setAlsoSubs: (b: boolean) => void; pct: number; setPct: (n: number) => void; disabled?: boolean; audioOnly?: boolean;
}) {
  // Audio files are always dubbed: subtitles need a picture to burn into.
  const eff = audioOnly ? "dub" : voiceAvailable ? kind : "subs";
  return (
    <div className="to-wrap" data-testid="translate-options">
      <span id="to-how" className="to-lbl">How do you want it?</span>
      <div className="to-seg" role="radiogroup" aria-labelledby="to-how">
        <button type="button" role="radio" aria-checked={eff === "dub"} data-testid="opt-dub" disabled={disabled || !voiceAvailable} onClick={() => setKind("dub")}>Dub</button>
        {!audioOnly && <button type="button" role="radio" aria-checked={eff === "subs"} data-testid="opt-subs-only" disabled={disabled} onClick={() => setKind("subs")}>Subtitles only</button>}
      </div>
      {audioOnly && <p className="to-hint" data-testid="audio-note">Audio file: subtitles aren’t available.</p>}
      {audioOnly && !voiceAvailable && <p role="alert" className="to-hint" data-testid="audio-needs-voice" style={{ color: "#A4161A" }}>This audio can only be dubbed, and there is no {langName} voice yet. Choose a language with a voice to continue.</p>}
      {!voiceAvailable && !audioOnly && <p className="to-hint">No voice available for {langName} yet. You'll get the original audio with translated subtitles.</p>}
      <div className="to-sub">
        {eff === "dub" ? (
          <>
            {!audioOnly && <label className="to-chk">
              <input type="checkbox" checked={alsoSubs} disabled={disabled} onChange={(e) => setAlsoSubs(e.target.checked)} data-testid="also-subs" />
              Also add {langName} subtitles
            </label>}
            <label htmlFor="to-range" className="to-lbl" style={{ margin: 0 }}>Original sound <b>({pct}%)</b></label>
            <input id="to-range" className="to-range" type="range" min={0} max={50} step={5} value={pct} disabled={disabled}
              style={{ ["--p" as string]: `${pct * 2}%` }}
              onChange={(e) => setPct(Number(e.target.value))} data-testid="original-sound" aria-valuetext={`${pct}%`} />
            <div className="to-ticks" aria-hidden="true"><span>0%</span><span>50%</span></div>
            <p className={"to-hint" + (pct === 0 ? " off" : "")}>{pct === 0 ? "Original sound off" : "Hear original sound faintly also."}</p>
          </>
        ) : (
          <>
            <p className="to-hint" style={{ marginTop: 0 }}>The video keeps its original sound. Subtitles appear in: <b style={{ color: "#24173A" }}>{langName}</b></p>
            <p className="to-hint">Burned into the video, so they play everywhere.</p>
          </>
        )}
      </div>
    </div>
  );
}

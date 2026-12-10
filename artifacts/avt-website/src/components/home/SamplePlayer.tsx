import { useEffect, useRef, useState } from "react";

let current: HTMLAudioElement | null = null;
const base = (p: string) => `${import.meta.env.BASE_URL}${p.replace(/^\/+/, "")}`;

function Track({ label, src }: { label: string; src: string }) {
  const [err, setErr] = useState(false);
  const ref = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    const audio = ref.current;
    return () => {
      audio?.pause();
      if (current === audio) current = null;
    };
  }, []);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
      <span style={{ fontSize: "16px", fontWeight: 700, color: "#24173A" }}>{label}</span>
      <audio
        ref={ref}
        controls
        preload="none"
        src={base(src)}
        aria-label={label}
        style={{ width: "100%" }}
        onPlay={(e) => {
          if (current && current !== e.currentTarget) current.pause();
          current = e.currentTarget;
        }}
        onError={() => setErr(true)}
        onCanPlay={() => setErr(false)}
      />
      {err && (
        <span role="alert" style={{ fontSize: "16px", color: "#9B2C2C" }}>
          This clip could not be loaded.
        </span>
      )}
    </div>
  );
}

export default function SamplePlayer({ original, translated }: { original: string; translated: string }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "14px", minWidth: 0 }}>
      <Track key={`original:${original}`} label="Original" src={original} />
      <Track key={`translated:${translated}`} label="Our translation" src={translated} />
    </div>
  );
}

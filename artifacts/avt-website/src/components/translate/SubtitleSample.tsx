import { subtitleSampleKey } from "@workspace/api-client-react/subtitle-samples";
import type { SubtitleStyleValue } from "./SubtitleStyle";
import { useSubtitleSample } from "./useSubtitleSample";

export type VideoGeometry = { width: number; height: number } | null | undefined;
export type SampleOrientation = "landscape" | "portrait" | "square";
/** Atlas cell size per orientation (3 columns: S/M/L × 2 rows: bottom/middle). */
export const SAMPLE_CELL: Record<SampleOrientation, [number, number]> = { landscape: [640, 360], portrait: [360, 640], square: [480, 480] };

export function sampleOrientation(g: VideoGeometry): SampleOrientation {
  if (!g || !(g.width > 0) || !(g.height > 0)) return "landscape";
  const r = g.width / g.height;
  return r > 1.15 ? "landscape" : r < 0.87 ? "portrait" : "square";
}
export function sampleUrl(g: VideoGeometry, languageCode: string) {
  return `/subtitle-samples/${sampleOrientation(g)}/${subtitleSampleKey(languageCode)}.png?v=shaped-width-v3`;
}
/** Warm the browser cache once; style taps then reuse the same decoded atlas. */
export function preloadSample(g: VideoGeometry, languageCode: string) {
  if (typeof Image === "undefined") return;
  const i = new Image(); i.decoding = "async"; i.src = sampleUrl(g, languageCode);
}

/**
 * Frame matches the real video ratio. The atlas cell is fitted to the frame HEIGHT
 * (subtitle size is a share of video height) and centred; any width difference is
 * cropped or padded with the same dark blue. Background-size/position percentages
 * select exactly one cell, so Small/Medium/Large can never collapse onto each other.
 */
export default function SubtitleSample({ style, languageCode = "en", thumbnail = false, geometry, sampleEndpoint }: {
  style: SubtitleStyleValue; languageCode?: string; thumbnail?: boolean; geometry?: VideoGeometry; sampleEndpoint?: string;
}) {
  const exact = useSubtitleSample(sampleEndpoint, geometry, languageCode);
  const exactImage = exact.image;
  const orient = sampleOrientation(geometry);
  const [cw, ch] = SAMPLE_CELL[orient];
  const vw = geometry && geometry.width > 0 && geometry.height > 0 ? geometry.width : cw;
  const vh = geometry && geometry.width > 0 && geometry.height > 0 ? geometry.height : ch;
  const column = { small: 0, medium: 1, large: 2 }[style.size];
  const row = style.position === "middle" ? 1 : 0;
  const cellWidthPct = exactImage ? 100 : ((cw / ch) / (vw / vh)) * 100;
  return <><div role={thumbnail ? undefined : "img"} aria-hidden={thumbnail || undefined}
    aria-label={thumbnail ? undefined : "Subtitle sample on a dark-blue background"}
    data-testid={thumbnail ? "subtitle-style-thumbnail" : "subtitle-sample"}
    data-style={`${style.position}-${style.size}`} data-orientation={orient}
    style={{ width: thumbnail ? "100%" : `min(100%, ${52 * vw / vh}dvh)`, aspectRatio: `${vw} / ${vh}`, margin: "0 auto", position: "relative", overflow: "hidden", background: "#243560", borderRadius: thumbnail ? 8 : 12 }}>
    <div style={{ position: "absolute", top: 0, height: "100%", width: `${cellWidthPct}%`, left: `${(100 - cellWidthPct) / 2}%`, pointerEvents: "none",
      backgroundImage: `url(${exactImage ?? sampleUrl(geometry, languageCode)})`, backgroundRepeat: "no-repeat", backgroundSize: "300% 200%",
      backgroundPosition: `${column * 50}% ${row * 100}%` }} />
  </div>
    {exact.error && !thumbnail && <small role="alert">Could not prepare the exact-shaped sample.
      {" "}<button type="button" onClick={exact.retry}>Retry sample</button></small>}
  </>;
}

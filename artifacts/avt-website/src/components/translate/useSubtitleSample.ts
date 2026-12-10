import { useEffect, useState } from "react";
import { useApi } from "@/lib/api";
import type { VideoGeometry } from "./SubtitleSample";

const cache = new Map<string, Promise<string>>();
/** Custom shapes are prepared once as a six-style blue sample, never a video frame. */
export function useSubtitleSample(endpoint: string | undefined, geometry: VideoGeometry, language: string) {
  const { api } = useApi();
  const [image, setImage] = useState<{ key: string; image: string } | null>(null);
  const [failed, setFailed] = useState("");
  const [attempt, setAttempt] = useState(0);
  const ratio = geometry ? geometry.width / geometry.height : 16 / 9;
  const standard = [16 / 9, 9 / 16, 1].some((r) => Math.abs(r - ratio) < .001);
  const key = !standard && endpoint && geometry
    ? `${endpoint}?width=${geometry.width}&height=${geometry.height}&language=${encodeURIComponent(language)}`
    : "";
  useEffect(() => {
    if (!key) return;
    let live = true;
    setFailed("");
    let request = cache.get(key);
    if (!request) {
      request = api<{ image: string }>(key).then((r) => {
        if (!r.image?.startsWith("data:image/png;base64,")) throw Error("Missing sample");
        return r.image;
      });
      if (cache.size >= 32) cache.delete(cache.keys().next().value!);
      cache.set(key, request);
    }
    request.then((data) => { if (live) setImage({ key, image: data }); })
      .catch(() => { cache.delete(key); if (live) setFailed(key); });
    return () => { live = false; };
  }, [api, key, attempt]);
  return { image: image?.key === key ? image.image : undefined, error: !!key && failed === key,
    retry: () => setAttempt((value) => value + 1) };
}

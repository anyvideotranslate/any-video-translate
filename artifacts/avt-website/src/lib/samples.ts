export type SampleAudio = { original?: string; translated?: string };
/**
 * Keyed by sample mood. Paths are relative to /public (e.g. "samples/joyful-original.mp3").
 * A player renders only when BOTH original and translated are set.
 */
export const SAMPLE_AUDIO: Record<string, SampleAudio> = {
  Joyful: {},
  Emotional: {},
  Calm: {},
};
export const samplePair = (mood: string) => {
  const a = SAMPLE_AUDIO[mood];
  return a?.original && a?.translated ? { original: a.original, translated: a.translated } : null;
};

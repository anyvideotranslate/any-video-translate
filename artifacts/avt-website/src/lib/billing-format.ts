export function formatSeconds(seconds: number): string {
  if (!Number.isSafeInteger(seconds) || seconds < 0) throw new Error("Invalid balance.");
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
export function signedSeconds(seconds: number): string {
  return `${seconds < 0 ? "−" : seconds > 0 ? "+" : ""}${formatSeconds(Math.abs(seconds))}`;
}
export function costSentence(cost: number, available: number | null, duration: number | null, unlimited = false) {
  return `This video costs ${formatSeconds(cost)}${duration !== null && duration < 5 ? " (5-second minimum)" : ""} · You have ${unlimited ? "unlimited minutes" : available === null ? "…" : formatSeconds(available)}`;
}

/** "Yoruba voice uses 4× minutes · " for non-1× rates; empty for 1× or unknown. */
export function ratePrefix(multiplier: number | null | undefined, label: string) {
  if (typeof multiplier !== "number" || !Number.isFinite(multiplier) || multiplier <= 0 || Math.abs(multiplier - 1) < 1e-9) return "";
  return `${label} uses ${Number(multiplier.toFixed(2))}× minutes · `;
}

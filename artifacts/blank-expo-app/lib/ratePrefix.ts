/** "Yoruba voice uses 4× minutes · " for non-1× rates; empty for 1× or unknown. */
export function ratePrefix(multiplier: number | null | undefined, label: string): string {
  if (typeof multiplier !== 'number' || !Number.isFinite(multiplier) || multiplier <= 0 || Math.abs(multiplier - 1) < 1e-9) return '';
  return `${label} uses ${Number(multiplier.toFixed(2))}× minutes · `;
}

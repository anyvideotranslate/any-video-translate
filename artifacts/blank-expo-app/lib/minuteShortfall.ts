/** Quotes and balances use whole seconds, despite the legacy field names. */
export function formatMinuteShortfall(cost: number, available: number | null | undefined): string | null {
  if (typeof available !== 'number' || !Number.isFinite(available) || !Number.isFinite(cost)) return null;
  const seconds = Math.max(0, Math.ceil(cost) - Math.floor(available));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

export const ONE_AT_A_TIME = 'One video at a time for now. We used the first one.';

/** Single-video intake: keep only the first item; say so when more were given. No batch queue. */
export function intakeFirst<T>(items: readonly T[]): { items: T[]; notice: string | null } {
  return { items: items.slice(0, 1), notice: items.length > 1 ? ONE_AT_A_TIME : null };
}

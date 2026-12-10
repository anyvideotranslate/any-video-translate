export type LibraryFilter = 'all' | 'ready' | 'in-progress';
export type LibraryStatus = 'ready' | 'in-progress' | 'other';

export function libraryStatusFor(step: string, failed: boolean, staged: boolean): LibraryStatus {
  if (step === 'result') return 'ready';
  if (failed || staged) return 'other';
  return 'in-progress';
}

export function matchesLibraryFilter(filter: LibraryFilter, status: LibraryStatus): boolean {
  return filter === 'all' || filter === status;
}

export function readyTimeLabel(expiresAt: number | null | undefined, now: number): string {
  if (!expiresAt || !Number.isFinite(expiresAt)) return 'Ready to watch';
  const seconds = (expiresAt * 1000 - now) / 1000;
  if (seconds <= 0) return 'Ready · being deleted now';
  return `Ready · ${deletedInLabel(seconds)}`;
}

/** Results are kept 24 hours from finishing: whole hours, then minutes in the final hour. */
export function deletedInLabel(seconds: number): string {
  if (seconds >= 3600) return `Deleted in ${Math.floor(seconds / 3600)} h`;
  return `Deleted in ${Math.max(1, Math.ceil(seconds / 60))} min`;
}
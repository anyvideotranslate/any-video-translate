/** Pure orchestration for server-prepared files. Services are injected so ordering and cleanup are testable. */
export type Services<E, P> = {
  create: (entry: E) => Promise<P>;
  remove: (prepared: P) => void;
  isStale: () => boolean;
};

/**
 * Prepare entries one after another. Nothing is committed until every entry succeeds and the run is still current.
 * On failure, cancellation or staleness every preview created by THIS run is deleted; earlier prepared copies stay.
 */
export async function prepareAll<E, P>(entries: readonly E[], svc: Services<E, P>): Promise<Map<E, P>> {
  const made = new Map<E, P>();
  const cleanup = () => made.forEach((p) => svc.remove(p));
  try {
    for (const e of entries) {
      const p = await svc.create(e);
      made.set(e, p);
      if (svc.isStale()) { cleanup(); return new Map(); }
    }
  } catch (err) {
    cleanup();
    throw err;
  }
  return made;
}

/** Ids held for entries that are no longer staged. Consumed (accepted) ids are never in `held`. */
export function orphaned<P>(held: Readonly<Record<number, P>>, liveIds: Iterable<number>): [number, P][] {
  const live = new Set(liveIds);
  return Object.entries(held).map(([k, v]) => [Number(k), v] as [number, P]).filter(([id]) => !live.has(id));
}

export function capacityMessage(status: number | undefined, serverMessage: string): string {
  void status;
  return serverMessage;
}

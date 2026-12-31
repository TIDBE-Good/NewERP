import { AsyncLocalStorage } from 'node:async_hooks';

/** Who is making the current request (from the X-User-Name header), so every activity-log entry records it. */
const store = new AsyncLocalStorage<{ actor: string | null; role?: string | null }>();

export function runWithActor<T>(actor: string | null, fn: () => T, role: string | null = null): T {
  return store.run({ actor, role }, fn);
}

/** Role of the person making the request (PURCHASE_MANAGER, MANAGER, OWNER, ADMIN) – null if unknown */
export function currentRole(): string | null {
  return store.getStore()?.role ?? null;
}

export function currentActor(): string | null {
  return store.getStore()?.actor ?? null;
}

import { AsyncLocalStorage } from 'node:async_hooks';

/** Who is making the current request (from the X-User-Name header), so every activity-log entry records it. */
const store = new AsyncLocalStorage<{ actor: string | null }>();

export function runWithActor<T>(actor: string | null, fn: () => T): T {
  return store.run({ actor }, fn);
}

export function currentActor(): string | null {
  return store.getStore()?.actor ?? null;
}

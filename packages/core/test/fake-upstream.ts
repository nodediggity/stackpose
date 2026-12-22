import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { validateConfig, type Clock, type Config, type Fetch } from '@stackpose/core';

export type Call = {
  readonly url: string;
  readonly init: RequestInit;
  readonly answer: (status: number, body?: unknown) => void;
  readonly fail: (error: Error) => void;
  /** Answers with a response the test builds, such as one with a broken body. */
  readonly reply: (response: Response) => void;
  aborted: boolean;
};

/** A fetch whose calls wait until the test answers them, so the test decides the order steps finish in. */
export function fakeUpstream(): { readonly fetch: Fetch; readonly calls: Call[]; readonly call: (path: string) => Call } {
  const calls: Call[] = [];
  const fetch: Fetch = (url, init) =>
    new Promise<Response>((resolve, reject) => {
      const call: Call = {
        url,
        init,
        aborted: false,
        answer: (status, body) =>
          resolve(
            body === undefined
              ? new Response(null, { status })
              : new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }),
          ),
        fail: reject,
        reply: resolve,
      };
      init.signal?.addEventListener('abort', () => {
        call.aborted = true;
        reject(init.signal?.reason);
      });
      calls.push(call);
    });
  const call = (path: string) => {
    const found = calls.find((each) => new URL(each.url).pathname === path);
    assert.ok(found, `expected a call to ${path}; calls: ${calls.map((each) => each.url).join(', ')}`);
    return found;
  };
  return { fetch, calls, call };
}

/** A run's result without its step report, for tests that check only what the run produced. */
export function outcome<T extends object>(run: T): Omit<T, 'steps'> {
  const { steps: _, ...rest } = run as T & { steps?: unknown };
  return rest;
}

/** Lets every promise that can settle do so. No timers. */
export async function settle(): Promise<void> {
  for (let turn = 0; turn < 20; turn += 1) await setImmediate();
}

export const paths = (calls: readonly Call[]) => calls.map((each) => new URL(each.url).pathname);

export function routeConfig(steps: Record<string, unknown>, respond: unknown = null, path = '/home'): Config {
  const result = validateConfig({
    version: 1,
    upstreams: { api: { baseUrl: 'https://api.example.com' } },
    routes: [{ path, method: 'POST', steps, respond }],
  });
  assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems));
  return result.config;
}

/** A clock that moves only when the test says so. */
export function fakeClock(): Clock & { readonly advance: (ms: number) => Promise<void>; readonly waiting: () => number } {
  let now = 0;
  let waits: { readonly at: number; readonly done: () => void }[] = [];
  return {
    now: () => now,
    wait: (ms, signal) =>
      new Promise<void>((resolve) => {
        const wait = { at: now + ms, done: resolve };
        waits.push(wait);
        signal.addEventListener('abort', () => {
          waits = waits.filter((each) => each !== wait);
          resolve();
        });
      }),
    advance: async (ms) => {
      const until = now + ms;
      for (;;) {
        await settle();
        const next = waits.filter((each) => each.at <= until).sort((a, b) => a.at - b.at)[0];
        if (next === undefined) break;
        now = next.at;
        waits = waits.filter((each) => each !== next);
        next.done();
      }
      now = until;
      await settle();
    },
    waiting: () => waits.length,
  };
}

// Copyright Thales 2026
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

/** What `dispatch(endpoint.initiate(...))` returns for a query, as far as a one-shot read needs it. */
export interface InitiatedQuery<T> extends PromiseLike<{ status: string; data?: T; error?: unknown }> {
  unsubscribe(): void;
  abort?(): void;
}

const SETTLE_POLL_MS = 25;
const SETTLE_TIMEOUT_MS = 30_000;

/**
 * A one-shot read that bypasses the cache and answers with a settled response.
 * `initiate` resolves with whatever the cache entry holds once its request is
 * done, and a delayed tag invalidation can by then have removed the entry
 * (resolving to undefined) or started a refetch (resolving to the stale data).
 * Until the entry settles, this keeps reading it again from the cache.
 */
export async function readOnce<T>(
  start: (options: { forceRefetch: boolean }) => InitiatedQuery<T>,
  signal?: AbortSignal,
): Promise<T> {
  const deadline = Date.now() + SETTLE_TIMEOUT_MS;
  let forceRefetch = true;
  for (;;) {
    signal?.throwIfAborted();
    const query = start({ forceRefetch });
    const abort = () => query.abort?.();
    signal?.addEventListener("abort", abort, { once: true });
    let state: Awaited<InitiatedQuery<T>>;
    try {
      state = await query;
      signal?.throwIfAborted();
    } finally {
      signal?.removeEventListener("abort", abort);
      query.unsubscribe();
    }
    if (state.status === "rejected") throw state.error;
    if (state.status === "fulfilled") return state.data as T;
    // Another request holds the entry: wait for it, then read its answer from the cache.
    if (Date.now() > deadline) throw new Error("the read did not settle in time");
    forceRefetch = false;
    await new Promise((resolve) => setTimeout(resolve, SETTLE_POLL_MS));
  }
}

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

import { configureStore } from "@reduxjs/toolkit";
import { createApi, type BaseQueryFn } from "@reduxjs/toolkit/query";
import { describe, expect, it } from "vitest";
import { readOnce } from "./readOnce";

type Outcome = { data: unknown } | { error: { status: number } };

/** A real RTK api and store over a backend whose responses the test releases one by one. */
function setup() {
  const waiting = new Map<string, Array<(outcome: Outcome) => void>>();
  const calls: string[] = [];
  const baseQuery: BaseQueryFn<string, unknown, { status: number }> = (path) => {
    calls.push(path);
    return new Promise<Outcome>((resolve) => waiting.set(path, [...(waiting.get(path) ?? []), resolve]));
  };
  const answer = async (path: string, outcome: Outcome) => {
    for (let i = 0; i < 100 && !waiting.get(path)?.length; i += 1) await new Promise((r) => setTimeout(r, 0));
    const resolve = waiting.get(path)?.shift();
    if (!resolve) throw new Error(`no ${path} request is waiting`);
    resolve(outcome);
  };
  const api = createApi({
    baseQuery,
    tagTypes: ["Prompt"],
    endpoints: (build) => ({
      prompt: build.query<string, void>({ query: () => "prompt", providesTags: [{ type: "Prompt", id: "p1" }] }),
      unrelated: build.query<string, void>({ query: () => "unrelated" }),
      deletePrompt: build.mutation<null, void>({
        query: () => "delete",
        invalidatesTags: [{ type: "Prompt", id: "p1" }],
      }),
    }),
  });
  const store = configureStore({
    reducer: { [api.reducerPath]: api.reducer },
    middleware: (getDefault) => getDefault().concat(api.middleware),
  });
  const readPrompt = () => readOnce((options) => store.dispatch(api.endpoints.prompt.initiate(undefined, options)));
  return { api, store, answer, calls, readPrompt };
}

describe("readOnce", () => {
  it("answers with the response, bypassing the cache, and releases its subscription", async () => {
    const { api, store, answer, calls, readPrompt } = setup();
    for (const value of ["v1", "v2"]) {
      const read = readPrompt();
      await answer("prompt", { data: value });
      await expect(read).resolves.toBe(value);
    }
    expect(calls).toEqual(["prompt", "prompt"]);
    const running = await store.dispatch(api.util.getRunningQueriesThunk());
    expect(running).toHaveLength(0);
  });

  // The self-test incident: a delete's invalidation waits on an unrelated request,
  // then runs while the verification read is in flight.
  it("reports the refusal of a read whose entry was invalidated mid-flight", async () => {
    const { api, store, answer, readPrompt } = setup();
    const first = readPrompt();
    await answer("prompt", { data: "v1" });
    await first;

    const unrelated = store.dispatch(api.endpoints.unrelated.initiate(undefined, { forceRefetch: true }));
    const deleted = store.dispatch(api.endpoints.deletePrompt.initiate());
    await answer("delete", { data: null });
    await deleted.unwrap();

    const read = readPrompt();
    await answer("unrelated", { data: "x" });
    await unrelated;
    unrelated.unsubscribe();
    await answer("prompt", { error: { status: 404 } });
    // The invalidation now refetches the entry: the read waits for that answer, never the stale "v1".
    await answer("prompt", { error: { status: 404 } });
    await expect(read).rejects.toEqual({ status: 404 });
  });
});

it("cancels a pending one-shot request and rejects its protected response", async () => {
  const { api, store } = setup();
  const controller = new AbortController();
  const read = readOnce(
    (options) => store.dispatch(api.endpoints.prompt.initiate(undefined, options)),
    controller.signal,
  );
  controller.abort();
  await expect(read).rejects.toMatchObject({ name: "AbortError" });
  expect(await store.dispatch(api.util.getRunningQueriesThunk())).toHaveLength(0);
  store.dispatch(api.util.resetApiState());
});

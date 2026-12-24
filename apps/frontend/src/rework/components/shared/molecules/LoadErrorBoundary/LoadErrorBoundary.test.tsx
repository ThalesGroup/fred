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

// @vitest-environment happy-dom

import { act, lazy, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { LoadErrorBoundary } from "./LoadErrorBoundary";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("keeps a block whose chunk fails to load inside its own fallback", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const Unreachable = lazy(() => Promise.reject(new Error("Failed to fetch dynamically imported module")));
  const onError = vi.fn();
  const host = document.createElement("div");
  const root = createRoot(host);

  await act(async () =>
    root.render(
      <div>
        <LoadErrorBoundary fallback={<p role="alert">The map could not load.</p>} onError={onError}>
          <Suspense fallback={<span>Loading</span>}>
            <Unreachable />
          </Suspense>
        </LoadErrorBoundary>
        <span>Sibling</span>
      </div>,
    ),
  );

  await vi.waitFor(() => expect(host.querySelector("[role=alert]")?.textContent).toBe("The map could not load."));
  expect(host.textContent).toContain("Sibling");
  expect(onError).toHaveBeenCalledOnce();
  await act(async () => root.unmount());
  vi.restoreAllMocks();
});

// @vitest-environment happy-dom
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

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import SplitButton from "./SplitButton";

let container: HTMLDivElement;
let root: Root;
const onClick = vi.fn();
const onSelect = vi.fn();

function render(props: { disabled?: boolean; menuDisabled?: boolean } = {}) {
  act(() =>
    root.render(
      <SplitButton<"team">
        color="primary"
        variant="filled"
        size="small"
        onClick={onClick}
        menuLabel="More"
        options={[{ value: "team", key: "team", label: "Add a team agent" }]}
        onSelect={onSelect}
        {...props}
      >
        Create
      </SplitButton>,
    ),
  );
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  onClick.mockReset();
  onSelect.mockReset();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const mainButton = () => [...container.querySelectorAll("button")].find((b) => b.textContent === "Create")!;
const chevron = () => container.querySelector<HTMLButtonElement>('button[aria-label="More"]')!;

describe("SplitButton", () => {
  it("runs the main action from the leading half", () => {
    render();
    act(() => mainButton().click());
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("opens the secondary actions from the chevron", () => {
    render();
    act(() => chevron().click());
    expect(chevron().getAttribute("aria-expanded")).toBe("true");
    const option = [...document.querySelectorAll('[role="option"]')].find((o) =>
      o.textContent?.includes("Add a team agent"),
    );
    act(() => (option as HTMLElement).click());
    expect(onSelect).toHaveBeenCalledWith("team");
    expect(onClick).not.toHaveBeenCalled();
  });

  it("keeps the chevron usable when only the main action is disabled", () => {
    render({ disabled: true });
    expect(mainButton().disabled).toBe(true);
    expect(chevron().disabled).toBe(false);
  });

  it("disables only the chevron with menuDisabled", () => {
    render({ menuDisabled: true });
    expect(mainButton().disabled).toBe(false);
    expect(chevron().disabled).toBe(true);
  });
});

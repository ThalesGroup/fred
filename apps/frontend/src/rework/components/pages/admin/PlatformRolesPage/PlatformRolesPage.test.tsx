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

// One role goes to every picked user; a user whose grant failed stays picked.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  users: [
    { id: "u-alice", username: "alice", first_name: "Alice", last_name: "Watson" },
    { id: "u-bob", username: "bob", first_name: "Bob", last_name: "Durand" },
    { id: "u-carol", username: "carol", first_name: "Carol", last_name: "Diaz" },
  ],
  actor: "actor",
  grants: [] as { user_id: string; role: "platform_admin" }[],
  rolesError: false,
  rolesFetching: false,
  candidateError: false,
  candidateFetching: false,
  candidateQuery: vi.fn(),
  revokeRole: vi.fn(),
  grantRole: vi.fn(),
  showSuccess: vi.fn(),
  notifyApiError: vi.fn(),
}));

vi.mock("../../../../../security/KeycloakService", () => ({ KeyCloakService: { GetSessionIdentity: () => h.actor } }));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
}));

vi.mock("@shared/molecules/Toast/ToastProvider", () => ({
  useToast: () => ({ showSuccess: h.showSuccess, showError: vi.fn() }),
}));

vi.mock("@core/hooks/useApiErrorToast.ts", () => ({
  useApiErrorToast: () => ({ notifyApiError: h.notifyApiError }),
}));

vi.mock("../../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useListPlatformRolesQuery: () => ({
    currentData: h.grants,
    isLoading: false,
    isFetching: h.rolesFetching,
    isError: h.rolesError,
    refetch: vi.fn(),
  }),
  useSearchOrganizationCandidatesQuery: (args: unknown, options: { skip: boolean }) => {
    h.candidateQuery(args, options);
    return {
      currentData: options.skip ? undefined : h.users,
      isError: h.candidateError,
      isFetching: h.candidateFetching,
    };
  },
  useGrantPlatformRoleMutation: () => [h.grantRole],
  useRevokePlatformRoleMutation: () => [h.revokeRole, { isLoading: false }],
}));

import PlatformRolesPage from "./PlatformRolesPage";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

const input = () => container.querySelector("input") as HTMLInputElement;
// Chip labels only: the suggestion menu renders list items too.
const pickedNames = () =>
  Array.from(container.querySelectorAll("span[aria-describedby]"))
    .filter((label) => !label.closest('[role="option"]'))
    .map((label) => label.textContent);
const submit = () =>
  Array.from(container.querySelectorAll("button")).find((button) =>
    button.textContent?.includes("rework.platformRoles.grant.submit"),
  ) as HTMLButtonElement;

// Picks the first suggestion, which is the first user not picked yet.
function pickNextUser() {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), "us");
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
  act(() => input().blur());
  act(() => input().focus());
  act(() => {
    input().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  });
}

beforeEach(() => {
  h.actor = "actor";
  h.grants = [];
  h.rolesError = false;
  h.rolesFetching = false;
  h.candidateError = false;
  h.candidateFetching = false;
  h.candidateQuery.mockClear();
  h.revokeRole.mockReset();
  h.grantRole.mockReset();
  h.showSuccess.mockReset();
  h.notifyApiError.mockReset();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root.render(<PlatformRolesPage />));
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("PlatformRolesPage grant", () => {
  it("offers the four Weaver platform roles", async () => {
    h.grantRole.mockReturnValue({ unwrap: () => Promise.resolve(null) });
    const role = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "rework.platformRoles.roles.platform_admin",
    );
    expect(role).toBeDefined();
    const roles = [...container.querySelectorAll("button")].filter((button) =>
      button.textContent?.startsWith("rework.platformRoles.roles."),
    );
    expect(roles).toHaveLength(4);
    act(() => role!.click());
    pickNextUser();
    await act(async () => submit().click());
    expect(h.grantRole).toHaveBeenCalledWith({
      user: "u-alice",
      role: "platform_admin",
    });
  });

  it("grants the chosen role to every picked user", async () => {
    h.grantRole.mockReturnValue({ unwrap: () => Promise.resolve(null) });
    pickNextUser();
    pickNextUser();
    expect(pickedNames()).toEqual(["Alice Watson", "Bob Durand"]);

    await act(async () => submit().click());

    expect(h.grantRole.mock.calls.map(([arg]) => arg)).toEqual([
      { user: "u-alice", role: "platform_observer" },
      { user: "u-bob", role: "platform_observer" },
    ]);
    expect(h.showSuccess).toHaveBeenCalledTimes(1);
    expect(h.notifyApiError).not.toHaveBeenCalled();
    expect(pickedNames()).toEqual([]);
  });

  it("keeps only the users whose grant failed picked", async () => {
    h.grantRole.mockImplementation(({ user }: { user: string }) => ({
      unwrap: () => (user === "u-bob" ? Promise.reject({ status: 403 }) : Promise.resolve(null)),
    }));
    pickNextUser();
    pickNextUser();

    await act(async () => submit().click());

    expect(h.showSuccess).toHaveBeenCalledTimes(1);
    expect(h.notifyApiError).toHaveBeenCalledTimes(1);
    expect(pickedNames()).toEqual(["Bob Durand"]);
  });

  it("does not offer a user who is already picked", () => {
    pickNextUser();
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), "us");
      input().dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => input().blur());
    act(() => input().focus());

    const options = Array.from(document.querySelectorAll('[role="option"]')).map((option) => option.textContent);
    expect(options).toEqual(["Bob Durand (bob)", "Carol Diaz (carol)"]);
  });
});

it.each([403, 503])("reports rejected grants (%s) and keeps the selected account for retry", async (status) => {
  h.grantRole.mockReturnValue({ unwrap: () => Promise.reject({ status }) });
  pickNextUser();
  await act(async () => submit().click());
  expect(h.notifyApiError).toHaveBeenCalledWith({ status }, expect.anything());
  expect(pickedNames()).toEqual(["Alice Watson"]);
  expect(submit().disabled).toBe(false);
});

it("uses subject IDs from grants and reports the last-admin conflict without removing the row", async () => {
  h.grants = [{ user_id: "sole-admin", role: "platform_admin" }];
  h.revokeRole.mockReturnValue({ unwrap: () => Promise.reject({ status: 409 }) });
  act(() => root.render(<PlatformRolesPage />));
  expect(container.textContent).toContain("sole-admin");
  const revoke = container.querySelector<HTMLButtonElement>('[aria-label="rework.platformRoles.revoke.ariaLabel"]')!;
  await act(async () => revoke.click());
  expect(h.revokeRole).toHaveBeenCalledWith({ user: "sole-admin", role: "platform_admin" });
  expect(h.notifyApiError).toHaveBeenCalledWith(
    { status: 409 },
    expect.objectContaining({ conflictDetail: "rework.platformRoles.revoke.errors.conflictDetail" }),
  );
  expect(container.textContent).toContain("sole-admin");
});

it("locks the form during a grant and discards a late result after an identity change", async () => {
  let finish!: () => void;
  h.grantRole.mockReturnValue({
    unwrap: () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  });
  pickNextUser();
  act(() => submit().click());
  expect(submit().disabled).toBe(true);
  expect(input().disabled).toBe(true);
  h.actor = "other";
  act(() => root.render(<PlatformRolesPage />));
  expect(pickedNames()).toEqual([]);
  await act(async () => finish());
  expect(h.showSuccess).not.toHaveBeenCalled();
  expect(h.notifyApiError).not.toHaveBeenCalled();
});

it("requires a two-character search and never offers cached candidates during loading or error", () => {
  expect(h.candidateQuery).toHaveBeenLastCalledWith({ query: "" }, { skip: true });
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), "al");
    input().dispatchEvent(new Event("input", { bubbles: true }));
    input().focus();
  });
  expect(h.candidateQuery).toHaveBeenLastCalledWith({ query: "al" }, { skip: false });
  h.candidateFetching = true;
  act(() => root.render(<PlatformRolesPage />));
  expect(document.querySelector('[role="option"]')).toBeNull();
  h.candidateFetching = false;
  h.candidateError = true;
  act(() => root.render(<PlatformRolesPage />));
  expect(document.querySelector('[role="option"]')).toBeNull();
  expect(container.querySelector('[role="alert"]')).not.toBeNull();
});

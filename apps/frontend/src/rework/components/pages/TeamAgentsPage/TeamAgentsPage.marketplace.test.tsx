// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { configureStore } from "@reduxjs/toolkit";
import { Provider } from "react-redux";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import type { ManagedAgentInstanceSummary, MySpace } from "../../../../slices/controlPlane/controlPlaneOpenApi";
import { INSTANCE, SPACE_A, SPACE_B, SPACES, TEMPLATE } from "./weaverAgentFixtures";

vi.mock("../../../../hooks/useFrontendProperties", () => ({
  useFrontendProperties: () => ({
    agentsNicknameSingular: "Agent",
    agentsNicknamePlural: "Agents",
    agentIconName: "smart_toy",
  }),
}));
const formScopes = vi.hoisted(() => [] as (string | undefined)[]);
vi.mock("./AgentFormModal/AgentFormModal", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./AgentFormModal/AgentFormModal")>();
  return {
    ...actual,
    default: (props: Parameters<typeof actual.default>[0]) => {
      formScopes.push(props.teamId);
      return <actual.default {...props} />;
    },
  };
});
const notices = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), confirm: vi.fn() }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }) }));
vi.mock("../../../../security/KeycloakService", () => ({
  KeyCloakService: {
    GetToken: () => "fixture",
    GetUserId: () => "reader",
    GetUserFullName: () => "Reader",
    GetSessionIdentity: () => "reader-session",
    ensureFreshToken: vi.fn(async () => false),
    CallLogout: vi.fn(),
  },
}));
vi.mock("../../../../common/platformAccess", () => ({ handlePlatformAccessDenial: vi.fn() }));
vi.mock("../../../../app/userPreferences", () => ({
  useCurrentUserPreference: () => "name",
  persistUserPreference: vi.fn(),
}));
vi.mock("@shared/molecules/Toast/ToastProvider", () => ({
  useToast: () => ({ showSuccess: notices.success, showError: notices.error }),
}));
vi.mock("@shared/molecules/ConfirmationDialog/ConfirmationDialogProvider", () => ({
  useConfirmationDialog: () => ({ showConfirmationDialog: notices.confirm }),
}));
vi.mock("@shared/organisms/SettingsModal/SettingsModal", () => ({
  default: ({ children, actions, footer }: { children: ReactNode; actions: ReactNode; footer: ReactNode }) => (
    <section data-form>
      {actions}
      {children}
      {footer}
    </section>
  ),
}));
vi.mock("@shared/molecules/PromptEditor/PromptEditor", () => ({
  PROMPT_EDITOR_ROWS: 10,
  PromptEditor: ({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) => (
    <textarea aria-label={label} value={value} onChange={(event) => onChange(event.target.value)} />
  ),
}));

import { enhancedControlPlaneApi as api } from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import { legacyControlPlaneApi as legacy } from "../../../../slices/legacyControlPlane/legacyControlPlaneApi";
import TeamAgentsPage from "./TeamAgentsPage";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const NativeRequest = globalThis.Request;
let root: Root;
let host: HTMLDivElement;
let store: ReturnType<typeof makeStore>;
let router: ReturnType<typeof createMemoryRouter>;
let rows: ManagedAgentInstanceSummary[];
let spaces: MySpace[];
let writable: boolean;
let pendingAccess: Promise<boolean> | undefined;
let catalogEmpty: boolean;
let emptyContext: boolean;
let failure: { target: "list" | "catalog" | "write" | "authorize" | "get"; status: number | "network" } | undefined;
let inheritedFails: boolean;
let blockedSpace: string | undefined;
let releaseList: (() => void) | undefined;
let blockedAgent: string | undefined;
let releaseDetail: (() => void) | undefined;
let calls: { method: string; path: string; body: Record<string, unknown> | undefined }[];
const makeStore = () =>
  configureStore({
    reducer: { [api.reducerPath]: api.reducer, [legacy.reducerPath]: legacy.reducer },
    middleware: (defaults) => defaults().concat(api.middleware, legacy.middleware),
  });
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });

beforeEach(() => {
  formScopes.length = 0;
  rows = [structuredClone(INSTANCE)];
  spaces = SPACES;
  writable = true;
  pendingAccess = undefined;
  catalogEmpty = false;
  emptyContext = false;
  failure = undefined;
  inheritedFails = false;
  calls = [];
  blockedSpace = undefined;
  releaseList = undefined;
  blockedAgent = undefined;
  releaseDetail = undefined;
  vi.clearAllMocks();
  vi.stubGlobal(
    "Request",
    class extends NativeRequest {
      constructor(input: RequestInfo | URL, init?: RequestInit) {
        super(typeof input === "string" ? new URL(input, "http://localhost") : input, init);
      }
    },
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async (request: Request) => {
      const path = new URL(request.url).pathname;
      const body = request.method === "GET" || request.method === "DELETE" ? undefined : await request.json();
      calls.push({ path, method: request.method, body });
      const target = path.endsWith("/authorize/space")
        ? "authorize"
        : path.endsWith("/agent-templates")
          ? "catalog"
          : request.method !== "GET"
            ? "write"
            : path.endsWith("/agent-instances")
              ? "list"
              : "get";
      if (failure?.target === target) {
        if (failure.status === "network") throw new TypeError("Offline");
        return json(
          { detail: "Rejected", code: failure.status === 409 ? "agent_name_conflict" : "refused" },
          failure.status,
        );
      }
      if (path.endsWith("/word-template-library"))
        return json({ source: "builtin", files: [], own_file_ids: [], activation_ready: true });
      if (path.endsWith("/powerpoint-template"))
        return json({
          source: "builtin",
          file: null,
          preparation_state: "ready",
          preparation_error: null,
          analysis_reference: null,
          activation_ready: true,
        });
      if (path.endsWith("/models"))
        return json({
          policy: { revision: 0, default: null, disabled: [], reasoning_default_on: [] },
          inherited_default: null,
          parent_permitted: [],
          models: {
            default: null,
            recommendation: null,
            offers: [],
            options: {},
            reasoning_default_on: [],
            policy: {
              organization_id: SPACE_A,
              revision: 0,
              permitted: [],
              embedding_locked: false,
            },
          },
        });
      if (path.endsWith("/me/spaces")) return json(emptyContext ? [] : spaces);
      if (target === "authorize") return json({ allowed: pendingAccess ? await pendingAccess : writable });
      if (path.endsWith("/creation-assistant/draft")) return json({ system_prompt: "Explain the platform." });
      if (target === "catalog") return json(catalogEmpty ? [] : [TEMPLATE]);
      if (path.endsWith("/prompts") || path.endsWith("/prompt-categories"))
        return json({ items: [], next_cursor: null });
      if (path.endsWith("/agent-instances/inherited/candidates")) return json({ items: [] });
      if (/\/agent-instances\/inherited\/[^/]+$/.test(path)) return new Response(null, { status: 204 });
      const inheritedFor = path.match(/\/spaces\/([^/]+)\/agent-instances\/inherited$/)?.[1];
      if (inheritedFor) {
        if (inheritedFails) return json({ detail: "Unavailable", code: "refused" }, 503);
        const ancestors = spaces.find((space) => space.id === inheritedFor)?.path.slice(0, -1) ?? [];
        return json({ items: rows.filter((row) => ancestors.includes(row.space_id)) });
      }
      const match = path.match(/\/spaces\/([^/]+)\/agent-instances(?:\/([^/]+))?$/);
      if (!match) throw new Error(`Unexpected request ${path}`);
      const [, spaceId, id] = match;
      if (request.method === "GET" && !id && spaceId === blockedSpace)
        await new Promise<void>((resolve) => {
          releaseList = resolve;
        });
      if (request.method === "GET" && id && id === blockedAgent)
        await new Promise<void>((resolve) => {
          releaseDetail = resolve;
        });
      if (request.method === "GET")
        return json(
          id
            ? rows.find((row) => row.space_id === spaceId && row.agent_instance_id === id)
            : { items: rows.filter((row) => row.space_id === spaceId), next_cursor: null },
        );
      if (request.method === "POST") {
        const row = {
          ...INSTANCE,
          ...body,
          space_id: spaceId,
          agent_instance_id: "created",
          logical_name: "agent-backend-generated",
          tuning_field_values: body.tuning_field_values ?? {},
          selected_capability_ids: body.capability_ids,
          capability_config: {},
        };
        rows.push(row);
        return json(row, 201);
      }
      if (request.method === "PATCH") {
        rows = rows.map((row) => (row.agent_instance_id === id ? { ...row, ...body } : row));
        return json(rows.find((row) => row.agent_instance_id === id));
      }
      rows = rows.filter((row) => row.agent_instance_id !== id);
      return new Response(null, { status: 204 });
    }),
  );
  store = makeStore();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  releaseList?.();
  releaseDetail?.();
  act(() => root.unmount());
  router?.dispose();
  store.dispatch(api.util.resetApiState());
  store.dispatch(legacy.util.resetApiState());
  host.remove();
  expect(
    calls.every(({ path }) =>
      /^\/control-plane\/v1\/(me\/spaces|authorize\/space|spaces\/[^/]+\/(agent-(instances|templates)|models|prompts|prompt-categories|powerpoint-template|word-template-library))/.test(
        path,
      ),
    ),
  ).toBe(true);
  vi.unstubAllGlobals();
});
async function settle() {
  await act(async () => {
    if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(40);
    else await new Promise((resolve) => setTimeout(resolve, 40));
  });
}
async function mount(id = SPACE_A) {
  router = createMemoryRouter([{ path: "/team/:teamId/agents", element: <TeamAgentsPage /> }], {
    initialEntries: [`/team/${id}/agents`],
  });
  await act(async () => {
    root.render(
      <Provider store={store}>
        <RouterProvider router={router} />
      </Provider>,
    );
  });
  await settle();
}
function button(text: string) {
  return [...document.querySelectorAll<HTMLButtonElement>("button, [role=option]")].find(
    (item) => item.textContent?.includes(text) || item.getAttribute("aria-label") === text,
  )!;
}
async function click(text: string) {
  const node = button(text);
  expect(node, text).toBeTruthy();
  await act(async () => node.click());
  await settle();
}
async function input(label: string, value: string) {
  const labelNode = [...document.querySelectorAll("label")].find((item) => item.textContent?.includes(label));
  const node = (
    labelNode?.htmlFor ? document.getElementById(labelNode.htmlFor) : document.querySelector(`[aria-label="${label}"]`)
  ) as HTMLInputElement | HTMLTextAreaElement;
  expect(node, label).toBeTruthy();
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      node instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype,
      "value",
    )!.set!.call(node, value);
    node.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function menu(action: string) {
  await click("rework.agentCard.moreMenu");
  await click(action);
}
const writes = () => calls.filter((call) => call.method !== "GET" && !call.path.endsWith("/authorize/space"));

describe("Weaver agent management and unavailable adjacent actions", () => {
  it("reads canonical space routes, asks Write rather than inferring roles, and keeps unsupported actions disabled", async () => {
    await mount();
    expect(host.textContent).toContain("Saved Agent");
    expect(calls.filter((call) => call.path.endsWith("/authorize/space")).map((call) => call.body)).toContainEqual({
      space_id: SPACE_A,
      permission: "write",
    });
    expect(button("rework.agentCard.chat").disabled).toBe(false);
    await click("rework.agentCard.moreMenu");
    for (const text of ["rework.agentCard.duplicate", "rework.agentCard.copyTo"]) {
      expect(button(text).getAttribute("aria-disabled")).toBe("true");
      await click(text);
    }
    expect(writes()).toHaveLength(0);
  });
  it("uses grouped permissions and removes write controls after a server revocation without a separate probe", async () => {
    spaces = spaces.map((space) => ({ ...space, permissions: ["read", "write"] }));
    await mount();
    expect(button("rework.teams.agents.create")).toBeDefined();
    spaces = spaces.map((space) => ({ ...space, permissions: ["read"] }));
    await act(async () => {
      store.dispatch(api.util.invalidateTags(["MySpaces"]));
    });
    await settle();
    expect(button("rework.teams.agents.create")).toBeUndefined();
    expect(host.textContent).toContain("Saved Agent");
    expect(calls.filter((call) => call.path.endsWith("/authorize/space"))).toHaveLength(0);
  });
  it("does not read the creation catalog or expose management to a reader", async () => {
    writable = false;
    await mount();
    expect(host.textContent).toContain("Saved Agent");
    expect(button("rework.teams.agents.create")).toBeUndefined();
    expect(button("rework.agentCard.moreMenu")).toBeUndefined();
    expect(calls.some((call) => call.path.endsWith("/agent-templates"))).toBe(false);
  });
  it("distinguishes an empty list and an empty catalog without hiding existing agents", async () => {
    catalogEmpty = true;
    await mount();
    expect(host.textContent).toContain("Saved Agent");
    expect(host.textContent).not.toContain("rework.teams.formAgent.noTemplates");
    expect(button("rework.teams.agents.create").disabled).toBe(true);
    const trigger = button("rework.teams.agents.create").parentElement!;
    expect(trigger.tabIndex).toBe(0);
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
      trigger.focus();
    });
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe("rework.teams.formAgent.noTemplates");
  });
  it("shows the existing empty state with a working create action", async () => {
    rows = [];
    await mount();
    expect(host.textContent).toContain("rework.teams.agents.noAgent");
    expect(button("rework.teams.agents.create").disabled).toBe(false);
  });
  it("keeps the list available when the management catalog is refused", async () => {
    failure = { target: "catalog", status: 403 };
    await mount();
    expect(host.textContent).toContain("Saved Agent");
    expect(host.textContent).toContain("rework.weaverAgents.errors.forbidden");
  });
  it("keeps readable instances when the Write authorization request fails", async () => {
    failure = { target: "authorize", status: 403 };
    await mount();
    expect(host.textContent).toContain("Saved Agent");
    expect(calls.some((call) => call.path.endsWith("/agent-templates"))).toBe(false);
  });
  it.each([
    [401, "unauthorized"],
    [403, "forbidden"],
    [404, "notFound"],
    [500, "server"],
    [503, "server"],
    ["network", "network"],
  ] as const)("classifies list error %s", async (status, key) => {
    failure = { target: "list", status };
    await mount();
    expect(host.textContent).toContain(`rework.weaverAgents.errors.${key}`);
    expect(host.textContent).not.toContain("rework.serviceNotice.controlPlane");
  });
  it("opens GET state and changes metadata without resending tuning, capabilities or profile", async () => {
    await mount();
    await menu("rework.agentCard.edit");
    expect(calls.some((call) => call.method === "GET" && call.path.endsWith(INSTANCE.agent_instance_id))).toBe(true);
    await input("rework.teams.formAgent.fields.name.label", "Renamed");
    await click("rework.save");
    expect(writes()[writes().length - 1]?.body).toEqual({ display_name: "Renamed" });
    expect(host.textContent).toContain("Renamed");
    expect(rows[0].tuning_field_values).toEqual(INSTANCE.tuning_field_values);
    expect(rows[0].selected_capability_ids).toBeNull();
    expect(rows[0].capability_config).toEqual(INSTANCE.capability_config);
  });
  it("keeps the mounted draft through a preparation retry and its detail refetch", async () => {
    await mount();
    blockedAgent = INSTANCE.agent_instance_id;
    await menu("rework.agentCard.edit");
    expect(host.querySelector("[data-form]")).toBeNull();
    blockedAgent = undefined;
    await act(async () => releaseDetail?.());
    await settle();
    await input("rework.teams.formAgent.fields.name.label", "Unsaved name");
    const form = host.querySelector("[data-form]");
    blockedAgent = INSTANCE.agent_instance_id;
    await act(async () => {
      await store.dispatch(
        api.endpoints.updateAgentInstance.initiate({
          spaceId: SPACE_A,
          agentInstanceId: INSTANCE.agent_instance_id,
          updateAgentInstanceRequest: {},
        }),
      );
    });
    await settle();
    expect(host.querySelector("[data-form]")).toBe(form);
    expect([...host.querySelectorAll("input")].some((input) => input.value === "Unsaved name")).toBe(true);
    rows[0] = { ...rows[0], preparation_state: "pending" };
    blockedAgent = undefined;
    await act(async () => releaseDetail?.());
    await settle();
    expect(host.querySelector("[data-form]")).toBe(form);
    await click("rework.save");
    expect(writes()[writes().length - 1]?.body).toMatchObject({ display_name: "Unsaved name" });
    expect(host.querySelector("[data-form]")).toBeNull();
  });

  it("blocks Save when a different configuration revision arrives, retaining the draft", async () => {
    await mount();
    await menu("rework.agentCard.edit");
    await input("rework.teams.formAgent.fields.name.label", "Unsaved name");
    rows[0] = {
      ...rows[0],
      configuration_revision: rows[0].configuration_revision + 1,
      display_name: "Concurrent name",
    };
    await act(async () =>
      store.dispatch(
        api.util.invalidateTags([{ type: "AgentInstances", id: `${SPACE_A}:${INSTANCE.agent_instance_id}` }]),
      ),
    );
    await settle();
    expect(host.textContent).toContain("rework.teams.formAgent.changedWhileEditing");
    expect([...host.querySelectorAll("input")].some((input) => input.value === "Unsaved name")).toBe(true);
    expect(button("rework.save").disabled).toBe(true);
    await click("rework.save");
    expect(writes()).toHaveLength(0);
    await click("rework.cancel");
    await menu("rework.agentCard.edit");
    expect([...host.querySelectorAll("input")].some((input) => input.value === "Concurrent name")).toBe(true);
    expect(button("rework.save").disabled).toBe(false);
    expect(host.textContent).not.toContain("rework.teams.formAgent.changedWhileEditing");
  });

  it("keeps unsaved fields visible on a refused detail refetch and allows reopening", async () => {
    await mount();
    await menu("rework.agentCard.edit");
    await input("rework.teams.formAgent.fields.name.label", "Unsaved name");
    failure = { target: "get", status: 403 };
    await act(async () =>
      store.dispatch(
        api.util.invalidateTags([{ type: "AgentInstances", id: `${SPACE_A}:${INSTANCE.agent_instance_id}` }]),
      ),
    );
    await settle();
    expect(host.querySelector("[data-form]")?.textContent).toContain("rework.weaverAgents.errors.forbidden");
    expect([...host.querySelectorAll("input")].some((input) => input.value === "Unsaved name")).toBe(true);
    expect(button("rework.save").disabled).toBe(true);
    await click("rework.cancel");
    failure = undefined;
    await menu("rework.agentCard.edit");
    expect([...host.querySelectorAll("input")].some((input) => input.value === "Saved Agent")).toBe(true);
    expect(button("rework.save").disabled).toBe(false);
  });

  it("passes the canonical space to the picker on create and edit", async () => {
    await mount();
    await click("rework.teams.agents.create");
    expect(formScopes[formScopes.length - 1]).toBe(SPACE_A);
  });
  it("keeps the creation assistant and its proposal through access checks until access is denied", async () => {
    await mount();
    const key = "rework.teams.formAgent.creationAssistant";
    await act(async () => {
      store.dispatch(
        api.util.updateQueryData("spaceAgentTemplates", { spaceId: SPACE_A }, (templates) => {
          templates[0].creation_assistant_prompt_key = "prompt";
        }),
      );
    });
    await settle();
    await click("rework.teams.agents.create");
    await click(`${key}.open`);
    await input(`${key}.descriptionLabel`, "Help me understand the platform");
    const suggest = button(`${key}.generate`);
    expect(suggest.disabled).toBe(false);
    let allow!: (allowed: boolean) => void;
    const refresh = async () => {
      pendingAccess = new Promise((resolve) => {
        allow = resolve;
      });
      await act(async () => {
        store.dispatch(api.util.invalidateTags(["MySpaces"]));
      });
      await settle();
    };
    await refresh();
    expect(button(`${key}.generate`)).toBe(suggest);
    expect(button(`${key}.generate`)?.disabled).toBe(true);
    await act(async () => allow(true));
    await settle();
    expect(button(`${key}.generate`).disabled).toBe(false);
    await click(`${key}.generate`);
    expect(document.body.textContent).toContain("Explain the platform.");
    await refresh();
    expect(button(`${key}.apply`)?.disabled).toBe(true);
    await act(async () => allow(true));
    await settle();
    expect(button(`${key}.apply`).disabled).toBe(false);
    expect(document.body.textContent).toContain("Explain the platform.");
    await refresh();
    await act(async () => allow(false));
    await settle();
    expect(document.body.textContent).not.toContain("Explain the platform.");
    expect(button(`${key}.apply`)).toBeUndefined();
  });
  it("passes the canonical space when reopening an agent", async () => {
    await mount();
    await menu("rework.agentCard.edit");
    expect(formScopes[formScopes.length - 1]).toBe(SPACE_A);
  });

  it("edits metadata even with no catalog", async () => {
    catalogEmpty = true;
    await mount();
    await menu("rework.agentCard.edit");
    await input("rework.teams.formAgent.fields.name.label", "No catalog");
    await click("rework.save");
    expect(writes()[writes().length - 1]?.body).toEqual({ display_name: "No catalog" });
  });
  it("shows the saved prompt and preserves hidden values when changing one tuning value", async () => {
    await mount();
    await menu("rework.agentCard.edit");
    await click("rework.teams.formAgent.sections.prompts");
    expect((document.querySelector('[aria-label="Prompt"]') as HTMLTextAreaElement).value).toBe("SAVED PROMPT");
    expect(button("rework.teams.formAgent.promptField.pickFromLibrary")).toBeUndefined();
    await input("Prompt", "Edited prompt");
    await click("rework.save");
    expect(writes()[writes().length - 1]?.body).toEqual({
      tuning_field_values: { ...INSTANCE.tuning_field_values, prompt: "Edited prompt" },
    });
  });
  it("creates with the canonical template then rereads the saved instance", async () => {
    rows = [];
    await mount();
    await click("rework.teams.agents.create");
    expect(document.querySelector('[aria-label="rework.weaverAgents.logicalName"]')).toBeNull();
    await input("rework.teams.formAgent.fields.name.label", "Équipe 東京");
    expect(button("rework.teams.formAgent.creationAssistant.open").disabled).toBe(true);
    await click("rework.teams.formAgent.sections.commitments");
    await input("rework.teams.formAgent.fields.usageStatement.label", "My use");
    await click("rework.create");
    expect(writes()).toHaveLength(0);
    const review = document.querySelector<HTMLInputElement>('input[type="checkbox"][required]')!;
    expect(review.getAttribute("aria-invalid")).toBe("true");
    const tab = button("rework.teams.formAgent.sections.commitments");
    expect(tab.getAttribute("aria-checked")).toBe("true");
    expect(tab.getAttribute("data-selected-color")).toBe("error");
    act(() => review.click());
    expect(tab.getAttribute("data-selected-color")).toBeNull();
    await input("rework.teams.formAgent.fields.usageStatement.label", "Revised use");
    expect(review.checked).toBe(false);
    expect(tab.getAttribute("data-selected-color")).toBe("error");
    act(() => review.click());
    await click("rework.create");
    expect(writes()[0].body).toMatchObject({
      usage_validated: true,
      template_id: TEMPLATE.template_id,
      capability_ids: [],
      tuning_field_values: { prompt: "CATALOG DEFAULT", temperature: 0.8 },
    });
    expect(writes()[0].body).not.toHaveProperty("logical_name");
    expect(writes()[0].body?.display_name).toBe("Équipe 東京");
    expect(writes()[0].body).not.toHaveProperty("recommended_chat_profile_id");
    expect(writes()[0].body).not.toHaveProperty("recommended_model");
    await menu("rework.agentCard.edit");
    expect(calls.some((call) => call.path.endsWith("/agent-instances/created") && call.method === "GET")).toBe(true);
    expect(document.querySelector('[aria-label="rework.weaverAgents.logicalName"]')).toBeNull();
    await input("rework.teams.formAgent.fields.name.label", "Eva");
    await click("rework.save");
    expect(writes()[writes().length - 1]?.body).toEqual({ display_name: "Eva" });
    expect(rows[0].logical_name).toBe("agent-backend-generated");
  });
  it.each([
    [401, "unauthorized"],
    [403, "forbidden"],
    [404, "notFound"],
    [409, "conflict"],
    [422, "validation"],
    [500, "server"],
    ["network", "network"],
  ] as const)("keeps input and reports failed mutation %s", async (status, key) => {
    await mount();
    await menu("rework.agentCard.edit");
    await input("rework.teams.formAgent.fields.name.label", "My draft");
    failure = { target: "write", status };
    await click("rework.save");
    expect(notices.error).toHaveBeenCalledWith({
      summary: expect.stringContaining(`rework.weaverAgents.errors.${key}`),
    });
    expect(notices.success).not.toHaveBeenCalled();
    expect([...document.querySelectorAll("input")].some((node) => node.value === "My draft")).toBe(true);
  });
  it.each(["create", "edit"])("lets the user correct a server-refused display name on %s", async (mode) => {
    if (mode === "create") rows = [];
    await mount();
    if (mode === "create") {
      await click("rework.teams.agents.create");
      await click("rework.teams.formAgent.sections.commitments");
      await input("rework.teams.formAgent.fields.usageStatement.label", "My use");
      act(() => document.querySelector<HTMLInputElement>('input[type="checkbox"][required]')!.click());
      await click("rework.teams.formAgent.sections.general");
    } else {
      await menu("rework.agentCard.edit");
    }
    await input("rework.teams.formAgent.fields.name.label", " SIMON ");
    failure = { target: "write", status: 409 };
    const submit = mode === "create" ? "rework.create" : "rework.save";
    await click(submit);
    expect(host.textContent).toContain("rework.teams.formAgent.fields.name.taken");
    expect(button(submit).disabled).toBe(true);
    failure = undefined;
    await input("rework.teams.formAgent.fields.name.label", "Eva");
    await click(submit);
    expect(writes()[writes().length - 1]?.body?.display_name).toBe("Eva");
    expect(writes()[writes().length - 1]?.body).not.toHaveProperty("logical_name");
    expect(notices.success).toHaveBeenCalled();
  });
  it("does not infer lost space Write from an instance-level 403", async () => {
    await mount();
    await menu("rework.agentCard.edit");
    await input("rework.teams.formAgent.fields.name.label", "My draft");
    failure = { target: "write", status: 403 };
    await click("rework.save");
    await click("rework.cancel");
    failure = undefined;
    await menu("rework.agentCard.delete");
    await act(async () => notices.confirm.mock.lastCall![0].onConfirm());
    await settle();
    expect(writes().some((call) => call.method === "DELETE")).toBe(true);
  });
  it("toggles both ways and deletes only after confirmation, refreshing the list", async () => {
    await mount();
    await menu("rework.agentCard.deactivate");
    expect(writes()[writes().length - 1]?.body).toEqual({ status: "disabled" });
    await menu("rework.agentCard.activate");
    expect(writes()[writes().length - 1]?.body).toEqual({ status: "enabled" });
    await menu("rework.agentCard.delete");
    expect(writes().some((call) => call.method === "DELETE")).toBe(false);
    await act(async () => {
      await notices.confirm.mock.lastCall![0].onConfirm();
    });
    await settle();
    expect(host.textContent).not.toContain("Saved Agent");
    expect(host.textContent).toContain("rework.teams.agents.noAgent");
  });
  it("discards the old list and open form on a space change, including the personal alias", async () => {
    await mount();
    await menu("rework.agentCard.edit");
    blockedSpace = SPACE_B;
    await act(async () => {
      await router.navigate("/team/personal/agents");
    });
    await settle();
    expect(host.textContent).not.toContain("Saved Agent");
    expect(host.textContent).toContain("rework.teams.agents.loading");
    await act(async () => releaseList?.());
    await settle();
    expect(host.textContent).not.toContain("Saved Agent");
    expect(document.querySelector("[data-form]")).toBeNull();
    expect(calls.some((call) => call.path === `/control-plane/v1/spaces/${SPACE_B}/agent-instances`)).toBe(true);
    const queries = Object.values(store.getState()[api.reducerPath].queries);
    expect(queries.filter((query) => query?.endpointName === "listAgentInstances")).toHaveLength(1);
  });
  it("invalidates only the mutated space and rereads an edited instance", async () => {
    await mount();
    const other = store.dispatch(api.endpoints.listAgentInstances.initiate({ spaceId: SPACE_B }));
    await act(async () => {
      await other.unwrap();
    });
    const otherReads = () =>
      calls.filter((call) => call.path === `/control-plane/v1/spaces/${SPACE_B}/agent-instances`).length;
    expect(otherReads()).toBe(1);
    await menu("rework.agentCard.edit");
    await input("rework.teams.formAgent.fields.name.label", "New saved name");
    await click("rework.save");
    await menu("rework.agentCard.edit");
    expect([...document.querySelectorAll("input")].some((node) => node.value === "New saved name")).toBe(true);
    expect(otherReads()).toBe(1);
    expect(
      calls.filter((call) => call.method === "GET" && call.path.endsWith(INSTANCE.agent_instance_id)).length,
    ).toBeGreaterThanOrEqual(2);
    other.unsubscribe();
  });
  it("does not send a stale delete confirmation after changing spaces", async () => {
    await mount();
    await menu("rework.agentCard.delete");
    await act(async () => {
      await router.navigate(`/team/${SPACE_B}/agents`);
    });
    await settle();
    await act(async () => notices.confirm.mock.lastCall![0].onConfirm());
    expect(writes()).toHaveLength(0);
  });
  it("shows a failed reread rather than editing stale list data", async () => {
    await mount();
    failure = { target: "get", status: 404 };
    await menu("rework.agentCard.edit");
    expect(host.textContent).toContain("rework.weaverAgents.errors.notFound");
    expect(document.querySelector("[data-form]")).toBeNull();
  });
  it("refuses an unresolved legacy team id instead of treating it as a space id", async () => {
    await mount("legacy-team");
    expect(host.textContent).toContain("rework.weaverAgents.scopeUnavailable");
    expect(calls).toHaveLength(1);
  });
});

it.each([false, true])("offers the description reminder independently of an empty agent list (%s)", async (empty) => {
  if (empty) rows = [];
  await mount();
  expect(document.querySelector(`a[href="/team/${SPACE_A}/settings/parameters"]`)).not.toBeNull();
  expect(calls.some((call) => call.body?.permission === "manage")).toBe(true);
});

describe("Agents inherited from readable ancestor spaces", () => {
  const PROJECT = "00000000-0000-0000-0000-000000000003";
  beforeEach(() => {
    spaces = [
      ...SPACES,
      { ...SPACES[0], id: PROJECT, name: "Project", kind: "project", parent_id: SPACE_A, path: [SPACE_A, PROJECT] },
    ];
    rows = [
      structuredClone(INSTANCE),
      {
        ...structuredClone(INSTANCE),
        agent_instance_id: "own",
        logical_name: "own",
        display_name: "Own Agent",
        space_id: PROJECT,
      },
    ];
  });

  it("lists ancestor agents read-only with their origin, filtered by origin chips", async () => {
    await mount(PROJECT);
    expect(host.textContent).toContain("Own Agent");
    expect(host.textContent).toContain("Saved Agent");
    expect(host.textContent?.match(/rework\.teams\.agents\.originKind\.team/g)).toHaveLength(1); // filter
    expect(host.querySelector("[data-appearance][data-color]")?.textContent).toContain(SPACES[0].name);
    expect(host.textContent?.match(/rework\.teams\.agents\.originKind\.project/g)).toHaveLength(1); // filter only; local cards have no origin badge
    // The own agent carries management actions; the team agent only its removal from the project.
    expect(document.querySelectorAll('[aria-label="rework.agentCard.moreMenu"]')).toHaveLength(2);
    expect(
      document.querySelector(`a[href="/team/${PROJECT}/managed-chat/${INSTANCE.agent_instance_id}"]`),
    ).not.toBeNull();
    expect(button("rework.teams.agents.originFilter.all").getAttribute("aria-pressed")).toBe("true");
    await click("rework.teams.agents.originKind.team");
    expect(host.textContent).toContain("Saved Agent");
    expect(host.textContent).not.toContain("Own Agent");
    await click("rework.teams.agents.originFilter.all");
    expect(host.textContent).toContain("Own Agent");
    expect(button("rework.teams.agents.originFilter.all").textContent).toContain("2");
  });

  it("lists only the team's agents in a project without its own, never its empty state", async () => {
    rows = [structuredClone(INSTANCE)];
    await mount(PROJECT);
    expect(host.textContent).toContain("Saved Agent");
    expect(host.textContent).not.toContain("rework.teams.agents.noAgent");
    expect(host.querySelector("[data-appearance][data-color]")?.textContent).toContain(SPACES[0].name);
    expect(document.querySelectorAll('[aria-label="rework.agentCard.moreMenu"]')).toHaveLength(1);
  });

  it("labels the sole organization agent inherited by an empty team", async () => {
    spaces = spaces.map((space) => ({
      ...space,
      kind: space.id === SPACE_A ? "organization" : space.id === PROJECT ? "team" : space.kind,
    }));
    rows = [structuredClone(INSTANCE)];
    await mount(PROJECT);
    expect(host.querySelector("[data-appearance][data-color]")?.textContent).toContain(SPACES[0].name);
    expect(button("rework.teams.agents.originFilter.all")).toBeUndefined();
  });

  it("removes a team agent from the project without deleting it", async () => {
    rows = [structuredClone(INSTANCE)];
    await mount(PROJECT);
    await click("rework.agentCard.moreMenu");
    const options = [...document.querySelectorAll("[role=option]")].map((item) => item.textContent);
    expect(options).toHaveLength(1);
    await click("rework.agentCard.removeFromProject");
    const removal = `/spaces/${PROJECT}/agent-instances/inherited/${INSTANCE.agent_instance_id}`;
    expect(calls.some((call) => call.method === "DELETE" && call.path.endsWith(removal))).toBe(true);
    expect(
      calls.some(
        (call) => call.method === "DELETE" && call.path.endsWith(`/agent-instances/${INSTANCE.agent_instance_id}`),
      ),
    ).toBe(false);
  });

  it("points an empty project to creating an agent and to adding a team agent", async () => {
    rows = [];
    await mount(PROJECT);
    expect(host.textContent).toContain("rework.teams.agents.noAgent");
    await click("rework.teams.agents.addTeamAgent");
    expect(calls.some((call) => call.path.endsWith("/agent-instances/inherited/candidates"))).toBe(true);
    expect(document.body.textContent).toContain("rework.teams.agents.addTeamAgentDialog.empty");
  });

  it.each(["ready", "failed"] as const)("refreshes an inherited pending agent until %s", async (terminal) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      rows[0] = { ...rows[0], preparation_state: "pending" };
      await mount(PROJECT);
      expect(host.textContent).toContain("capability.ppt_builder.preparing");
      const inheritedCalls = () => calls.filter((call) => call.path.endsWith("/inherited")).length;
      const initialCalls = inheritedCalls();
      rows[0] = { ...rows[0], preparation_state: terminal };
      await act(async () => vi.advanceTimersByTimeAsync(5000));
      await act(async () => vi.advanceTimersByTimeAsync(100));
      expect(inheritedCalls()).toBeGreaterThan(initialCalls);
      expect(host.textContent).not.toContain("capability.ppt_builder.preparing");
      if (terminal === "ready")
        expect(
          document.querySelector(`a[href="/team/${PROJECT}/managed-chat/${INSTANCE.agent_instance_id}"]`),
        ).not.toBeNull();
      else expect(host.textContent).toContain("capability.ppt_builder.form.failed");
      const completedCalls = inheritedCalls();
      await act(async () => vi.advanceTimersByTimeAsync(10_000));
      expect(inheritedCalls()).toBe(completedCalls);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the project's own agents and says so when its parents' agents are unavailable", async () => {
    inheritedFails = true;
    await mount(PROJECT);
    expect(host.textContent).toContain("Own Agent");
    expect(host.textContent).not.toContain("Saved Agent");
    expect(host.textContent).toContain("rework.teams.agents.inheritedUnavailable");
  });

  it("asks for no inherited agents in a space without ancestors and hides the origin chips", async () => {
    await mount(SPACE_A);
    expect(calls.some((call) => call.path.endsWith("/inherited"))).toBe(false);
    expect(button("rework.teams.agents.originFilter.all")).toBeUndefined();
    expect(host.textContent).not.toContain("rework.teams.agents.originKind");
  });
});

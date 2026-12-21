// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PendingMember } from "./SpaceMemberPicker";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const h = vi.hoisted(() => ({
  create: vi.fn(),
  associate: vi.fn(),
  navigate: vi.fn(),
  showError: vi.fn(),
  showSuccess: vi.fn(),
  allowed: true,
  processQuery: vi.fn(),
  available: [] as unknown[],
  selectProcess: undefined as ((value: string) => void) | undefined,
}));
vi.mock("../../../../security/KeycloakService", () => ({
  KeyCloakService: { GetUserId: () => "bob", GetUserFullName: () => "Bob", GetUserName: () => "bob" },
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("react-router-dom", () => ({ useNavigate: () => h.navigate }));
vi.mock("@shared/molecules/Toast/ToastProvider", () => ({
  useToast: () => ({ showError: h.showError, showSuccess: h.showSuccess }),
}));
vi.mock("../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useCreateSpaceMutation: () => [h.create, { isLoading: false }],
  useProcessAssociateMutation: () => [h.associate, { isLoading: false }],
  useProcessAvailableQuery: (...args: unknown[]) => {
    h.processQuery(...args);
    return { currentData: h.available };
  },
}));
vi.mock("@core/hooks/useSpaceAccess", () => ({
  useSpaceAccess: () => ({ offered: h.allowed, allowed: h.allowed }),
}));
// The select has its own tests; here it only hands back a choice.
vi.mock("@shared/molecules/Select/Select", () => ({
  default: ({ onChange, options }: { onChange: (value: string) => void; options: { value: string }[] }) => {
    h.selectProcess = onChange;
    return <span data-options={options.length} />;
  },
}));
// The picker has its own tests; here it only hands back a selection.
vi.mock("./SpaceMemberPicker", () => ({
  default: ({
    spaceId,
    source,
    pending,
    onPendingChange,
  }: {
    spaceId: string;
    source: string;
    pending: PendingMember[];
    onPendingChange: (pending: PendingMember[]) => void;
  }) => (
    <div data-picker={`${source}:${spaceId}`} data-pending={pending.map((member) => member.user.id).join(",")}>
      <button onClick={() => onPendingChange([...pending, { user: { id: "carol" }, roles: [] }])}>add-carol</button>
      <button onClick={() => onPendingChange([])}>clear</button>
    </div>
  ),
}));
import SpaceCreationDialog from "./SpaceCreationDialog";

const TENDER = {
  definition_id: "def-1",
  version: 3,
  name: "Tender",
  phases_count: 7,
  roles: [{ key: "bid_manager", name: "Bid manager" }],
  agents: [{ key: "pricing_analyst", name: "Pricing analyst" }],
};
const onClose = vi.fn();
let host: HTMLDivElement;
let root: Root;
const body = () => document.body;
const button = (label: string) =>
  [...body().querySelectorAll<HTMLButtonElement>("button")].find((node) => node.textContent?.trim().endsWith(label))!;
const click = async (node: HTMLElement) => act(async () => node.click());
const type = async (field: HTMLInputElement | HTMLTextAreaElement, value: string) =>
  act(async () => {
    const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
const fill = async () => {
  await type(body().querySelector("input")!, "  Tender  ");
  await type(body().querySelector("textarea")!, "A tender answered by a small group");
};

beforeEach(async () => {
  vi.clearAllMocks();
  h.available = [TENDER];
  h.allowed = true;
  h.create.mockReturnValue({ unwrap: () => Promise.resolve({ id: "project-1" }) });
  h.associate.mockReturnValue({ unwrap: () => Promise.resolve({}) });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<SpaceCreationDialog kind="project" parentId="team-1" onClose={onClose} />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it("proposes the creator as first owner, among the team's members, and no process by default", () => {
  const picker = body().querySelector("[data-picker]")!;
  expect(picker.getAttribute("data-picker")).toBe("roster:team-1");
  expect(picker.getAttribute("data-pending")).toBe("bob");
  // "None" then the team's published processes.
  expect(body().querySelector("[data-options]")?.getAttribute("data-options")).toBe("2");
});

it("refuses to create without a name or a description", async () => {
  await click(button("rework.create"));
  expect(h.create).not.toHaveBeenCalled();
  expect(body().textContent).toContain("rework.projectCreation.nameRequired");
});

it("disables creation once the last owner is removed", async () => {
  await fill();
  await click(button("clear"));
  expect(button("rework.create").disabled).toBe(true);
  expect(body().textContent).toContain("rework.projectCreation.ownerRequired");
});

it("creates a visible, invitation-only project whose owners are also editors, then opens its agents", async () => {
  await fill();
  await click(button("add-carol"));
  await click(button("rework.create"));
  expect(h.create).toHaveBeenCalledWith({
    createSpace: {
      kind: "project",
      parent_id: "team-1",
      name: "Tender",
      description: "A tender answered by a small group",
      visibility: "visible",
      joining_mode: "invite_only",
      members: [
        { user: "bob", roles: ["owner", "editor"] },
        { user: "carol", roles: ["owner", "editor"] },
      ],
    },
  });
  expect(h.associate).not.toHaveBeenCalled();
  expect(onClose).toHaveBeenCalledOnce();
  // Without a process, a project has no overview: it opens on its agents.
  expect(h.navigate).toHaveBeenCalledWith("/team/project-1/agents");
});

it("creates for other owners and stays in the accessible parent", async () => {
  await fill();
  await click(button("clear"));
  await click(button("add-carol"));
  await click(button("rework.create"));
  expect(h.create.mock.calls[0][0].createSpace.members).toEqual([{ user: "carol", roles: ["owner", "editor"] }]);
  expect(h.associate).not.toHaveBeenCalled();
  expect(h.navigate).not.toHaveBeenCalled();
  expect(h.showSuccess).toHaveBeenCalledWith({ summary: "rework.projectCreation.created" });
  expect(onClose).toHaveBeenCalledOnce();
});

it("explains the process write requirement before creation, without adding the creator", async () => {
  await fill();
  await act(async () => h.selectProcess?.("def-1"));
  await click(button("clear"));
  await click(button("add-carol"));
  expect(body().textContent).toContain("rework.projectCreation.processNeedsCreator");
  expect(button("rework.create").disabled).toBe(true);
  await click(button("rework.create"));
  expect(h.create).not.toHaveBeenCalled();
  expect(h.associate).not.toHaveBeenCalled();
  expect(body().querySelector("[data-pending]")?.getAttribute("data-pending")).toBe("carol");
  await act(async () => h.selectProcess?.(""));
  expect(button("rework.create").disabled).toBe(false);
  await click(button("rework.create"));
  expect(h.create).toHaveBeenCalledOnce();
  expect(h.navigate).not.toHaveBeenCalled();
});

it("applies the chosen process with all its agents and no role filled", async () => {
  await fill();
  await act(async () => h.selectProcess?.("def-1"));
  expect(body().textContent).toContain("rework.projectCreation.process.agents");
  await click(button("rework.create"));
  expect(h.associate).toHaveBeenCalledWith({
    spaceId: "project-1",
    associateProcessRequest: {
      source: { definition_id: "def-1", version: 3 },
      role_assignments: { bid_manager: [] },
      create_agents: ["pricing_analyst"],
    },
  });
  expect(h.navigate).toHaveBeenCalledWith("/team/project-1/overview");
});

it("keeps the project when the process fails, says so, and opens its process settings", async () => {
  h.associate.mockReturnValue({ unwrap: () => Promise.reject({ status: 500 }) });
  await fill();
  await act(async () => h.selectProcess?.("def-1"));
  await click(button("rework.create"));
  expect(h.showError).toHaveBeenCalledWith({ summary: "rework.projectCreation.processFailed" });
  expect(h.navigate).toHaveBeenCalledWith("/team/project-1/settings/process");
});

it("stays open on a sibling name conflict", async () => {
  h.create.mockReturnValue({
    unwrap: () => Promise.reject({ status: 409, data: { detail: "a space with this name already exists here" } }),
  });
  await fill();
  await click(button("rework.create"));
  expect(onClose).not.toHaveBeenCalled();
  expect(body().textContent).toContain("rework.projectParameters.name.alreadyTaken");
});

const renderTeam = async () =>
  act(async () => root.render(<SpaceCreationDialog key="team" kind="team" parentId="org-1" onClose={onClose} />));

it("creates a team in its organization with only the chosen owner, without opening inaccessible content", async () => {
  await renderTeam();
  expect(body().querySelector("[data-picker]")?.getAttribute("data-picker")).toBe("roster:org-1");
  expect(body().querySelector("[data-options]")).toBeNull();
  expect(h.processQuery).toHaveBeenLastCalledWith(
    { spaceId: "org-1" },
    { skip: true, refetchOnMountOrArgChange: true },
  );
  await fill();
  await click(button("clear"));
  await click(button("add-carol"));
  await click(button("rework.create"));
  expect(h.create).toHaveBeenCalledExactlyOnceWith({
    createSpace: {
      kind: "team",
      parent_id: "org-1",
      name: "Tender",
      description: "A tender answered by a small group",
      visibility: "visible",
      joining_mode: "invite_only",
      members: [{ user: "carol", roles: ["owner"] }],
    },
  });
  expect(h.associate).not.toHaveBeenCalled();
  expect(h.navigate).not.toHaveBeenCalled();
  expect(h.showSuccess).toHaveBeenCalledWith({ summary: "rework.teamCreation.created" });
  expect(onClose).toHaveBeenCalledOnce();
});

it("requires a name, valid description and at least one team owner", async () => {
  await renderTeam();
  await click(button("rework.create"));
  expect(h.create).not.toHaveBeenCalled();
  await type(body().querySelector("input")!, "Team");
  await type(body().querySelector("textarea")!, "Too short");
  await click(button("rework.create"));
  expect(h.create).not.toHaveBeenCalled();
  await fill();
  await click(button("clear"));
  expect(button("rework.create").disabled).toBe(true);
  expect(body().textContent).toContain("rework.teamCreation.ownerRequired");
});

it.each([
  [409, "a space with this name already exists here", "rework.teamSettings.parameters.name.alreadyTaken"],
  [409, "the user must first be a member of the parent", "rework.teamCreation.notEligible"],
  [403, "forbidden", "rework.spaceMembers.forbidden"],
])("keeps the team form and explains a %s refusal", async (status, detail, message) => {
  await renderTeam();
  h.create.mockReturnValue({ unwrap: () => Promise.reject({ status, data: { detail } }) });
  await fill();
  await click(button("rework.create"));
  expect(onClose).not.toHaveBeenCalled();
  expect(body().textContent).toContain(message);
  expect(body().querySelector<HTMLInputElement>("input")?.value).toBe("  Tender  ");
});

it("blocks creation when the parent's manage decision is no longer current", async () => {
  await renderTeam();
  await fill();
  h.allowed = false;
  await renderTeam();
  expect(button("rework.create").disabled).toBe(true);
  await click(button("rework.create"));
  expect(h.create).not.toHaveBeenCalled();
});

it("does not report success or navigate into a new context after the dialog unmounts", async () => {
  let resolve!: (value: { id: string }) => void;
  h.create.mockReturnValue({
    unwrap: () =>
      new Promise((done) => {
        resolve = done;
      }),
  });
  await renderTeam();
  await fill();
  await click(button("rework.create"));
  await act(async () => root.render(null));
  await act(async () => resolve({ id: "team-2" }));
  expect(h.showSuccess).not.toHaveBeenCalled();
  expect(h.navigate).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
});

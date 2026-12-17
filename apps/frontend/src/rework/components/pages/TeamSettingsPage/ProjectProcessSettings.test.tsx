// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// A project's Process section: the process it follows with the way to its overview, or
// the association, offered to whoever can make it, then the overview.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const h = vi.hoisted(() => ({
  kind: "project",
  access: { offered: true, allowed: true, settled: true, error: undefined as unknown },
  process: undefined as unknown,
  missing: true,
  navigate: vi.fn(),
  showSuccess: vi.fn(),
  association: undefined as
    | undefined
    | { onAssociated: (created: unknown) => void; onCreateOwn: () => void; onClose: () => void },
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("react-redux", () => ({ useDispatch: () => vi.fn() }));
vi.mock("react-router-dom", () => ({
  useNavigate: () => h.navigate,
  Navigate: ({ to }: { to: string }) => <span>{`navigate:${to}`}</span>,
}));
vi.mock("@shared/molecules/Toast/ToastProvider", () => ({ useToast: () => ({ showSuccess: h.showSuccess }) }));
vi.mock("@shared/molecules/PageHeader/PageHeader", () => ({
  default: ({ title }: { title: string }) => <h1>{title}</h1>,
}));
vi.mock("@core/hooks/useSpaceAccess", () => ({ useSpaceAccess: () => h.access }));
vi.mock("../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  enhancedControlPlaneApi: { util: { upsertQueryData: vi.fn() } },
  useMySpacesQuery: () => ({ currentData: [{ id: "p1", kind: h.kind }] }),
  useProcessGetProjectQuery: () => ({
    currentData: h.missing ? undefined : h.process,
    isError: h.missing,
    isFetching: false,
    error: h.missing ? { status: 404 } : undefined,
  }),
}));
vi.mock("../ProcessPages/ProcessAssociation", () => ({
  ProcessAssociation: (props: NonNullable<typeof h.association>) => {
    h.association = props;
    return <span>association</span>;
  },
}));
import { ProjectProcessSettings } from "./ProjectProcessSettings";

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  h.kind = "project";
  h.access = { offered: true, allowed: true, settled: true, error: undefined };
  h.missing = true;
  h.process = undefined;
  h.association = undefined;
  h.navigate.mockClear();
  h.showSuccess.mockClear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});
const render = () => act(() => root.render(<ProjectProcessSettings spaceId="p1" />));
const button = (label: string) =>
  [...container.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent?.endsWith(label));

it("offers the association to a project without a process, then opens its overview", () => {
  render();
  expect(container.textContent).toContain("rework.processes.project.noProcess");
  act(() => button("rework.processes.associate.title")!.click());
  expect(container.textContent).toContain("association");
  act(() => h.association!.onAssociated({}));
  expect(h.showSuccess).toHaveBeenCalled();
  expect(h.navigate).toHaveBeenCalledWith("/team/p1/overview");
});

it("sends a process of the project's own to the overview's editor", () => {
  render();
  act(() => button("rework.processes.associate.title")!.click());
  act(() => h.association!.onCreateOwn());
  expect(h.navigate).toHaveBeenCalledWith("/team/p1/overview", { state: { createOwnProcess: true } });
});

it("names the process a project follows, with the way to its overview", () => {
  h.missing = false;
  h.process = { applied_yaml: "name: Réponse à appel d'offres\n" };
  render();
  expect(button("rework.processes.associate.title")).toBeUndefined();
  act(() => button("rework.processes.settings.openOverview")!.click());
  expect(h.navigate).toHaveBeenCalledWith("/team/p1/overview");
});

it("waits for the right before offering anything, and refuses whoever lacks it", () => {
  h.access = { offered: true, allowed: false, settled: true, error: undefined };
  render();
  expect(button("rework.processes.associate.title")!.disabled).toBe(true);
  h.access = { offered: false, allowed: false, settled: true, error: undefined };
  render();
  expect(container.querySelector('[role="alert"]')?.textContent).toBe("rework.spaceMembers.forbidden");
});

it("belongs to projects only", () => {
  h.kind = "team";
  render();
  expect(container.textContent).toBe("navigate:/team/p1/settings/members");
});

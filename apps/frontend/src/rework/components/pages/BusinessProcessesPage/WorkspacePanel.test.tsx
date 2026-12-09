// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import { ProjectOrganization, WorkspacePanel } from "./WorkspacePanel";
const state = vi.hoisted(() => ({
  workspace: null as null | { definition: { title: string } } | undefined,
  error: false,
  allowed: true,
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("react-router-dom", () => ({ Navigate: ({ to }: { to: string }) => <span data-redirect={to} /> }));
vi.mock("@core/hooks/crossSessionRefresh", () => ({ useRefetchOnWindowFocus: () => {} }));
vi.mock("@core/hooks/useSpaceAccess", () => ({ useSpaceAccess: () => ({ allowed: state.allowed }) }));
vi.mock("../../../../slices/controlPlane/controlPlaneOpenApi", () => ({
  useBpWorkspaceQuery: () => ({ currentData: state.workspace, isError: state.error }),
}));
vi.mock("./WorkspaceRegister", () => ({
  WorkspaceRegister: ({ detail }: { detail: { definition: { title: string } } }) => (
    <div>{detail.definition.title}</div>
  ),
  WorkspaceAssistantAction: () => <button>organize project</button>,
}));
vi.mock("@shared/molecules/NavigationMenu/NavigationMenuItem/NavigationMenuItem", () => ({
  default: ({ label, linkProps }: { label: string; linkProps: { to: string } }) => <a href={linkProps.to}>{label}</a>,
}));
beforeEach(() => {
  state.workspace = null;
  state.error = false;
  state.allowed = true;
});
it("offers only the project action before adoption and redirects the old empty page", () => {
  expect(renderToStaticMarkup(<ProjectOrganization spaceId="atlas" />)).toBe("<button>organize project</button>");
  expect(renderToStaticMarkup(<WorkspacePanel spaceId="atlas" />)).toContain('data-redirect="/team/atlas/agents"');
});
it("renders a generic process link only after adoption", () => {
  state.workspace = { definition: { title: "Our agreed work" } };
  expect(renderToStaticMarkup(<ProjectOrganization spaceId="atlas" />)).toBe(
    '<a href="/team/atlas/processes">rework.workspace.title</a>',
  );
  expect(renderToStaticMarkup(<WorkspacePanel spaceId="atlas" />)).toBe("<div>Our agreed work</div>");
});
it("never treats a loading or failed read as an empty organization", () => {
  state.workspace = undefined;
  expect(renderToStaticMarkup(<ProjectOrganization spaceId="atlas" />)).toBe("");
  state.error = true;
  expect(renderToStaticMarkup(<ProjectOrganization spaceId="atlas" />)).toBe("");
  expect(renderToStaticMarkup(<WorkspacePanel spaceId="atlas" />)).toContain('role="alert"');
});
it("allows readers to open a saved organization without offering authoring", () => {
  state.allowed = false;
  expect(renderToStaticMarkup(<ProjectOrganization spaceId="atlas" />)).toBe("");
  state.workspace = { definition: { title: "Saved" } };
  expect(renderToStaticMarkup(<ProjectOrganization spaceId="atlas" />)).toContain("rework.workspace.title");
});

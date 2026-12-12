// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({
  items: [] as { kind: string; data: { name: string } }[],
  copy: vi.fn(),
  createFolder: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useMySpacesQuery: () => ({ currentData: [{ id: "space-1", kind: "team", name: "Team" }] }),
  useEntriesQuery: () => ({
    currentData: { ancestors: [{ id: "folder-1", name: "Contrats" }], items: state.items, processing_enabled: true },
    isFetching: false,
    isError: false,
  }),
  useCopyDocumentMutation: () => [state.copy],
  useCreateFolderMutation: () => [state.createFolder],
}));

import { DocumentActionReview } from "./DocumentActionReview";
import { agentActionKey } from "./documentAction";

let container: HTMLDivElement;
let root: Root;
let decide: ((choiceId: string, preflight?: boolean) => Promise<boolean>) | undefined;

async function render(tool: string, args: Record<string, unknown>) {
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={["/team/space-1/chat?session=session-1"]}>
        <Routes>
          <Route
            path="/team/:teamId/chat"
            element={
              <DocumentActionReview
                call={{ tool_name: tool, tool_call_id: "call-1", args_preview: JSON.stringify(args) }}
                onDecide={(next) => (decide = next)}
              />
            }
          />
        </Routes>
      </MemoryRouter>,
    ),
  );
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  decide = undefined;
  state.items = [];
  for (const mock of [state.copy, state.createFolder]) {
    mock.mockReset();
    mock.mockReturnValue({ unwrap: () => Promise.resolve({}) });
  }
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

it("saves the draft with the tool call's key, processed as an upload", async () => {
  await render("save_to_folder", { folder_id: "folder-1", writable_document_id: "draft-1", name: "cr.md" });
  expect(container.textContent).toContain("capability.document_organization.approval.save");
  expect(container.textContent).toContain("capability.document_organization.approval.processed");
  expect(await decide!("proceed")).toBe(true);
  expect(state.copy).toHaveBeenCalledOnce();
  expect(state.copy.mock.calls[0][0]).toEqual({
    id: "folder-1",
    "Idempotency-Key": agentActionKey("session-1", "call-1"),
    documentCopy: {
      draft: { kind: "writable_document", document_id: "draft-1" },
      session_id: "session-1",
      name: "cr.md",
      profile: "fast",
      tool_call_id: "call-1",
    },
  });
});

it("announces the numbered name when the folder already holds one", async () => {
  state.items = [{ kind: "document", data: { name: "cr.md" } }];
  await render("save_to_folder", { folder_id: "folder-1", document_id: "doc-1", name: "cr.md" });
  expect(container.textContent).toContain("capability.document_organization.approval.numbered");
});

it("refusing writes nothing", async () => {
  await render("save_to_folder", { folder_id: "folder-1", document_id: "doc-1" });
  expect(await decide!("cancel")).toBe(true);
  expect(state.copy).not.toHaveBeenCalled();
});

it("does not create a folder that is already there", async () => {
  state.items = [{ kind: "folder", data: { name: "Comptes rendus" } }];
  await render("create_folder", { parent_id: "folder-1", name: "Comptes rendus" });
  expect(container.textContent).toContain("capability.document_organization.approval.exists");
  expect(await decide!("proceed")).toBe(true);
  expect(state.createFolder).not.toHaveBeenCalled();
});

it("creates the folder and treats a concurrent creation as done", async () => {
  state.createFolder.mockReturnValue({ unwrap: () => Promise.reject({ status: 409, data: {} }) });
  await render("create_folder", { name: "Comptes rendus" });
  expect(await decide!("proceed")).toBe(true);
  expect(state.createFolder.mock.calls[0][0]).toEqual({
    createFolder: { space_id: "space-1", parent_id: null, name: "Comptes rendus" },
  });
});

it("shows the refusal and keeps the card open when the space is out of reach", async () => {
  state.copy.mockReturnValue({
    unwrap: () => Promise.reject({ status: 422, data: { code: "outside_conversation_space" } }),
  });
  await render("save_to_folder", { folder_id: "folder-1", document_id: "doc-1" });
  let accepted: boolean | undefined;
  await act(async () => {
    accepted = await decide!("proceed");
  });
  expect(accepted).toBe(false);
  expect(container.querySelector("[role=alert]")?.textContent).toBe(
    "capability.document_organization.approval.unavailable",
  );
});

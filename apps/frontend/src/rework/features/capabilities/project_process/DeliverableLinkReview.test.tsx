// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SPEC_EXAMPLE_YAML } from "@rework/components/pages/ProcessPages/process.testUtils";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const documentId = "doc-1";
const state = vi.hoisted(() => ({
  process: {} as Record<string, unknown>,
  act: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useMySpacesQuery: () => ({ currentData: [{ id: "project-1", kind: "project", name: "Project" }] }),
  useProcessGetProjectQuery: () => ({
    currentData: state.process,
    isFetching: false,
    refetch: () => ({ unwrap: () => Promise.resolve(state.process) }),
  }),
  useProcessActMutation: () => [state.act],
}));

import { DeliverableLinkReview } from "./DeliverableLinkReview";

let container: HTMLDivElement;
let root: Root;
let decide: ((choiceId: string, preflight?: boolean) => Promise<boolean>) | undefined;

const processWith = (linked: string | null) => ({
  applied_yaml: SPEC_EXAMPLE_YAML,
  state_revision: 7,
  linked_documents: [],
  view: { deliverables: [{ key: "synthese_dce", document_id: linked }] },
});

async function render() {
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={["/team/project-1/chat"]}>
        <Routes>
          <Route
            path="/team/:teamId/chat"
            element={
              <DeliverableLinkReview
                call={{
                  tool_name: "propose_deliverable_link",
                  args_preview: JSON.stringify({
                    activity: "1.1",
                    deliverable: "synthese_dce",
                    document_id: documentId,
                  }),
                }}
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
  state.act.mockReset();
  state.act.mockReturnValue({ unwrap: () => Promise.resolve({}) });
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

it("does not link again a deliverable already linked to the document", async () => {
  state.process = processWith(documentId);
  await render();
  expect(await decide!("proceed")).toBe(true);
  expect(state.act).not.toHaveBeenCalled();
});

it("links the deliverable with the fresh state revision", async () => {
  state.process = processWith(null);
  await render();
  expect(await decide!("proceed")).toBe(true);
  expect(state.act).toHaveBeenCalledOnce();
  expect(state.act.mock.calls[0][0].processActionRequest).toMatchObject({
    action: "link_deliverable",
    target: "synthese_dce",
    document_id: documentId,
    expected_state_revision: 7,
  });
});

// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vitest";
import { AgentNotes } from "./AgentNotes";
import { INSTANCE } from "../weaverAgentFixtures";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({
  editor: true,
  post: vi.fn(),
  success: vi.fn(),
  detail: { content_md: "Original", revision_id: "revision-1", page: { page_id: "notes-page" } },
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@hooks/useSpaceAccess", () => ({ useSpaceAccess: () => ({ allowed: state.editor, settled: true }) }));
vi.mock("@shared/molecules/Toast/ToastProvider", () => ({ useToast: () => ({ showSuccess: state.success }) }));
vi.mock("../../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useAgentNotesQuery: () => ({ currentData: state.detail }),
  useProposeAgentNotesMutation: () => [(args: unknown) => ({ unwrap: () => state.post(args) }), { isLoading: false }],
}));
vi.mock("../../TeamWikiPage/WikiEditor", () => ({
  WikiEditor: (props: {
    initialContent: string;
    saveLabel: string;
    conflict: { currentContentMd: string } | null;
    onSave: (content: string) => Promise<void>;
    onTakeTheirs: (content: string) => void;
  }) => (
    <div>
      <p>{props.initialContent}</p>
      <button onClick={() => void props.onSave("Edited notes")}>{props.saveLabel}</button>
      {props.conflict && (
        <button onClick={() => props.onTakeTheirs(props.conflict!.currentContentMd)}>load current</button>
      )}
    </div>
  ),
}));
vi.mock("../../TeamWikiPage/WikiRevisions", () => ({ WikiRevisions: () => null }));
vi.mock("../../TeamWikiPage/WikiProposals", () => ({
  WikiProposals: ({ ownerAgentInstanceId, canEdit }: { ownerAgentInstanceId: string; canEdit: boolean }) => (
    <div data-owner={ownerAgentInstanceId} data-editor={canEdit}>
      proposals
    </div>
  ),
}));

beforeEach(() => {
  state.editor = true;
  state.post.mockReset().mockResolvedValue({ status: "published" });
  state.success.mockReset();
});

it.each([true, false])("saves through the common publication workflow (editor=%s)", async (editor) => {
  state.editor = editor;
  state.post.mockResolvedValue({ status: editor ? "published" : "pending" });
  const container = document.createElement("div");
  const root = createRoot(container);
  const click = async (label: string) =>
    act(async () =>
      Array.from(container.querySelectorAll("button"))
        .find((b) => b.textContent === label)!
        .click(),
    );
  try {
    await act(async () => root.render(<AgentNotes spaceId="space" instance={INSTANCE} />));
    await click("rework.wiki.proposals.title");
    expect(container.querySelector("[data-owner]")?.getAttribute("data-owner")).toBe(INSTANCE.agent_instance_id);
    expect(container.querySelector("[data-editor]")?.getAttribute("data-editor")).toBe(String(editor));
    await click(editor ? "rework.agentNotes.edit" : "rework.agentNotes.propose");
    await click(editor ? "rework.wiki.proposals.publish" : "rework.agentNotes.propose");
    expect(state.post).toHaveBeenCalledWith({
      spaceId: "space",
      agentInstanceId: INSTANCE.agent_instance_id,
      updateWikiContentRequest: { content_md: "Edited notes", base_revision_id: "revision-1" },
    });
    expect(state.success).toHaveBeenCalledWith({
      summary: editor ? "rework.wiki.proposal.published" : "rework.wiki.proposal.submitted",
    });
  } finally {
    act(() => root.unmount());
  }
});

it("retains the editor after a revision conflict and adopts the new base only explicitly", async () => {
  state.post.mockRejectedValueOnce({
    status: 409,
    data: { current_revision_id: "revision-2", current_content_md: "Their notes" },
  });
  const container = document.createElement("div");
  const root = createRoot(container);
  const click = async (label: string) =>
    act(async () =>
      Array.from(container.querySelectorAll("button"))
        .find((b) => b.textContent === label)!
        .click(),
    );
  try {
    await act(async () => root.render(<AgentNotes spaceId="space" instance={INSTANCE} />));
    await click("rework.agentNotes.edit");
    await click("rework.wiki.proposals.publish");
    expect(container.textContent).toContain("Original");
    expect(state.success).not.toHaveBeenCalled();
    await click("load current");
    expect(container.textContent).toContain("Their notes");
    await click("rework.wiki.proposals.publish");
    expect(state.post.mock.calls[1][0].updateWikiContentRequest.base_revision_id).toBe("revision-2");
  } finally {
    act(() => root.unmount());
  }
});

// @vitest-environment happy-dom
// Copyright Thales 2026
// Licensed under the Apache License, Version 2.0.

import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ContentPolicyNotice } from "./ContentPolicyNotice";

const { useDocumentMetadata } = vi.hoisted(() => ({ useDocumentMetadata: vi.fn() }));
vi.mock("../../../../../slices/knowledgeFlow/knowledgeFlowOpenApi", () => ({
  useGetDocumentMetadataKnowledgeFlowV1DocumentsMetadataDocumentUidGetQuery: useDocumentMetadata,
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("../../../../../security/KeycloakService", () => ({
  KeyCloakService: { ensureFreshToken: async () => {}, GetToken: () => "fixture-token" },
}));

it.each([0, 88_000])("shows analysis ready after %d ms and stops polling", async (readyAfter) => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("IntersectionObserver", undefined);
  const container = document.createElement("div");
  const root = createRoot(container);
  const supportErrorRef = "b".repeat(32);
  const startedAt = Date.now();
  const initial = {
    code: "content_policy_blocked",
    kind: "prompt_blocked",
    categories: ["self_harm"],
    analysis_state: "pending",
  } as const;
  const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(
    async () =>
      ({
        ok: true,
        json: async () =>
          Date.now() - startedAt >= readyAfter
            ? { ...initial, analysis_state: "complete", explanation: "self_harm" }
            : initial,
      }) as Response,
  );
  try {
    act(() =>
      root.render(
        <ContentPolicyNotice
          notice={{ ...initial, categories: [...initial.categories] }}
          messagesUrl="/runtime/agents/sessions/local-session/messages"
          rank={7}
          supportErrorRef={supportErrorRef}
          timestamp={new Date(startedAt).toISOString()}
        />,
      ),
    );
    expect(container.textContent).not.toContain("rework.contentPolicy.explanation");
    await act(async () => vi.advanceTimersByTimeAsync(1800));
    expect(fetchSpy).toHaveBeenCalledWith(
      new URL(`/runtime/agents/sessions/local-session/content-notices/7/${supportErrorRef}`, location.origin).href,
      expect.objectContaining({ headers: { Authorization: "Bearer fixture-token" } }),
    );
    if (readyAfter > 0) {
      await act(async () => vi.advanceTimersByTimeAsync(readyAfter - 1800));
      expect(container.textContent).not.toContain("rework.contentPolicy.explanation");
      await act(async () => vi.advanceTimersByTimeAsync(90_000 - readyAfter));
    }
    expect(container.textContent).toContain("rework.contentPolicy.explanation");
    const requests = fetchSpy.mock.calls.length;
    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    expect(fetchSpy).toHaveBeenCalledTimes(requests);
  } finally {
    act(() => root.unmount());
    fetchSpy.mockRestore();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it.each([
  { kind: "output_filtered", origin: undefined, label: "relatedDocuments", other: "blockedDocuments" },
  { kind: "content_blocked", origin: "tool", label: "blockedDocuments", other: "relatedDocuments" },
] as const)("shows only authorized titles with the $label heading", ({ kind, origin, label, other }) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  useDocumentMetadata.mockImplementation(({ documentUid }) => ({
    currentData: {
      identity: { document_uid: documentUid, title: documentUid === "visible-doc" ? "Rapport public" : "Titre privé" },
    },
    isFetching: false,
    isError: documentUid === "private-doc",
  }));
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    act(() =>
      root.render(
        <ContentPolicyNotice
          notice={{ code: "content_policy_blocked", kind, origin }}
          context={{
            ...(origin
              ? { tool_name: "read_document" }
              : { evaluated_inputs: ["system_instructions", "tool_results"] }),
            related_document_uids: ["visible-doc", "private-doc", "attached-doc"],
          }}
          sessionAttachments={[
            { attachmentId: "attachment", documentUid: "attached-doc", name: "Pièce jointe.pdf", summaryMd: "" },
          ]}
          rank={3}
          timestamp={new Date().toISOString()}
        />,
      ),
    );
    expect(useDocumentMetadata).not.toHaveBeenCalled();
    const details = container.querySelector("details")!;
    act(() => {
      details.open = true;
      details.dispatchEvent(new Event("toggle"));
    });
    expect(container.textContent).toContain("Rapport public");
    expect(container.textContent).toContain("Pièce jointe.pdf");
    expect(useDocumentMetadata).not.toHaveBeenCalledWith(
      expect.objectContaining({ documentUid: "attached-doc" }),
      expect.anything(),
    );
    expect(container.textContent).not.toContain("Titre privé");
    expect(container.textContent).not.toContain("private-doc");
    expect(container.textContent).toContain(`rework.contentPolicy.context.${label}`);
    expect(container.textContent).not.toContain(`rework.contentPolicy.context.${other}`);
    expect(container.textContent).toContain(
      origin ? "rework.contentPolicy.toolDescriptionNamed" : "rework.contentPolicy.origin.unknown",
    );
  } finally {
    act(() => root.unmount());
    useDocumentMetadata.mockReset();
    vi.unstubAllGlobals();
  }
});

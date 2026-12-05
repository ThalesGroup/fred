// @vitest-environment happy-dom
// Copyright Thales 2026
// Licensed under the Apache License, Version 2.0.

import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ContentPolicyNotice } from "./ContentPolicyNotice";

const { loadMetadata } = vi.hoisted(() => ({ loadMetadata: vi.fn() }));
vi.mock("../../../../../slices/controlPlane/controlPlaneOpenApi", () => ({
  useLazyPreviewQuery: () => [
    loadMetadata,
    { currentData: { identity: { document_uid: "private-doc", title: "Titre privé en cache" } } },
  ],
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, args?: { inputs?: string; others?: string; last?: string }) =>
      [key, args?.inputs, args?.others, args?.last].filter(Boolean).join(" "),
  }),
}));

it.each([
  {
    kind: "output_filtered",
    origin: undefined,
    reason: undefined,
    label: "relatedDocuments",
    other: "blockedDocuments",
  },
  { kind: "content_blocked", origin: "tool", reason: undefined, label: "blockedDocuments", other: "relatedDocuments" },
  {
    kind: "content_blocked",
    origin: undefined,
    reason: "thales_data_protection",
    label: "relatedDocuments",
    other: "blockedDocuments",
  },
] as const)("shows only authorized titles under $label", async (scenario) => {
  const { kind, origin, reason, label, other } = scenario;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let notifyVisibility: (entries: { isIntersecting: boolean }[]) => void;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(notify: typeof notifyVisibility) {
        notifyVisibility = notify;
      }
      observe() {}
      disconnect() {}
    },
  );
  loadMetadata.mockImplementation(({ id: documentUid }) =>
    Object.assign(
      Promise.resolve(
        documentUid === "private-doc"
          ? { status: "rejected", error: { status: 403 } }
          : { status: "fulfilled", data: { identity: { document_uid: documentUid, title: "Rapport public" } } },
      ),
      { unsubscribe: vi.fn() },
    ),
  );
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    act(() =>
      root.render(
        <ContentPolicyNotice
          notice={{ code: "content_policy_blocked", kind, origin, categories: ["violence"] }}
          reason={reason}
          context={{
            ...(origin
              ? { tool_name: "read_document" }
              : { evaluated_inputs: ["system_instructions", "tool_results"] }),
            related_document_uids: ["visible-doc", "private-doc", "attached-doc"],
          }}
          sessionAttachments={[
            {
              attachmentId: "attachment",
              documentUid: "attached-doc",
              name: "Pièce jointe.pdf",
              summaryMd: "",
              status: "ready",
            },
          ]}
        />,
      ),
    );
    expect(loadMetadata).not.toHaveBeenCalled();
    expect(container.querySelector("details")).toBeNull();
    act(() => notifyVisibility([{ isIntersecting: true }]));
    expect(container.textContent).not.toContain("Titre privé en cache");
    expect(loadMetadata).toHaveBeenCalledWith({ id: "private-doc", artifact: "metadata" }, false);
    await act(async () => {});
    expect(container.textContent).toContain("Rapport public");
    expect(container.textContent).toContain("Pièce jointe.pdf");
    expect(loadMetadata).not.toHaveBeenCalledWith(expect.objectContaining({ id: "attached-doc" }), expect.anything());
    expect(container.textContent).not.toContain("Titre privé");
    expect(container.textContent).not.toContain("private-doc");
    const heading = [...container.querySelectorAll("p")].find(
      (element) => element.textContent === `rework.contentPolicy.context.${label}`,
    );
    expect(heading?.id).toBeTruthy();
    expect(container.querySelector("ul[aria-labelledby]")?.getAttribute("aria-labelledby")).toBe(heading?.id);
    expect(container.textContent).not.toContain(`rework.contentPolicy.context.${other}`);
    expect(container.textContent?.indexOf("Rapport public")).toBeLessThan(
      container.textContent?.indexOf("rework.contentPolicy.filtersLabel") ?? 0,
    );
    if (origin) {
      expect(container.textContent).toContain("rework.contentPolicy.toolDescriptionNamed");
    } else if (reason) {
      expect(container.textContent).toContain("rework.contentPolicy.thalesDataProtection");
      expect(container.textContent).toContain("rework.contentPolicy.origin.unknown");
      expect(container.textContent).not.toContain("rework.contentPolicy.context.possibleCause");
    } else {
      expect(container.textContent).toContain("rework.contentPolicy.context.possibleCause");
      expect(container.textContent).toContain("rework.contentPolicy.context.inputs.system_instructions");
      expect(container.textContent).toContain("rework.contentPolicy.context.documents");
    }
  } finally {
    act(() => root.unmount());
    loadMetadata.mockReset();
    vi.unstubAllGlobals();
  }
});

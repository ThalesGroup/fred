// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// An agent of a parent space chose its folders there: the read-only block names
// that space, so nobody looks for them in the space of the conversation.

import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";
import { expect, it, vi } from "vitest";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { space?: string }) => (options?.space ? `${key}:${options.space}` : key),
  }),
}));
vi.mock("@shared/molecules/ChatSidePanel/ChatSidePanel.tsx", () => ({
  default: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("@shared/molecules/DocumentLibraryScopePicker/DocumentLibraryScopePicker", () => ({
  DocumentLibraryScopePicker: ({ spaceId }: { spaceId: string }) => <div data-picker={spaceId} />,
}));
vi.mock("@shared/molecules/DocumentLibraryScopePicker/documentLibrarySelection", () => ({
  DOCUMENT_SELECTION_SUPPORTED: true,
}));

const { DocumentScopePanel } = await import("./DocumentScopePanel");

const render = (agentSpaceId: string, agentSpaceName?: string) =>
  renderToStaticMarkup(
    <DocumentScopePanel
      open
      onClose={() => {}}
      spaceId="project-1"
      agentSpaceId={agentSpaceId}
      agentSpaceName={agentSpaceName}
      showLibraries
      showDocuments
      boundLibraryIds={["folder-1"]}
      configuredSelection={{ folderIds: ["folder-1"], documentIds: [] }}
      selection={{ folderIds: [], documentIds: [] }}
      onSelectionChange={() => {}}
      onReset={() => {}}
      canReset={false}
    />,
  );

it("names the agent's own space above folders chosen in a parent space", () => {
  const html = render("team-1", "Bids");
  expect(html).toContain("chatbot.documentScopePanel.boundScopeIn:Bids");
  expect(html).toContain('data-picker="team-1"');
  expect(html).not.toContain("<p");
});

it("keeps the plain label for an agent of the conversation's space", () => {
  const html = render("project-1", "Tender");
  expect(html).toContain("chatbot.documentScopePanel.boundScope<");
  expect(html).not.toContain("boundScopeIn");
});

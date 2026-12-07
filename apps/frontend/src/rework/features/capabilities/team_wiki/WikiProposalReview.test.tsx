// @vitest-environment happy-dom
// Copyright Thales 2026
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({
  proposal: undefined as
    | { kind: string; title: string; status: string; current_content_md: string; content_md: string }
    | undefined,
  // The space where the proposal is not found, and every space it was asked in.
  missingIn: undefined as string | undefined,
  askedIn: [] as string[],
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { space?: string }) => (options?.space ? `${key}:${options.space}` : key),
  }),
}));

vi.mock("react-router-dom", () => ({
  useParams: () => ({ teamId: "team-1", agentInstanceId: "agent-1" }),
}));

vi.mock("../../../components/pages/TeamAgentsPage/weaverAgents", () => ({
  resolveAgentSpace: (_: unknown, id: string) =>
    id === "team-9" ? { id: "team-9", name: "Legal team" } : { id: "space-1", name: "Tender project" },
}));

vi.mock("../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useMySpacesQuery: () => ({ currentData: [] }),
  useGetAgentInstanceQuery: () => ({ currentData: undefined }),
  useWikiProposalQuery: ({ spaceId }: { spaceId: string }, { skip }: { skip?: boolean } = {}) => {
    if (skip) return { currentData: undefined, isFetching: false };
    h.askedIn.push(spaceId);
    return spaceId === h.missingIn
      ? { currentData: undefined, error: { status: 404 }, isFetching: false }
      : { currentData: h.proposal, isFetching: false };
  },
  useListInheritedAgentInstancesQuery: (_: unknown, { skip }: { skip?: boolean } = {}) => ({
    currentData: skip ? undefined : { items: [{ agent_instance_id: "agent-1", space_id: "team-9" }] },
  }),
  useSubmitWikiProposalMutation: () => [vi.fn()],
  useWithdrawWikiProposalMutation: () => [vi.fn()],
}));

import { WikiProposalReview } from "./WikiProposalReview";

let root: Root | null = null;
let container: HTMLDivElement | null = null;

function render(before: string, after: string): HTMLDivElement {
  h.proposal = { kind: "edit", title: "AI FIRST", status: "draft", current_content_md: before, content_md: after };
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root!.render(
      <WikiProposalReview
        call={{ tool_name: "wiki_submit_proposal", tool_call_id: "c1", args_preview: '{"proposal_id": "p1"}' }}
      />,
    );
  });
  return container;
}

afterEach(() => {
  h.missingIn = undefined;
  h.askedIn = [];
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

describe("WikiProposalReview", () => {
  it("shows a changed existing line in the card, without opening the dialog", () => {
    const card = render("* AI SHIFT\n * Marine\n", "* AI SHIFT\n * Next: X\n * Référent : Marine\n");

    const inline = card.querySelector("pre");
    expect(inline?.textContent).toContain("-  * Marine");
    expect(inline?.textContent).toContain("+  * Référent : Marine");
    expect(inline?.textContent).not.toContain("AI SHIFT");
  });

  it("shows an addition-only proposal in the card", () => {
    const card = render("* AI SHIFT\n", "* AI SHIFT\n * Next: X\n");

    expect(card.querySelector("pre")?.textContent).toContain("+  * Next: X");
    expect(card.querySelector("pre")?.textContent).not.toContain("AI SHIFT");
  });
});

it("shows a proposal as a draft until the server reports publication", () => {
  render("Old notes", "Updated notes");
  const card = () => (
    <WikiProposalReview
      call={{
        tool_name: "wiki_submit_proposal",
        tool_call_id: "proposal-call",
        args_preview: '{"proposal_id": "p1"}',
      }}
    />
  );
  act(() => root!.render(card()));
  expect(container!.querySelector('[role="status"]')?.textContent).toBe("rework.wiki.proposal.draft");
  expect(container!.textContent).not.toContain("rework.wiki.proposal.published");
  h.proposal = { ...h.proposal!, status: "published" };
  act(() => root!.render(card()));
  expect(container!.querySelector('[role="status"]')?.textContent).toBe("rework.wiki.proposal.published");
});

it("finds a team agent's proposal to its team's wiki when the project has none", () => {
  h.missingIn = "space-1";
  const card = render("Old notes", "Updated notes");
  expect(h.askedIn).toContain("team-9");
  expect(card.querySelector("pre")?.textContent).toContain("Updated notes");
  // The card names the wiki that receives the change.
  expect(card.textContent).toContain("rework.wiki.proposal.audience:Legal team");
  expect(card.textContent).not.toContain("Tender project");
});

it("names the conversation's wiki for a proposal found there", () => {
  const card = render("Old notes", "Updated notes");
  expect(h.askedIn).not.toContain("team-9");
  expect(card.textContent).toContain("rework.wiki.proposal.audience:Tender project");
});

it("goes straight to the wiki the approval names and says it is the team's", () => {
  // Without the target, the conversation's wiki would answer 404 first.
  h.missingIn = "space-1";
  h.proposal = { kind: "edit", title: "Policy", status: "draft", current_content_md: "Old", content_md: "New" };
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root!.render(
      <WikiProposalReview
        call={{ tool_name: "wiki_submit_proposal", tool_call_id: "c1", args_preview: '{"proposal_id": "p1"}' }}
        metadata={{
          wiki: "agent",
          wiki_space_id: "team-7",
          wiki_space_kind: "team",
          wiki_space_name: "Tech Board",
        }}
      />,
    );
  });
  expect(h.askedIn).toEqual(expect.arrayContaining(["team-7"]));
  expect(h.askedIn).not.toContain("space-1");
  expect(h.askedIn).not.toContain("team-9");
  expect(container.textContent).toContain("rework.wiki.proposal.audienceTeam:Tech Board");
  expect(container.querySelector("pre")?.textContent).toContain("New");
});

it("names a project wiki as such when the approval targets it", () => {
  h.proposal = { kind: "page", title: "Notes", status: "draft", current_content_md: "", content_md: "Body" };
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root!.render(
      <WikiProposalReview
        call={{ tool_name: "wiki_submit_proposal", tool_call_id: "c1", args_preview: '{"proposal_id": "p1"}' }}
        metadata={{
          wiki: "conversation",
          wiki_space_id: "space-1",
          wiki_space_kind: "project",
          wiki_space_name: "Portal",
        }}
      />,
    );
  });
  expect(h.askedIn).toEqual(["space-1"]);
  expect(container.textContent).toContain("rework.wiki.proposal.audienceProject:Portal");
});

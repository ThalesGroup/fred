// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "../../../../../slices/runtime/runtimeOpenApi";
import { reconstructPendingHitl } from "../../../pages/ManagedChatPage/toThreadMessages";
import { HitlPrompt } from "./HitlPrompt";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "fr" } }),
}));
vi.mock("react-router-dom", () => ({ useParams: () => ({ teamId: "space" }) }));
const proposalState = vi.hoisted(() => ({
  data: undefined as Record<string, unknown> | undefined,
  refresh: vi.fn(),
}));
const decision = vi.hoisted(() => ({ submit: vi.fn(), withdraw: vi.fn() }));
vi.mock("../../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useSubmitWikiProposalMutation: () => [(args: unknown) => ({ unwrap: () => decision.submit(args) })],
  useWithdrawWikiProposalMutation: () => [(args: unknown) => ({ unwrap: () => decision.withdraw(args) })],
  useMySpacesQuery: () => ({ currentData: [{ id: "space", kind: "team" }] }),
  useWikiProposalQuery: (args: unknown) => ({
    currentData: proposalState.data,
    isFetching: false,
    refetch: () => ({ unwrap: () => proposalState.refresh(args) }),
  }),
}));

const request = {
  session_id: "session",
  exchange_id: "exchange",
  rank: 1,
  timestamp: "2026-11-09T06:00:00Z",
  role: "system",
  channel: "hitl_request",
  metadata: {},
  parts: [
    {
      type: "hitl_request",
      stage: "tool_approval",
      question: "Publier cette proposition ?",
      free_text: false,
      choices: [
        { id: "proceed", label: "Accepter" },
        { id: "cancel", label: "Refuser" },
      ],
      interrupt_id: "interrupt",
      resume_status: "pending",
      pending_calls: [
        {
          tool_call_id: "publish-call",
          tool_name: "wiki_submit_proposal",
          args_preview: '{"proposal_id":"isolated-proposal"}',
        },
      ],
    },
  ],
} satisfies ChatMessage;

beforeEach(() => {
  decision.submit.mockReset().mockResolvedValue({ status: "pending" });
  decision.withdraw.mockReset().mockResolvedValue(undefined);
  proposalState.data = {
    kind: "page",
    status: "draft",
    title: "Proposition",
    current_content_md: "",
    content_md: "Texte proposé",
  };
  proposalState.refresh.mockReset().mockImplementation(() => Promise.resolve(proposalState.data));
});

describe("Wiki confirmation restored from history", () => {
  it.each(["proceed", "cancel"])("keeps the diff and sends %s with the restored identity", async (choice) => {
    decision.submit.mockReset().mockResolvedValue({ status: "pending" });
    decision.withdraw.mockReset().mockResolvedValue(undefined);
    const restored = reconstructPendingHitl(JSON.parse(JSON.stringify([request])));
    expect(restored?.payload.interrupt_id).toBe("interrupt");
    expect(restored?.payload.occurrence_id).toBeNull();
    const onAnswer = vi.fn();
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const button = (label: string) =>
      Array.from(container.querySelectorAll("button")).find((element) => element.textContent?.includes(label))!;
    try {
      act(() => root.render(<HitlPrompt event={restored!} onAnswer={onAnswer} />));
      expect(button("Accepter").disabled).toBe(false);
      expect(button("Refuser").disabled).toBe(false);
      // Each submission is judged on its own card: never approved for the whole conversation.
      expect(button("chatbot.approveForConversation")).toBeUndefined();
      act(() => button("rework.wiki.proposal.seeChanges").click());
      expect(document.body.textContent).toContain("+ Texte proposé");
      await act(async () => button(choice === "proceed" ? "Accepter" : "Refuser").click());
      // The person's own call settles the draft before the run resumes.
      const call = choice === "proceed" ? decision.submit : decision.withdraw;
      expect(call).toHaveBeenCalledWith({ spaceId: "space", proposalId: "isolated-proposal" });
      expect(call.mock.invocationCallOrder[0]).toBeLessThan(onAnswer.mock.invocationCallOrder[0]);
      expect(onAnswer.mock.calls[0][0]).toBe(choice);
      act(() => root.render(<HitlPrompt event={restored!} onAnswer={onAnswer} readonly />));
      expect(button("Accepter")).toBeUndefined();
      expect(button("Refuser")).toBeUndefined();
      expect(button("rework.wiki.proposal.seeChanges")).toBeDefined();
      const response = {
        ...request,
        rank: 2,
        role: "user",
        channel: "hitl_response",
        parts: [{ type: "hitl_response", choice_id: choice }],
      } as ChatMessage;
      expect(reconstructPendingHitl([request, response])).toBeNull();
    } finally {
      act(() => root.unmount());
      container.remove();
    }
  });

  it("keeps the card and explains an outdated proposal instead of resuming", async () => {
    decision.submit.mockReset().mockRejectedValue({ status: 409, data: { detail: "stale" } });
    const restored = reconstructPendingHitl(JSON.parse(JSON.stringify([request])));
    const onAnswer = vi.fn();
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      act(() => root.render(<HitlPrompt event={restored!} onAnswer={onAnswer} />));
      const accept = Array.from(container.querySelectorAll("button")).find((b) => b.textContent?.includes("Accepter"))!;
      await act(async () => accept.click());
      expect(onAnswer).not.toHaveBeenCalled();
      expect(container.querySelector('[role="alert"]')?.textContent).toBe("rework.wiki.proposal.outdated");
      expect(accept.disabled).toBe(false);
    } finally {
      act(() => root.unmount());
      container.remove();
    }
  });
});

describe("Wiki publication and resume races", () => {
  it("recovers a partial batch by withdrawing only the conflicting proposal", async () => {
    proposalState.data = {
      kind: "edit",
      status: "draft",
      title: "Page",
      content_md: "after",
      current_content_md: "before",
    };
    const states: Record<string, string> = { "isolated-proposal": "draft", second: "draft" };
    proposalState.refresh.mockReset().mockImplementation(({ proposalId }: { proposalId: string }) => {
      if (!states[proposalId]) return Promise.reject({ status: 404 });
      return { ...proposalState.data, status: states[proposalId] };
    });
    // Both replacements read the same base. The first publication invalidates the second.
    decision.submit.mockReset().mockImplementation(({ proposalId }: { proposalId: string }) => {
      if (proposalId === "second") return Promise.reject({ status: 409 });
      states[proposalId] = "published";
      return { status: "published" };
    });
    decision.withdraw.mockReset().mockRejectedValueOnce({ status: 503 });
    const event = reconstructPendingHitl([request])!;
    event.payload.pending_calls = ["isolated-proposal", "second"].map((id) => ({
      tool_call_id: id,
      tool_name: "wiki_submit_proposal",
      args_preview: JSON.stringify({ proposal_id: id }),
    }));
    const onAnswer = vi.fn();
    const container = document.createElement("div");
    const root = createRoot(container);
    const button = (text: string) =>
      Array.from(container.querySelectorAll("button")).find((b) => b.textContent?.includes(text))!;
    try {
      act(() => root.render(<HitlPrompt event={event} onAnswer={onAnswer} />));
      await act(async () => button("Accepter").click());
      expect(states).toEqual({ "isolated-proposal": "published", second: "draft" });
      expect(onAnswer).not.toHaveBeenCalled();
      expect(container.textContent).toContain("rework.wiki.proposal.outdated");

      // A global refusal still cannot report the published change as cancelled.
      await act(async () => button("Refuser").click());
      expect(decision.withdraw).not.toHaveBeenCalled();
      expect(onAnswer).not.toHaveBeenCalled();
      expect(container.textContent).toContain("rework.wiki.proposal.alreadyPublished");

      // A failed targeted withdrawal remains retryable and never resumes the run.
      await act(async () => button("rework.wiki.proposal.withdrawOutdated").click());
      expect(decision.withdraw).toHaveBeenLastCalledWith({ spaceId: "space", proposalId: "second" });
      expect(states.second).toBe("draft");
      expect(onAnswer).not.toHaveBeenCalled();

      let finishWithdrawal!: () => void;
      decision.withdraw.mockImplementation(
        ({ proposalId }: { proposalId: string }) =>
          new Promise<void>((resolve) => {
            finishWithdrawal = () => {
              delete states[proposalId];
              resolve();
            };
          }),
      );
      await act(async () => button("rework.wiki.proposal.withdrawOutdated").click());
      expect(button("rework.wiki.proposal.withdrawOutdated").disabled).toBe(true);
      // A simultaneous batch confirmation cannot run past the pending withdrawal.
      await act(async () => button("Accepter").click());
      expect(decision.submit).toHaveBeenCalledTimes(2);
      expect(onAnswer).not.toHaveBeenCalled();
      await act(async () => finishWithdrawal());
      expect(states).toEqual({ "isolated-proposal": "published" });
      expect(button("rework.wiki.proposal.withdrawOutdated")).toBeUndefined();
      expect(container.textContent).toContain("rework.wiki.proposal.closed");

      await act(async () => button("Accepter").click());
      expect(onAnswer).toHaveBeenCalledExactlyOnceWith("proceed");
      expect(decision.submit).toHaveBeenCalledTimes(2);
      expect(decision.withdraw.mock.calls.every(([args]) => args.proposalId === "second")).toBe(true);
    } finally {
      act(() => root.unmount());
    }
  });

  it.each(["published", "delete-race", "partial-batch", "withdrawn"])(
    "reconciles %s with persistent state",
    async (scenario) => {
      proposalState.data = {
        kind: "edit",
        status: "draft",
        title: "Page",
        content_md: "after",
        current_content_md: "before",
      };
      const states: Record<string, string> = { "isolated-proposal": "draft", second: "draft" };
      proposalState.refresh.mockReset().mockImplementation(({ proposalId }: { proposalId: string }) => {
        if (scenario === "withdrawn") return Promise.reject({ status: 404 });
        return { ...proposalState.data, status: states[proposalId] };
      });
      decision.submit.mockReset().mockImplementation(({ proposalId }: { proposalId: string }) => {
        if (proposalId === "second") return Promise.reject({ status: 503 });
        states[proposalId] = "published";
        return { status: "published" };
      });
      decision.withdraw.mockReset().mockImplementation(({ proposalId }: { proposalId: string }) => {
        states[proposalId] = "published";
        return Promise.reject({ status: 404 });
      });
      const event = reconstructPendingHitl([request])!;
      if (scenario === "partial-batch")
        event.payload.pending_calls = [
          ...event.payload.pending_calls!,
          { tool_call_id: "second", tool_name: "wiki_submit_proposal", args_preview: '{"proposal_id":"second"}' },
        ];
      const onAnswer = vi.fn();
      const container = document.createElement("div");
      const root = createRoot(container);
      const choose = (confirm: boolean) =>
        Array.from(container.querySelectorAll("button")).find((b) =>
          b.textContent?.includes(confirm ? "Accepter" : "Refuser"),
        )!;
      try {
        act(() => root.render(<HitlPrompt event={event} onAnswer={onAnswer} />));
        if (scenario === "withdrawn") {
          await act(async () => choose(true).click());
          expect(decision.submit).not.toHaveBeenCalled();
          expect(onAnswer).toHaveBeenCalledWith("proceed");
          expect(container.textContent).toContain("rework.wiki.proposal.closed");
          return;
        }
        if (scenario !== "delete-race") await act(async () => choose(true).click());
        if (scenario === "partial-batch") expect(onAnswer).not.toHaveBeenCalled();
        onAnswer.mockClear(); // Publication may have succeeded while run resume failed.
        await act(async () => choose(false).click());
        expect(onAnswer).not.toHaveBeenCalled();
        expect(container.textContent).toContain("rework.wiki.proposal.alreadyPublished");
        if (scenario !== "delete-race") expect(decision.withdraw).not.toHaveBeenCalled();
        decision.submit.mockResolvedValue({ status: "pending" });
        await act(async () => choose(true).click());
        expect(onAnswer).toHaveBeenCalledWith("proceed");
        expect(decision.submit.mock.calls.filter(([arg]) => arg.proposalId === "isolated-proposal")).toHaveLength(
          scenario === "delete-race" ? 0 : 1,
        );
      } finally {
        act(() => root.unmount());
      }
    },
  );
});

it.each(["pending", "published"])("rebuilds %s decisions from server state after reload", async (status) => {
  const container = document.createElement("div");
  const onAnswer = vi.fn();
  // Recreate the card twice without any local ledger of prior submissions.
  for (let reload = 0; reload < 2; reload++) {
    proposalState.data = { ...proposalState.data, status };
    const event = reconstructPendingHitl(JSON.parse(JSON.stringify([request])))!;
    const root = createRoot(container);
    const button = (text: string) =>
      Array.from(container.querySelectorAll("button")).find((b) => b.textContent?.includes(text))!;
    try {
      act(() => root.render(<HitlPrompt event={event} onAnswer={onAnswer} />));
      expect(container.textContent).toContain(
        status === "published" ? "rework.wiki.proposal.published" : "rework.wiki.proposal.submitted",
      );
      await act(async () => button("Accepter").click());
      expect(onAnswer).toHaveBeenLastCalledWith("proceed");
      expect(decision.submit).not.toHaveBeenCalled();
      onAnswer.mockClear();
      await act(async () => button("Refuser").click());
      if (status === "published") {
        expect(onAnswer).not.toHaveBeenCalled();
        expect(decision.withdraw).not.toHaveBeenCalled();
      } else {
        expect(onAnswer).toHaveBeenCalledExactlyOnceWith("cancel");
        expect(decision.withdraw).toHaveBeenCalledTimes(reload + 1);
      }
      onAnswer.mockClear();
    } finally {
      act(() => root.unmount());
    }
  }
});

it.each(["preflight", "after-delete"])("keeps a failed %s state read retryable", async (phase) => {
  const event = reconstructPendingHitl([request])!;
  const onAnswer = vi.fn();
  const container = document.createElement("div");
  const root = createRoot(container);
  const refuse = () =>
    Array.from(container.querySelectorAll("button")).find((b) => b.textContent?.includes("Refuser"))!;
  if (phase === "preflight") proposalState.refresh.mockRejectedValueOnce({ status: 503 });
  else {
    decision.withdraw.mockRejectedValueOnce({ status: 404 });
    proposalState.refresh
      .mockResolvedValueOnce(proposalState.data)
      .mockResolvedValueOnce(proposalState.data)
      .mockRejectedValueOnce({ status: 503 });
  }
  try {
    act(() => root.render(<HitlPrompt event={event} onAnswer={onAnswer} />));
    await act(async () => refuse().click());
    expect(onAnswer).not.toHaveBeenCalled();
    expect(decision.withdraw).toHaveBeenCalledTimes(phase === "preflight" ? 0 : 1);
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    await act(async () => refuse().click());
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith("cancel");
  } finally {
    act(() => root.unmount());
  }
});

it("does not submit twice on a double click while the canonical read is pending", async () => {
  const event = reconstructPendingHitl([request])!;
  const onAnswer = vi.fn();
  let finishRead!: () => void;
  proposalState.refresh.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishRead = () => resolve(proposalState.data);
      }),
  );
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    act(() => root.render(<HitlPrompt event={event} onAnswer={onAnswer} />));
    const accept = Array.from(container.querySelectorAll("button")).find((b) => b.textContent?.includes("Accepter"))!;
    await act(async () => {
      accept.click();
      accept.click();
    });
    expect(decision.submit).not.toHaveBeenCalled();
    expect(onAnswer).not.toHaveBeenCalled();
    await act(async () => finishRead());
    expect(decision.submit).toHaveBeenCalledTimes(1);
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith("proceed");
  } finally {
    act(() => root.unmount());
  }
});

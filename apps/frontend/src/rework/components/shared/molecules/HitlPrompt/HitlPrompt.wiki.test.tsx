// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { act, createRef, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "../../../../../slices/runtime/runtimeOpenApi";
import { reconstructPendingHitl, toThreadMessages } from "../../../pages/ManagedChatPage/toThreadMessages";
import { HitlPrompt } from "./HitlPrompt";
import { ConversationThread } from "../../../pages/ManagedChatPage/ConversationThread/ConversationThread";

const locale = vi.hoisted(() => ({ language: "fr" as "fr" | "en" }));
vi.mock("react-i18next", async () => {
  const copies = {
    en: (await import("../../../../../locales/en/translation.json")).default.rework.wiki.proposal.approval,
    fr: (await import("../../../../../locales/fr/translation.json")).default.rework.wiki.proposal.approval,
  };
  return {
    useTranslation: () => ({
      t: (key: string, args?: { space?: string; agent?: string }) => {
        const approval = copies[locale.language];
        const field = key.replace("rework.wiki.proposal.approval.", "") as keyof typeof approval;
        if (key.startsWith("rework.wiki.proposal.approval.")) return approval[field];
        return args?.space ? `${key}: ${args.space}${args.agent ? ` / ${args.agent}` : ""}` : key;
      },
      i18n: { language: locale.language },
    }),
  };
});
vi.mock("react-router-dom", () => ({ useParams: () => ({ teamId: "space" }) }));
vi.mock("@shared/organisms/ChatMessagesArea/ChatMessagesArea", () => ({
  ChatMessagesArea: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("@shared/organisms/UserTurn/UserTurn", () => ({ UserTurn: ({ text }: { text: string }) => <div>{text}</div> }));
vi.mock("@shared/organisms/AssistantTurn/AssistantTurn", () => ({ AssistantTurn: () => null }));
const proposalState = vi.hoisted(() => ({
  data: undefined as Record<string, unknown> | undefined,
  read: vi.fn(),
  refresh: vi.fn(),
}));
const decision = vi.hoisted(() => ({ submit: vi.fn(), withdraw: vi.fn() }));
vi.mock("../../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useGetAgentInstanceQuery: () => ({ currentData: { display_name: "Target agent" } }),
  useSubmitWikiProposalMutation: () => [(args: unknown) => ({ unwrap: () => decision.submit(args) })],
  useWithdrawWikiProposalMutation: () => [(args: unknown) => ({ unwrap: () => decision.withdraw(args) })],
  useMySpacesQuery: () => ({ currentData: [{ id: "space", kind: "team", name: "Research" }] }),
  useWikiProposalQuery: (args: unknown) => {
    proposalState.read(args);
    return {
      currentData: proposalState.data,
      isFetching: false,
      refetch: () => ({ unwrap: () => proposalState.refresh(args) }),
    };
  },
}));

const liveChoices = [
  { id: "proceed", label: "Exécuter", description: "Exécuter cet outil avec les autorisations actuelles." },
  { id: "cancel", label: "Replanifier", description: "Annuler cet outil et replanifier." },
];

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
      title: "Confirmer l’exécution de l’outil",
      question: "Wiki Submit Proposal peut consommer des jetons.",
      free_text: false,
      choices: liveChoices.map(({ id, label }) => ({ id, label })),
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
  beforeEach(() => {
    locale.language = "fr";
    proposalState.read.mockClear();
    proposalState.refresh
      .mockReset()
      .mockImplementation(() =>
        proposalState.data
          ? Promise.resolve(proposalState.data)
          : Promise.reject({ status: 503, data: { detail: "rework.wiki.proposal.unavailable" } }),
      );
    proposalState.data = {
      kind: "page",
      status: "draft",
      title: "Proposition",
      current_content_md: "",
      content_md: "---\ntype: topic\n---\nTexte proposé",
    };
  });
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
      expect(button("Confirmer le partage").disabled).toBe(false);
      expect(container.textContent).toContain("Research");
      expect(container.textContent).toContain("Texte proposé");
      expect(container.textContent).not.toContain("type: topic");
      expect(container.textContent).toContain("rework.wiki.proposal.draft");
      expect(button("Refuser le partage").disabled).toBe(false);
      // Each submission is judged on its own card: never approved for the whole conversation.
      expect(button("chatbot.approveForConversation")).toBeUndefined();
      act(() => button("rework.wiki.proposal.seeChanges").click());
      expect(document.body.textContent).toContain("+ Texte proposé");
      await act(async () => button(choice === "proceed" ? "Confirmer le partage" : "Refuser le partage").click());
      // The person's own call settles the draft before the run resumes.
      const call = choice === "proceed" ? decision.submit : decision.withdraw;
      expect(call).toHaveBeenCalledWith({ spaceId: "space", proposalId: "isolated-proposal" });
      expect(call.mock.invocationCallOrder[0]).toBeLessThan(onAnswer.mock.invocationCallOrder[0]);
      expect(onAnswer.mock.calls[0][0]).toBe(choice);
      act(() => root.render(<HitlPrompt event={restored!} onAnswer={onAnswer} readonly />));
      expect(button("Confirmer le partage")).toBeUndefined();
      expect(button("Refuser le partage")).toBeUndefined();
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
      const accept = Array.from(container.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("Confirmer le partage"),
      )!;
      await act(async () => accept.click());
      expect(onAnswer).not.toHaveBeenCalled();
      expect(container.querySelector('[role="alert"]')?.textContent).toBe("rework.wiki.proposal.outdated");
      expect(accept.disabled).toBe(false);
    } finally {
      act(() => root.unmount());
      container.remove();
    }
  });
  it.each(["pending", "published"])("shows canonical %s state after reload without resubmitting", async (status) => {
    proposalState.data = { ...proposalState.data, status };
    decision.submit.mockReset();
    const restored = reconstructPendingHitl(JSON.parse(JSON.stringify([request])));
    const container = document.createElement("div");
    const root = createRoot(container);
    try {
      act(() => root.render(<HitlPrompt event={restored!} onAnswer={vi.fn()} />));
      expect(container.textContent).toContain(
        `rework.wiki.proposal.${status === "published" ? "published" : "submitted"}`,
      );
      expect(container.textContent).not.toContain("rework.wiki.proposal.draft");
      const accept = Array.from(container.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("Confirmer le partage"),
      )!;
      await act(async () => accept.click());
      expect(decision.submit).not.toHaveBeenCalled();
    } finally {
      act(() => root.unmount());
    }
  });

  it("does not approve unavailable content", async () => {
    proposalState.data = undefined;
    decision.submit.mockReset();
    const restored = reconstructPendingHitl(JSON.parse(JSON.stringify([request])));
    const onAnswer = vi.fn();
    const container = document.createElement("div");
    const root = createRoot(container);
    try {
      act(() => root.render(<HitlPrompt event={restored!} onAnswer={onAnswer} />));
      const accept = Array.from(container.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("Confirmer le partage"),
      )!;
      await act(async () => accept.click());
      expect(decision.submit).not.toHaveBeenCalled();
      expect(onAnswer).not.toHaveBeenCalled();
      expect(container.querySelector('[role="alert"]')?.textContent).toBe("rework.wiki.proposal.unavailable");
    } finally {
      act(() => root.unmount());
    }
  });

  it.each(["paragraph", "large diff fallback"])(
    "previews both sides of a %s replacement and keeps the complete diff",
    (shape) => {
      const oldParagraph =
        shape === "paragraph"
          ? "Existing team practice. ".repeat(100)
          : Array(600).fill("Existing team practice.").join("\n");
      const newParagraph = `${oldParagraph} The team now reviews incidents every Friday.`;
      proposalState.data = {
        ...proposalState.data,
        kind: "edit",
        current_content_md: `---\r\ntype: topic\r\n---\r\n${oldParagraph}`,
        content_md: `---\r\ntype: reference\r\n---\r\n${newParagraph}`,
      };
      const restored = reconstructPendingHitl(JSON.parse(JSON.stringify([request])));
      const container = document.createElement("div");
      document.body.append(container);
      const root = createRoot(container);
      try {
        act(() => root.render(<HitlPrompt event={restored!} onAnswer={vi.fn()} />));
        expect(container.textContent).toContain("- Existing team practice.");
        expect(container.textContent).toContain("+ Existing team practice.");
        expect(container.textContent).toContain("The team now reviews incidents every Friday.");
        expect(container.textContent).toContain("rework.wiki.proposal.metadataChanged");
        expect(container.textContent).not.toContain(oldParagraph);
        const inspect = Array.from(container.querySelectorAll("button")).find((b) =>
          b.textContent?.includes("rework.wiki.proposal.seeChanges"),
        )!;
        act(() => inspect.click());
        expect(document.body.textContent).toContain(
          newParagraph
            .split("\n")
            .map((line) => `+ ${line}`)
            .join("\n"),
        );
        expect(document.body.textContent).toContain("type: reference");
      } finally {
        act(() => root.unmount());
        container.remove();
      }
    },
  );
  it("preserves the file proposal confirmation without a text diff", async () => {
    proposalState.data = { ...proposalState.data, kind: "file", title: "report.pdf", content_md: "" };
    decision.submit.mockReset().mockResolvedValue({ status: "pending" });
    const restored = reconstructPendingHitl(JSON.parse(JSON.stringify([request])));
    const onAnswer = vi.fn();
    const container = document.createElement("div");
    const root = createRoot(container);
    try {
      act(() => root.render(<HitlPrompt event={restored!} onAnswer={onAnswer} />));
      expect(container.textContent).toContain("rework.wiki.proposal.file");
      expect(container.textContent).toContain("Research");
      expect(container.textContent).not.toContain("rework.wiki.proposal.seeChanges");
      const accept = Array.from(container.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("Confirmer le partage"),
      )!;
      await act(async () => accept.click());
      expect(decision.submit).toHaveBeenCalledWith({ spaceId: "space", proposalId: "isolated-proposal" });
      expect(onAnswer.mock.calls[0][0]).toBe("proceed");
    } finally {
      act(() => root.unmount());
    }
  });
  it.each([
    ["fr", "Partager dans le Wiki", "Confirmer le partage", "Refuser le partage", "si vous êtes éditeur", "sinon"],
    ["en", "Share in the Wiki", "Confirm sharing", "Decline sharing", "if you are an editor", "otherwise"],
  ] as const)(
    "uses business copy in %s without changing the decision",
    async (language, title, confirm, decline, editor, member) => {
      locale.language = language;
      decision.submit.mockReset().mockResolvedValue({ status: "pending" });
      const restored = reconstructPendingHitl(JSON.parse(JSON.stringify([request])))!;
      restored.payload.choices = liveChoices.map((choice) => ({ ...choice }));
      const onAnswer = vi.fn();
      const container = document.createElement("div");
      const root = createRoot(container);
      try {
        act(() => root.render(<HitlPrompt event={restored!} onAnswer={onAnswer} />));
        expect(container.textContent).toContain(title);
        expect(container.textContent).toContain(editor);
        expect(container.textContent).toContain(member);
        expect(container.textContent).toContain(decline);
        expect(container.textContent).not.toMatch(/Wiki Submit Proposal|jetons|Replanifier|autorisations actuelles/);
        const accept = Array.from(container.querySelectorAll("button")).find((b) => b.textContent?.includes(confirm))!;
        await act(async () => accept.click());
        expect(decision.submit).toHaveBeenCalledWith({ spaceId: "space", proposalId: "isolated-proposal" });
        expect(onAnswer.mock.calls[0][0]).toBe("proceed");
      } finally {
        act(() => root.unmount());
      }
    },
  );

  it.each(["mixed batch", "unknown choice"])("keeps platform copy and controls for a %s", async (shape) => {
    const restored = reconstructPendingHitl(JSON.parse(JSON.stringify([request])))!;
    restored.payload.choices = liveChoices.map((choice) => ({ ...choice }));
    if (shape === "mixed batch") {
      restored.payload.pending_calls!.push({ tool_call_id: "email-call", tool_name: "send_email", args_preview: "{}" });
      restored.payload.question =
        "Wiki Submit Proposal and send_email require approval with their current permissions.";
    } else {
      restored.payload.choices!.push({ id: "constructor", label: "Inspect only" });
    }
    decision.withdraw.mockReset().mockResolvedValue(undefined);
    const onAnswer = vi.fn();
    const container = document.createElement("div");
    const root = createRoot(container);
    try {
      act(() => root.render(<HitlPrompt event={restored} onAnswer={onAnswer} />));
      expect(container.textContent).toContain("Confirmer l’exécution de l’outil");
      expect(container.textContent).toContain("Exécuter cet outil avec les autorisations actuelles.");
      expect(container.textContent).toContain("Wiki Submit Proposal");
      expect(container.textContent).not.toContain("Confirmer le partage");
      expect(container.textContent).not.toContain("chatbot.approveForConversation");
      if (shape === "mixed batch") expect(container.textContent).toContain("send_email");
      else expect(container.textContent).toContain("Inspect only");
      const decline = Array.from(container.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("Replanifier"),
      )!;
      await act(async () => decline.click());
      expect(decision.withdraw).toHaveBeenCalledWith({ spaceId: "space", proposalId: "isolated-proposal" });
      expect(onAnswer.mock.calls[0][0]).toBe("cancel");
    } finally {
      act(() => root.unmount());
    }
  });
  it.each([
    ["cancel", undefined],
    ["proceed", "pending"],
    ["proceed", "published"],
  ] as const)("preserves the business card through thread history and reload after %s (%s)", (choice, status) => {
    proposalState.data = status ? { ...proposalState.data, status } : undefined;
    decision.submit.mockReset();
    decision.withdraw.mockReset();
    const response: ChatMessage = {
      ...request,
      rank: 2,
      role: "user",
      channel: "hitl_response",
      parts: [{ type: "hitl_response", choice_id: choice }],
    };
    const container = document.createElement("div");
    document.body.append(container);
    for (let load = 0; load < 2; load++) {
      const root = createRoot(container);
      try {
        const rows = toThreadMessages(JSON.parse(JSON.stringify([request, response])), false);
        act(() =>
          root.render(
            <ConversationThread
              messages={rows}
              pendingHitl={null}
              isLoading={false}
              isStreaming={false}
              scrollContainerRef={createRef<HTMLDivElement>()}
              onHitlAnswer={vi.fn()}
              hitlFreeText=""
              onHitlFreeTextChange={vi.fn()}
            />,
          ),
        );
        expect(container.textContent).toContain("Partager dans le Wiki");
        expect(container.textContent).not.toContain("Confirmer l’exécution de l’outil");
        expect(container.textContent).not.toContain("rework.wiki.proposal.draft");
        expect(container.textContent).not.toContain("rework.wiki.proposal.unavailable");
        expect(container.textContent).toContain(
          choice === "cancel" ? "rework.hitlPrompt.refused" : "rework.hitlPrompt.accepted",
        );
        expect(
          Array.from(container.querySelectorAll("button")).some((button) =>
            button.textContent?.includes("Confirmer le partage"),
          ),
        ).toBe(false);
        if (choice === "cancel") {
          expect(proposalState.read).not.toHaveBeenCalled();
          expect(container.querySelector("button")).toBeNull();
        } else {
          expect(proposalState.read).toHaveBeenCalledWith({ spaceId: "space", proposalId: "isolated-proposal" });
          expect(container.textContent).toContain("Texte proposé");
          expect(container.textContent).toContain(
            status === "published" ? "rework.wiki.proposal.published" : "rework.wiki.proposal.submitted",
          );
          const inspect = Array.from(container.querySelectorAll("button")).find((button) =>
            button.textContent?.includes("rework.wiki.proposal.seeChanges"),
          )!;
          act(() => inspect.click());
          expect(document.body.textContent).toContain("+ Texte proposé");
        }
        expect(decision.submit).not.toHaveBeenCalled();
        expect(decision.withdraw).not.toHaveBeenCalled();
      } finally {
        act(() => root.unmount());
      }
    }
    container.remove();
  });

  it.each(["unavailable", "unknown"] as const)(
    "retains accessible detail for an unanswered %s historical request",
    (status) => {
      const history = JSON.parse(JSON.stringify([request])) as ChatMessage[];
      if (history[0].parts[0].type === "hitl_request") history[0].parts[0].resume_status = status;
      const container = document.createElement("div");
      const root = createRoot(container);
      try {
        act(() =>
          root.render(
            <ConversationThread
              messages={toThreadMessages(history, false)}
              pendingHitl={null}
              isLoading={false}
              isStreaming={false}
              scrollContainerRef={createRef<HTMLDivElement>()}
              onHitlAnswer={vi.fn()}
              hitlFreeText=""
              onHitlFreeTextChange={vi.fn()}
            />,
          ),
        );
        expect(container.textContent).toContain("Partager dans le Wiki");
        expect(container.textContent).toContain("Texte proposé");
        expect(container.textContent).toContain(`rework.hitlPrompt.${status}`);
        expect(container.textContent).toContain("rework.wiki.proposal.seeChanges");
        expect(container.textContent).not.toContain("Confirmer le partage");
      } finally {
        act(() => root.unmount());
      }
    },
  );

  it("preserves generic tool approval history without a capability presentation", () => {
    const history = JSON.parse(JSON.stringify([request])) as ChatMessage[];
    if (history[0].parts[0].type === "hitl_request")
      history[0].parts[0].pending_calls = [{ tool_name: "send_email", tool_call_id: "email" }];
    history.push({
      ...request,
      rank: 2,
      role: "user",
      channel: "hitl_response",
      parts: [{ type: "hitl_response", choice_id: "proceed" }],
    });
    const container = document.createElement("div");
    const root = createRoot(container);
    try {
      act(() =>
        root.render(
          <ConversationThread
            messages={toThreadMessages(history, false)}
            pendingHitl={null}
            isLoading={false}
            isStreaming={false}
            scrollContainerRef={createRef<HTMLDivElement>()}
            onHitlAnswer={vi.fn()}
            hitlFreeText=""
            onHitlFreeTextChange={vi.fn()}
          />,
        ),
      );
      expect(container.textContent).toContain("Confirmer l’exécution de l’outil");
      expect(container.textContent).not.toContain("Partager dans le Wiki");
      expect(proposalState.read).not.toHaveBeenCalled();
      expect(container.querySelector("button")).toBeNull();
    } finally {
      act(() => root.unmount());
    }
  });
});

describe("Wiki publication and resume races", () => {
  it.each(["wiki_submit_proposal", "agent_notes_submit_proposal"])(
    "recovers a partial %s batch by withdrawing only the conflicting proposal",
    async (toolName) => {
      locale.language = "fr";
      proposalState.data = {
        kind: toolName === "wiki_submit_proposal" ? "edit" : "agent_notes",
        status: "draft",
        title: "Notes",
        content_md: "after",
        current_content_md: "before",
        owner_agent_instance_id: toolName === "agent_notes_submit_proposal" ? "target-instance" : undefined,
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
        tool_name: toolName,
        args_preview: JSON.stringify({ proposal_id: id }),
      }));
      const onAnswer = vi.fn();
      const container = document.createElement("div");
      const root = createRoot(container);
      const button = (text: string) =>
        Array.from(container.querySelectorAll("button")).find((b) => b.textContent?.includes(text))!;
      try {
        act(() => root.render(<HitlPrompt event={event} onAnswer={onAnswer} />));
        await act(async () => button("Exécuter").click());
        expect(states).toEqual({ "isolated-proposal": "published", second: "draft" });
        expect(onAnswer).not.toHaveBeenCalled();
        expect(container.textContent).toContain("rework.wiki.proposal.outdated");

        // A global refusal still cannot report the published change as cancelled.
        await act(async () => button("Replanifier").click());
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
        await act(async () => button("Exécuter").click());
        expect(decision.submit).toHaveBeenCalledTimes(2);
        expect(onAnswer).not.toHaveBeenCalled();
        await act(async () => finishWithdrawal());
        expect(states).toEqual({ "isolated-proposal": "published" });
        expect(button("rework.wiki.proposal.withdrawOutdated")).toBeUndefined();
        expect(container.textContent).toContain("rework.wiki.proposal.closed");

        await act(async () => button("Exécuter").click());
        expect(onAnswer).toHaveBeenCalledExactlyOnceWith("proceed");
        expect(decision.submit).toHaveBeenCalledTimes(2);
        expect(decision.withdraw.mock.calls.every(([args]) => args.proposalId === "second")).toBe(true);
      } finally {
        act(() => root.unmount());
      }
    },
  );

  it.each(["published", "delete-race", "partial-batch", "withdrawn"])(
    "reconciles %s with persistent state",
    async (scenario) => {
      locale.language = "fr";
      proposalState.data = {
        kind: "edit",
        status: "draft",
        title: "Notes",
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
          b.textContent?.includes(
            scenario === "partial-batch"
              ? confirm
                ? "Exécuter"
                : "Replanifier"
              : confirm
                ? "Confirmer le partage"
                : "Refuser le partage",
          ),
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

it("names the notes target rather than the contributing agent", async () => {
  proposalState.data = {
    kind: "agent_notes",
    status: "draft",
    title: "Notes",
    content_md: "before\nafter",
    current_content_md: "before",
    agent_name: "Contributing agent",
    owner_agent_instance_id: "target-instance",
  };
  proposalState.refresh.mockImplementation(() => proposalState.data);
  decision.submit.mockReset().mockResolvedValue({ status: "pending" });
  const event = reconstructPendingHitl([request])!;
  event.payload.pending_calls = [
    { tool_call_id: "notes", tool_name: "agent_notes_submit_proposal", args_preview: '{"proposal_id":"notes"}' },
  ];
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    act(() => root.render(<HitlPrompt event={event} onAnswer={vi.fn()} />));
    expect(container.textContent).toContain("rework.agentNotes.audience: Research / Target agent");
    expect(container.textContent).not.toContain("Contributing agent");
    expect(container.textContent).toContain("+ after");
  } finally {
    act(() => root.unmount());
  }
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
      await act(async () => button("Confirmer le partage").click());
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
    const accept = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Confirmer le partage"),
    )!;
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

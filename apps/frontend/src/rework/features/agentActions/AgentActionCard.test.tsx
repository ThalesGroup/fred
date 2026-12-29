// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AgentActionView } from "../../../slices/controlPlane/controlPlaneOpenApi";
import en from "../../../locales/en/translation.json";
import fr from "../../../locales/fr/translation.json";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({
  action: undefined as AgentActionView | undefined,
  accept: vi.fn(),
  refuse: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) => {
      const shown = Object.entries(values ?? {})
        .filter(([name, value]) => name !== "defaultValue" && typeof value === "string" && value)
        .map(([, value]) => value);
      return shown.length ? `${key}(${shown.join("|")})` : key;
    },
  }),
}));
vi.mock("../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useAgentActionQuery: () => ({ currentData: state.action, isError: false }),
  useAcceptAgentActionMutation: () => [state.accept],
  useRefuseAgentActionMutation: () => [state.refuse],
}));

import { AgentActionCard } from "./AgentActionCard";

const copy: AgentActionView = {
  id: "action-1",
  kind: "document.copy",
  status: "proposed",
  expires_at: "2026-12-20T00:00:00Z",
  agent_name: "Archiviste",
  preview: {
    space: { id: "space-1", name: "Offre", kind: "project" },
    folder: { id: "folder-1", path: "Livrables/2027" },
    name: "cr.txt",
    numbered_name: "cr (2).txt",
    source: { kind: "attachment", name: "cr.txt", size: 12 },
    processed: true,
  },
  can_retry: false,
};

let container: HTMLDivElement;
let root: Root;
let decide: ((choiceId: string, preflight?: boolean) => Promise<boolean>) | undefined;
const resolved = (value: unknown) => ({ unwrap: () => Promise.resolve(value) });
const rejected = (status: number, code: string) => ({
  unwrap: () => Promise.reject({ status, data: { code, detail: code } }),
});

async function render(action: AgentActionView | undefined, live = true) {
  state.action = action;
  await act(async () =>
    root.render(<AgentActionCard actionId="action-1" onDecide={live ? (next) => (decide = next) : undefined} />),
  );
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  decide = undefined;
  state.accept.mockReset();
  state.refuse.mockReset();
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

it("names what is saved, where, from what, and how", async () => {
  await render(copy);
  const text = container.textContent ?? "";
  expect(text).toContain("rework.agentActions.document.copy.summary(cr.txt|Livrables / 2027|Offre)");
  expect(text).toContain("rework.agentActions.source.attachment(cr.txt");
  expect(text).toContain("rework.agentActions.numbered(cr (2).txt");
  expect(text).toContain("rework.agentActions.processed");
  expect(text).toContain("rework.agentActions.proposedBy(Archiviste)");
});

it("says the process did not take a link, in the shared words", async () => {
  await render(
    {
      ...copy,
      kind: "process.link_deliverable",
      status: "failed",
      can_retry: true,
      failure: { code: "process_refused", message: "" },
    },
    false,
  );
  expect(container.textContent).toContain("rework.writeFailure.process_refused");
});

it("says why a write failed in the shared words, for an agent and for the kind's subject", async () => {
  const failed = (kind: AgentActionView["kind"], code: string) =>
    render({ ...copy, kind, status: "failed", can_retry: false, failure: { code, message: "" } }, false);
  await failed("document.version", "content_changed");
  expect(container.textContent).toContain("rework.writeFailure.content_changed(agent)");
  await failed("folder.rename", "knowledge_base_managed");
  expect(container.textContent).toContain("rework.writeFailure.knowledge_base_managed_folder(agent)");
  await failed("document.rename", "knowledge_base_managed");
  expect(container.textContent).toContain("rework.writeFailure.knowledge_base_managed(agent)");
});

it("names the deliverable a link fills, and its activity by number", async () => {
  await render({
    ...copy,
    kind: "process.link_deliverable",
    preview: {
      ...copy.preview,
      name: "synthese.pdf",
      numbered_name: null,
      source: null,
      processed: null,
      link: {
        activity_number: "1.1",
        activity_name: "Analyser le DCE",
        deliverable_key: "synthese_dce",
        deliverable_name: "Synthèse du DCE",
      },
    },
  });
  expect(container.textContent).toContain(
    "rework.agentActions.process.link_deliverable.summary(synthese.pdf|Livrables / 2027|Offre|1.1 Analyser le DCE|Synthèse du DCE)",
  );
  expect(container.textContent).not.toContain("rework.agentActions.process.link_deliverable.replaces");
});

it("names a phase without activities as a phase on a link card", async () => {
  await render({
    ...copy,
    kind: "process.link_deliverable",
    preview: {
      ...copy.preview,
      name: "accuse.pdf",
      numbered_name: null,
      source: null,
      processed: null,
      link: {
        activity_number: "2",
        activity_name: "Déposer",
        deliverable_key: "receipt",
        deliverable_name: "Accusé de dépôt",
      },
    },
  });
  expect(container.textContent).toContain(
    "rework.agentActions.process.link_deliverable.summaryPhase(accuse.pdf|Livrables / 2027|Offre|2 Déposer|Accusé de dépôt)",
  );
  for (const locale of [en, fr]) {
    expect(locale.rework.agentActions.process.link_deliverable.summaryPhase).toContain("{{phase}}");
  }
});

it("names the document a link replaces", async () => {
  await render({
    ...copy,
    kind: "process.link_deliverable",
    preview: {
      ...copy.preview,
      name: "synthese-v2.pdf",
      numbered_name: null,
      source: null,
      processed: null,
      link: {
        activity_number: "1.1",
        activity_name: "Analyser le DCE",
        deliverable_key: "synthese_dce",
        deliverable_name: "Synthèse du DCE",
        replaces: "synthese.pdf",
      },
    },
  });
  expect(container.textContent).toContain("rework.agentActions.process.link_deliverable.replaces(synthese.pdf)");
  for (const locale of [en, fr]) {
    expect(locale.rework.agentActions.process.link_deliverable.replaces).toContain("{{name}}");
  }
});

it("says which process deliverables a deletion leaves with no linked document", async () => {
  await render({
    ...copy,
    kind: "document.delete",
    preview: {
      ...copy.preview,
      name: "registre.xlsx",
      numbered_name: null,
      source: null,
      processed: null,
      deliverables: [
        {
          activity_number: "1.2",
          activity_name: "Relever les points ouverts",
          deliverable_key: "open_points_register",
          deliverable_name: "Registre des points ouverts",
        },
        { activity_number: "2", activity_name: "Déposer", deliverable_key: "receipt", deliverable_name: "Accusé" },
        { deliverable_key: "cahier_des_charges", deliverable_name: "Cahier des charges" },
      ],
    },
  });
  const text = container.textContent ?? "";
  expect(text).toContain(
    "rework.processes.project.deletesDeliverable(registre.xlsx|Registre des points ouverts|1.2 Relever les points ouverts)",
  );
  expect(text).toContain("rework.processes.project.deletesPhaseDeliverable(registre.xlsx|Accusé|2 Déposer)");
  expect(text).toContain("rework.processes.project.deletesExpected(registre.xlsx|Cahier des charges)");
  for (const locale of [en, fr]) {
    expect(locale.rework.processes.project.deletesDeliverable).toContain("{{activity}}");
    expect(locale.rework.processes.project.deletesExpected).toContain("{{deliverable}}");
    expect(locale.rework.processes.project.deletesPhaseDeliverable).toContain("{{phase}}");
  }
});

it("accepts through Control Plane, and keeps the card open with the reason when it fails for now", async () => {
  await render(copy);
  expect(await decide!("proceed", true)).toBe(true);
  state.accept.mockReturnValueOnce(resolved({ ...copy, status: "done" }));
  expect(await decide!("proceed")).toBe(true);
  expect(state.accept).toHaveBeenCalledWith({ id: "action-1" });
  state.accept.mockReturnValueOnce(
    resolved({ ...copy, status: "failed", can_retry: true, failure: { code: "processing_active", message: "" } }),
  );
  let accepted = true;
  await act(async () => {
    accepted = await decide!("proceed");
  });
  expect(accepted).toBe(false);
  expect(container.querySelector('[role="alert"]')?.textContent).toBe("rework.writeFailure.processing_active(agent)");
});

it("answers the card when an acceptance fails for good, so the agent reads the failure", async () => {
  await render(copy);
  state.accept.mockReturnValueOnce(
    resolved({ ...copy, status: "failed", can_retry: false, failure: { code: "not_found", message: "" } }),
  );
  let accepted = false;
  await act(async () => {
    accepted = await decide!("proceed");
  });
  expect(accepted).toBe(true);
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

it("refuses, and treats an action already done or gone as nothing left to refuse", async () => {
  await render(copy);
  state.refuse.mockReturnValueOnce(resolved({ ...copy, status: "refused" }));
  expect(await decide!("cancel")).toBe(true);
  state.refuse.mockReturnValueOnce(rejected(409, "agent_action_done"));
  expect(await decide!("cancel")).toBe(true);
  state.refuse.mockReturnValueOnce(rejected(409, "agent_action_in_progress"));
  let refused = true;
  await act(async () => {
    refused = await decide!("cancel");
  });
  expect(refused).toBe(false);
  // Read again, the proposal says it is being carried out.
  await render({ ...copy, status: "executing" });
  expect(container.textContent).toContain("rework.agentActions.status.inProgress");
});

it("closes a card accepting can no longer act on without refusing it", async () => {
  for (const status of ["expired", "failed", "done", "refused", "abandoned"] as const) {
    await render({ ...copy, status, failure: { code: "name_conflict", message: "taken" } });
    expect(await decide!("cancel")).toBe(true);
  }
  expect(state.refuse).not.toHaveBeenCalled();
  // A failure accepting can retry is still the person's to refuse.
  await render({ ...copy, status: "failed", can_retry: true });
  state.refuse.mockReturnValueOnce(resolved({ ...copy, status: "refused" }));
  expect(await decide!("cancel")).toBe(true);
  expect(state.refuse).toHaveBeenCalledTimes(1);
});

it("answers the card when accepting finds the action done, closed or expired", async () => {
  for (const code of ["agent_action_done", "agent_action_closed", "agent_action_expired"]) {
    await render(copy);
    state.accept.mockReturnValueOnce(rejected(409, code));
    let accepted = false;
    await act(async () => {
      accepted = await decide!("proceed");
    });
    expect(accepted).toBe(true);
    expect(container.querySelector('[role="alert"]')).toBeNull();
  }
});

it("tells a refusal from a proposal nobody answered", async () => {
  await render({ ...copy, status: "refused" }, false);
  expect(container.textContent).toContain("rework.agentActions.status.refused");
  await render({ ...copy, status: "abandoned" }, false);
  expect(container.textContent).toContain("rework.agentActions.status.abandoned");
});

it("cannot accept an unreadable proposal, and an expired one says so", async () => {
  await render(undefined);
  expect(await decide!("proceed", true)).toBe(false);
  expect(await decide!("cancel", true)).toBe(true);
  await render({ ...copy, status: "expired" });
  expect(container.textContent).toContain("rework.agentActions.status.expired");
});

it("shows a past decision's outcome", async () => {
  await render({ ...copy, status: "done", kind: "folder.create", preview: { ...copy.preview, source: null } }, false);
  expect(container.textContent).toContain("rework.agentActions.folder.create.summary");
  expect(container.textContent).toContain("rework.agentActions.status.done");
});

it("names the document a version updates, and words its card in both languages", async () => {
  const version: AgentActionView = {
    ...copy,
    kind: "document.version",
    preview: { ...copy.preview, numbered_name: null, processed: false },
  };
  await render(version);
  expect(container.textContent).toContain(
    "rework.agentActions.document.version.summary(cr.txt|Livrables / 2027|Offre)",
  );
  expect(container.textContent).not.toContain("rework.agentActions.processed");
  for (const locale of [en, fr]) {
    expect(Object.keys(locale.rework.agentActions.document.version).sort()).toEqual([
      "accept",
      "question",
      "summary",
      "title",
    ]);
  }
});

it("names what a rename changes, and what a deletion removes in the critical style", async () => {
  const preview = { ...copy.preview, numbered_name: null, source: null, processed: null };
  await render({ ...copy, kind: "document.rename", preview: { ...preview, new_name: "Compte rendu.txt" } });
  expect(container.textContent).toContain(
    "rework.agentActions.document.rename.summary(cr.txt|Compte rendu.txt|Livrables / 2027|Offre)",
  );
  const icon = () => container.querySelector("span[aria-hidden]")?.className ?? "";
  expect(icon()).not.toMatch(/destructive/);
  await render({ ...copy, kind: "folder.delete", preview: { ...preview, name: "Ancien", subfolders: 2 } });
  expect(container.textContent).toContain("rework.agentActions.folder.delete.summary(Ancien|Livrables / 2027|Offre)");
  expect(container.textContent).toContain("rework.agentActions.subfolders");
  expect(icon()).toMatch(/destructive/);
  for (const locale of [en, fr]) {
    const words = locale.rework.agentActions;
    for (const kind of [words.document.rename, words.folder.rename, words.document.delete, words.folder.delete]) {
      expect(Object.keys(kind).sort()).toEqual(["accept", "question", "summary", "title"]);
    }
  }
});

it("names where a move takes a document or a folder from and to, in both languages", async () => {
  const preview = { ...copy.preview, numbered_name: null, source: null, processed: null };
  await render({
    ...copy,
    kind: "document.move",
    preview: { ...preview, destination: { id: "f2", path: "Archives" } },
  });
  expect(container.textContent).toContain(
    "rework.agentActions.document.move.summary(cr.txt|Livrables / 2027|Archives|Offre)",
  );
  await render({
    ...copy,
    kind: "folder.move",
    preview: { ...preview, name: "2027", destination: { id: null, path: "" } },
  });
  expect(container.textContent).toContain(
    "rework.agentActions.folder.move.summary(2027|Livrables / 2027|rework.resources.copyDialog.root|Offre)",
  );
  for (const locale of [en, fr]) {
    const words = locale.rework.agentActions;
    for (const kind of [words.document.move, words.folder.move]) {
      expect(Object.keys(kind).sort()).toEqual(["accept", "question", "summary", "title"]);
    }
  }
});

it("shows the proposed edits and work together without submitting either", async () => {
  await render({
    ...copy,
    kind: "process.change",
    preview: {
      space: copy.preview.space,
      folder: { path: "" },
      name: "Migration",
      process: {
        application: {
          state_revision: 3,
          draft_revision: 2,
          corpus: { folders_created: 3, folders_renamed: 0, pages_created: 0, pages_renamed: 0 },
          plan: {
            agents_to_create: [],
            direct: [{ rule: "activity_added", target: "gc03", message: "Third added" }],
            to_confirm: [],
          },
        },
        operations: [{ op: "add", path: "phases.review.activities", value: { key: "gc03", name: "Third" } }],
        actions: [{ name: "1.1 First", request: { action: "finish_activity", target: "gc01" } }],
      },
    },
  });
  expect(container.querySelector("li")?.textContent).toContain("Third");
  expect(container.textContent).toContain("gc03");
  expect(container.textContent).toContain("1.1 First");
  expect(container.querySelector("details")?.textContent).toContain("Third");
  expect(container.querySelector('[data-tour="process-review"]')).toBeTruthy();
  expect(state.accept).not.toHaveBeenCalled();
});

it("shows the committee decision, date, conditions and comment before acceptance", async () => {
  await render({
    ...copy,
    kind: "process.change",
    preview: {
      space: copy.preview.space,
      folder: { path: "" },
      name: "Migration",
      process: {
        operations: [],
        actions: [
          {
            name: "Pilot review",
            request: {
              action: "decide_go_with_conditions",
              target: "pilot",
              comment: "Committee minutes",
              decision: { decided_on: "2025-01-15", conditions: "Test only" },
            },
          },
        ],
      },
    },
  });
  for (const text of ["decide_go_with_conditions", "Pilot review", "2025-01-15", "Test only", "Committee minutes"]) {
    expect(container.textContent).toContain(text);
  }
  expect(state.accept).not.toHaveBeenCalled();
});

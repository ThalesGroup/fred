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

// Regression coverage for issue #1996 (Prompts): "click a card to edit it,
// press Esc, click again — the form is empty". Confirmed mechanism: RTK
// Query's `data` field (as opposed to `currentData`) keeps returning the
// last successful result for a query — the SAME object reference — even
// while the query is skipped, and again once unskipped for the same cache
// key (see @reduxjs/toolkit's buildHooks.ts `queryStatePreSelector`, which
// falls back to `lastResult.data` whenever the live state is uninitialized,
// and only clears `lastResult` when unskipped args differ from the last
// ones). So `useEffect(() => { if (editDetail) ... }, [editDetail])` never
// re-fires on reopen: `editDetail` never changed reference to begin with.
// The mock query hook below reproduces that exact persistence so this test
// fails against the un-fixed component and passes once PromptsPage tracks
// "which id the form is currently seeded for" instead of trusting object
// identity.

import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isTourDemoPrompt, startTour, stopTour } from "@rework/features/onboarding/runTour";
import { PROMPTS_TOUR } from "@rework/features/onboarding/tours";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
}));
vi.mock("../../../../hooks/useSelectedTeam.ts", () => ({
  useSelectedTeam: () => ({ teamId: "team-1", selectedTeam: undefined }),
}));
// Card click now opens a read-only view dialog (PROMPT-09 follow-up); editing
// is only reachable through the card's hover-edit pencil, which is gated on
// `canManage` — force it on so the edit-form-reseed regression tests below
// can still reach that pencil.
vi.mock("@hooks/useTeamCapabilities.ts", () => ({ useTeamCapabilities: () => ({ canUpdateResources: true }) }));
vi.mock("@core/hooks/usePromptFavoriteToggle.ts", () => ({ usePromptFavoriteToggle: () => vi.fn() }));
// The dialog itself is not rendered: the test reads what the page asked for
// and confirms by calling `onConfirm` directly.
type ConfirmationOptions = { title: string; message: string; confirmButtonLabel?: string; onConfirm: () => unknown };
const confirmation = vi.hoisted(() => ({ last: null as ConfirmationOptions | null }));
vi.mock("@shared/molecules/ConfirmationDialog/ConfirmationDialogProvider", () => ({
  useConfirmationDialog: () => ({
    showConfirmationDialog: (options: ConfirmationOptions) => {
      confirmation.last = options;
    },
  }),
}));
const toast = vi.hoisted(() => ({ showError: vi.fn(), showSuccess: vi.fn() }));
vi.mock("@shared/molecules/Toast/ToastProvider", () => ({ useToast: () => toast }));

const PROMPT_SUMMARY = {
  id: "prompt-1",
  name: "Real Name",
  description: "Real description",
  category_id: null,
};

// Stable object reference on purpose: the real backend response for the
// same promptId/teamId is exactly this reused, not a fresh object per call.
const PROMPT_DETAIL = {
  id: "prompt-1",
  team_id: "team-1",
  name: "Real Name",
  description: "Real description",
  category_id: null,
  tags: ["greeting"],
  // A command, so the view dialog has one to show ahead of the description.
  // Prompt B below deliberately has none: `command: null` keeps them one shape.
  text: "Real prompt text",
  command: "summary" as string | null,
};

// A second prompt used only by the cross-prompt-leak test below. Its detail
// query "resolves" only once `promptBReady` is flipped, letting the test
// hold it in the uninitialized/loading gap where a naive re-seed guard would
// leak the previous prompt's still-lingering `data` into its form.
const PROMPT_B_SUMMARY = {
  id: "prompt-2",
  name: "Other Name",
  description: "Other description",
  category_id: null,
};
const PROMPT_B_DETAIL = {
  id: "prompt-2",
  team_id: "team-1",
  name: "Other Name",
  description: "Other description",
  category_id: null,
  tags: [],
  text: "Other prompt text",
  command: null,
};
let promptBReady = false;
const createCalls: unknown[] = [];
let createRejectsWith: unknown = null;
let deleteRejectsWith: unknown = null;

vi.mock("../../../../slices/controlPlane/controlPlaneOpenApi", () => ({
  useGetTeamPromptsControlPlaneV1TeamsTeamIdPromptsGetQuery: () => ({
    data: [PROMPT_SUMMARY, PROMPT_B_SUMMARY],
    isLoading: false,
    isFetching: false,
    isUninitialized: false,
    isError: false,
    refetch: async () => {},
  }),
  useGetTeamPromptCategoriesControlPlaneV1TeamsTeamIdPromptCategoriesGetQuery: () => ({
    data: [],
    refetch: async () => {},
  }),
  // Faithful reproduction of RTK Query's confirmed `data` persistence
  // (verified directly against @reduxjs/toolkit's buildHooks.ts
  // `queryStatePreSelector`: `lastValue` is a per-hook-instance ref that is
  // NEVER cleared on an args change, only on a very specific same-args store
  // reset). So switching from one promptId to a different one keeps
  // returning the PREVIOUS id's data for as long as the new id's fetch
  // hasn't resolved yet — `lastData` below models exactly that.
  useGetTeamPromptControlPlaneV1TeamsTeamIdPromptsPromptIdGetQuery: (
    args: { promptId: string },
    opts: { skip: boolean },
  ) => {
    const lastData = useRef<typeof PROMPT_DETAIL | undefined>(undefined);
    if (!opts.skip) {
      if (args.promptId === PROMPT_DETAIL.id) {
        lastData.current = PROMPT_DETAIL;
      } else if (args.promptId === PROMPT_B_DETAIL.id && promptBReady) {
        lastData.current = PROMPT_B_DETAIL;
      }
      // else: prompt-2 requested but not "resolved" yet — lastData.current
      // is deliberately left untouched, lingering on whatever it held
      // before (prompt-1's detail, if that was open last).
    }
    return { data: lastData.current };
  },
  usePostTeamPromptControlPlaneV1TeamsTeamIdPromptsPostMutation: () => [
    (arg: unknown) => {
      createCalls.push(arg);
      return {
        unwrap: async () => {
          if (createRejectsWith) throw createRejectsWith;
          return { id: "created-prompt" };
        },
      };
    },
    { isLoading: false },
  ],
  usePutTeamPromptControlPlaneV1TeamsTeamIdPromptsPromptIdPutMutation: () => [
    async () => ({ unwrap: async () => undefined }),
    { isLoading: false },
  ],
  useDeleteTeamPromptControlPlaneV1TeamsTeamIdPromptsPromptIdDeleteMutation: () => [
    () => ({
      unwrap: async () => {
        if (deleteRejectsWith) throw deleteRejectsWith;
        return undefined;
      },
    }),
  ],
  usePostPublishPromptControlPlaneV1TeamsTeamIdPromptsPromptIdPublishPostMutation: () => [
    async () => ({ unwrap: async () => undefined }),
  ],
  usePostUnpublishPromptControlPlaneV1TeamsTeamIdPromptsPromptIdUnpublishPostMutation: () => [
    async () => ({ unwrap: async () => undefined }),
  ],
  usePostRecordPromptUseControlPlaneV1TeamsTeamIdPromptsPromptIdUsePostMutation: () => [
    async () => ({ unwrap: async () => undefined }),
  ],
  usePostTeamPromptCategoryControlPlaneV1TeamsTeamIdPromptCategoriesPostMutation: () => [
    async () => ({ unwrap: async () => undefined }),
    { isLoading: false },
  ],
  usePutTeamPromptCategoryControlPlaneV1TeamsTeamIdPromptCategoriesCategoryIdPutMutation: () => [
    async () => ({ unwrap: async () => undefined }),
    { isLoading: false },
  ],
  useDeleteTeamPromptCategoryControlPlaneV1TeamsTeamIdPromptCategoriesCategoryIdDeleteMutation: () => [
    async () => ({ unwrap: async () => undefined }),
  ],
}));

import { EditorView } from "@codemirror/view";
import PromptsPage from "./PromptsPage";

// FullPageModal renders through a `createPortal` into a div appended
// directly to `document.body` (see Portal.tsx) — it is NOT a descendant of
// the `container` the page itself is mounted into, so form fields must be
// queried from the dialog, not from `container`.
// Fields are read by their label rather than by position: the form has
// gained inputs before (the command), and an index-based reader silently
// starts asserting about the wrong box when that happens.
function fieldByLabel(label: string): HTMLInputElement | null {
  const dialog = document.querySelector('[role="dialog"]') as HTMLElement | null;
  if (!dialog) return null;
  for (const wrapper of Array.from(dialog.querySelectorAll("label"))) {
    if (wrapper.textContent?.includes(label)) {
      const input = wrapper.querySelector("input") ?? wrapper.parentElement?.querySelector("input");
      if (input) return input as HTMLInputElement;
    }
  }
  return null;
}

function formValues() {
  const dialog = document.querySelector('[role="dialog"]') as HTMLElement | null;
  if (!dialog) return { name: "", description: "", text: "" };
  // The prompt text is a CodeMirror document, not a form control: read it from
  // the editor's own state rather than off the DOM.
  const editor = dialog.querySelector(".cm-editor");
  return {
    name: fieldByLabel("form.name")?.value ?? "",
    description: fieldByLabel("form.description")?.value ?? "",
    text: editor ? (EditorView.findFromDOM(editor as HTMLElement)?.state.doc.toString() ?? "") : "",
  };
}

describe("PromptsPage edit form reseed", () => {
  let container: HTMLDivElement;
  let root: Root;

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it("re-populates the form when the same card is reopened after closing via Escape", () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    act(() => {
      root.render(<PromptsPage />);
    });

    // Card click now opens the read-only view dialog — reach the edit form
    // through the card's more-menu → "Edit" item instead (the pencil became a
    // more-menu with the prompts marketplace, PROMPT-06). The menu renders in a
    // portal on document.body, so the Edit item is queried from the document.
    const openEditForm = (index = 0) => {
      const cards = container.querySelectorAll('[role="button"]');
      const card = cards[index] as HTMLElement;
      const moreButton = Array.from(card.querySelectorAll("button")).find((b) => b.textContent?.includes("more_vert"));
      act(() => {
        moreButton?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      });
      const editItem = Array.from(document.querySelectorAll("li")).find((el) =>
        el.textContent?.includes("card.menu.edit"),
      );
      act(() => {
        editItem?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      });
    };

    // First open: form should be fully seeded from the detail query.
    openEditForm();
    expect(formValues()).toEqual({
      name: "Real Name",
      description: "Real description",
      text: "Real prompt text",
    });

    // Close via Escape, exactly like the reported repro.
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    // Reopen the SAME card: the form must be fully seeded again, not left
    // at openPrompt()'s partial pre-fill (empty name/description/text).
    openEditForm();
    expect(formValues()).toEqual({
      name: "Real Name",
      description: "Real description",
      text: "Real prompt text",
    });
  });

  it("does not leak the previous prompt's data into a different prompt opened before its query resolves", () => {
    // PR review (chatgpt-codex-connector): closing prompt 1 and opening
    // prompt 2 before prompt 2's detail query resolves must not seed
    // prompt 2's form with prompt 1's still-lingering `editDetail`.
    promptBReady = false;

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    act(() => {
      root.render(<PromptsPage />);
    });

    const openEditForm = (index: number) => {
      const cards = container.querySelectorAll('[role="button"]');
      const card = cards[index] as HTMLElement;
      const moreButton = Array.from(card.querySelectorAll("button")).find((b) => b.textContent?.includes("more_vert"));
      act(() => {
        moreButton?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      });
      const editItem = Array.from(document.querySelectorAll("li")).find((el) =>
        el.textContent?.includes("card.menu.edit"),
      );
      act(() => {
        editItem?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      });
    };

    // Open prompt 1 — resolves immediately, seeds the form.
    openEditForm(0);
    expect(formValues()).toEqual({
      name: "Real Name",
      description: "Real description",
      text: "Real prompt text",
    });

    // Close, then open prompt 2 while its detail query is still pending
    // (promptBReady is false — mirrors the real gap before a fresh fetch
    // resolves). The form must NOT show prompt 1's leftover content.
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    openEditForm(1);
    expect(formValues()).toEqual({ name: "", description: "", text: "" });

    // Prompt 2's query resolves: the form must now show ITS data.
    promptBReady = true;
    act(() => {
      root.render(<PromptsPage />);
    });
    expect(formValues()).toEqual({
      name: "Other Name",
      description: "Other description",
      text: "Other prompt text",
    });
  });
});

describe("PromptsPage card click", () => {
  let container: HTMLDivElement;
  let root: Root;

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it("opens a read-only view dialog instead of the edit form", () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    act(() => {
      root.render(<PromptsPage />);
    });

    const card = container.querySelectorAll('[role="button"]')[0] as HTMLElement;
    act(() => {
      card.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });

    const dialog = document.querySelector('[role="dialog"]') as HTMLElement;
    expect(dialog).toBeTruthy();
    // No editable inputs/textareas at all — this is a pure display view, not
    // the edit form (the prompt text itself is a non-interactive scrollable
    // div, not a textarea).
    expect(dialog.querySelectorAll("input, textarea")).toHaveLength(0);
    expect(dialog.textContent).toContain("Real prompt text");
  });

  it("does not show the previous prompt's data while the next prompt's detail query is pending", () => {
    // Same root cause as issue #1996 (see the edit-form regression tests
    // above), but for PromptViewDialog: RTK Query's `data` keeps returning
    // the previous promptId's result for a moment after switching ids.
    promptBReady = false;

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    act(() => {
      root.render(<PromptsPage />);
    });

    const clickCard = (index: number) => {
      const card = container.querySelectorAll('[role="button"]')[index] as HTMLElement;
      act(() => {
        card.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      });
    };

    // Open prompt 1 — resolves immediately.
    clickCard(0);
    let dialog = document.querySelector('[role="dialog"]') as HTMLElement;
    expect(dialog.textContent).toContain("Real prompt text");

    // Close, then open prompt 2 while its detail query is still pending. Must
    // show a loading state, never prompt 1's stale text.
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    clickCard(1);
    dialog = document.querySelector('[role="dialog"]') as HTMLElement;
    expect(dialog.querySelector('[role="status"]')).toBeTruthy();
    expect(dialog.textContent).not.toContain("Real prompt text");

    // Prompt 2's query resolves: the dialog must now show ITS data.
    promptBReady = true;
    act(() => {
      root.render(<PromptsPage />);
    });
    dialog = document.querySelector('[role="dialog"]') as HTMLElement;
    expect(dialog.textContent).toContain("Other prompt text");
  });
});

describe("PromptsPage view dialog", () => {
  let container: HTMLDivElement;
  let root: Root;

  const openCard = (index: number) => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root.render(<PromptsPage />);
    });
    const card = container.querySelectorAll('[role="button"]')[index] as HTMLElement;
    act(() => {
      card.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });
    return document.querySelector('[role="dialog"]') as HTMLElement;
  };

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("shows the command ahead of the description", () => {
    const dialog = openCard(0);

    // The order is the point: the same reading as the composer's command menu
    // and the panel a command turn opens.
    expect(dialog.textContent).toContain("/summary");
    expect(dialog.textContent!.indexOf("/summary")).toBeLessThan(dialog.textContent!.indexOf("Real description"));
  });

  it("shows nothing of the sort on a prompt that carries no command", () => {
    promptBReady = true;
    const dialog = openCard(1);

    expect(dialog.textContent).toContain("Other prompt text");
    expect(dialog.textContent).not.toContain("/summary");
    promptBReady = false;
  });
});

describe("PromptsPage command field", () => {
  let container: HTMLDivElement;
  let root: Root;

  const openCreateForm = () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root.render(<PromptsPage />);
    });
    const newButton = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("teams.prompts.create"),
    );
    act(() => {
      newButton?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });
  };

  const typeInto = (input: HTMLInputElement, value: string) => {
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    createCalls.length = 0;
    createRejectsWith = null;
  });

  it("folds an uppercase keystroke to lowercase", () => {
    openCreateForm();
    const command = fieldByLabel("form.command")!;
    typeInto(command, "S");
    expect(fieldByLabel("form.command")!.value).toBe("s");
  });

  it("refuses a space, an accented letter and a punctuation mark", () => {
    openCreateForm();
    const command = fieldByLabel("form.command")!;
    typeInto(command, "abc");
    for (const keystroke of ["abc ", "abcé", "abc!"]) {
      typeInto(fieldByLabel("form.command")!, keystroke);
      expect(fieldByLabel("form.command")!.value).toBe("abc");
    }
  });

  it("keeps digits, hyphens and underscores", () => {
    openCreateForm();
    typeInto(fieldByLabel("form.command")!, "synthese_v2-bis");
    expect(fieldByLabel("form.command")!.value).toBe("synthese_v2-bis");
  });

  it("sends the command with the create payload", async () => {
    openCreateForm();
    typeInto(fieldByLabel("form.name")!, "Weekly");
    typeInto(fieldByLabel("form.command")!, "weekly");
    const editor = document.querySelector('[role="dialog"] .cm-editor');
    act(() => {
      const view = EditorView.findFromDOM(editor as HTMLElement);
      view?.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "body" } });
    });
    const save = Array.from(document.querySelectorAll('[role="dialog"] button')).find(
      (b) => b.textContent?.trim() === "rework.create",
    );
    await act(async () => {
      save?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });
    expect(createCalls).toHaveLength(1);
    expect((createCalls[0] as { createPromptRequest: { command: string } }).createPromptRequest.command).toBe("weekly");
    expect(toast.showSuccess).toHaveBeenLastCalledWith({ summary: "rework.teams.prompts.toasts.created" });
  });

  it("requires a command in the tutorial and remembers the saved prompt for the chat demo", async () => {
    openCreateForm();
    const tour = { ...PROMPTS_TOUR, steps: [{ key: "form" }] };
    try {
      act(() => {
        startTour(tour, { t: (key) => key, onFinish: vi.fn() });
      });
      typeInto(fieldByLabel("form.name")!, "Proofreading");
      const editor = document.querySelector<HTMLElement>('[role="dialog"] .cm-editor')!;
      act(() => {
        EditorView.findFromDOM(editor)?.dispatch({ changes: { from: 0, insert: "Proofread this text:" } });
      });
      const create = document.querySelector<HTMLButtonElement>('[data-tour="prompt-submit"]')!;
      expect(create.disabled).toBe(true);

      typeInto(fieldByLabel("form.command")!, "review-text");
      expect(create.disabled).toBe(false);
      await act(async () => create.click());
      expect(isTourDemoPrompt("created-prompt")).toBe(true);
    } finally {
      act(() => stopTour(tour.id));
    }
  });

  it("reports a failed save with a translated toast", async () => {
    createRejectsWith = { data: { detail: "boom" } };
    openCreateForm();
    typeInto(fieldByLabel("form.name")!, "Weekly");
    const editor = document.querySelector('[role="dialog"] .cm-editor');
    act(() => {
      const view = EditorView.findFromDOM(editor as HTMLElement);
      view?.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "body" } });
    });
    const save = Array.from(document.querySelectorAll('[role="dialog"] button')).find(
      (b) => b.textContent?.trim() === "rework.create",
    );
    await act(async () => {
      save?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });
    expect(toast.showError).toHaveBeenLastCalledWith({
      summary: "rework.teams.prompts.toasts.saveFailed",
      detail: "boom",
    });
  });

  it("marks the command field, not a toast, when the backend reports a command conflict", async () => {
    // A name conflict and a command conflict are both 409 here; only the
    // code says which input to mark.
    createRejectsWith = { data: { detail: { code: "prompt_command_conflict", message: "taken" } } };
    openCreateForm();
    typeInto(fieldByLabel("form.name")!, "Weekly");
    typeInto(fieldByLabel("form.command")!, "weekly");
    const editor = document.querySelector('[role="dialog"] .cm-editor');
    act(() => {
      const view = EditorView.findFromDOM(editor as HTMLElement);
      view?.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "body" } });
    });
    const save = Array.from(document.querySelectorAll('[role="dialog"] button')).find(
      (b) => b.textContent?.trim() === "rework.create",
    );
    await act(async () => {
      save?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });
    // The form stays open on the conflict so the value can be corrected.
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    const dialogText = document.querySelector('[role="dialog"]')?.textContent ?? "";
    expect(dialogText).toContain("form.commandConflict");
  });
});

describe("PromptsPage delete", () => {
  let container: HTMLDivElement;
  let root: Root;

  const askToDelete = () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root.render(<PromptsPage />);
    });
    const card = container.querySelectorAll('[role="button"]')[0] as HTMLElement;
    const moreButton = Array.from(card.querySelectorAll("button")).find((b) => b.textContent?.includes("more_vert"));
    act(() => {
      moreButton?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });
    const deleteItem = Array.from(document.querySelectorAll("li")).find((el) =>
      el.textContent?.includes("card.menu.delete"),
    );
    act(() => {
      deleteItem?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });
  };

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    confirmation.last = null;
    deleteRejectsWith = null;
  });

  it("asks for confirmation with translated wording", () => {
    askToDelete();
    expect(confirmation.last).toMatchObject({
      title: "rework.teams.prompts.deleteDialog.title",
      message: "rework.teams.prompts.deleteDialog.message",
      confirmButtonLabel: "rework.teams.prompts.deleteDialog.confirm",
    });
  });

  it("reports a deletion with a translated toast", async () => {
    askToDelete();
    await act(async () => {
      await confirmation.last?.onConfirm();
    });
    expect(toast.showSuccess).toHaveBeenLastCalledWith({ summary: "rework.teams.prompts.toasts.deleted" });
  });

  it("reports a failed deletion with a translated toast", async () => {
    deleteRejectsWith = { data: { detail: "boom" } };
    askToDelete();
    await act(async () => {
      await confirmation.last?.onConfirm();
    });
    expect(toast.showError).toHaveBeenLastCalledWith({
      summary: "rework.teams.prompts.toasts.deleteFailed",
      detail: "boom",
    });
  });
});

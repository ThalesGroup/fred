// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useDeleteConversation, useDeleteConversations } from "./useDeleteConversation";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const mocks = vi.hoisted(() => ({
  identity: "identity-1",
  user: "user-1",
  location: { key: "visit-1", pathname: "/agent-1", search: "?session=one" },
  confirm: vi.fn(),
  remove: vi.fn(),
  abort: vi.fn(),
  clear: vi.fn(),
  notify: vi.fn(),
}));
vi.mock("react-router-dom", () => ({ useLocation: () => mocks.location }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("../../../security/KeycloakService", () => ({
  KeyCloakService: {
    GetSessionIdentity: () => mocks.identity,
    GetUserId: () => mocks.user,
  },
}));
vi.mock("../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useDeleteSessionMutation: () => [(args: unknown) => ({ unwrap: () => mocks.remove(args) })],
}));
vi.mock("@shared/molecules/ConfirmationDialog/ConfirmationDialogProvider", () => ({
  useConfirmationDialog: () => ({ showConfirmationDialog: mocks.confirm }),
}));
vi.mock("./useApiErrorToast", () => ({ useApiErrorToast: () => ({ notifyApiError: mocks.notify }) }));
vi.mock("./backgroundTurns", () => ({ abortTurn: mocks.abort }));
vi.mock("@core/utils/toolApprovalGrants", () => ({ clearToolApprovalGrants: mocks.clear }));
let remove: ReturnType<typeof useDeleteConversation>;
let removeBatch: ReturnType<typeof useDeleteConversations>;
let root: Root;
let spaceId = "space-1";
const onDeleted = vi.fn();
function Host() {
  remove = useDeleteConversation(spaceId);
  removeBatch = useDeleteConversations();
  return null;
}
const render = () => act(() => root.render(<Host />));
const ask = () => act(() => remove("one", "agent-1", "Original title", onDeleted));
const confirm = () => mocks.confirm.mock.calls[0][0].onConfirm() as Promise<void>;
beforeEach(() => {
  vi.clearAllMocks();
  mocks.identity = "identity-1";
  mocks.user = "user-1";
  mocks.location = { key: "visit-1", pathname: "/agent-1", search: "?session=one" };
  mocks.remove.mockResolvedValue(undefined);
  spaceId = "space-1";
  root = createRoot(document.createElement("div"));
  render();
});
afterEach(() => act(() => root.unmount()));

it("waits for confirmation, deletes normally and clears only the captured grants before continuing", async () => {
  ask();
  expect(mocks.confirm.mock.calls[0][0]).toMatchObject({ criticalAction: true });
  expect(mocks.remove).not.toHaveBeenCalled();
  expect(mocks.abort).not.toHaveBeenCalled();
  await act(confirm);
  expect(mocks.abort).toHaveBeenCalledWith("one");
  expect(mocks.remove).toHaveBeenCalledExactlyOnceWith({ spaceId: "space-1", sessionId: "one" });
  expect(mocks.clear).toHaveBeenCalledExactlyOnceWith({
    userId: "user-1",
    agentInstanceId: "agent-1",
    sessionId: "one",
  });
  expect(onDeleted).toHaveBeenCalledOnce();
  expect(mocks.clear.mock.invocationCallOrder[0]).toBeLessThan(onDeleted.mock.invocationCallOrder[0]);
  await act(confirm);
  expect(mocks.remove).toHaveBeenCalledOnce();
});

it("keeps the conversation and its grants and reports the API error when deletion fails", async () => {
  const error = { status: 503 };
  mocks.remove.mockRejectedValue(error);
  ask();
  await act(confirm);
  expect(mocks.clear).not.toHaveBeenCalled();
  expect(onDeleted).not.toHaveBeenCalled();
  expect(mocks.notify).toHaveBeenCalledWith(error, expect.objectContaining({ fallbackDetail: expect.any(String) }));
});

it.each(["identity", "space", "agent", "session", "return", "unmount"])(
  "ignores a stale confirmation after %s changes",
  async (change) => {
    ask();
    if (change === "identity") mocks.identity = "identity-2";
    if (change === "space") spaceId = "space-2";
    if (change === "agent") mocks.location.pathname = "/agent-2";
    if (change === "session") mocks.location.search = "?session=two";
    if (change === "return") {
      mocks.location.key = "visit-2";
      render();
      mocks.location.key = "visit-1";
    }
    if (change === "unmount") act(() => root.render(null));
    else render();
    await act(confirm);
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(mocks.abort).not.toHaveBeenCalled();
    expect(onDeleted).not.toHaveBeenCalled();
  },
);

it.each(["identity", "space", "agent", "session", "return", "unmount"])(
  "does not restart a different visit after successful deletion (%s)",
  async (change) => {
    let finish!: () => void;
    mocks.remove.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    ask();
    let deletion!: Promise<void>;
    act(() => {
      deletion = confirm();
    });
    if (change === "identity") {
      mocks.identity = "identity-2";
      mocks.user = "user-2";
    }
    if (change === "space") spaceId = "space-2";
    if (change === "agent") mocks.location.pathname = "/agent-2";
    if (change === "session") mocks.location.search = "?session=two";
    if (change === "return") {
      mocks.location.key = "visit-2";
      render();
      mocks.location.key = "visit-1";
    }
    if (change === "unmount") act(() => root.render(null));
    else render();
    await act(async () => {
      finish();
      await deletion;
    });
    expect(mocks.clear).toHaveBeenCalledExactlyOnceWith({
      userId: "user-1",
      agentInstanceId: "agent-1",
      sessionId: "one",
    });
    expect(onDeleted).not.toHaveBeenCalled();
  },
);

it("bounds cleanup concurrency and retains failures without clearing their approvals", async () => {
  const pending: (() => void)[] = [];
  let concurrent = 0;
  let maximum = 0;
  mocks.remove.mockImplementation(
    ({ sessionId }) =>
      new Promise<void>((resolve, reject) => {
        concurrent++;
        maximum = Math.max(maximum, concurrent);
        pending.push(() => {
          concurrent--;
          if (sessionId === "2") reject({ status: 503 });
          else resolve();
        });
      }),
  );
  let result!: ReturnType<typeof removeBatch>;
  act(() => {
    result = removeBatch(
      Array.from({ length: 7 }, (_, i) => ({ spaceId: "space-1", sessionId: String(i), agentInstanceId: "agent-1" })),
    );
  });
  expect(mocks.remove).toHaveBeenCalledTimes(4);
  await act(async () => {
    pending.splice(0).forEach((finish) => finish());
    await Promise.resolve();
  });
  expect(mocks.remove).toHaveBeenCalledTimes(7);
  await act(async () => {
    pending.splice(0).forEach((finish) => finish());
    await result;
  });
  expect(maximum).toBe(4);
  expect((await result).deleted).toHaveLength(6);
  expect((await result).failed).toEqual([{ sessionId: "2", error: { status: 503 } }]);
  expect(mocks.clear).toHaveBeenCalledTimes(6);
  expect(mocks.clear.mock.calls.some(([scope]) => scope.sessionId === "2")).toBe(false);
});

it("stops scheduling cleanup after the organization changes", async () => {
  let current = true;
  const pending: (() => void)[] = [];
  mocks.remove.mockImplementation(() => new Promise<void>((resolve) => pending.push(resolve)));
  const result = removeBatch(
    Array.from({ length: 7 }, (_, i) => ({ spaceId: "space-1", sessionId: String(i), agentInstanceId: "agent-1" })),
    () => current,
  );
  current = false;
  await act(async () => {
    pending.forEach((finish) => finish());
    await result;
  });
  expect(mocks.remove).toHaveBeenCalledTimes(4);
});

// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MCP_OAUTH_COMPLETION_CHANNEL } from "src/common/mcpOAuthCompletion";
const h = vi.hoisted(() => ({
  connected: false,
  error: false,
  query: vi.fn(),
  start: vi.fn(),
  disconnect: vi.fn(),
  refetch: vi.fn(),
  dispatch: vi.fn(),
  showError: vi.fn(),
  invalidate: vi.fn(),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: { action?: string; name?: string }) =>
      values?.action ? `${values.action} ${values.name}` : key,
  }),
}));
vi.mock("react-redux", () => ({ useDispatch: () => h.dispatch }));
vi.mock("@shared/molecules/Toast/ToastProvider", () => ({ useToast: () => ({ showError: h.showError }) }));
vi.mock("src/slices/controlPlane/controlPlaneApiEnhancements", () => ({
  enhancedControlPlaneApi: { util: { invalidateTags: h.invalidate } },
  useListMcpOauthConnectionsQuery: (scope: unknown) => {
    h.query(scope);
    return {
      currentData: [{ connection_id: "mcp-a", display_name: "My tools", flow: "id_jag", connected: h.connected }],
      isError: h.error,
      refetch: h.refetch,
    };
  },
  useStartMcpOauthConnectionMutation: () => [(request: unknown) => ({ unwrap: () => h.start(request) }), {}],
  useDisconnectMcpOauthConnectionMutation: () => [(request: unknown) => ({ unwrap: () => h.disconnect(request) }), {}],
}));
import { McpOAuthConnections } from "./McpOAuthConnections";
let root: Root;
let container: HTMLDivElement;
let channel: { onmessage?: () => void; close: ReturnType<typeof vi.fn> };
let popup: {
  opener: unknown;
  closed: boolean;
  close: ReturnType<typeof vi.fn>;
  location: { replace: ReturnType<typeof vi.fn> };
};
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  h.connected = false;
  h.error = false;
  h.start.mockResolvedValue({ authorization_url: "https://issuer.example/authorize" });
  h.disconnect.mockResolvedValue(undefined);
  vi.stubGlobal(
    "BroadcastChannel",
    class {
      close = vi.fn();
      constructor(name: string) {
        expect(name).toBe(MCP_OAUTH_COMPLETION_CHANNEL);
        channel = this;
      }
    },
  );
  popup = { opener: window, closed: false, close: vi.fn(), location: { replace: vi.fn() } };
  vi.spyOn(window, "open").mockReturnValue(popup as unknown as Window);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function render(agentInstanceId?: string) {
  act(() =>
    root.render(<McpOAuthConnections spaceId="org-a" connectionId="mcp-a" agentInstanceId={agentInstanceId} />),
  );
}
function action(name: string) {
  return container.querySelector<HTMLButtonElement>(`button[aria-label="chatbot.mcpOAuth.${name} My tools"]`)!;
}
it("connects the admin account without requiring an assistant and detaches the popup", async () => {
  render();
  await act(async () => action("connect").click());
  expect(popup.opener).toBeNull();
  expect(h.query).toHaveBeenCalledWith({ spaceId: "org-a", agentInstanceId: undefined });
  expect(h.start).toHaveBeenCalledWith({
    spaceId: "org-a",
    agentInstanceId: undefined,
    connectionId: "mcp-a",
    mcpOAuthStart: { return_path: expect.stringMatching(/^\/.*#mcp-oauth-complete$/) },
  });
  expect(popup.location.replace).toHaveBeenCalledWith("https://issuer.example/authorize");
  channel.onmessage?.();
  expect(h.invalidate).toHaveBeenCalledWith(["McpOAuthConnections"]);
});
it("disconnects and reconnects only the requested assistant connection", async () => {
  h.connected = true;
  render("agent-a");
  await act(async () => action("disconnect").click());
  expect(h.disconnect).toHaveBeenCalledWith({ spaceId: "org-a", agentInstanceId: "agent-a", connectionId: "mcp-a" });
  expect(window.open).not.toHaveBeenCalled();
  await act(async () => action("reconnect").click());
  expect(h.start).toHaveBeenCalledOnce();
  expect(h.disconnect).toHaveBeenCalledOnce();
});
it("does not start authorization when the popup is blocked", async () => {
  vi.mocked(window.open).mockReturnValue(null);
  render();
  await act(async () => action("connect").click());
  expect(h.start).not.toHaveBeenCalled();
  expect(h.showError).toHaveBeenCalledWith({ summary: "chatbot.mcpOAuth.popupBlocked" });
});
it("closes the blank popup on failure and permits a retry", async () => {
  h.start.mockRejectedValueOnce(new Error("unavailable"));
  render();
  await act(async () => action("connect").click());
  expect(popup.close).toHaveBeenCalledOnce();
  expect(h.showError).toHaveBeenCalledWith({ summary: "chatbot.mcpOAuth.error" });
  await act(async () => action("connect").click());
  expect(h.start).toHaveBeenCalledTimes(2);
});

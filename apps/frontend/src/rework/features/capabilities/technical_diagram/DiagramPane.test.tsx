// @vitest-environment jsdom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
import { act } from "react";
import { createRoot } from "react-dom/client";
import { Provider } from "react-redux";
import { configureStore } from "@reduxjs/toolkit";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import reducer, { selectDiagram, deliverDiagrams, selectDiagramSession, DIAGRAM_CAPABILITY } from "./diagramState";
import { sidePanelOpenRequestSlice } from "../sidePanelOpenRequestSlice";
import { DiagramPane } from "./DiagramPane";
import { technicalDiagramCapability } from "./plugin";
import { useDiagramFiles } from "./useDiagramFiles";

const A = { diagram_id: "11111111-1111-4111-8111-111111111111", revision_id: "a".repeat(64), title: "Architecture" };
const B = { diagram_id: "22222222-2222-4222-8222-222222222222", revision_id: "b".repeat(64), title: "Sequence" };
const OLD = { ...A, revision_id: "c".repeat(64) };
const mocks = vi.hoisted(() => ({
  session: "session-a",
  url: "/pod/capabilities/technical_diagram",
  list: [] as (typeof A)[],
  xml: "<mxfile/>",
  failed: false,
  revision: vi.fn(),
  download: vi.fn(),
  read: vi.fn(),
  showError: vi.fn(),
}));
vi.mock("../useOpenSessionId", () => ({
  useOpenSessionId: () => mocks.session,
  useMountSessionId: () => mocks.session,
}));
vi.mock("./api/technicalDiagramQueries", () => ({
  useDiagramBaseUrl: () => mocks.url,
  useListTechnicalDiagramsQuery: () => ({
    currentData: mocks.list,
    isError: mocks.failed,
    error: mocks.failed,
    isFetching: false,
    refetch: vi.fn(),
  }),
  useGetTechnicalDiagramRevisionQuery: (args: unknown) => {
    mocks.revision(args);
    return { currentData: mocks.xml, isError: mocks.failed };
  },
  useLazyGetTechnicalDiagramRevisionQuery: () => [mocks.read],
}));
vi.mock("../../../../utils/downloadUtils", () => ({ downloadFile: mocks.download }));
vi.mock("@shared/molecules/Toast/ToastProvider", () => ({ useToast: () => ({ showError: mocks.showError }) }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@shared/molecules/IconButtonMenu/IconButtonMenu", () => ({
  default: ({
    options,
    onSelect,
    iconButton,
  }: {
    options: { value: string; label: string; disabled?: boolean }[];
    onSelect: (value: string) => void;
    iconButton: { disabled?: boolean };
  }) => (
    <>
      {options.map((o) => (
        <button key={o.value} disabled={o.disabled || iconButton.disabled} onClick={() => onSelect(o.value)}>
          {o.label}
        </button>
      ))}
    </>
  ),
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const createStore = () =>
  configureStore({
    reducer: { technicalDiagram: reducer, capabilitySidePanelOpenRequest: sidePanelOpenRequestSlice.reducer },
  });
let store: ReturnType<typeof createStore>;
async function render(child = <DiagramPane />) {
  await act(async () => root.render(<Provider store={store}>{child}</Provider>));
}
const button = (text: string) =>
  [...container.querySelectorAll("button")].find((item) => item.textContent?.includes(text))!;
beforeEach(() => {
  mocks.session = "session-a";
  mocks.url = "/pod/capabilities/technical_diagram";
  mocks.list = [A, B];
  mocks.failed = false;
  mocks.download.mockClear();
  mocks.revision.mockClear();
  mocks.read.mockReturnValue({ unwrap: async () => mocks.xml });
  store = createStore();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("opens an exact answer revision without a duplicate artifact card", async () => {
  const Reference = technicalDiagramCapability.partRenderers!.technical_diagram;
  await render(<Reference part={{ type: DIAGRAM_CAPABILITY, ...OLD }} />);
  expect(container.querySelectorAll("button")).toHaveLength(1);
  await act(async () => button("Architecture").click());
  expect(selectDiagramSession(store.getState(), mocks.session)?.selection).toEqual({ ref: OLD, historical: true });
  expect(store.getState().capabilitySidePanelOpenRequest.key).toBe("technical_diagram:technical_diagram");
});
it("has one tab per diagram and keeps the selected historic revision until Latest", async () => {
  store.dispatch(selectDiagram({ sessionId: mocks.session, ref: OLD, historical: true }));
  await render();
  expect(container.querySelectorAll('[role="tab"]')).toHaveLength(2);
  expect(mocks.revision).toHaveBeenLastCalledWith(expect.objectContaining({ revisionId: OLD.revision_id }));
  await act(async () =>
    store.dispatch(deliverDiagrams({ sessionId: mocks.session, refs: [{ ...A, revision_id: "d".repeat(64) }] })),
  );
  expect(selectDiagramSession(store.getState(), mocks.session)?.selection?.ref).toEqual(OLD);
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[aria-label="capability.technical_diagram.latest"]')!.click(),
  );
  expect(mocks.revision).toHaveBeenLastCalledWith(expect.objectContaining({ revisionId: A.revision_id }));
});
it("supports keyboard selection and loads each revision into an isolated local frame", async () => {
  await render();
  const tab = container.querySelector<HTMLButtonElement>('[role="tab"]')!;
  await act(async () => tab.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true })));
  expect(selectDiagramSession(store.getState(), mocks.session)?.selection?.ref).toEqual(B);
  expect(document.activeElement?.textContent).toContain(B.title);
  const frame = container.querySelector("iframe")!;
  expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
  expect(frame.getAttribute("src")).toBe("/technical-diagram/frame.html");
  const post = vi.spyOn(frame.contentWindow!, "postMessage");
  await act(async () => frame.dispatchEvent(new Event("load")));
  expect(post).toHaveBeenCalledWith({ type: "fred-diagram-load", value: mocks.xml }, "*");
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[aria-label="capability.technical_diagram.fit"]')!.click(),
  );
  expect(post).toHaveBeenCalledWith({ type: "fred-diagram-view", value: "fit" }, "*");
});
it("exports exact XML and PNG, closing the dedicated response port", async () => {
  const close = vi.fn();
  vi.stubGlobal(
    "MessageChannel",
    class {
      port1 = { close, onmessage: null as null | ((event: { data: Blob }) => void) };
      port2 = { close: vi.fn() };
      constructor() {
        queueMicrotask(() => this.port1.onmessage?.({ data: new Blob(["png"], { type: "image/png" }) }));
      }
    },
  );
  await render();
  await act(async () => button("formatDrawio").click());
  expect(mocks.download).toHaveBeenCalledWith(expect.any(Blob), "Architecture.drawio");
  expect((mocks.download.mock.calls[0][0] as Blob).type).toBe("application/vnd.jgraph.mxfile");
  await act(async () => container.querySelector("iframe")!.dispatchEvent(new Event("load")));
  await act(async () => button("formatPng").click());
  expect(mocks.download).toHaveBeenLastCalledWith(expect.any(Blob), "Architecture.png");
  expect(close).toHaveBeenCalled();
});
it("removes a cached preview and disables export when history access fails", async () => {
  await render();
  mocks.failed = true;
  await render();
  expect(container.querySelector("iframe")).toBeNull();
  expect(button("formatDrawio").disabled).toBe(true);
  expect(container.textContent).toContain("unavailable");
});
it("Files contributes only current diagrams with open/download and no deletion", async () => {
  function Files() {
    const files = useDiagramFiles(mocks.session);
    expect(files.items.every((item) => !item.remove)).toBe(true);
    return (
      <>
        {files.items.map((item) => (
          <div key={item.id}>
            {item.name}
            {item.actions}
          </div>
        ))}
      </>
    );
  }
  await render(<Files />);
  expect(container.textContent).toContain("Architecture.drawio");
  await act(async () =>
    container.querySelector<HTMLButtonElement>('button[aria-label="capability.technical_diagram.open"]')?.click(),
  );
  const buttons = container.querySelectorAll<HTMLButtonElement>("button");
  await act(async () => buttons[0].click());
  expect(selectDiagramSession(store.getState(), mocks.session)?.selection).toEqual({ ref: A, historical: false });
  await act(async () => buttons[1].click());
  expect(mocks.read).toHaveBeenCalledWith(
    expect.objectContaining({ sessionId: mocks.session, revisionId: A.revision_id }),
    false,
  );
});

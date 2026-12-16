// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, expect, it } from "vitest";
import reducer, {
  deliverDiagrams,
  diagramPart,
  selectDiagram,
  selectDiagramSession,
  rememberedDiagram,
  rememberDiagram,
} from "./diagramState";
const ref = { diagram_id: "11111111-1111-4111-8111-111111111111", revision_id: "a".repeat(64), title: "Graph" };
beforeEach(() => localStorage.clear());
it("restores historical selection independently per conversation, including fork identities", () => {
  rememberDiagram("source", { ref, historical: true });
  const fork = { ...ref, diagram_id: "22222222-2222-4222-8222-222222222222" };
  rememberDiagram("fork", { ref: fork, historical: false });
  expect(rememberedDiagram("source")).toEqual({ ref, historical: true });
  expect(rememberedDiagram("fork")?.ref).toEqual(fork);
  expect(rememberedDiagram("other")).toBeUndefined();
});
it("follows the current diagram while preserving an explicitly opened old revision", () => {
  let state = reducer(undefined, selectDiagram({ sessionId: "s", ref }));
  const next = { ...ref, revision_id: "b".repeat(64) };
  state = reducer(state, deliverDiagrams({ sessionId: "s", refs: [next] }));
  expect(selectDiagramSession({ technicalDiagram: state }, "s")?.selection?.ref).toEqual(next);
  state = reducer(state, selectDiagram({ sessionId: "s", ref, historical: true }));
  state = reducer(state, deliverDiagrams({ sessionId: "s", refs: [next] }));
  expect(selectDiagramSession({ technicalDiagram: state }, "s")?.selection?.ref).toEqual(ref);
});
it("bounds browser memory and rejects malformed persisted references", () => {
  for (let n = 0; n < 60; n++) rememberDiagram(`s${n}`, { ref, historical: false });
  expect(rememberedDiagram("s0")).toBeUndefined();
  expect(rememberedDiagram("s59")?.ref).toEqual(ref);
  localStorage.setItem("fred-diagram-selection", "invalid");
  expect(rememberedDiagram("s59")).toBeUndefined();
  expect(diagramPart({ type: "technical_diagram", ...ref, revision_id: "../private" })).toBeUndefined();
});

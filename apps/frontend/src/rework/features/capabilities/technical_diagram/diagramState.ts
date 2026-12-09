// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
import { createSlice, type PayloadAction } from "@reduxjs/toolkit";
import { createContext } from "react";

export const DIAGRAM_CAPABILITY = "technical_diagram";
export const DiagramHistoryUrlContext = createContext<string | null | undefined>(undefined);

export interface DiagramRef {
  diagram_id: string;
  revision_id: string;
  title: string;
}

export function diagramPart(value: unknown): DiagramRef | undefined {
  if (!value || typeof value !== "object") return undefined;
  const { type, diagram_id, revision_id, title } = value as Record<string, unknown>;
  if (
    type === DIAGRAM_CAPABILITY &&
    typeof diagram_id === "string" &&
    /^[a-f0-9-]{36}$/.test(diagram_id) &&
    typeof revision_id === "string" &&
    /^[a-f0-9]{64}$/.test(revision_id) &&
    typeof title === "string"
  )
    return { diagram_id, revision_id, title };
  return undefined;
}

type Selection = { ref: DiagramRef; historical: boolean; excluded: boolean };
type DiagramSession = { known: boolean; selection?: Selection; deliveryCount: number };
type DiagramState = Record<string, DiagramSession>;
const initialState: DiagramState = {};
const retention = 50;
const memoryKey = "fred-diagram-selection";

function readMemory(): Record<string, unknown> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(memoryKey) ?? "{}");
    return raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function rememberedDiagram(sessionId: string): DiagramRef | undefined {
  return diagramPart(readMemory()[`diagram:${sessionId}`]);
}

export function rememberDiagram(sessionId: string, ref: DiagramRef): void {
  try {
    const memory = readMemory();
    delete memory[`diagram:${sessionId}`];
    memory[`diagram:${sessionId}`] = { type: DIAGRAM_CAPABILITY, ...ref };
    localStorage.setItem(memoryKey, JSON.stringify(Object.fromEntries(Object.entries(memory).slice(-retention))));
  } catch {
    // The in-memory selection still covers this visit when storage is disabled.
  }
}

function session(state: DiagramState, sessionId: string): DiagramSession {
  const key = `diagram:${sessionId}`;
  const current = state[key];
  if (current) return current;
  const oldest = Object.keys(state)[0];
  if (oldest && Object.keys(state).length >= retention) delete state[oldest];
  return (state[key] = { known: false, deliveryCount: 0 });
}

const slice = createSlice({
  name: "technicalDiagram",
  initialState,
  reducers: {
    observeDiagram(state, { payload }: PayloadAction<string>) {
      session(state, payload).known = true;
    },
    selectDiagram(state, { payload }: PayloadAction<{ sessionId: string; ref: DiagramRef; historical?: boolean }>) {
      const current = session(state, payload.sessionId);
      current.known = true;
      current.selection = { ref: payload.ref, historical: !!payload.historical, excluded: false };
    },
    excludeDiagram(state, { payload }: PayloadAction<string>) {
      const selection = state[`diagram:${payload}`]?.selection;
      if (selection) selection.excluded = true;
    },
    markCurrentDiagram(state, { payload }: PayloadAction<string>) {
      const current = state[`diagram:${payload}`]?.selection;
      if (current) current.historical = false;
    },
    deliverDiagrams(state, { payload }: PayloadAction<{ sessionId: string; refs: DiagramRef[] }>) {
      const current = session(state, payload.sessionId);
      current.known = true;
      current.deliveryCount++;
      const selection = current.selection;
      if (selection?.historical) return;
      const next = selection
        ? payload.refs.find((ref) => ref.diagram_id === selection.ref.diagram_id)
        : payload.refs[payload.refs.length - 1];
      if (next) current.selection = { ref: next, historical: false, excluded: selection?.excluded ?? false };
    },
  },
});

export const { observeDiagram, selectDiagram, excludeDiagram, deliverDiagrams, markCurrentDiagram } = slice.actions;
export const selectDiagramSession = (state: { technicalDiagram?: DiagramState }, sessionId: string) =>
  state.technicalDiagram?.[`diagram:${sessionId}`];
export default slice.reducer;

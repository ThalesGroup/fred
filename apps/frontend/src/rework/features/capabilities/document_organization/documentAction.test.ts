// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { expect, it } from "vitest";
import { agentActionKey, documentActionFrom } from "./documentAction";

it("derives the same action key as Control Plane", () => {
  expect(agentActionKey("00000000-0000-0000-0000-000000000000", "call_1")).toBe("ae39cd88-8aba-58f5-b8c9-5506b0d13676");
});

it("reads exactly one source", () => {
  expect(
    documentActionFrom("save_to_folder", JSON.stringify({ folder_id: "f", workspace_path: "/out/cr.md" })),
  ).toMatchObject({
    source: { draft: { kind: "workspace_file", path: "out/cr.md" } },
    sourceName: "cr.md",
  });
  expect(
    documentActionFrom("save_to_folder", JSON.stringify({ folder_id: "f", document_id: "d", workspace_path: "x" })),
  ).toBeNull();
  expect(documentActionFrom("save_to_folder", "{not json")).toBeNull();
});

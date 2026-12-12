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

import { describe, expect, it } from "vitest";
import { SPEC_EXAMPLE_YAML } from "@rework/components/pages/ProcessPages/process.testUtils";
import { parseProcessYaml } from "@rework/components/pages/ProcessPages/processYaml";
import { linkArgsFrom, resolveDeliverableLink } from "./deliverableLink";

const definition = parseProcessYaml(SPEC_EXAMPLE_YAML).definition!;
const documentId = "0b9c3f9e-1d2a-4c55-9a39-5f0f3a7b2c11";

describe("linkArgsFrom", () => {
  it("reads the three arguments of the gated call", () => {
    expect(
      linkArgsFrom(JSON.stringify({ activity: " 1.1 ", deliverable: "synthese_dce", document_id: documentId })),
    ).toEqual({ activity: "1.1", deliverable: "synthese_dce", documentId });
  });

  it("gives nothing for a missing or unreadable preview", () => {
    expect(linkArgsFrom(undefined)).toBeNull();
    expect(linkArgsFrom("{not json")).toBeNull();
    expect(linkArgsFrom(JSON.stringify({ activity: "1.1" }))).toBeNull();
  });
});

describe("resolveDeliverableLink", () => {
  const expected = {
    number: "1.1",
    activityName: "Analyser le DCE",
    deliverableKey: "synthese_dce",
    deliverableName: "Synthèse du DCE",
  };

  it("finds the activity by its number or its key", () => {
    expect(resolveDeliverableLink(definition, { activity: "1.1", deliverable: "synthese_dce", documentId })).toEqual(
      expected,
    );
    expect(
      resolveDeliverableLink(definition, { activity: "analyser_dce", deliverable: "synthese_dce", documentId }),
    ).toEqual(expected);
  });

  it("refuses a deliverable of another activity or an unknown activity", () => {
    expect(resolveDeliverableLink(definition, { activity: "1.1", deliverable: "memoire", documentId })).toBeNull();
    expect(resolveDeliverableLink(definition, { activity: "9.9", deliverable: "synthese_dce", documentId })).toBeNull();
  });
});

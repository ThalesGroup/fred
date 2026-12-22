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

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  givenName: null as string | null,
  fullName: null as string | null,
}));

vi.mock("../security/KeycloakService", () => ({
  KeyCloakService: { GetUserGivenName: () => state.givenName, GetUserFullName: () => state.fullName },
}));

import { displayFullName, displayGivenName } from "./displayUserName";

describe("displayGivenName", () => {
  beforeEach(() => {
    state.givenName = null;
  });

  it("formats the OIDC given name", () => {
    state.givenName = " DANIEL ";
    expect(displayGivenName()).toBe("Daniel");
  });

  it.each([null, "", "   "])("returns undefined for a missing name %j", (name) => {
    state.givenName = name;
    expect(displayGivenName()).toBeUndefined();
  });
});

describe("displayFullName", () => {
  beforeEach(() => {
    state.fullName = null;
  });

  it("formats the OIDC full name", () => {
    state.fullName = "tEST-MAJ test";
    expect(displayFullName()).toBe("Test-Maj Test");
  });

  it("returns null for a missing name", () => {
    expect(displayFullName()).toBeNull();
  });
});

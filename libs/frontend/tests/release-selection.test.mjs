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

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

import { loadReleaseContract } from "../scripts/release-contract.mjs";
import {
  FONT_STYLESHEET_PATH,
  IFRAME_SDK_CANONICAL_SOURCE_PATH,
  TOKEN_SOURCE_PATHS,
  UI_COMPONENT_SOURCE_PATHS,
} from "../scripts/package-inputs.mjs";
import {
  reviewedProfiles,
  validatePackageInventory,
} from "../scripts/release-inventory.mjs";
import { validateReleaseRecord } from "../scripts/release-record.mjs";
import { assertSelectedRegistryInputs } from "../scripts/registry-verifier.mjs";
import {
  increasedWorkspaces,
  orderReleaseMembers,
  planWorkspaces,
  selectInventoryMembers,
  selectReleaseMembers,
  selectionOption,
} from "../scripts/release-selection.mjs";

const contract = await loadReleaseContract();

test("release planning traces shared app sources to the packages that use them", () => {
  const previous = (workspace) =>
    Object.values(contract.packages).find((pkg) => pkg.workspace === workspace);
  const plan = planWorkspaces(contract, previous, [
    TOKEN_SOURCE_PATHS[0],
    UI_COMPONENT_SOURCE_PATHS[0],
    "libs/frontend/scripts/inspect-material-symbols.mjs",
    FONT_STYLESHEET_PATH,
    "apps/frontend/src/rework/features/applications/applicationHost.ts",
    "libs/frontend/iframe-sdk/CHANGELOG.md",
    "libs/frontend/tests/release-selection.test.mjs",
    "libs/frontend/package-lock.json",
  ]);
  assert.deepEqual(
    plan.map(({ action, changes }) => [action, changes]),
    [
      ["bump", [TOKEN_SOURCE_PATHS[0], FONT_STYLESHEET_PATH]],
      [
        "bump",
        [
          UI_COMPONENT_SOURCE_PATHS[0],
          "libs/frontend/scripts/inspect-material-symbols.mjs",
          FONT_STYLESHEET_PATH,
        ],
      ],
      ["skip", []],
    ],
  );
  assert.deepEqual(increasedWorkspaces(contract, previous), []);
});

test("release planning increments only changed versions and keeps prepared bumps", () => {
  const candidate = structuredClone(contract);
  candidate.packages.designTokens.version = "1.2.3";
  candidate.packages.ui.version = "1.2.4";
  candidate.packages.iframeSdk.version = "1.2.3-alpha.9";
  const previous = (workspace) => {
    const pkg = Object.values(candidate.packages).find(
      (p) => p.workspace === workspace,
    );
    return {
      name: pkg.name,
      version: workspace === "ui" ? "1.2.3" : pkg.version,
    };
  };
  const changes = [
    "libs/frontend/design-tokens/package.json",
    "libs/frontend/ui/src/index.tsx",
    IFRAME_SDK_CANONICAL_SOURCE_PATH,
  ];
  const plan = planWorkspaces(candidate, previous, changes);
  assert.deepEqual(
    plan.map(({ action, proposedVersion }) => [action, proposedVersion]),
    [
      ["bump", "1.2.4"],
      ["prepared", "1.2.4"],
      ["bump", "1.2.3-alpha.10"],
    ],
  );
  assert.deepEqual(increasedWorkspaces(candidate, previous), ["ui"]);
});

test("stable release selection follows independent npm version increases", () => {
  const baseline = structuredClone(contract);
  for (const pkg of Object.values(baseline.packages))
    pkg.version = "1.0.0-alpha.9";
  const previous = (workspace) =>
    Object.values(baseline.packages).find((pkg) => pkg.workspace === workspace);
  const candidate = structuredClone(baseline);
  assert.deepEqual(increasedWorkspaces(candidate, previous), []);
  candidate.packages.iframeSdk.version = "1.0.0-alpha.10";
  assert.deepEqual(increasedWorkspaces(candidate, previous), ["iframe-sdk"]);
  candidate.packages.ui.version = "1.0.0";
  candidate.packages.designTokens.version = "1.0.0";
  assert.deepEqual(increasedWorkspaces(candidate, previous), [
    "design-tokens",
    "ui",
    "iframe-sdk",
  ]);
  assert.throws(
    () =>
      increasedWorkspaces(candidate, (workspace) => ({
        ...previous(workspace),
        version: "2.0.0",
      })),
    /version decreased/,
  );
  assert.throws(
    () => increasedWorkspaces(candidate, () => ({ name: "other" })),
    /name changed/,
  );
});

test("selection is deterministic and leaves omitted all-member commands working", () => {
  assert.deepEqual(selectReleaseMembers(contract), [
    "designTokens",
    "ui",
    "iframeSdk",
  ]);
  assert.deepEqual(selectReleaseMembers(contract, "iframeSdk"), ["iframeSdk"]);
  assert.deepEqual(selectReleaseMembers(contract, "ui,designTokens"), [
    "designTokens",
    "ui",
  ]);
  assert.deepEqual(selectReleaseMembers(contract, "designTokens"), [
    "designTokens",
  ]);
  assert.deepEqual(orderReleaseMembers(contract, ["ui", "designTokens"]), [
    "designTokens",
    "ui",
  ]);
});

test("omitted selection sorts a dependent registered before its prerequisite", () => {
  const inventory = {
    members: [{ id: "futureTool" }, { id: "designTokens" }],
  };
  const packages = {
    futureTool: {
      name: "@fred-oss/future-tool",
      expectedManifest: {
        dependencies: { "@fred-oss/design-tokens": "0.1.0-alpha.1" },
        peerDependencies: {},
      },
    },
    designTokens: {
      name: "@fred-oss/design-tokens",
      expectedManifest: { dependencies: {}, peerDependencies: {} },
    },
  };
  assert.deepEqual(selectInventoryMembers({ inventory, packages }), [
    "designTokens",
    "futureTool",
  ]);
});

test("Make exposes one-package release operations and publication dry run", () => {
  const cwd = path.resolve(import.meta.dirname, "..");
  const prepare = execFileSync(
    "make",
    ["-n", "-B", "prepare-release", "PACKAGE=iframe-sdk"],
    { cwd, encoding: "utf8" },
  );
  const publish = execFileSync(
    "make",
    [
      "-n",
      "publish",
      "PACKAGE=iframe-sdk",
      "RELEASE_DIR=/tmp/portable-release",
      "DRY_RUN=1",
    ],
    { cwd, encoding: "utf8" },
  );
  const verify = execFileSync(
    "make",
    ["-n", "verify-release", "PACKAGE=iframe-sdk"],
    { cwd, encoding: "utf8" },
  );
  const promote = execFileSync(
    "make",
    [
      "-n",
      "promote",
      "PACKAGE=iframe-sdk",
      "VERSION=0.1.1-alpha.1",
      "CHANNEL=latest",
      "DRY_RUN=1",
    ],
    { cwd, encoding: "utf8" },
  );
  assert.match(prepare, /node scripts\/release-preflight\.mjs prepare/);
  assert.match(prepare, /node scripts\/npm-release\.mjs prepare/);
  assert.match(prepare, /PLAYWRIGHT_BROWSERS_PATH=target\/playwright/);
  assert(
    prepare.indexOf("node scripts/release-preflight.mjs prepare") <
      prepare.indexOf("npm ci"),
  );
  assert(
    prepare.indexOf("npm ci") <
      prepare.indexOf("node scripts/npm-release.mjs prepare"),
  );
  assert.doesNotMatch(
    publish,
    /portable-release|--release-dir|--auth-mode|--dry-run/,
  );
  assert.match(verify, /node scripts\/release-preflight\.mjs verify/);
  assert.match(verify, /node scripts\/npm-release\.mjs verify/);
  for (const command of [prepare, publish, verify, promote])
    assert.doesNotMatch(
      command,
      /--package|--release-dir|--registry|--auth-mode|--dry-run|--version|--channel/,
    );
});

test("explicit invalid selections fail before packing", () => {
  for (const value of [
    "",
    " ",
    ",",
    "ui,",
    ",ui",
    "ui,ui",
    "unknown",
    "@fred/frontend-packages-workspace",
    "frontend-packages-workspace",
  ])
    assert.throws(() => selectReleaseMembers(contract, value));
  assert.throws(
    () => selectionOption(["node", "script", "--select"]),
    /requires/,
  );
  assert.throws(
    () =>
      selectionOption(["node", "script", "--select", "ui", "--select", "ui"]),
    /duplicate/,
  );
  assert.equal(selectionOption(["node", "script", "--select", "ui"]), "ui");
  assert.equal(selectionOption(["node", "script"]), undefined);
});

test("disposable fourth profile exercises selection, record and generic verifier without registering a release member", async () => {
  const fixture = JSON.parse(
    await readFile(
      path.resolve(
        import.meta.dirname,
        "../fixtures/release-fourth-package.json",
      ),
      "utf8",
    ),
  );
  assert.throws(
    () => validatePackageInventory(fixture.inventory),
    /unreviewed inventory workspace/,
  );
  const inventory = validatePackageInventory(fixture.inventory, {
    profiles: { ...reviewedProfiles, "future-tool": fixture.profile },
  });
  const packages = { ...contract.packages, futureTool: fixture.package };
  assert.deepEqual(
    selectInventoryMembers({ inventory, packages, selection: "futureTool" }),
    ["futureTool"],
  );
  const candidate = {
    schemaVersion: 1,
    kind: "candidate",
    readiness: "fixture",
    sourceCommit: "f".repeat(40),
    transferOrigin: null,
    selected: [
      {
        id: "futureTool",
        coordinate: `${fixture.package.name}@${fixture.package.version}`,
        builder: fixture.profile.builder,
        validator: fixture.profile.validator,
        consumer: fixture.profile.consumer,
      },
    ],
    compatibilityOnly: [],
    policyDigest: `sha256-${"A".repeat(43)}=`,
    baselineDigest: `sha256-${"a".repeat(64)}`,
    expectedProvenance: {
      repository: "fixture/repository",
      workflow: "fixture/workflow",
      certificateIssuer: "fixture/issuer",
    },
    observedToolchains: {
      producer: { node: "24.22.2", npm: "11.19.0" },
      application: { node: "24.22.2", npm: "11.19.0" },
    },
    gates: { archives: { validated: true } },
    archives: {
      futureTool: {
        filename: "future-tool-fixture.tgz",
        bytes: 32,
        integrity: `sha512-${"A".repeat(86)}==`,
      },
    },
    manifestRanges: { futureTool: { dependencies: {}, peerDependencies: {} } },
  };
  validateReleaseRecord(candidate);
  assertSelectedRegistryInputs({
    inventory,
    packages,
    selectedIds: ["futureTool"],
    coordinates: { futureTool: candidate.selected[0].coordinate },
    evidence: {
      packages: {
        futureTool: {
          coordinate: candidate.selected[0].coordinate,
          integrity: candidate.archives.futureTool.integrity,
        },
      },
    },
  });
  assert.throws(
    () =>
      selectReleaseMembers({ ...contract, inventory, packages }, "futureTool"),
    /unreviewed inventory workspace|profile lacks a reviewed archive validator/,
  );
});

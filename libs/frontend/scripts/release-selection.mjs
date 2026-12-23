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
import path from "node:path";

import semver from "semver";

import {
  FONT_SOURCES,
  FONT_STYLESHEET_PATH,
  IFRAME_SDK_SOURCE_PATHS,
  ROOT_LICENSE_PATH,
  TOKEN_SOURCE_PATHS,
  UI_COMPONENT_SOURCE_PATHS,
  UI_FONT_SOURCE,
  UI_STYLE_SUPPORT_PATHS,
} from "./package-inputs.mjs";
import {
  loadReleaseContract,
  validateReleaseContract,
  workspaceRoot,
} from "./release-contract.mjs";
import { releasePackageNames } from "./release-operation-inputs.mjs";

// The PR validation filter also includes host tests and tooling that never ship.
const canonicalSources = {
  "design-tokens": [
    ...TOKEN_SOURCE_PATHS,
    FONT_STYLESHEET_PATH,
    ...FONT_SOURCES.map(({ sourcePath }) => sourcePath),
  ],
  ui: [
    ...UI_COMPONENT_SOURCE_PATHS,
    ...UI_STYLE_SUPPORT_PATHS,
    UI_FONT_SOURCE.sourcePath,
    "libs/frontend/scripts/inspect-material-symbols.mjs",
  ],
  "iframe-sdk": IFRAME_SDK_SOURCE_PATHS,
};

function packageInputs({ workspace, expectedManifest }) {
  const root = `libs/frontend/${workspace}`;
  return [
    ROOT_LICENSE_PATH,
    ...canonicalSources[workspace],
    `libs/frontend/scripts/build-${workspace}.mjs`,
    `libs/frontend/scripts/pack-${workspace}.mjs`,
    `${root}/src`,
    `${root}/tsconfig.json`,
    `${root}/license-inputs`,
    `${root}/package.json`,
    ...expectedManifest.files.map((file) => `${root}/${file}`),
  ];
}

// Suggestions are advisory. Only a version already increased in Git opts into CI.
export function planWorkspaces(contract, previousManifest, changedPaths = []) {
  return selectReleaseMembers(contract).map((id) => {
    const { workspace, name, version } = contract.packages[id];
    assert(releasePackageNames.includes(workspace), "unknown npm package");
    const previous = previousManifest(workspace);
    assert.equal(name, previous.name, "npm package name changed");
    const difference = semver.compare(version, previous.version);
    assert(difference >= 0, `${name} version decreased since the last release`);
    const inputs = packageInputs(contract.packages[id]);
    const changes = changedPaths.filter((file) =>
      inputs.some((input) => file === input || file.startsWith(`${input}/`)),
    );
    const action =
      difference > 0 ? "prepared" : changes.length ? "bump" : "skip";
    const proposedVersion =
      action === "bump"
        ? semver.inc(
            version,
            semver.prerelease(version) ? "prerelease" : "patch",
          )
        : version;
    return {
      workspace,
      name,
      previousVersion: previous.version,
      version,
      action,
      proposedVersion,
      changes,
    };
  });
}

export function increasedWorkspaces(contract, previousManifest) {
  return planWorkspaces(contract, previousManifest)
    .filter(({ action }) => action === "prepared")
    .map(({ workspace }) => workspace);
}

if (process.argv[1] === import.meta.filename) {
  const [tag = "", mode, ...extra] = process.argv.slice(2);
  assert.match(tag, /^code\/v\d+\.\d+\.\d+$/);
  assert((mode === undefined || mode === "--plan") && extra.length === 0);
  const git = (...args) =>
    execFileSync("git", args, {
      cwd: path.resolve(workspaceRoot, "../.."),
      encoding: "utf8",
    });
  const contract = await loadReleaseContract();
  const ref = `refs/tags/${tag}`;
  const previous = (workspace) =>
    JSON.parse(git("show", `${ref}:libs/frontend/${workspace}/package.json`));
  if (mode === "--plan") {
    const inputs = Object.values(contract.packages).flatMap(packageInputs);
    const changes = git(
      "diff",
      "--name-only",
      "--no-renames",
      "-z",
      ref,
      "--",
      ...new Set(inputs),
    ).split("\0");
    console.log(
      JSON.stringify(planWorkspaces(contract, previous, changes), null, 2),
    );
  } else {
    console.log(JSON.stringify(increasedWorkspaces(contract, previous)));
  }
}

// A missing option keeps the existing all-member development commands. An
// explicitly empty option is different: it must not silently pack everything.
export function selectReleaseMembers(contract, selection) {
  validateReleaseContract(contract);
  return selectInventoryMembers({
    inventory: contract.inventory,
    packages: contract.packages,
    selection,
  });
}

export function selectInventoryMembers({ inventory, packages, selection }) {
  const members = inventory.members;
  const ids = members.map(({ id }) => id);
  if (selection === undefined)
    return orderInventoryMembers({ inventory, packages, selectedIds: ids });
  assert.equal(
    typeof selection,
    "string",
    "package selection must be a string",
  );
  assert(selection.trim(), "package selection must not be empty");
  const requested = selection.split(",").map((id) => id.trim());
  assert(
    requested.every(Boolean),
    "package selection contains an empty member",
  );
  assert.equal(
    new Set(requested).size,
    requested.length,
    "duplicate package selection",
  );
  for (const id of requested)
    assert(ids.includes(id), `unregistered or private package selection ${id}`);
  return orderInventoryMembers({ inventory, packages, selectedIds: requested });
}

// Publication order follows declared member dependencies/peers. It does not
// infer dependencies from the current names or assume exactly three packages.
export function orderReleaseMembers(contract, selectedIds) {
  validateReleaseContract(contract);
  return orderInventoryMembers({
    inventory: contract.inventory,
    packages: contract.packages,
    selectedIds,
  });
}

export function orderInventoryMembers({ inventory, packages, selectedIds }) {
  assert(
    Array.isArray(selectedIds) && selectedIds.length > 0,
    "selected members are required",
  );
  assert.equal(
    new Set(selectedIds).size,
    selectedIds.length,
    "duplicate selected member",
  );
  const inventoryIds = inventory.members.map(({ id }) => id);
  for (const id of selectedIds)
    assert(inventoryIds.includes(id), `unregistered selected member ${id}`);
  const selected = new Set(selectedIds);
  const ordered = [];
  const visiting = new Set();
  function visit(id) {
    if (ordered.includes(id)) return;
    assert(!visiting.has(id), `cyclic release dependency at ${id}`);
    visiting.add(id);
    const manifest = packages[id].expectedManifest;
    const dependencies = {
      ...manifest.dependencies,
      ...manifest.peerDependencies,
    };
    for (const member of inventory.members)
      if (
        selected.has(member.id) &&
        member.id !== id &&
        dependencies[packages[member.id].name]
      )
        visit(member.id);
    visiting.delete(id);
    ordered.push(id);
  }
  for (const id of inventoryIds) if (selected.has(id)) visit(id);
  return ordered;
}

export function selectionOption(argv = process.argv) {
  const positions = argv.flatMap((arg, index) =>
    arg === "--select" ? [index] : [],
  );
  assert(positions.length <= 1, "duplicate --select option");
  if (positions.length === 0) return undefined;
  const value = argv[positions[0] + 1];
  assert(
    value !== undefined && !value.startsWith("--"),
    "--select requires package IDs",
  );
  return value;
}

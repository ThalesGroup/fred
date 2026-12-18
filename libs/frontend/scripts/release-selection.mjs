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

import semver from "semver";

import {
  loadReleaseContract,
  validateReleaseContract,
} from "./release-contract.mjs";
import { releasePackageNames } from "./release-operation-inputs.mjs";

// The first stable release has no earlier published Weaver manifest.
export function increasedWorkspaces(contract, previousManifest) {
  const selected = [];
  for (const id of selectReleaseMembers(contract)) {
    const { workspace, name, version } = contract.packages[id];
    assert(releasePackageNames.includes(workspace), "unknown npm package");
    assert.equal(
      semver.major(version),
      5,
      `${name} must be a Weaver 5.x package`,
    );
    if (previousManifest === null) {
      selected.push(workspace);
      continue;
    }
    const previous = previousManifest(workspace);
    assert.equal(name, previous.name, "npm package name changed");
    const difference = semver.compare(version, previous.version);
    assert(difference >= 0, `${name} version decreased since the last release`);
    if (difference > 0) selected.push(workspace);
  }
  return selected;
}

if (process.argv[1] === import.meta.filename) {
  const tag = process.argv[2] ?? "";
  assert.match(tag, /^(?:initial|code\/v5\.\d+\.\d+)$/);
  const selected = increasedWorkspaces(
    await loadReleaseContract(),
    tag === "initial"
      ? null
      : (workspace) =>
          JSON.parse(
            execFileSync(
              "git",
              [
                "show",
                `refs/tags/${tag}:libs/frontend/${workspace}/package.json`,
              ],
              { encoding: "utf8" },
            ),
          ),
  );
  console.log(JSON.stringify(selected));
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

// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readBuildInfo } from "../../scripts/build-info.mjs";

let cwd: string;
const git = (...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
const sha = "1234567890abcdef1234567890abcdef12345678";

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "fred-build-info-"));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(cwd, { recursive: true, force: true });
});

function checkout() {
  git("init", "--initial-branch=build-test");
  git("-c", "user.name=Build Test", "-c", "user.email=build@example.test", "commit", "--allow-empty", "-m", "Fixture");
}

describe("build information", () => {
  it("keeps absent image arguments unknown without Git", () => {
    expect(readBuildInfo({}, cwd)).toEqual({ version: null, branch: null, commit: null, date: null });
    expect(readBuildInfo({ FRED_BUILD_BRANCH: "", FRED_BUILD_COMMIT: "", FRED_BUILD_DATE: "" }, cwd)).toEqual({
      version: null,
      branch: null,
      commit: null,
      date: null,
    });
  });

  it("uses image arguments without a checkout and normalizes the date to UTC", () => {
    expect(
      readBuildInfo(
        {
          FRED_BUILD_VERSION: "v5-dev",
          FRED_BUILD_BRANCH: "weaver",
          FRED_BUILD_COMMIT: sha,
          FRED_BUILD_DATE: "2026-12-24T11:30:00+01:00",
        },
        cwd,
      ),
    ).toEqual({ version: "v5-dev", branch: "weaver", commit: sha, date: "2026-12-24T10:30:00.000Z" });
  });

  it("reads the local branch and full SHA, with the actual build time instead of the commit date", () => {
    checkout();
    const before = Date.now();
    const info = readBuildInfo({}, cwd);
    expect(info.branch).toBe("build-test");
    expect(info.commit).toBe(git("rev-parse", "HEAD"));
    expect(Date.parse(info.date)).toBeGreaterThanOrEqual(before);
    expect(Date.parse(info.date)).toBeLessThanOrEqual(Date.now());
    expect(info.date).toMatch(/Z$/);
    expect(
      readBuildInfo(
        { FRED_BUILD_BRANCH: "image-branch", FRED_BUILD_COMMIT: sha, FRED_BUILD_DATE: "2026-12-24T10:30:00Z" },
        cwd,
      ),
    ).toEqual({ version: null, branch: "image-branch", commit: sha, date: "2026-12-24T10:30:00.000Z" });
  });

  it("does not invent a branch for a detached checkout", () => {
    checkout();
    git("checkout", "--detach", "HEAD");
    const info = readBuildInfo({}, cwd);
    expect(info.branch).toBeNull();
    expect(info.commit).toBe(git("rev-parse", "HEAD"));
  });

  it("does not fail when the git executable is absent", () => {
    checkout();
    vi.stubEnv("PATH", join(cwd, "no-executables"));
    expect(readBuildInfo({}, cwd)).toEqual({ version: null, branch: null, commit: null, date: null });
  });

  it("does not fabricate missing or invalid values from partial image arguments", () => {
    expect(readBuildInfo({ FRED_BUILD_BRANCH: "weaver" }, cwd)).toEqual({
      version: null,
      branch: "weaver",
      commit: null,
      date: null,
    });
    for (const date of ["not-a-date", "2026-12-24T10:30:00"]) {
      expect(readBuildInfo({ FRED_BUILD_COMMIT: "1234567", FRED_BUILD_DATE: date }, cwd)).toEqual({
        version: null,
        branch: null,
        commit: null,
        date: null,
      });
    }
  });
});

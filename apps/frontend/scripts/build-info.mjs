// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

/** Resolve once in Vite, never from the browser or the container's runtime environment. */
export function readBuildInfo(env = process.env, cwd = fileURLToPath(new URL("..", import.meta.url))) {
  const git = (...args) => {
    try {
      return (
        execFileSync("git", args, {
          cwd,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
          timeout: 1000,
        }).trim() || null
      );
    } catch {
      return null;
    }
  };
  const branch = env.FRED_BUILD_BRANCH?.trim() || git("symbolic-ref", "--short", "HEAD");
  const commit = env.FRED_BUILD_COMMIT?.trim() || git("rev-parse", "--verify", "HEAD");
  const date = env.FRED_BUILD_DATE?.trim() || (commit ? new Date().toISOString() : null);
  return {
    version: env.FRED_BUILD_VERSION?.trim() || null,
    branch,
    commit: /^[a-f0-9]{40}$/i.test(commit ?? "") ? commit : null,
    date:
      date && /(?:Z|[+-]\d{2}:\d{2})$/i.test(date) && Number.isFinite(Date.parse(date))
        ? new Date(date).toISOString()
        : null,
  };
}

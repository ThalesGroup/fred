// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { normalizeApiError } from "@core/errors/normalizeApiError";
import { useProcessGetProjectQuery } from "../../../slices/controlPlane/controlPlaneApiEnhancements";

/**
 * Whether a project follows a process: its overview exists only then, and it is
 * the project's landing page. `hasProcess` stays undefined until the server
 * answered; a failed lookup is `settled` without a process.
 */
export function useProjectHasProcess(projectId: string | undefined): { hasProcess?: boolean; settled: boolean } {
  const query = useProcessGetProjectQuery({ spaceId: projectId ?? "" }, { skip: !projectId });
  if (query.currentData) return { hasProcess: true, settled: true };
  if (query.isError && normalizeApiError(query.error).status === 404) return { hasProcess: false, settled: true };
  return { settled: query.isError };
}

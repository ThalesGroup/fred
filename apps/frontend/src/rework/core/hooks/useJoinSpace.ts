// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useState } from "react";
import { useJoinTeamMutation } from "../../../slices/controlPlane/controlPlaneApiEnhancements";

/** Join an open team or project from its card; `failed` stays set until the next attempt. */
export function useJoinSpace(id: string, onJoined?: () => void) {
  const [join, joining] = useJoinTeamMutation();
  const [failed, setFailed] = useState(false);
  const submit = async () => {
    setFailed(false);
    try {
      await join({ id }).unwrap();
      onJoined?.();
    } catch {
      setFailed(true);
    }
  };
  return { join: submit, joining: joining.isLoading, failed };
}

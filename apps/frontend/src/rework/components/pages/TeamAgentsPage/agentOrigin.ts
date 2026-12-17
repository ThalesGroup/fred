// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import type { ChipProps } from "@shared/atoms/Chip/Chip";
import type { MySpace } from "../../../../slices/controlPlane/controlPlaneOpenApi";

/** One container role per space kind, shared by every agent origin chip (Agents page, process views). */
export const AGENT_ORIGIN_COLORS: Partial<Record<MySpace["kind"], Exclude<ChipProps["color"], "success">>> = {
  organization: "primary",
  team: "tertiary",
  project: "secondary",
};

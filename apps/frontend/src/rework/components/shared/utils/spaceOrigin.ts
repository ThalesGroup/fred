// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import type { ChipProps } from "@shared/atoms/Chip/Chip";
import type { IconType } from "./Type";
import type { MySpace } from "../../../../slices/controlPlane/controlPlaneOpenApi";

export type ResourceOrigin = Pick<MySpace, "name" | "kind">;

/** Stable theme roles for resource origins and their navigation filters. */
export const SPACE_ORIGIN_COLORS: Partial<Record<MySpace["kind"], Exclude<ChipProps["color"], "success">>> = {
  organization: "primary",
  team: "tertiary",
  project: "secondary",
};

export const SPACE_ORIGIN_ICONS: Record<MySpace["kind"], IconType> = {
  organization: "domain",
  team: "groups",
  project: "folder",
  personal: "person",
};

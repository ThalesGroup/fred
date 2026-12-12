// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// The `document_organization` capability's UI half: the approval cards shown
// when an agent asks to create a folder or save a document in its space.

import type { CapabilityUiPlugin } from "../types";
import { DocumentActionReview } from "./DocumentActionReview";

const card = (action: "save" | "create") => ({
  Component: DocumentActionReview,
  presentation: {
    titleKey: `capability.document_organization.approval.${action}Title`,
    questionKey: `capability.document_organization.approval.${action}Question`,
    choiceLabelKeys: {
      proceed: `capability.document_organization.approval.${action}Accept`,
      cancel: "capability.document_organization.approval.decline",
    },
  },
});

export const documentOrganizationCapability: CapabilityUiPlugin = {
  id: "document_organization",
  hitlRenderers: {
    create_folder: card("create"),
    save_to_folder: card("save"),
  },
};

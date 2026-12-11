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

// The `project_process` capability's UI half: the approval card shown when an
// agent asks to link a document to a deliverable of the project's process.

import type { CapabilityUiPlugin } from "../types";
import { DeliverableLinkReview } from "./DeliverableLinkReview";

export const projectProcessCapability: CapabilityUiPlugin = {
  id: "project_process",
  hitlRenderers: {
    propose_deliverable_link: {
      Component: DeliverableLinkReview,
      presentation: {
        titleKey: "capability.project_process.approval.title",
        questionKey: "capability.project_process.approval.question",
        choiceLabelKeys: {
          proceed: "capability.project_process.approval.accept",
          cancel: "capability.project_process.approval.decline",
        },
      },
    },
  },
};

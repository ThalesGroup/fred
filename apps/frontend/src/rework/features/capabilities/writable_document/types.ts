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

/** A document reference in fork history, or a full snapshot from a live tool. */
export interface WritableDocumentCardData {
  type: "writable_document";
  /** Stable id of the document (one per collaborative document in the session). */
  document_id: string;
  /** Human title shown on the card, the tab, and the pane header. */
  title: string;
  /** ISO timestamp of this write — the freshness key that drives merge + remount. */
  updated_at: string;
  /** Who produced this snapshot: an agent write or a user edit. */
  updated_by: "agent" | "user";
}

export interface WritableDocumentPartData extends WritableDocumentCardData {
  content_md: string;
}

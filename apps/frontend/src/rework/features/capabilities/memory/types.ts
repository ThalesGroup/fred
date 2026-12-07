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

export const CAPABILITY_ID = "memory";

/** The `memory_note` chat part (`MemoryNotePart` in fred-capability-memory). */
export interface MemoryNotePartData {
  type: "memory_note";
  /** The note; for a proposal, the note it targets (none for a new note). */
  note_id: string | null;
  content: string;
  action: "remembered" | "edited" | "forgotten" | "proposed";
  /** For an edit: the text it replaces, which the card can restore. */
  previous_content?: string | null;
  /** For a change the person could only propose: an editor decides on it. */
  proposal_id?: string | null;
  proposal_kind?: "remember" | "edit" | "forget" | null;
}

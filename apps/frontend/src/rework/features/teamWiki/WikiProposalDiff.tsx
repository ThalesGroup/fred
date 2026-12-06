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

import { useMemo } from "react";
import { lineDiff } from "./lineDiff";
import styles from "./WikiProposalDiff.module.css";

/** Full, escaped source: the same inspection in chat and in the Wiki queue. */
export function WikiProposalDiff({ before, after }: { before: string; after: string }) {
  const lines = useMemo(() => lineDiff(before, after), [before, after]);
  return (
    <pre className={styles.diff}>
      {lines.map((line, index) => (
        <span key={index} className={styles[line.op]}>
          {line.op === "added" ? "+ " : line.op === "removed" ? "- " : "  "}
          {line.text || " "}
          {"\n"}
        </span>
      ))}
    </pre>
  );
}

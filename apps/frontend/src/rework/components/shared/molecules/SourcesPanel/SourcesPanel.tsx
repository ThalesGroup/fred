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

import { useState } from "react";
import type { Source } from "@rework/types/conversation";
import { SourceCard } from "./SourceCard/SourceCard";
import { SourceDetailModal } from "./SourceDetailModal/SourceDetailModal";
import styles from "./SourcesPanel.module.css";

interface SourcesPanelProps {
  sources: Source[];
  readOnly?: boolean;
  selectedId?: string | null;
  onSelect?: (id: string | null) => void;
}

export function SourcesPanel({ sources, selectedId, onSelect, readOnly = false }: SourcesPanelProps) {
  const [expanded, setExpanded] = useState(true);
  const [localSelectedId, setLocalSelectedId] = useState<string | null>(null);
  const select = onSelect ?? setLocalSelectedId;
  const activeId = onSelect ? selectedId : localSelectedId;
  const selectedIndex = sources.findIndex((source) => source.id === activeId);
  const selected = sources[selectedIndex];
  const isExpanded = expanded || !!selected;

  if (sources.length === 0) return null;

  return (
    <div className={styles.root}>
      <button className={styles.toggle} onClick={() => setExpanded((v) => !v)} aria-expanded={isExpanded}>
        <span className={`${styles.chevron} ${isExpanded ? styles.chevronOpen : ""}`}>›</span>
        <span className={styles.heading}>Sources</span>
        <span className={styles.count}>({sources.length})</span>
      </button>

      {isExpanded && (
        <div className={styles.list}>
          {sources.map((src, i) => (
            <SourceCard
              key={src.id}
              source={src}
              index={i + 1}
              active={selectedIndex === i}
              onSelect={readOnly ? undefined : (s) => select(s.id)}
            />
          ))}
        </div>
      )}

      {!readOnly && selected && (
        <SourceDetailModal source={selected} index={selectedIndex + 1} onClose={() => select(null)} />
      )}
    </div>
  );
}

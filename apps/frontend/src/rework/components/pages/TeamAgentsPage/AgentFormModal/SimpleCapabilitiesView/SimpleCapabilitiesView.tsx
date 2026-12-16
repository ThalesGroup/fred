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

import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { CapabilityCatalogEntry } from "../../../../../../slices/runtime/runtimeOpenApi";
import { CapabilityCard } from "../CapabilityCard/CapabilityCard.tsx";
import { ToolPackCard } from "../ToolPackCard/ToolPackCard.tsx";
import {
  applyPackToggle,
  derivePackChecked,
  isPackSelectable,
  type CapabilitySelectionState,
} from "../toolPackLogic.ts";
import { TOOL_PACK_SECTIONS, type ToolPack } from "../toolPacks.ts";
import styles from "./SimpleCapabilitiesView.module.css";

interface SimpleCapabilitiesViewProps {
  /** Team's admin-enabled capability ids (from the template's available_capabilities). */
  availableIds: ReadonlySet<string>;
  /** Template's own supports_capabilities (unfiltered by team grants). False: no
   *  packs to pick, the agent's included capabilities are listed instead. */
  supportsCapabilities: boolean;
  /** Capabilities included with an agent that offers no free selection. */
  managedCapabilities?: readonly CapabilityCatalogEntry[];
  includedCapabilities?: readonly CapabilityCatalogEntry[];
  /** Config UI shown inside one included capability's card. */
  renderIncludedOptions?: (capability: CapabilityCatalogEntry) => ReactNode;
  requiredIds?: ReadonlySet<string>;
  selection: CapabilitySelectionState;
  disabled: boolean;
  onSelectionChange: (next: CapabilitySelectionState) => void;
  /** Optional per-pack options UI (e.g. the PowerPoint template upload), shown
   *  inside the card while the pack is active. Returns `undefined` for packs
   *  with nothing to configure. */
  renderPackOptions?: (pack: ToolPack) => ReactNode;
}

/**
 * The Simple capabilities view (#2220): sections of "capability pack" cards
 * that bundle related capabilities behind one switch, so a non-technical user
 * enables a coherent feature without reasoning about individual capabilities.
 * A pure presentation layer over the form's existing capability selection —
 * see `toolPackLogic.ts` for the derive/toggle rules. An agent without free
 * selection gets no capability packs: its included capabilities are listed,
 * always on and configurable.
 */
export function SimpleCapabilitiesView({
  availableIds,
  supportsCapabilities,
  includedCapabilities = [],
  managedCapabilities = [],
  requiredIds = new Set(),
  renderIncludedOptions,
  selection,
  disabled,
  onSelectionChange,
  renderPackOptions,
}: SimpleCapabilitiesViewProps) {
  const { t } = useTranslation();
  const activeIds = new Set(selection.selectedCapabilityIds);
  const selectableIds = new Set([...availableIds].filter((id) => !requiredIds.has(id)));
  const included = supportsCapabilities
    ? includedCapabilities.filter((capability) => requiredIds.has(capability.id))
    : includedCapabilities;
  const sections = TOOL_PACK_SECTIONS;
  const documentPacks = sections.flatMap((section) => section.packs).filter((pack) => pack.documentSource);

  return (
    <div className={styles.view}>
      {sections.map((section) => {
        if (section.packs.length > 0 && !supportsCapabilities) return null;
        // A pack the admin has opened nothing for is a dead switch; drop it,
        // and drop a section left with none rather than print a bare heading.
        // An agent still carrying a withdrawn capability is not left
        // unexplained: the form's suspension banner names it.
        const visiblePacks = section.packs.filter((pack) => isPackSelectable(pack, selectableIds));
        if (visiblePacks.length === 0) return null;

        return (
          <section key={section.id} className={styles.section}>
            <h3 className={styles.sectionHeader}>{t(section.titleKey)}</h3>
            <ul className={styles.packList}>
              {visiblePacks.map((pack) => (
                <ToolPackCard
                  key={pack.id}
                  pack={pack}
                  checked={derivePackChecked(pack, selection, selectableIds)}
                  disabled={disabled}
                  availableIds={availableIds}
                  activeIds={activeIds}
                  onToggle={(nextOn) =>
                    onSelectionChange(applyPackToggle(pack, nextOn, selection, selectableIds, documentPacks))
                  }
                  options={renderPackOptions?.(pack)}
                />
              ))}
            </ul>
          </section>
        );
      })}
      {supportsCapabilities && managedCapabilities.length > 0 && (
        <section className={styles.section}>
          <h3 className={styles.sectionHeader}>{t("rework.mcp.title")}</h3>
          <ul className={styles.packList}>
            {managedCapabilities.map((capability) => (
              <CapabilityCard
                key={capability.id}
                name={capability.name}
                description={capability.description}
                checked={activeIds.has(capability.id)}
                disabled={disabled}
                onToggle={() =>
                  onSelectionChange({
                    ...selection,
                    selectedCapabilityIds: activeIds.has(capability.id)
                      ? selection.selectedCapabilityIds.filter((id) => id !== capability.id)
                      : [...selection.selectedCapabilityIds, capability.id],
                  })
                }
              />
            ))}
          </ul>
        </section>
      )}
      {included.length > 0 ? (
        <section className={styles.section}>
          <h3 className={styles.sectionHeader}>
            {t(
              supportsCapabilities
                ? "rework.teams.formAgent.capabilities.required"
                : "rework.teams.formAgent.capabilities.builtIn.section",
            )}
          </h3>
          <ul className={styles.packList}>
            {included.map((capability) => (
              <CapabilityCard
                key={capability.id}
                name={
                  capability.id.startsWith("managed-mcp:")
                    ? capability.name
                    : t(capability.name, { defaultValue: capability.name })
                }
                description={
                  capability.id.startsWith("managed-mcp:")
                    ? capability.description
                    : t(capability.description, { defaultValue: capability.description })
                }
                included
                required={supportsCapabilities}
                subForm={renderIncludedOptions?.(capability)}
              />
            ))}
          </ul>
        </section>
      ) : !supportsCapabilities ? (
        <p className={styles.emptyState}>{t("rework.teams.formAgent.capabilities.builtIn.none")}</p>
      ) : null}
    </div>
  );
}

// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useTranslation } from "react-i18next";
import AgentCard from "@shared/organisms/AgentCard/AgentCard";
import SearchLauncher from "@rework/features/globalSearch/SearchLauncher";
import type { HomeAgent } from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import CompactAgentCard from "./CompactAgentCard";
import SectionMarker from "../SectionMarker/SectionMarker";
import section from "../HomeSection.module.scss";
import styles from "./RecentAgents.module.scss";

const noop = () => undefined;

/** Server-filtered launchers: retained conversations first, then accessible suggestions. */
export default function RecentAgents({
  agents = [],
  variant = "compact",
}: {
  agents?: HomeAgent[];
  variant?: "compact" | "detailed";
}) {
  const { t } = useTranslation();
  if (!agents.length && variant === "compact") return null;
  if (variant === "compact") {
    const title = t("rework.home.recentAgents.title");
    return (
      <section className={styles.section} aria-label={title}>
        <div className={section.head}>
          <h2 className={section.title}>{title}</h2>
        </div>
        <div className={styles.row}>
          {agents.slice(0, 6).map((agent) => (
            <CompactAgentCard key={agent.agent_instance_id} agent={agent} />
          ))}
        </div>
      </section>
    );
  }
  const title = t("rework.home.recentAgents.suggestedTitle");
  return (
    <section className={styles.section} data-variant={variant} aria-label={title}>
      <div className={styles.head}>
        <div className={styles.heading}>
          <SectionMarker />
          <h2 className={styles.title}>{title}</h2>
        </div>
        <SearchLauncher />
      </div>
      <div className={styles.grid}>
        {agents.slice(0, 6).map((agent) => (
          // Presentation adapter for the existing card. The server only returns enabled, ready agents.
          <AgentCard
            key={agent.agent_instance_id}
            instance={{ ...agent, status: "enabled" as const }}
            teamId={agent.space_id}
            canManageAgents={false}
            onEdit={noop}
            onToggleEnabled={noop}
            onDuplicate={noop}
            onCopyTo={noop}
            onDelete={noop}
          />
        ))}
      </div>
    </section>
  );
}

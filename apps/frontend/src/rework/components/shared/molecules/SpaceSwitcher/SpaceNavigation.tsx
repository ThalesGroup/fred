// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useCallback, useRef, useState } from "react";
import { Link, type LinkProps } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { TOUR_ANCHORS } from "@rework/features/onboarding/tourAnchors";
import { useClickOutside } from "@shared/hooks/UseClickOutside";
import MenuPopover from "@shared/molecules/MenuPopover/MenuPopover";
import NavigationMenuItem from "@shared/molecules/NavigationMenu/NavigationMenuItem/NavigationMenuItem";
import SearchInput from "@shared/molecules/SearchInput/SearchInput";
import SpaceHeader, { type SpaceHeaderProps } from "@shared/molecules/SpaceHeader/SpaceHeader";
import Icon from "@shared/atoms/Icon/Icon";
import type { MySpace } from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import styles from "./SpaceSwitcher.module.scss";

const spaceIcons = { team: "groups", project: "folder", organization: "domain", personal: "person" } as const;

export type SpaceSwitcherProps = {
  onHome?: boolean;
  spaceId?: string;
  identity?: Pick<SpaceHeaderProps, "title" | "action" | "tourAnchor">;
};
type Props = SpaceSwitcherProps & {
  spaces: MySpace[];
  openPersonal?: () => void;
  busy: boolean;
};

/** Home shows the same shortcuts as the dropdown, without its trigger or listeners. */
export default function SpaceNavigation(props: Props) {
  const { t } = useTranslation();
  if (!props.onHome) return <SpaceDropdown {...props} />;
  return (
    <div className={styles.home} data-home-spaces data-tour={TOUR_ANCHORS.navHome}>
      <SpaceHeader title={t("rework.home.spaces.title")} />
      <SpaceShortcuts {...props} />
    </div>
  );
}

function SpaceDropdown({ identity, ...props }: Props) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useClickOutside(container, close);

  const current = props.spaces.find((space) => space.id === props.spaceId);
  const parent = current?.kind === "project" ? props.spaces.find((space) => space.id === current.parent_id) : undefined;
  const shortcuts = <SpaceShortcuts {...props} close={close} />;
  const name = current?.kind === "personal" ? t("rework.home.personalSpace") : current?.name || identity?.title;
  return (
    <div data-tour={identity?.tourAnchor} className={styles.root}>
      <div
        className={styles.select}
        ref={container}
        onBlur={(event) => {
          if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) close();
        }}
        onKeyDown={(event) => {
          if (open && event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            close();
            trigger.current?.focus();
          }
        }}
      >
        <SpaceHeader
          tourAnchor={TOUR_ANCHORS.navHome}
          title={name || t("rework.home.spaces.choose")}
          eyebrow={parent?.name}
          leading={current && <Icon category="outlined" type={spaceIcons[current.kind]} />}
          menu={{
            open,
            onToggle: () => setOpen((value) => !value),
            ref: trigger,
            disclosureLabel: name ? t("rework.home.spaces.switch", { name }) : t("rework.home.spaces.choose"),
          }}
        />
        {open && (
          <div className={styles.dropdown} data-tour={TOUR_ANCHORS.spaceMenu}>
            <MenuPopover
              role="navigation"
              aria-label={t("rework.home.spaces.title")}
              className={styles.menu}
              groups={[[shortcuts]]}
            />
          </div>
        )}
      </div>
      {identity?.action}
    </div>
  );
}

function SpaceShortcuts({ spaces, spaceId, busy, openPersonal, onHome, close }: Props & { close?: () => void }) {
  const { t } = useTranslation();
  // Re-selecting the active space must preserve the open page and any draft.
  function spaceLink(id: string): LinkProps {
    const to = `/team/${id}`;
    if (id !== spaceId) return { to };
    return {
      to,
      "aria-current": "true",
      onClick(event) {
        event.preventDefault();
        close?.();
      },
    };
  }

  const organization = spaces.find((space) => space.kind === "organization");
  const teams = spaces.filter((space) => space.kind === "team");
  const projects = spaces.filter((space) => space.kind === "project");
  return (
    <fieldset className={styles.shortcuts} disabled={busy} aria-label={t("rework.home.spaces.title")}>
      {!onHome && (
        <NavigationMenuItem
          type="link"
          icon={{ category: "outlined", type: "home" }}
          label={t("rework.mainNav.home")}
          linkProps={{ to: "/home" }}
        />
      )}
      {openPersonal && (
        <NavigationMenuItem
          type="button"
          icon={{ category: "outlined", type: "person" }}
          label={t("rework.home.personalSpace")}
          selected={spaces.some((space) => space.id === spaceId && space.kind === "personal")}
          onClick={() => {
            close?.();
            openPersonal();
          }}
        />
      )}
      <SpaceGroup kind="team" spaces={teams} spaceLink={spaceLink} />
      {projects.length > 0 && <SpaceGroup kind="project" spaces={projects} teams={teams} spaceLink={spaceLink} />}
      {organization && (
        <NavigationMenuItem
          icon={{ category: "outlined", type: "domain" }}
          label={organization.name}
          type="link"
          linkProps={spaceLink(organization.id)}
        />
      )}
    </fieldset>
  );
}

type GroupProps = {
  kind: "team" | "project";
  spaces: MySpace[];
  teams?: MySpace[];
  spaceLink: (id: string) => LinkProps;
};

function SpaceGroup({ kind, spaces, teams, spaceLink }: GroupProps) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const [search, setSearch] = useState("");
  const label = t(kind === "team" ? "rework.home.spaces.teams" : "rework.home.spaces.projects");
  const placeholder = t("rework.home.spaces.search");
  const results = expanded ? matchingSpaces(spaces, search, teams) : [];
  return (
    <>
      <NavigationMenuItem
        type="button"
        label={label}
        icon={{ category: "outlined", type: spaceIcons[kind] }}
        trailingBadge={<Icon category="outlined" type={expanded ? "expand_less" : "expand_more"} />}
        selected={false}
        expanded={expanded}
        onClick={() => {
          setExpanded(!expanded);
          setSearch("");
        }}
      />
      {expanded && (
        <div role="group" aria-label={label} className={styles.results}>
          {(spaces.length > 1 || search) && (
            <SearchInput
              size="xs"
              value={search}
              onChange={setSearch}
              placeholder={placeholder}
              ariaLabel={`${placeholder} · ${label}`}
              clearAriaLabel={t("rework.helpCenter.search.clearAriaLabel")}
            />
          )}
          {results.map((space) => (
            <Link key={space.id} {...spaceLink(space.id)} className={styles.result} aria-label={space.label}>
              {space.parent && <small>{space.parent}</small>}
              {space.name}
            </Link>
          ))}
          {!results.length && (
            <span role="status">
              {!spaces.length ? t("rework.home.spaces.noTeams") : t("rework.home.search.empty")}
            </span>
          )}
        </div>
      )}
    </>
  );
}

function matchingSpaces(spaces: MySpace[], search: string, teams?: MySpace[]) {
  const query = search.trim().toLocaleLowerCase();
  const parents = teams && new Map(teams.map((team) => [team.id, team.name]));
  return spaces
    .map(({ id, name, parent_id }) => {
      const parent = parents?.get(parent_id);
      return { id, name, parent, label: parent ? `${parent} / ${name}` : name };
    })
    .filter((space) => space.label.toLocaleLowerCase().includes(query))
    .sort((a, b) => a.label.localeCompare(b.label));
}

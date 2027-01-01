import { isSelectableWorkspace } from "@core/utils/resourceScope";
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { createContext, useContext, useEffect, useMemo, useState, type PropsWithChildren } from "react";
import { useTranslation } from "react-i18next";
import {
  useMySpacesQuery,
  useMarketplacesQuery,
  useAccessEventsQuery,
} from "../../../slices/controlPlane/controlPlaneApiEnhancements";
import { sessionQueryArgs } from "../../../slices/controlPlane/controlPlaneApi";
import { KeyCloakService } from "../../../security/KeycloakService";
import { accessRefreshOptions, crossSessionRefreshOptions, useRefetchOnWindowFocus } from "./crossSessionRefresh";
import { getTeamRecency } from "@shared/utils/teamRecency";

const workingKey = () => `working.organization:${KeyCloakService.GetSessionIdentity()}`;

// Keep a manual switch on reload, but follow a new match on the next sign-in.
export function preferSsoOrganization(id: string) {
  const key = workingKey();
  try {
    if (sessionStorage.getItem(key + ":sso") !== id) {
      sessionStorage.setItem(key, id);
      sessionStorage.setItem(key + ":sso", id);
    }
  } catch {
    // The usual membership fallback remains available without browser storage.
  }
}

/** One navigation preference per identity and tab. Memberships remain server-owned. */
function useSelection() {
  const { t } = useTranslation();
  const memberships = useMySpacesQuery(undefined, {
    ...accessRefreshOptions(false),
    refetchOnMountOrArgChange: true,
  });
  const marketplaces = useMarketplacesQuery(sessionQueryArgs({}), crossSessionRefreshOptions(false));
  useRefetchOnWindowFocus(memberships.refetch, false, true, 120);
  useRefetchOnWindowFocus(marketplaces.refetch, false);
  const storageKey = workingKey();
  const [selectedId, setSelectedId] = useState<string | undefined>(() => {
    try {
      return sessionStorage.getItem(storageKey) ?? undefined;
    } catch {
      return undefined;
    }
  });
  const organizations = useMemo(() => {
    const choices = new Map<string, { id: string; name: string }>();
    if (memberships.isError) return [];
    const spaces = memberships.currentData ?? [];
    for (const space of spaces) {
      if (space.kind === "organization") choices.set(space.id, { id: space.id, name: space.name });
    }
    // Participation in a catalogue does not grant access to its organization's content.
    if (!marketplaces.isError) {
      for (const catalogue of marketplaces.currentData?.items ?? [])
        choices.set(catalogue.space_id, { id: catalogue.space_id, name: catalogue.name });
    }
    for (const space of spaces) {
      if (!choices.has(space.organization_id))
        choices.set(space.organization_id, {
          id: space.organization_id,
          name: t("rework.home.organizationOf", { name: space.name }),
        });
    }
    return [...choices.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  }, [memberships.currentData, memberships.isError, marketplaces.currentData, marketplaces.isError, t]);
  const loading = memberships.isLoading || marketplaces.isLoading;
  const error = memberships.error;
  // A new tab resumes the last visited organization's context when no explicit
  // tab preference exists. History can only select a current membership.
  const recentOrganizationId = useMemo(() => {
    const recency = getTeamRecency();
    return memberships.currentData
      ?.filter((space) => isSelectableWorkspace(space) && recency[space.id] > 0)
      .sort((a, b) => recency[b.id] - recency[a.id])[0]?.organization_id;
  }, [memberships.currentData]);
  // A revoked preference never silently changes the organization of subsequent writes.
  const organization =
    !loading && !error
      ? (organizations.find((item) => item.id === selectedId) ??
        (selectedId ? undefined : (organizations.find((item) => item.id === recentOrganizationId) ?? organizations[0])))
      : undefined;
  const organizationId = organization?.id;
  useEffect(() => {
    if (!organizationId) return;
    setSelectedId(organizationId);
    try {
      sessionStorage.setItem(storageKey, organizationId);
    } catch {
      // Storage may be disabled; the current tab still has a valid in-memory choice.
    }
  }, [organizationId, storageKey]);
  const selectOrganization = (id: string) => {
    if (loading || error || !organizations.some((item) => item.id === id)) return false;
    setSelectedId(id);
    return true;
  };
  return { organizationId, organization, organizations, selectOrganization, loading, error, memberships, marketplaces };
}

const WorkingOrganizationContext = createContext<ReturnType<typeof useSelection> | null>(null);

export function WorkingOrganizationProvider({ children }: PropsWithChildren) {
  return <SessionOrganization key={KeyCloakService.GetSessionIdentity()}>{children}</SessionOrganization>;
}

function SessionOrganization({ children }: PropsWithChildren) {
  const context = useSelection();
  const spaces = context.memberships.currentData;
  // Older servers omit grouped permissions. Accounts with no spaces can still gain a role.
  const supportsEvents = spaces && (spaces.length === 0 || spaces.some((space) => space.permissions !== undefined));
  useAccessEventsQuery(undefined, { skip: !supportsEvents });
  return <WorkingOrganizationContext.Provider value={context}>{children}</WorkingOrganizationContext.Provider>;
}

/** For surfaces that also render before admission, outside the provider. */
export function useOptionalWorkingOrganization() {
  return useContext(WorkingOrganizationContext);
}

export function useWorkingOrganization() {
  const context = useContext(WorkingOrganizationContext);
  if (!context) throw new Error("Working organization provider missing");
  return context;
}

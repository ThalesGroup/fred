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

import { useConversationTraceAccess } from "@core/hooks/useConversationTraceAccess";
import { useOrganizationOwner } from "@core/hooks/useOrganizationOwner";
import { useManagerPlatformAdmin } from "@core/hooks/useManagerPlatformAdmin";
import { useTranslation } from "react-i18next";
import ServiceNotice from "@shared/molecules/ServiceNotice/ServiceNotice";
import Button from "@shared/atoms/Button/Button";
import { Navigate } from "react-router-dom";

/** Each retained surface uses its existing platform or organization authority. */
export type ProtectedRequirement = "admin" | "features" | "conversationTraces" | "conversationTraceSettings";
export type ProtectedCapabilities = {
  canManageFeatures: boolean;
  canManageConversationTraces: boolean;
  canConfigureConversationTraces: boolean;
};

export function isProtectedAllowed(
  requires: Exclude<ProtectedRequirement, "admin">,
  capabilities: ProtectedCapabilities,
): boolean {
  if (requires === "conversationTraces") return capabilities.canManageConversationTraces;
  if (requires === "conversationTraceSettings") return capabilities.canConfigureConversationTraces;
  return capabilities.canManageFeatures;
}

interface ProtectedProps {
  requires: ProtectedRequirement;
  children: React.ReactNode;
}

export const Protected = ({ children, requires }: ProtectedProps) =>
  requires === "admin" ? (
    <PlatformAdminGuard>{children}</PlatformAdminGuard>
  ) : requires === "features" ? (
    <OrganizationFeaturesGuard>{children}</OrganizationFeaturesGuard>
  ) : (
    <ConversationTraceGuard requires={requires}>{children}</ConversationTraceGuard>
  );

function OrganizationFeaturesGuard({ children }: { children: React.ReactNode }) {
  const access = useOrganizationOwner();
  if (access.isLoading || (access.isFetching && !access.currentData)) return null;
  if (!access.isOwner) return <Navigate to="/unauthorized" replace />;
  return <>{children}</>;
}

function ConversationTraceGuard({ children, requires }: ProtectedProps) {
  const access = useConversationTraceAccess();
  if (access.isLoading) return null;
  if (!(requires === "conversationTraces" ? access.canRead : access.canManage))
    return <Navigate to="/unauthorized" replace />;
  return <>{children}</>;
}

function PlatformAdminGuard({ children }: { children: React.ReactNode }) {
  const access = useManagerPlatformAdmin();
  const { t } = useTranslation();
  if (access.isLoading || (access.isFetching && !access.currentData)) return null;
  if (access.isError || access.error || !access.currentData)
    return (
      <ServiceNotice
        title={t("rework.manager.unavailable")}
        action={
          <Button color="primary" size="medium" variant="outlined" onClick={() => void access.refetch()}>
            {t("rework.provisioning.retryAuthority")}
          </Button>
        }
      />
    );
  if (!access.isAdmin) return <Navigate to="/unauthorized" replace />;
  return <>{children}</>;
}

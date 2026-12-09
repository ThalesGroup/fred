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

import { controlPlaneApi } from "../../../../slices/controlPlane/controlPlaneOpenApi";
import { isSessionMissingError } from "../../../../slices/controlPlane/sessionDetailsReducer";
import {
  crossSessionRefreshOptions,
  FORK_REFRESH_INTERVAL_MS,
  useRefetchOnWindowFocus,
} from "@core/hooks/crossSessionRefresh";

const sessionDetails = controlPlaneApi.endpoints.getTeamSessionControlPlaneV1TeamsTeamIdSessionsSessionIdGet;

export function useConversationAvailability(
  teamId: string,
  agentInstanceId: string,
  sessionId: string | null,
  locallyCreated: boolean,
) {
  const skip = !teamId || !sessionId;
  const args = { teamId, sessionId: sessionId ?? "" };
  const { currentData, error, isError } = sessionDetails.useQueryState(args, { skip });
  // The URL can already point at the local session while creation is in flight.
  const awaitingLocalSession = locallyCreated && !currentData;
  const sessionNotFound = !skip && !awaitingLocalSession && isSessionMissingError(error);
  const forkStatus = currentData?.fork_status;
  const refreshOptions = crossSessionRefreshOptions(skip);
  const { refetch } = sessionDetails.useQuerySubscription(args, {
    ...refreshOptions,
    pollingInterval: sessionNotFound
      ? 0
      : forkStatus === "preparing"
        ? FORK_REFRESH_INTERVAL_MS
        : refreshOptions.pollingInterval,
  });
  useRefetchOnWindowFocus(refetch, skip || sessionNotFound);
  const sessionData = sessionNotFound ? undefined : currentData;
  const sessionUnavailable = Boolean(!skip && isError && !sessionNotFound && !sessionData && !locallyCreated);
  const isReadOnly = sessionData?.agent_deleted === true;
  const executionDisabled =
    isReadOnly ||
    sessionNotFound ||
    sessionUnavailable ||
    forkStatus === "preparing" ||
    forkStatus === "failed" ||
    Boolean(sessionId && (sessionData ? sessionData.agent_instance_id !== agentInstanceId : !locallyCreated));
  return {
    sessionData,
    hasCachedSessionDetails: Boolean(currentData),
    isReadOnly,
    executionDisabled,
    sessionNotFound,
    sessionUnavailable,
    refetchSession: () => {
      if (!skip && !sessionNotFound) void refetch();
    },
  };
}

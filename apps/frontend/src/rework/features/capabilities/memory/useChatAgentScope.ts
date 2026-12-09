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

import { useParams } from "react-router-dom";
import { resolveAgentSpace } from "../../../components/pages/TeamAgentsPage/weaverAgents";
import { isAccessRefusal } from "../../../components/pages/ManagedChatPage/useConversationAvailability";
import { useGetSessionQuery, useMySpacesQuery } from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import { useMountSessionId, useOpenSessionId } from "../useOpenSessionId";

/** Memory stays in the session's recorded agent space even after the agent is disabled. */
export function useChatAgentScope(draftAgentSpaceId?: string): {
  spaceId?: string;
  agentInstanceId?: string;
  readOnly: boolean;
  isError: boolean;
  refetch: () => unknown;
} {
  const { teamId, agentInstanceId } = useParams<{ teamId: string; agentInstanceId: string }>();
  const sessionId = useMountSessionId();
  const openSessionId = useOpenSessionId();
  const memberships = useMySpacesQuery();
  const chatSpaceId = resolveAgentSpace(memberships.currentData, teamId)?.id;
  // Share the chat's session cache without adding per-card refreshes.
  const session = useGetSessionQuery(
    { spaceId: chatSpaceId ?? "", sessionId },
    { skip: !chatSpaceId || !agentInstanceId || !sessionId },
  );
  const data = session.currentData;
  const matches = data?.space_id === chatSpaceId && data?.agent_instance_id === agentInstanceId;
  // Before the first message, the chat already resolved the instance through Control Plane.
  // An existing session never falls back to this draft scope, including on refusal.
  const spaceId = !openSessionId
    ? draftAgentSpaceId
    : sessionId && matches && !isAccessRefusal(session.error)
      ? data?.agent_space_id
      : undefined;
  return {
    spaceId: spaceId ?? undefined,
    agentInstanceId,
    isError: Boolean(sessionId && session.isError),
    refetch: session.refetch,
    readOnly: !spaceId || spaceId !== chatSpaceId || Boolean(openSessionId && data?.parent_session_id),
  };
}

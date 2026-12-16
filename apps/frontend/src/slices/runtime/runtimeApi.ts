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

import { createApi } from "@reduxjs/toolkit/query/react";
import { createDynamicBaseQuery } from "../../common/dynamicBaseQuery";
import { createCapabilityBaseQuery } from "../../common/capabilityBaseQuery";

const staticRuntimeQuery = createDynamicBaseQuery();
const generatedOAuthPrefix = "/pod/v1/agents/mcp-oauth/";

export function mcpOAuthRuntimeKey(teamId: string, agentInstanceId: string): string {
  return `mcp-oauth/${teamId}/${agentInstanceId}`;
}

export const runtimeApi = createApi({
  reducerPath: "runtimeApi",
  baseQuery: (args, api, options) => {
    if (typeof args !== "string" && args.url.startsWith(generatedOAuthPrefix)) {
      const { team_id: teamId, agent_instance_id: agentInstanceId } = args.params ?? {};
      if (typeof teamId === "string" && typeof agentInstanceId === "string") {
        const query = createCapabilityBaseQuery(mcpOAuthRuntimeKey(teamId, agentInstanceId));
        return query({ ...args, url: args.url.slice("/pod/v1".length) }, api, options);
      }
    }
    return staticRuntimeQuery(args, api, options);
  },

  // Runtime chat/history traffic should stay explicit during the migration.
  refetchOnFocus: false,
  refetchOnReconnect: false,
  keepUnusedDataFor: 0,

  endpoints: () => ({}),
});

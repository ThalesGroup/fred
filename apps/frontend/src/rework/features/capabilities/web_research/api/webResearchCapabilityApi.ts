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

// Base RTK Query slice for the web_research capability's own router; the generated
// `webResearchCapabilityOpenApi.ts` injects the endpoints. The base URL comes from
// `capabilityRoutingSlice`. Registered once in `common/store.tsx`.

import { createApi } from "@reduxjs/toolkit/query/react";
import { createCapabilityBaseQuery } from "../../../../../common/capabilityBaseQuery";

export const CAPABILITY_ID = "web_research";

export const webResearchCapabilityApi = createApi({
  reducerPath: "webResearchCapabilityApi",
  baseQuery: createCapabilityBaseQuery(CAPABILITY_ID),
  refetchOnFocus: false,
  refetchOnReconnect: false,
  keepUnusedDataFor: 0,
  endpoints: () => ({}),
});

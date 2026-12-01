import { webResearchCapabilityApi as api } from "./webResearchCapabilityApi";
const injectedRtkApi = api.injectEndpoints({
  endpoints: (build) => ({
    getWebResearchPlatformSettings: build.query<
      GetWebResearchPlatformSettingsApiResponse,
      GetWebResearchPlatformSettingsApiArg
    >({
      query: () => ({ url: `/platform/settings` }),
    }),
    putWebResearchPlatformSettings: build.mutation<
      PutWebResearchPlatformSettingsApiResponse,
      PutWebResearchPlatformSettingsApiArg
    >({
      query: (queryArg) => ({ url: `/platform/settings`, method: "PUT", body: queryArg.webResearchSettings }),
    }),
  }),
  overrideExisting: false,
});
export { injectedRtkApi as webResearchCapabilityApi };
export type GetWebResearchPlatformSettingsApiResponse = /** status 200 Successful Response */ WebResearchSettingsView;
export type GetWebResearchPlatformSettingsApiArg = void;
export type PutWebResearchPlatformSettingsApiResponse = /** status 200 Successful Response */ WebResearchSettingsView;
export type PutWebResearchPlatformSettingsApiArg = {
  webResearchSettings: WebResearchSettings;
};
export type WebResearchSettings = {
  provider?: ("duckduckgo" | "fixture" | "brave") | null;
  provider_url?: string | null;
  fixture_file?: string | null;
  cost_per_1000_searches?: number | null;
  safesearch?: ("on" | "moderate" | "off") | null;
  max_results?: number | null;
  max_chars_per_page?: number | null;
  max_bytes?: number | null;
  retries?: number | null;
  timeout_seconds?: number | null;
  max_concurrency?: number | null;
  quota_period?: ("day" | "month") | null;
  max_searches_per_user_per_day?: number | null;
  max_fetches_per_user_per_day?: number | null;
  activity_retention_days?: number | null;
  purge_interval_seconds?: number | null;
};
export type WebResearchSettingsView = {
  defaults: WebResearchSettings;
  overrides: WebResearchSettings;
  effective: WebResearchSettings;
  updated_at?: string | null;
  updated_by?: string | null;
};
export type ValidationError = {
  loc: (string | number)[];
  msg: string;
  type: string;
  input?: any;
  ctx?: object;
};
export type HttpValidationError = {
  detail?: ValidationError[];
};
export const {
  useGetWebResearchPlatformSettingsQuery,
  useLazyGetWebResearchPlatformSettingsQuery,
  usePutWebResearchPlatformSettingsMutation,
} = injectedRtkApi;

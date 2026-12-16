import { pptBuilderCapabilityApi as api } from "./pptBuilderCapabilityApi";
const injectedRtkApi = api.injectEndpoints({
  endpoints: (build) => ({
    getPptBuilderImagesAvailable: build.query<
      GetPptBuilderImagesAvailableApiResponse,
      GetPptBuilderImagesAvailableApiArg
    >({
      query: () => ({ url: `/images/available` }),
    }),
    getPptBuilderPlatformImages: build.query<GetPptBuilderPlatformImagesApiResponse, GetPptBuilderPlatformImagesApiArg>(
      {
        query: () => ({ url: `/platform/images` }),
      },
    ),
    putPptBuilderPlatformImages: build.mutation<
      PutPptBuilderPlatformImagesApiResponse,
      PutPptBuilderPlatformImagesApiArg
    >({
      query: (queryArg) => ({ url: `/platform/images`, method: "PUT", body: queryArg.bodyPutPptBuilderPlatformImages }),
    }),
    deletePptBuilderPlatformImages: build.mutation<
      DeletePptBuilderPlatformImagesApiResponse,
      DeletePptBuilderPlatformImagesApiArg
    >({
      query: (queryArg) => ({
        url: `/platform/images`,
        method: "DELETE",
        params: {
          preparation_id: queryArg.preparationId,
          candidate: queryArg.candidate,
        },
      }),
    }),
    getPptBuilderAgentImages: build.query<GetPptBuilderAgentImagesApiResponse, GetPptBuilderAgentImagesApiArg>({
      query: (queryArg) => ({
        url: `/analysis/${queryArg.instanceId}/images`,
        params: {
          team_id: queryArg.teamId,
        },
      }),
    }),
    getPptBuilderPlatform: build.query<GetPptBuilderPlatformApiResponse, GetPptBuilderPlatformApiArg>({
      query: () => ({ url: `/platform` }),
    }),
    getPptBuilderPlatformPatterns: build.query<
      GetPptBuilderPlatformPatternsApiResponse,
      GetPptBuilderPlatformPatternsApiArg
    >({
      query: () => ({ url: `/platform/patterns.pdf` }),
    }),
    putPptBuilderPlatformTemplate: build.mutation<
      PutPptBuilderPlatformTemplateApiResponse,
      PutPptBuilderPlatformTemplateApiArg
    >({
      query: (queryArg) => ({
        url: `/platform/template`,
        method: "PUT",
        body: queryArg.bodyPutPptBuilderPlatformTemplate,
      }),
    }),
    deletePptBuilderPlatformTemplate: build.mutation<
      DeletePptBuilderPlatformTemplateApiResponse,
      DeletePptBuilderPlatformTemplateApiArg
    >({
      query: () => ({ url: `/platform/template`, method: "DELETE" }),
    }),
    rerunPptBuilderPlatformAnalysis: build.mutation<
      RerunPptBuilderPlatformAnalysisApiResponse,
      RerunPptBuilderPlatformAnalysisApiArg
    >({
      query: (queryArg) => ({ url: `/platform/analysis`, method: "POST", body: queryArg.platformAnalysisRequest }),
    }),
    putPptBuilderPlatformOverrides: build.mutation<
      PutPptBuilderPlatformOverridesApiResponse,
      PutPptBuilderPlatformOverridesApiArg
    >({
      query: (queryArg) => ({ url: `/platform/overrides`, method: "PUT", body: queryArg.platformOverridesRequest }),
    }),
    getPptBuilderBuiltin: build.query<GetPptBuilderBuiltinApiResponse, GetPptBuilderBuiltinApiArg>({
      query: () => ({ url: `/builtin` }),
    }),
    getPptBuilderBuiltinPatterns: build.query<
      GetPptBuilderBuiltinPatternsApiResponse,
      GetPptBuilderBuiltinPatternsApiArg
    >({
      query: () => ({ url: `/builtin/patterns.pdf` }),
    }),
    getPptBuilderAnalysis: build.query<GetPptBuilderAnalysisApiResponse, GetPptBuilderAnalysisApiArg>({
      query: (queryArg) => ({
        url: `/analysis/${queryArg.instanceId}`,
        params: {
          team_id: queryArg.teamId,
        },
      }),
    }),
    getPptBuilderAnalysisPatterns: build.query<
      GetPptBuilderAnalysisPatternsApiResponse,
      GetPptBuilderAnalysisPatternsApiArg
    >({
      query: (queryArg) => ({
        url: `/analysis/${queryArg.instanceId}/patterns.pdf`,
        params: {
          team_id: queryArg.teamId,
        },
      }),
    }),
  }),
  overrideExisting: false,
});
export { injectedRtkApi as pptBuilderCapabilityApi };
export type GetPptBuilderImagesAvailableApiResponse = /** status 200 Successful Response */ ImagesAvailability;
export type GetPptBuilderImagesAvailableApiArg = void;
export type GetPptBuilderPlatformImagesApiResponse =
  /** status 200 Successful Response */ PlatformImageLibrariesResponseRead;
export type GetPptBuilderPlatformImagesApiArg = void;
export type PutPptBuilderPlatformImagesApiResponse =
  /** status 200 Successful Response */ PlatformImageLibrariesResponseRead;
export type PutPptBuilderPlatformImagesApiArg = {
  bodyPutPptBuilderPlatformImages: BodyPutPptBuilderPlatformImages;
};
export type DeletePptBuilderPlatformImagesApiResponse =
  /** status 200 Successful Response */ PlatformImageLibrariesResponseRead;
export type DeletePptBuilderPlatformImagesApiArg = {
  preparationId: string;
  candidate?: boolean;
};
export type GetPptBuilderAgentImagesApiResponse = /** status 200 Successful Response */ ImageLibraryResponseRead;
export type GetPptBuilderAgentImagesApiArg = {
  instanceId: string;
  teamId: string;
};
export type GetPptBuilderPlatformApiResponse = /** status 200 Successful Response */ PlatformTemplateResponse;
export type GetPptBuilderPlatformApiArg = void;
export type GetPptBuilderPlatformPatternsApiResponse = /** status 200 Successful Response */ any;
export type GetPptBuilderPlatformPatternsApiArg = void;
export type PutPptBuilderPlatformTemplateApiResponse = /** status 200 Successful Response */ PlatformTemplateResponse;
export type PutPptBuilderPlatformTemplateApiArg = {
  bodyPutPptBuilderPlatformTemplate: BodyPutPptBuilderPlatformTemplate;
};
export type DeletePptBuilderPlatformTemplateApiResponse =
  /** status 200 Successful Response */ PlatformTemplateResponse;
export type DeletePptBuilderPlatformTemplateApiArg = void;
export type RerunPptBuilderPlatformAnalysisApiResponse = /** status 200 Successful Response */ PlatformTemplateResponse;
export type RerunPptBuilderPlatformAnalysisApiArg = {
  platformAnalysisRequest: PlatformAnalysisRequest;
};
export type PutPptBuilderPlatformOverridesApiResponse = /** status 200 Successful Response */ PlatformTemplateResponse;
export type PutPptBuilderPlatformOverridesApiArg = {
  platformOverridesRequest: PlatformOverridesRequest;
};
export type GetPptBuilderBuiltinApiResponse = /** status 200 Successful Response */ AnalyzeResult;
export type GetPptBuilderBuiltinApiArg = void;
export type GetPptBuilderBuiltinPatternsApiResponse = /** status 200 Successful Response */ any;
export type GetPptBuilderBuiltinPatternsApiArg = void;
export type GetPptBuilderAnalysisApiResponse = /** status 200 Successful Response */ AnalysisStatusResponse;
export type GetPptBuilderAnalysisApiArg = {
  instanceId: string;
  teamId?: string | null;
};
export type GetPptBuilderAnalysisPatternsApiResponse = /** status 200 Successful Response */ any;
export type GetPptBuilderAnalysisPatternsApiArg = {
  instanceId: string;
  teamId?: string | null;
};
export type ImagesAvailability = {
  available: boolean;
  max_upload_bytes?: number;
};
export type LibraryImage = {
  /** Readable path without extension, e.g. pictos/securite. */
  path: string;
  /** Name of the image in the pack. */
  member: string;
  pack?: string;
  sha256?: string | null;
  /** The sanitised SVG in the pack, when rasterised. */
  source?: string | null;
  width: number;
  height: number;
  /** What the picture shows, written by vision. */
  description?: string | null;
  /** French and English search keywords. */
  keywords?: string[];
};
export type LibraryImageRead = {
  /** Readable path without extension, e.g. pictos/securite. */
  path: string;
  /** Name of the image in the pack. */
  member: string;
  pack?: string;
  sha256?: string | null;
  /** The sanitised SVG in the pack, when rasterised. */
  source?: string | null;
  width: number;
  height: number;
  /** What the picture shows, written by vision. */
  description?: string | null;
  /** French and English search keywords. */
  keywords?: string[];
  /** The value build_presentation takes to place this image. */
  id: string;
};
export type RejectedImage = {
  name: string;
  /** Why, for the UI to translate. */
  code?:
    | (
        | "unsupported_format"
        | "too_many_images"
        | "file_too_large"
        | "library_too_large"
        | "not_an_image"
        | "unreadable"
      )
    | null;
  /** The detail, in English. */
  reason: string;
};
export type ImageLibraryResponse = {
  images?: LibraryImage[];
  rejected?: RejectedImage[];
  rejected_count?: number;
  /** The detail, in English. */
  error?: string | null;
  /** Why the whole library failed, for the UI to translate. */
  error_code?: ("unreadable_zip" | "no_usable_image") | null;
  preparation_id?: string | null;
  state?: string | null;
  filename?: string | null;
};
export type ImageLibraryResponseRead = {
  images?: LibraryImageRead[];
  rejected?: RejectedImage[];
  rejected_count?: number;
  /** The detail, in English. */
  error?: string | null;
  /** Why the whole library failed, for the UI to translate. */
  error_code?: ("unreadable_zip" | "no_usable_image") | null;
  preparation_id?: string | null;
  state?: string | null;
  filename?: string | null;
};
export type PlatformImageLibrariesResponse = {
  active?: ImageLibraryResponse | null;
  candidate?: ImageLibraryResponse | null;
};
export type PlatformImageLibrariesResponseRead = {
  active?: ImageLibraryResponseRead | null;
  candidate?: ImageLibraryResponseRead | null;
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
export type BodyPutPptBuilderPlatformImages = {
  file: string;
};
export type AnalysisSummary = {
  patterns: number;
  fixed: number;
  excluded: number;
  layouts: number;
  slides: number;
};
export type Box = {
  x: number;
  y: number;
  w: number;
  h: number;
};
export type TableSpec = {
  header: boolean;
  columns: number[];
  widths: number[];
  margin: number;
  line_pt: number;
  pad_pt: number;
  row_pt: number;
  height_pt: number;
};
export type Zone = {
  key: string;
  role:
    | "title"
    | "subtitle"
    | "heading"
    | "body"
    | "caption"
    | "number"
    | "label"
    | "image"
    | "table"
    | "chart"
    | "keep"
    | "contact_email"
    | "contact_phone";
  box: Box;
  sample?: string;
  font_pt?: number | null;
  chars_per_line?: number | null;
  max_lines?: number | null;
  grows?: boolean;
  purpose?: string | null;
  table?: TableSpec | null;
  framed?: boolean;
  chart_capable?: boolean;
  chart_type?: string | null;
  takeaway?: boolean;
};
export type RepeatGroup = {
  key: string;
  count: number;
  item_zones: (
    | "title"
    | "subtitle"
    | "heading"
    | "body"
    | "caption"
    | "number"
    | "label"
    | "image"
    | "table"
    | "chart"
    | "keep"
    | "contact_email"
    | "contact_phone"
  )[];
  items: Zone[][];
  item_keys: string[];
};
export type Pattern = {
  id: string;
  source: "layout" | "slide";
  source_index: number;
  name: string;
  label: string;
  kind:
    | "cover"
    | "agenda"
    | "section"
    | "bullets"
    | "two_columns"
    | "comparison"
    | "cards"
    | "figures"
    | "process"
    | "timeline"
    | "team"
    | "quote"
    | "image_text"
    | "table"
    | "chart"
    | "closing"
    | "other";
  zones?: Zone[];
  groups?: RepeatGroup[];
  included?: boolean;
  exclusion_reason?:
    | ("chart" | "table" | "library" | "icon_bank" | "no_placeholder" | "unsupported_parts" | "author")
    | null;
  reusable?: boolean;
  labelled_by?: "heuristic" | "vision";
  warnings?: string[];
  design?: string;
};
export type TemplateInventory = {
  slide_width: number;
  slide_height: number;
  analysis_version?: number;
  patterns?: Pattern[];
  shared_texts?: string[];
};
export type AnalysisStatusResponse = {
  status: "pending" | "running" | "succeeded" | "failed" | "interrupted";
  template_sha256: string;
  labelling_key: string;
  analysis_version: number;
  current: boolean;
  refreshing?: boolean;
  error?: string | null;
  updated_at: string;
  has_thumbnails?: boolean;
  summary?: AnalysisSummary | null;
  inventory?: TemplateInventory | null;
};
export type PatternOverride = {
  pattern_id: string;
  label?: string | null;
  kind?:
    | (
        | "cover"
        | "agenda"
        | "section"
        | "bullets"
        | "two_columns"
        | "comparison"
        | "cards"
        | "figures"
        | "process"
        | "timeline"
        | "team"
        | "quote"
        | "image_text"
        | "table"
        | "chart"
        | "closing"
        | "other"
      )
    | null;
  included?: boolean | null;
};
export type PlatformTemplateResponse = {
  analysis?: AnalysisStatusResponse | null;
  template_filename?: string | null;
  overrides?: PatternOverride[];
  replacement?: AnalysisStatusResponse | null;
  replacement_filename?: string | null;
  use_vision?: boolean;
};
export type BodyPutPptBuilderPlatformTemplate = {
  file: string;
  use_vision?: boolean;
};
export type PlatformAnalysisRequest = {
  use_vision?: boolean;
};
export type PlatformOverridesRequest = {
  overrides?: PatternOverride[];
};
export type AnalysisError = {
  code: string;
  message: string;
};
export type AnalyzeResult = {
  inventory?: TemplateInventory | null;
  summary?: AnalysisSummary | null;
  errors?: AnalysisError[];
  dropped_overrides?: string[];
};
export const {
  useGetPptBuilderImagesAvailableQuery,
  useLazyGetPptBuilderImagesAvailableQuery,
  useGetPptBuilderPlatformImagesQuery,
  useLazyGetPptBuilderPlatformImagesQuery,
  usePutPptBuilderPlatformImagesMutation,
  useDeletePptBuilderPlatformImagesMutation,
  useGetPptBuilderAgentImagesQuery,
  useLazyGetPptBuilderAgentImagesQuery,
  useGetPptBuilderPlatformQuery,
  useLazyGetPptBuilderPlatformQuery,
  useGetPptBuilderPlatformPatternsQuery,
  useLazyGetPptBuilderPlatformPatternsQuery,
  usePutPptBuilderPlatformTemplateMutation,
  useDeletePptBuilderPlatformTemplateMutation,
  useRerunPptBuilderPlatformAnalysisMutation,
  usePutPptBuilderPlatformOverridesMutation,
  useGetPptBuilderBuiltinQuery,
  useLazyGetPptBuilderBuiltinQuery,
  useGetPptBuilderBuiltinPatternsQuery,
  useLazyGetPptBuilderBuiltinPatternsQuery,
  useGetPptBuilderAnalysisQuery,
  useLazyGetPptBuilderAnalysisQuery,
  useGetPptBuilderAnalysisPatternsQuery,
  useLazyGetPptBuilderAnalysisPatternsQuery,
} = injectedRtkApi;

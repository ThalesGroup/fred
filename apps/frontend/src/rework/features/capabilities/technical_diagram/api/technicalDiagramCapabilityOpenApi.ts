import { technicalDiagramCapabilityApi as api } from "./technicalDiagramCapabilityApi";
const injectedRtkApi = api.injectEndpoints({
  endpoints: (build) => ({
    listTechnicalDiagrams: build.query<ListTechnicalDiagramsApiResponse, ListTechnicalDiagramsApiArg>({
      query: (queryArg) => ({ url: `/sessions/${queryArg.sessionId}/diagrams` }),
    }),
    getTechnicalDiagramRevision: build.query<GetTechnicalDiagramRevisionApiResponse, GetTechnicalDiagramRevisionApiArg>(
      {
        query: (queryArg) => ({
          url: `/sessions/${queryArg.sessionId}/diagrams/${queryArg.diagramId}/revisions/${queryArg.revisionId}`,
        }),
      },
    ),
  }),
  overrideExisting: false,
});
export { injectedRtkApi as technicalDiagramCapabilityApi };
export type ListTechnicalDiagramsApiResponse = /** status 200 Successful Response */ DiagramRef[];
export type ListTechnicalDiagramsApiArg = {
  sessionId: string;
};
export type GetTechnicalDiagramRevisionApiResponse = /** status 200 Successful Response */ string;
export type GetTechnicalDiagramRevisionApiArg = {
  sessionId: string;
  diagramId: string;
  revisionId: string;
};
export type DiagramRef = {
  diagram_id: string;
  revision_id: string;
  title: string;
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
export const { useListTechnicalDiagramsQuery, useGetTechnicalDiagramRevisionQuery } = injectedRtkApi;

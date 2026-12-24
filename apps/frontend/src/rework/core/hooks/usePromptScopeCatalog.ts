// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import {
  useMySpacesQuery,
  usePromptCatalogQuery,
  useListPromptCategoriesQuery,
} from "../../../slices/controlPlane/controlPlaneApiEnhancements";
import { resourceScope } from "@core/utils/resourceScope";
import { crossSessionRefreshOptions, useRefetchOnWindowFocus } from "./crossSessionRefresh";

function useSource(spaceId: string | undefined, skip: boolean, categories: boolean) {
  const options = { ...crossSessionRefreshOptions(skip || !spaceId), refetchOnMountOrArgChange: true };
  const catalog = usePromptCatalogQuery({ spaceId: spaceId ?? "" }, options);
  const categoryCatalog = useListPromptCategoriesQuery(
    { spaceId: spaceId ?? "" },
    { ...options, skip: options.skip || !categories },
  );
  useRefetchOnWindowFocus(catalog.refetch, options.skip);
  useRefetchOnWindowFocus(categoryCatalog.refetch, options.skip || !categories);
  return { catalog, categoryCatalog };
}

/** Existing per-space RTK catalogs keep pagination, invalidation and source authorization. */
export function usePromptScopeCatalog(spaceId: string, { skip = false, categories = true } = {}) {
  const memberships = useMySpacesQuery();
  const space = memberships.currentData?.find((item) => item.id === spaceId);
  const sources = space && !memberships.isError ? resourceScope(space, memberships.currentData ?? []) : [];
  // The domain has at most two ancestors: team and organization.
  const local = useSource(spaceId, skip, categories);
  const parent = useSource(sources[1]?.id, skip, categories);
  const ancestor = useSource(sources[2]?.id, skip, categories);
  const inherited = [parent, ancestor].slice(0, Math.max(0, sources.length - 1));
  const queries = [local, ...inherited];
  const combine = <T extends { items: unknown[] }>(
    parts: {
      currentData?: T;
      isError: boolean;
      isFetching: boolean;
      refetch: () => PromiseLike<{ data?: T; isError?: boolean }>;
    }[],
  ) => ({
    currentData: parts.every((part) => part.currentData || part.isError)
      ? { items: parts.flatMap((part) => (part.isError ? [] : (part.currentData?.items ?? []))) as T["items"] }
      : undefined,
    isError: parts.some((part) => part.isError),
    isFetching: parts.some((part) => part.isFetching),
    refetch: async () => {
      const results = await Promise.all(parts.map((part) => part.refetch()));
      return {
        data: { items: results.flatMap((result) => result.data?.items ?? []) as T["items"] },
        isError: results.some((result) => result.isError),
      };
    },
  });
  return {
    sources,
    catalog: combine(queries.map((source) => source.catalog)),
    categoryCatalog: combine((categories ? queries : [local]).map((source) => source.categoryCatalog)),
    local,
    inheritedError: inherited.some(
      (source) => source.catalog.isError || (categories && source.categoryCatalog.isError),
    ),
  };
}

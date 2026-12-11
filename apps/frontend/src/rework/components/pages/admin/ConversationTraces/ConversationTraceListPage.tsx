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
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useDispatch } from "react-redux";
import Button from "@shared/atoms/Button/Button";
import Chip from "@shared/atoms/Chip/Chip";
import Icon, { type IconProps } from "@shared/atoms/Icon/Icon";
import IconButton from "@shared/atoms/IconButton/IconButton";
import StatusBadge from "@shared/atoms/StatusBadge/StatusBadge";
import TextInput from "@shared/atoms/TextInput/TextInput";
import PageHeader from "@shared/molecules/PageHeader/PageHeader";
import LocalizedDataTable, { type DataTableColumn } from "@shared/molecules/DataTable/LocalizedDataTable";
import PageEmptyState from "@shared/molecules/PageEmptyState/PageEmptyState";
import SearchableCheckboxPicker from "@shared/molecules/SearchableCheckboxPicker/SearchableCheckboxPicker";
import Select from "@shared/molecules/Select/Select";
import TimeRangeSelector from "@shared/molecules/TimeRangeSelector/TimeRangeSelector";
import { TOUR_ANCHORS } from "@rework/features/onboarding/tourAnchors";
import { resolveAgentIcon } from "@shared/utils/agentIcon";
import { useFrontendProperties } from "../../../../../hooks/useFrontendProperties";
import { useLocalStorageState } from "../../../../../hooks/useLocalStorageState";
import { KeyCloakService } from "../../../../../security/KeycloakService";
import type { store } from "../../../../../common/store";
import { enhancedControlPlaneApi } from "../../../../../slices/controlPlane/controlPlaneApiEnhancements";
import { readOnce } from "../../../../core/utils/readOnce";
import { isPersonalTeamId } from "@shared/utils/teamId";
import { traceCatalogTimestampFormatter } from "./traceDateTime";
import {
  type ConversationTraceSummary,
  type ListConversationTracesApiArg,
  type TraceConsentFilter,
  useGetConversationTraceSettingsQuery,
  useListConversationTracesQuery,
  useListConversationTraceTeamsQuery,
} from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import {
  TRACE_LIST_PATH,
  TRACE_TRANSLATION_PREFIX,
  type CatalogHistory,
  type TraceInspectorOrigin,
  TraceOutcomeBadge,
  TracePageButtons,
} from "./traceControls";
import {
  type CatalogSortField,
  defaultSort,
  outcomes,
  PERSONAL_SPACES_FILTER,
  TRACE_PRESETS,
  readCatalogFilters,
  readTracePageSize,
  readTraceRefresh,
  tracePageSizes,
  tracePreferenceParams,
  traceRefreshIntervals,
  withTracePreferences,
  writeCatalogFilters,
} from "./traceCatalogFilters";
import styles from "./ConversationTraces.module.css";
import ConversationTraceSettings from "./ConversationTraceSettings";
import { MaskedConversationTitle } from "./MaskedConversationTitle";
import { TraceDeleteButton } from "./TraceDeleteButton";
import { TraceExportButton } from "./TraceExportButton";
import { TraceCatalogFailurePopup, TraceCatalogResult, useTraceCatalogFailures } from "./TraceCatalogResult";

const SEARCH_LIMIT = 255;

function TraceFilterButtons<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T | undefined;
  options: { value: T; label: string; icon?: IconProps["type"] }[];
  onChange: (value: T) => void;
}) {
  return (
    <div className={styles.filterGroup}>
      <span>{label}</span>
      <div className={styles.segments} role="group" aria-label={label}>
        {options.map(({ value: key, label: text, icon }) => (
          <Button
            key={key}
            size="small"
            variant={key === value ? "tonal" : "text"}
            color="on-surface"
            type="button"
            aria-pressed={key === value}
            onClick={() => onChange(key)}
          >
            {icon && <Icon category="outlined" type={icon} />}
            {text}
          </Button>
        ))}
      </div>
    </div>
  );
}

export default function ConversationTraceListPage() {
  const { organizationId } = useConversationTraceAccess();
  return <TraceCatalog key={organizationId} />;
}

function TraceCatalog() {
  const { organizationId, canManage } = useConversationTraceAccess();
  const { t, i18n } = useTranslation(undefined, { keyPrefix: TRACE_TRANSLATION_PREFIX });
  const [settingsOpen, setSettingsOpen] = useState(false);
  const settings = useGetConversationTraceSettingsQuery(
    { organizationId },
    {
      skip: !canManage,
      refetchOnMountOrArgChange: true,
      pollingInterval: 5000,
      skipPollingIfUnfocused: true,
    },
  );
  const capture = settings.isError ? undefined : settings.currentData;
  const location = useLocation();
  const [urlParams, setParams] = useSearchParams();
  const userId = KeyCloakService.GetUserId() ?? "anonymous";
  const [preferences, setPreferences] = useLocalStorageState(`conversation-traces:${organizationId}:${userId}`, "");
  const params = useMemo(() => withTracePreferences(urlParams, preferences), [urlParams, preferences]);
  const { agentIconName } = useFrontendProperties();
  const timestampFormatter = useMemo(() => traceCatalogTimestampFormatter(i18n.language), [i18n.language]);
  const failurePopup = useTraceCatalogFailures();
  const history = location.state as CatalogHistory | null;
  const [openedAt] = useState(Date.now);
  const [relativeRefresh, setRelativeRefresh] = useState<{ locationKey: string; at: number }>();
  const refreshedView = relativeRefresh?.locationKey === location.key ? relativeRefresh : undefined;
  const asOf = refreshedView?.at ?? history?.openedAt ?? openedAt;
  const refreshInterval = readTraceRefresh(params);
  const pageSize = readTracePageSize(params);
  const filters = readCatalogFilters(params, asOf);
  const { status, statusOutcomes, teamIds, consent, period, sort } = filters;
  const [selected, setSelected] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [selectionSnapshot, setSelectionSnapshot] = useState<number>();
  const [selectionError, setSelectionError] = useState<"selectionError" | "selectionTooLarge">();
  const [selectionChanged, setSelectionChanged] = useState(false);
  const previousTotal = useRef<number | null>(null);
  const pendingSelectionTotal = useRef<{ total: number; readAt: number | undefined } | null>(null);
  const dispatch = useDispatch<typeof store.dispatch>();
  const [selecting, setSelecting] = useState(false);
  const selectionRequest = useRef<AbortController | null>(null);
  const discardSelection = useCallback(() => {
    selectionRequest.current?.abort();
    selectionRequest.current = null;
    pendingSelectionTotal.current = null;
    setSelecting(false);
    setSelected(new Map());
    setSelectionSnapshot(undefined);
    setSelectionError(undefined);
    setSelectionChanged(false);
  }, []);
  useEffect(() => () => selectionRequest.current?.abort(), []);
  const appliedQuery = params.get("q")?.slice(0, SEARCH_LIMIT) ?? "";
  const search = appliedQuery.trim();
  const [draft, setDraft] = useState<{ locationKey: string; value: string }>();
  const queryInput = draft?.locationKey === location.key ? draft.value : appliedQuery;
  const queryInputRef = useRef<HTMLInputElement>(null);
  const [catalogRestarted, setCatalogRestarted] = useState(false);
  const pages = history?.pages ?? [];
  const cursor = pages[pages.length - 1];
  const replaceView = useCallback(
    (next: URLSearchParams, query: string, pages: readonly string[], openedAt = asOf, total?: number) => {
      const nextParams = new URLSearchParams(next);
      if (query.trim()) nextParams.set("q", query);
      else nextParams.delete("q");
      const state: CatalogHistory = { pages, openedAt, total };
      setParams(nextParams, { state, replace: true, preventScrollReset: true });
    },
    [asOf, setParams],
  );
  const queryUpdating = queryInput.trim() !== search;

  useEffect(() => {
    if (!queryUpdating) return;
    const timer = window.setTimeout(() => {
      replaceView(params, queryInput, []);
      setCatalogRestarted(false);
      discardSelection();
    }, 250);
    return () => window.clearTimeout(timer);
  }, [discardSelection, params, queryInput, queryUpdating, replaceView]);

  const searchOutcomes = search
    ? outcomes.filter((outcome) => t(`outcome.${outcome}`).toLocaleLowerCase().includes(search.toLocaleLowerCase()))
    : [];
  const technicalSearchOutcomes = searchOutcomes.filter((outcome) => outcome !== "content_policy_blocked");
  const teams = useListConversationTraceTeamsQuery({ organizationId }, { refetchOnMountOrArgChange: true });
  const technicalStatusOutcomes = statusOutcomes.filter((outcome) => outcome !== "content_policy_blocked");
  const specificTeams = teamIds.filter((id) => id !== PERSONAL_SPACES_FILTER);
  const catalogFilters = {
    organizationId,
    failedOnly: false,
    technicalFailuresOnly: status === "failed" || undefined,
    completedOnly: status === "completed" || undefined,
    outcomes: technicalStatusOutcomes.length ? technicalStatusOutcomes : undefined,
    includeContentPolicyBlocked: statusOutcomes.includes("content_policy_blocked") || undefined,
    teamIds: specificTeams.length ? specificTeams : undefined,
    personalSpaces: teamIds.includes(PERSONAL_SPACES_FILTER) || undefined,
    consent,
    query: search || undefined,
    queryOutcomes: technicalSearchOutcomes.length ? technicalSearchOutcomes : undefined,
    queryContentPolicyBlocked: searchOutcomes.includes("content_policy_blocked") || undefined,
    since: period.since,
    until: period.presetKey && !period.offset ? undefined : period.until,
    sort: sort.field,
    direction: sort.direction,
  } satisfies ListConversationTracesApiArg;
  const catalog = useListConversationTracesQuery(
    { ...catalogFilters, cursor, limit: pageSize, includeTotal: true },
    { refetchOnMountOrArgChange: true },
  );
  const settledCatalog = !catalog.isFetching && !catalog.isError ? catalog.currentData : undefined;
  const catalogReadAt = catalog.fulfilledTimeStamp;
  useEffect(() => {
    const reportedTotal = settledCatalog?.total;
    if (reportedTotal == null) return;
    const pending = pendingSelectionTotal.current;
    const reconciledSelection = pending != null && pending.readAt !== catalogReadAt;
    if (reconciledSelection) pendingSelectionTotal.current = null;
    const lastTotal = previousTotal.current;
    previousTotal.current = reportedTotal;
    const selectionMatchesRefresh = reconciledSelection && pending.total === reportedTotal;
    const totalDropped = !selectionMatchesRefresh && lastTotal != null && reportedTotal < lastTotal;
    const selectedSnapshotChanged =
      (!pending || reconciledSelection) &&
      selected.size === selectionSnapshot &&
      (selected.size > reportedTotal ||
        (selected.size === reportedTotal &&
          settledCatalog.conversations.some(({ session_id }) => !selected.has(session_id))));
    if ((totalDropped && (selected.size > 0 || selectionRequest.current)) || selectedSnapshotChanged) {
      discardSelection();
      setSelectionChanged(true);
    }
  }, [catalogReadAt, discardSelection, selected, selectionSnapshot, settledCatalog]);
  const staleCursor =
    Boolean(cursor) &&
    Boolean(
      (catalog.error && "status" in catalog.error && catalog.error.status === 409) ||
        (catalog.currentData?.conversations.length === 0 && !catalog.isFetching),
    );
  useEffect(() => {
    if (!staleCursor) return;
    replaceView(params, queryInput, []);
    setCatalogRestarted(true);
  }, [staleCursor, params, queryInput, replaceView]);
  const relative = Boolean(period.presetKey && !period.offset);
  const { refetch } = catalog;
  const refreshCatalog = useCallback(() => {
    if (queryUpdating) return;
    if (relative && !cursor) {
      const now = Date.now();
      setRelativeRefresh({ locationKey: location.key, at: now });
      if (readCatalogFilters(params, now).period.since !== period.since) return;
    }
    void refetch();
  }, [cursor, location.key, params, period.since, queryUpdating, refetch, relative]);
  useEffect(() => {
    if (!refreshInterval) return;
    const timer = window.setInterval(refreshCatalog, refreshInterval * 1000);
    return () => window.clearInterval(timer);
  }, [refreshCatalog, refreshInterval]);
  const minutes = new Intl.NumberFormat(i18n.language, { style: "unit", unit: "minute", unitDisplay: "short" });
  const seconds = new Intl.NumberFormat(i18n.language, { style: "unit", unit: "second", unitDisplay: "short" });
  const visibleData = catalog.currentData ?? (refreshedView && catalog.isFetching ? catalog.data : undefined);
  const rows = visibleData?.conversations ?? [];
  const total = visibleData?.total ?? history?.total ?? rows.length;
  const offset = visibleData?.offset ?? pages.length * pageSize;
  const count = new Intl.NumberFormat(i18n.language);
  const picked = useMemo(() => [...selected.keys()], [selected]);
  const selectedOnPage = new Set(
    rows.filter(({ session_id }) => selected.has(session_id)).map(({ session_id }) => session_id),
  );
  const allMatchingSelected =
    selected.size > 0 &&
    selected.size === selectionSnapshot &&
    selected.size === total &&
    selectedOnPage.size === rows.length;
  const inspectorOrigin: TraceInspectorOrigin = {
    listSearch: location.search,
    listHistory: { pages, openedAt: asOf, total },
  };
  const sortLabels: Record<CatalogSortField, string> = {
    title: t("conversation"),
    user: t("user"),
    team: t("team"),
    outcome: t("outcomeLabel"),
    latest: t("lastRecorded"),
    last_error: t("lastError"),
  };

  function clearSelection() {
    discardSelection();
    setCatalogRestarted(false);
  }

  async function toggleMatchingSelection() {
    if (selectionRequest.current || catalog.isFetching || queryUpdating) return;
    if (allMatchingSelected) {
      clearSelection();
      return;
    }
    setSelectionError(undefined);
    setSelectionChanged(false);
    const request = new AbortController();
    const args = { ...catalogFilters, until: catalogFilters.until ?? new Date().toISOString(), selectionOnly: true };
    selectionRequest.current = request;
    setSelecting(true);
    try {
      const data = await readOnce(
        (options) => dispatch(enhancedControlPlaneApi.endpoints.listConversationTraces.initiate(args, options)),
        request.signal,
      );
      if (selectionRequest.current !== request) return;
      if (!data.selection || (data.total != null && data.selection.length !== data.total))
        throw new Error("Incomplete trace selection");
      setSelected(new Map(data.selection.map(({ session_id, access }) => [session_id, access !== "masked"])));
      setSelectionSnapshot(data.selection.length);
      const selectionTotal = data.total ?? data.selection.length;
      pendingSelectionTotal.current = { total: selectionTotal, readAt: catalogReadAt };
      if (selectionTotal !== total) void refetch();
    } catch (error) {
      if (selectionRequest.current === request) {
        setSelectionError(
          error && typeof error === "object" && "status" in error && error.status === 413
            ? "selectionTooLarge"
            : "selectionError",
        );
      }
    } finally {
      if (selectionRequest.current === request) {
        selectionRequest.current = null;
        setSelecting(false);
      }
    }
  }

  function resetPage() {
    if (cursor) replaceView(params, queryInput, []);
    clearSelection();
  }

  function changeFilters(patch: Partial<typeof filters>) {
    const newPeriod = patch.period;
    const next = writeCatalogFilters(params, { ...filters, ...patch });
    setPreferences(tracePreferenceParams(next));
    replaceView(next, queryInput, [], newPeriod?.presetKey && !newPeriod.offset ? Date.parse(newPeriod.until) : asOf);
    clearSelection();
  }

  function renderTimestamp(value: string) {
    const { clock, day } = timestampFormatter(value);
    return (
      <time className={styles.catalogTimestamp} dateTime={value}>
        <span>{clock}</span>
        <small>{day}</small>
      </time>
    );
  }

  const columns: DataTableColumn<ConversationTraceSummary>[] = [
    {
      label: sortLabels.title,
      size: "minmax(13rem, 2fr)",
      sortable: true,
      cellRenderer: (row) => (
        <Link
          className={styles.conversationLink}
          to={`${TRACE_LIST_PATH}/${encodeURIComponent(row.session_id)}`}
          state={inspectorOrigin}
        >
          <strong className={row.title ? styles.conversationTitle : undefined} title={row.title || undefined}>
            {row.title || <MaskedConversationTitle sessionId={row.session_id} />}
          </strong>
          <span className={styles.catalogAgent}>
            <Icon
              category="outlined"
              type={resolveAgentIcon({ display_name: row.agent_display_name, role: "" }, agentIconName)}
            />
            {row.agent_display_name}
          </span>
        </Link>
      ),
    },
    {
      label: sortLabels.user,
      size: "minmax(6.5rem, 1fr)",
      sortable: true,
      cellRenderer: (row) => row.user_display_name || row.username || row.user_id || t("unavailable"),
    },
    {
      label: sortLabels.team,
      size: "minmax(6.5rem, 1fr)",
      sortable: true,
      cellRenderer: (row) => (isPersonalTeamId(row.team_id) ? t("personalSpace") : row.team_name),
    },
    {
      label: sortLabels.outcome,
      size: "minmax(10rem, 1.2fr)",
      sortable: true,
      cellRenderer: (row) => <TraceCatalogResult row={row} popup={failurePopup} />,
    },
    {
      label: t("turns"),
      size: "minmax(4rem, 0.35fr)",
      cellRenderer: (row) => (
        <span title={t("recordedTurns")}>
          {row.recorded_turn_count == null ? t("unavailable") : count.format(row.recorded_turn_count)}
        </span>
      ),
    },
    {
      label: sortLabels.latest,
      size: "minmax(10rem, 0.9fr)",
      sortable: true,
      cellRenderer: (row) => renderTimestamp(row.latest_started_at),
    },
    {
      label: sortLabels.last_error,
      size: "minmax(9rem, 0.9fr)",
      sortable: true,
      cellRenderer: (row) => (row.last_error_at ? renderTimestamp(row.last_error_at) : t("noRecordedError")),
    },
  ];

  return (
    <div className={`${styles.page} ${styles.catalogPage}`} data-tour={TOUR_ANCHORS.conversationTraces}>
      <PageHeader
        title={t("title")}
        actions={
          <>
            {capture?.degradation_reason && (
              <Chip label={t(`degradation.${capture.degradation_reason}`)} tone="error" />
            )}
            <div className={styles.captureControls}>
              {capture &&
                (capture.enabled ? (
                  <StatusBadge label={t("captureOn")} tone="success" />
                ) : (
                  <Chip label={t("captureOff")} />
                ))}
              {canManage && (
                <Button
                  variant="outlined"
                  color="on-surface"
                  size="small"
                  icon={{ category: "outlined", type: "settings" }}
                  onClick={() => setSettingsOpen(true)}
                >
                  {t("settings")}
                </Button>
              )}
            </div>
          </>
        }
      />
      {canManage && settingsOpen && (
        <ConversationTraceSettings settings={settings} onClose={() => setSettingsOpen(false)} onFlushed={resetPage} />
      )}
      <div className={styles.filters} role="group" aria-label={t("filtersLabel")}>
        <div className={styles.primaryFilters}>
          <TextInput
            ref={queryInputRef}
            aria-label={t("searchLabel")}
            size="small"
            type="search"
            compact
            maxLength={SEARCH_LIMIT}
            showCharacterCount={false}
            placeholder={t("searchPlaceholder")}
            icon={{ category: "outlined", type: "search" }}
            value={queryInput}
            onChange={(event) => setDraft({ locationKey: location.key, value: event.currentTarget.value })}
          />
          <div className={styles.filterGroup}>
            <SearchableCheckboxPicker
              icon="groups"
              value={teamIds}
              onChange={(teamIds) => changeFilters({ teamIds })}
              loading={!teams.isSuccess}
              triggerLabel={teamIds.length ? t("selectedCount", { count: teamIds.length }) : t("team")}
              options={[
                { value: PERSONAL_SPACES_FILTER, label: t("personalSpaces") },
                ...(teams.currentData ?? []).map(({ team_id, name }) => ({ value: team_id, label: name })),
              ]}
              labels={{
                title: t("team"),
                reset: t("quickStatus.all"),
                search: t("searchLabel"),
                searchPlaceholder: t("searchLabel"),
                clearSearch: t("clearSearch"),
                selected: t("outcomePicker.selected"),
                others: t("outcomePicker.others"),
                empty: t("noMatches"),
                cancel: t("cancel"),
                apply: t("outcomePicker.apply"),
              }}
            />
            {teams.isError && <span role="alert">{t("teamsError")}</span>}
          </div>
          <div className={styles.filterGroup}>
            <TimeRangeSelector
              value={period}
              onChange={(period) => changeFilters({ period })}
              presetKeys={TRACE_PRESETS}
            />
          </div>
        </div>
        <div className={styles.secondaryFilters}>
          <TraceFilterButtons
            label={t("status")}
            value={status}
            options={[
              { value: "all", label: t("quickStatus.all") },
              { value: "completed", label: t("quickStatus.completed"), icon: "check" },
              { value: "failed", label: t("quickStatus.failed"), icon: "error" },
            ]}
            onChange={(status) => changeFilters({ status })}
          />
          <TraceFilterButtons<TraceConsentFilter>
            label={t("consentFilter")}
            value={consent}
            options={[
              { value: "all", label: t("consentOptions.all") },
              { value: "shared", label: t("consentOptions.shared"), icon: "check_circle" },
              { value: "masked", label: t("consentOptions.masked"), icon: "lock" },
            ]}
            onChange={(consent) => changeFilters({ consent })}
          />
          <div className={styles.filterGroup}>
            <span>{t("outcomeLabel")}</span>
            <SearchableCheckboxPicker
              icon="tune"
              value={statusOutcomes.length ? statusOutcomes : outcomes}
              onChange={(next) => changeFilters({ statusOutcomes: next.length === outcomes.length ? [] : next })}
              triggerLabel={
                statusOutcomes.length
                  ? t("outcomePicker.count", { count: statusOutcomes.length })
                  : t("outcomePicker.all")
              }
              options={outcomes.map((outcome) => ({
                value: outcome,
                label: t(`outcome.${outcome}`),
                content: <TraceOutcomeBadge outcome={outcome} />,
              }))}
              labels={{
                title: t("outcomeLabel"),
                reset: t("outcomePicker.selectAll"),
                search: t("outcomePicker.search"),
                searchPlaceholder: t("outcomePicker.search"),
                clearSearch: t("clearSearch"),
                selected: t("outcomePicker.selected"),
                others: t("outcomePicker.others"),
                empty: t("outcomePicker.empty"),
                cancel: t("manual.cancel"),
                apply: t("outcomePicker.apply"),
              }}
            />
          </div>
          <div className={styles.filterGroup}>
            <span>{t("perPage")}</span>
            <Select
              size="xs"
              ariaLabel={t("perPage")}
              value={pageSize}
              options={tracePageSizes.map((size) => ({ key: String(size), value: size, label: String(size) }))}
              onChange={(size) => {
                const next = new URLSearchParams(params);
                next.set("pageSize", String(size));
                setPreferences(tracePreferenceParams(next));
                replaceView(next, queryInput, []);
              }}
            />
          </div>
          <div className={styles.catalogActions}>
            <div className={styles.chips}>
              <Button
                size="small"
                variant="outlined"
                color="on-surface"
                disabled={catalog.isFetching || queryUpdating || selecting}
                aria-label={t("selectAllMatching")}
                aria-pressed={allMatchingSelected}
                onClick={() => void toggleMatchingSelection()}
              >
                {t(allMatchingSelected ? "clearSelection" : "selectAllMatching")}
              </Button>
              <span aria-live="polite" aria-label={t("selectedCount", { count: picked.length })}>
                {count.format(picked.length)} / {count.format(total)}
              </span>
              <TraceExportButton
                sessionIds={picked}
                hasSharedContent={[...selected.values()].some(Boolean)}
                disabled={catalog.isFetching || queryUpdating || selecting}
              />
              <TraceDeleteButton
                mode="selected"
                sessionIds={picked}
                disabled={catalog.isFetching || queryUpdating || selecting}
                onDeleted={resetPage}
                onPartiallyDeleted={(ids) => {
                  setSelected((previous) => {
                    const next = new Map(previous);
                    for (const id of ids) next.delete(id);
                    return next;
                  });
                  setSelectionSnapshot(undefined);
                }}
              />
            </div>
            <div className={styles.chips}>
              <div title={t("autoRefresh")}>
                <Select
                  size="xs"
                  ariaLabel={t("autoRefresh")}
                  value={refreshInterval}
                  options={traceRefreshIntervals.map((interval) => ({
                    key: String(interval),
                    value: interval,
                    label:
                      interval === 0
                        ? t("refreshOff")
                        : interval < 60
                          ? seconds.format(interval)
                          : minutes.format(interval / 60),
                  }))}
                  onChange={(interval) => {
                    const next = new URLSearchParams(params);
                    next.set("refresh", String(interval));
                    setPreferences(tracePreferenceParams(next));
                    replaceView(next, queryInput, pages, asOf, total);
                  }}
                />
              </div>
              <IconButton
                icon={{ category: "outlined", type: "refresh" }}
                variant="icon"
                size="small"
                aria-label={t("refresh")}
                title={t("refresh")}
                disabled={catalog.isFetching || queryUpdating}
                onClick={refreshCatalog}
              />
            </div>
          </div>
        </div>
      </div>
      <div className={styles.tableSection} data-tour={TOUR_ANCHORS.conversationTraceResults}>
        {selectionChanged && <p role="status">{t("selectionChanged")}</p>}
        {selectionError && (
          <p role="alert" className={styles.error}>
            {t(selectionError)}
          </p>
        )}
        {catalogRestarted && !cursor && <p role="status">{t("catalogRestarted")}</p>}
        {catalog.isError && !staleCursor ? (
          <p role="alert" className={styles.error}>
            {t("listError")}
          </p>
        ) : rows.length > 0 ? (
          <div className={styles.listTable}>
            <LocalizedDataTable
              size="small"
              data={rows}
              columns={columns}
              rowKey={(row) => row.session_id}
              selectable
              selectedKeys={selectedOnPage}
              onSelectionChange={(keys) => {
                if (selecting) return;
                setSelected((previous) => {
                  const next = new Map(previous);
                  for (const { session_id, access } of rows) {
                    if (keys.has(session_id)) next.set(session_id, access !== "masked");
                    else next.delete(session_id);
                  }
                  return next;
                });
              }}
              resizableColumns
              sortState={{ columnLabel: sortLabels[sort.field], direction: sort.direction }}
              onSortChange={(next) => {
                const field = (Object.keys(sortLabels) as CatalogSortField[]).find(
                  (key) => sortLabels[key] === next?.columnLabel,
                );
                changeFilters({ sort: field && next ? { field, direction: next.direction } : defaultSort });
              }}
            />
          </div>
        ) : catalog.isFetching || queryUpdating ? (
          <p className={styles.empty} role="status">
            {t("loading")}
          </p>
        ) : (
          <div className={styles.catalogEmpty}>
            <PageEmptyState message={t("noMatches")} icon="search" />
            {search && statusOutcomes.length > 0 && (
              <Button
                color="on-surface"
                variant="outlined"
                size="small"
                onClick={() => {
                  changeFilters({ statusOutcomes: [], status: "all" });
                  queryInputRef.current?.focus();
                }}
              >
                {t("showAllSearchOutcomes")}
              </Button>
            )}
          </div>
        )}
        <div className={styles.catalogFooter}>
          <span aria-live="polite">
            {rows.length > 0
              ? t("visibleRange", {
                  count: total,
                  start: offset + 1,
                  end: offset + rows.length,
                })
              : visibleData && !catalog.isError
                ? t("emptyCount")
                : null}
          </span>
          <TracePageButtons
            pager={{
              cursor,
              next: (next) => replaceView(params, queryInput, [...pages, next], asOf, total),
              previous: () => replaceView(params, queryInput, pages.slice(0, -1), asOf, total),
            }}
            nextCursor={catalog.currentData?.next_cursor ?? null}
            disabled={catalog.isFetching || queryUpdating || Boolean(staleCursor)}
          />
        </div>
      </div>
      <TraceCatalogFailurePopup popup={failurePopup} />
    </div>
  );
}

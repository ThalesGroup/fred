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

// The space Wiki: a tree of Markdown pages read by every member and maintained
// by editors, with agents reading and (behind human approval) proposing edits.

import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Navigate, useBlocker, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import { Spinner } from "@shared/atoms/Spinner/Spinner";
import TextInput from "@shared/atoms/TextInput/TextInput";
import { ConfirmationDialog } from "@shared/molecules/ConfirmationDialog/ConfirmationDialog";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import PageEmptyState from "@shared/molecules/PageEmptyState/PageEmptyState";
import { useToast } from "@shared/molecules/Toast/ToastProvider";
import { usePaneResize } from "@rework/core/hooks/usePaneResize";
import { useSpaceAccess } from "@hooks/useSpaceAccess";
import { buildFrontendPath } from "@rework/utils/frontendPath";
import { resourceScope } from "@core/utils/resourceScope";
import { KeyCloakService } from "../../../../security/KeycloakService";
import { WikiSourceTree } from "./WikiSourceTree";
import { resolveAgentSpace } from "../TeamAgentsPage/weaverAgents";
import { rulesDraft } from "@rework/features/teamWiki/rulesDraft";
import { moveTargets, RULES_PAGE_SLUG } from "@rework/features/teamWiki/wikiTree";
import { useWikiTreeState, useWikiTreeStorage } from "@rework/features/teamWiki/useWikiTreeState";
import { conflictFrom, errorText, type StaleWrite } from "@rework/features/teamWiki/wikiErrors";
import {
  useCreateWikiPageMutation,
  useDeleteWikiPageMutation,
  usePatchWikiPageMutation,
  usePrepareWikiDocumentMutation,
  useWikiPageQuery,
  useWikiPagesQuery,
  useWikiRulesQuery,
  useWriteWikiPageMutation,
  useWriteWikiRulesMutation,
  useMySpacesQuery,
} from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import type { WikiFormat, WikiPageSummary } from "../../../../slices/controlPlane/controlPlaneOpenApi";
import { WikiArticle } from "./WikiArticle";
import type { WikiPagePlacement } from "./WikiEditor";
// Split out: the editor pulls MDXEditor and the whole lexical graph, and it is
// only ever rendered in edit mode — a static import put all of it in the chunk
// every eagerly-routed page loads, the chat included.
const WikiEditor = lazy(async () => ({ default: (await import("./WikiEditor")).WikiEditor }));
import { WikiProposals } from "./WikiProposals";
import { WikiRevisions } from "./WikiRevisions";
import { WikiImport } from "./WikiImport";
import styles from "./TeamWikiPage.module.css";
import { TOUR_ANCHORS } from "@rework/features/onboarding/tourAnchors";
import { WIKI_TOUR } from "@rework/features/onboarding/tours";
import { cancelRequestedTour } from "@rework/features/onboarding/tutorialStore";

export { conflictFrom, isWikiConflictResponse } from "@rework/features/teamWiki/wikiErrors";

/** Mirrors the backend's MAX_PAGE_CHARS / MAX_RULES_CHARS. */
const MAX_PAGE_CHARS = 100_000;
const MAX_RULES_CHARS = 4_000;

/** What the open editor is writing to, captured when it opens.
 *
 * Read live from the page query, a background refetch — someone else's save, a
 * restore, a review mark — hands the editor a different page or none at all,
 * and the draft goes with it. Captured, the editor is independent of every
 * query in flight until the user closes it. */
interface EditingTarget {
  pageId: string;
  title: string;
  /** "" is the root. */
  parentId: string;
  content: string;
  format?: WikiFormat | null;
  formatError?: string | null;
  revisionId: string | null;
}

/** Creating or renaming a page has one 409: a sibling already carries that
 *  title. It is the only refusal here an ordinary user meets, so it gets a
 *  translated sentence rather than the server's English `detail`. */
function isDuplicateTitle(error: unknown): boolean {
  return (error as { status?: number } | undefined)?.status === 409;
}

export default function TeamWikiPage() {
  const { teamId } = useParams();
  return <WikiWorkspace key={`${KeyCloakService.GetUserId()}:${teamId}`} />;
}

function WikiWorkspace() {
  const { t } = useTranslation();
  const { showError } = useToast();
  const navigate = useNavigate();
  const { teamId: routeTeamId, slug } = useParams<{ teamId: string; slug?: string }>();
  const memberships = useMySpacesQuery();
  const space = resolveAgentSpace(memberships.currentData, routeTeamId);
  const spaceId = space?.id ?? "";
  const sources = space ? resourceScope(space, memberships.currentData ?? []) : [];
  const [searchParams] = useSearchParams();
  const requestedSource = searchParams.get("source") ?? spaceId;
  const source = sources.find((candidate) => candidate.id === requestedSource);
  const sourceId = source?.id ?? "";
  const inherited = sourceId !== spaceId;
  const [search, setSearch] = useState("");
  const { offered: editOffered, allowed: canEdit } = useSpaceAccess(spaceId || undefined, "write");

  const [editingTarget, setEditingTarget] = useState<EditingTarget | null>(null);
  const editing = editingTarget !== null;
  // One identity per opening, including reopening the same page and revision.
  const activeEditor = useRef<object | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [proposalsSpace, setProposalsSpace] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [importing, setImporting] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  // The page the new one goes under, set by the rail's "+". Null creates a root.
  const [newParent, setNewParent] = useState<WikiPageSummary | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<WikiPageSummary | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [conflict, setConflict] = useState<StaleWrite | null>(null);
  // Remount key for the editor: MDXEditor reads `markdown` only at mount, so
  // loading someone else's version has to give it a new identity.
  const [editorGeneration, setEditorGeneration] = useState(0);
  // Remount key for the history panel, same doctrine: bumped after a local
  // mutation this page knows about (a save) that changes this
  // page's history and did not itself close the panel. A key change forces a
  // full remount, so the panel's own accumulated walk is dropped and it
  // starts over from the first page — cheaper and safer than reconciling an
  // in-flight cursor against whatever just landed.
  const [historyGeneration, setHistoryGeneration] = useState(0);

  // The rail is a reading aid for some wikis and the main surface for others —
  // deep trees need room, flat ones do not. Same grip as the chat's panels.
  const railRef = useRef<HTMLDivElement | null>(null);
  const railResize = usePaneResize({
    storageKey: "team-wiki:rail:width",
    initialWidth: 260,
    minWidth: 180,
    maxWidth: 480,
    anchor: "left",
    paneRef: railRef,
  });

  // Refetched on arrival rather than served from cache: a page published by an
  // agent is approved in the CHAT, and nothing there invalidates this cache —
  // so opening the wiki right afterwards showed the tree as it was before the
  // approval.
  const {
    currentData: tree,
    isLoading: treeLoading,
    error: treeError,
    refetch: refetchTree,
  } = useWikiPagesQuery({ spaceId: sourceId }, { skip: !sourceId, refetchOnMountOrArgChange: true });
  const localTree = useWikiPagesQuery({ spaceId }, { skip: !spaceId, refetchOnMountOrArgChange: true });
  const pages = useMemo(() => tree?.pages ?? [], [tree]);

  const treeStorage = useWikiTreeStorage();
  const treeState = useWikiTreeState(treeStorage, sourceId, pages, slug);
  const isRules = slug === RULES_PAGE_SLUG;

  const {
    currentData: pageDetail,
    isFetching: pageLoading,
    isError: pageError,
  } = useWikiPageQuery(
    { spaceId: sourceId, pageId: slug ?? "" },
    { skip: !sourceId || !slug || isRules, refetchOnMountOrArgChange: true },
  );
  const {
    currentData: rulesDetail,
    isFetching: rulesLoading,
    isError: rulesError,
  } = useWikiRulesQuery({ spaceId: sourceId }, { skip: !sourceId || !isRules, refetchOnMountOrArgChange: true });
  const detail =
    !sourceId || treeError || (isRules ? rulesError : pageError) ? undefined : isRules ? rulesDetail : pageDetail;

  const [createPage, { isLoading: creatingPage }] = useCreateWikiPageMutation();
  const [writePage, { isLoading: savingPage }] = useWriteWikiPageMutation();
  const [writeRules, { isLoading: savingRules }] = useWriteWikiRulesMutation();
  const [patchPage] = usePatchWikiPageMutation();
  const [prepareDocument] = usePrepareWikiDocumentMutation();
  const [deletePage] = useDeleteWikiPageMutation();

  // Where this page may be moved. The root is always offered; the rest is what
  // the depth cap and the page's own subtree leave available.
  const parentOptions = useMemo(() => {
    const root = { value: "", key: "__root__", label: t("rework.wiki.editor.root") };
    if (!detail) return [root];
    return [
      root,
      ...moveTargets(pages, detail.page.page_id).map((target) => ({
        value: target.page.page_id,
        key: target.page.page_id,
        label: target.path,
      })),
    ];
  }, [pages, detail, t]);

  /** Open a wiki page, or the wiki's root when `target` is null. */
  const pagePath = (target: string | null, origin = sourceId, hash = "") =>
    `/team/${routeTeamId}/wiki${target ? `/${encodeURIComponent(target)}` : ""}${origin !== spaceId ? `?source=${encodeURIComponent(origin)}` : ""}${hash}`;
  const goTo = (target: string | null, origin = sourceId, hash = "") => {
    if (!target) treeState.forgetLastPage();
    navigate(pagePath(target, origin, hash));
  };

  // Leaving an open editor throws the draft away — the page is re-read from the
  // server on arrival — so the user is asked first rather than told afterwards.
  // Blocking the router rather than the wiki's own links catches the team's
  // navigation panel and the browser's Back button too, which no in-page guard
  // could see.
  const leaveBlocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      editing && (currentLocation.pathname !== nextLocation.pathname || currentLocation.search !== nextLocation.search),
  );

  const leaveEditor = () => {
    activeEditor.current = null;
    setEditingTarget(null);
    setConflict(null);
  };

  // Navigating to another page while the editor is open must close it. Left
  // mounted, its draft would still be in state while `handleSave` now targets
  // the NEW page id — one click from overwriting page B with page A's text.
  useEffect(() => {
    activeEditor.current = null;
    setEditingTarget(null);
    setConflict(null);
    setShowHistory(false);
    setProposalsSpace(null);
    setImporting(false);
    setDeleteTarget(null);
    setCreating(false);
  }, [spaceId, sourceId, slug]);

  const handleSave = async (contentMd: string, placement: WikiPagePlacement | null) => {
    const editor = activeEditor.current;
    if (!editingTarget || !editor || inherited || !canEdit) return;
    setConflict(null);
    // Title and location first: a duplicate title is the likeliest refusal, and
    // it then lands before any text is written, with the draft still open.
    if (placement && (placement.title !== editingTarget.title || placement.parentId !== editingTarget.parentId)) {
      try {
        await patchPage({
          spaceId,
          pageId: editingTarget.pageId,
          // `parent_page_id: null` means "leave it where it is", so detaching a
          // page has its own flag — otherwise a move to the root is unsayable.
          updateWikiMetadataRequest: placement.parentId
            ? { title: placement.title, parent_page_id: placement.parentId }
            : { title: placement.title, move_to_root: true },
        }).unwrap();
        if (activeEditor.current !== editor) return;
        setEditingTarget((current) => current && { ...current, ...placement });
      } catch (error) {
        if (activeEditor.current !== editor) return;
        showError({
          summary: t("rework.wiki.errors.rename"),
          detail: isDuplicateTitle(error) ? t("rework.wiki.errors.duplicateTitle") : errorText(error),
        });
        return;
      }
    }
    try {
      const base = editingTarget.revisionId;
      if (isRules) {
        await writeRules({
          spaceId,
          updateWikiContentRequest: { content_md: contentMd, base_revision_id: base },
        }).unwrap();
      } else {
        await writePage({
          spaceId,
          pageId: editingTarget.pageId,
          updateWikiContentRequest: { content_md: contentMd, base_revision_id: base },
        }).unwrap();
      }
      if (activeEditor.current !== editor) return;
      setHistoryGeneration((n) => n + 1);
      leaveEditor();
    } catch (error) {
      // A stale base is the one failure with something useful to offer: the
      // server sends back what landed, so the editor shows it rather than
      // leaving the user to guess what they are about to overwrite. Anything
      // else is a real error and has to be said out loud.
      if (activeEditor.current !== editor) return;
      const stale = conflictFrom(error);
      if (stale) {
        setConflict(stale);
        // A retry deliberately publishes this complete draft against the newer
        // revision; its header still belongs to the user's captured draft.
        setEditingTarget((current) => (current ? { ...current, revisionId: stale.currentRevisionId } : current));
        return;
      }
      showError({ summary: t("rework.wiki.errors.save"), detail: errorText(error) });
    }
  };

  const openCreate = (parent: WikiPageSummary | null) => {
    setNewParent(parent);
    setNewTitle("");
    setCreating(true);
  };

  const closeCreate = () => {
    setCreating(false);
    setNewTitle("");
    setNewParent(null);
  };

  const handleCreate = async () => {
    const title = newTitle.trim();
    if (!canEdit || !title) return;
    try {
      const created = await createPage({
        spaceId,
        createWikiPageRequest: { title, content_md: "", parent_page_id: newParent?.page_id ?? null },
      }).unwrap();
      closeCreate();
      goTo(created.page.slug, spaceId);
    } catch (error) {
      showError({
        summary: t("rework.wiki.errors.create"),
        detail: isDuplicateTitle(error) ? t("rework.wiki.errors.duplicateTitle") : errorText(error),
      });
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget || deleting || inherited || !canEdit) return;
    const target = deleteTarget;
    const deletingCurrent = target.page_id === detail?.page.page_id;
    setDeleting(true);
    try {
      await deletePage({ spaceId, pageId: target.page_id }).unwrap();
      setDeleteTarget(null);
      // Closed before navigating, or the leave-the-draft guard asks about a page that is gone.
      if (deletingCurrent) flushSync(leaveEditor);
      // The cached tree still lists this page, and the root would redirect to it.
      await refetchTree();
      if (deletingCurrent) {
        const parent =
          target.kind === "file" ? pages.find((page) => page.page_id === target.parent_page_id) : undefined;
        goTo(parent?.slug ?? null);
      }
    } catch (error) {
      // The commonest refusal is "delete its children first" — a 409 the user
      // can act on, so it must reach them rather than looking like a dead click.
      showError({
        summary: t(target.kind === "file" ? "rework.wiki.files.deleteError" : "rework.wiki.errors.delete"),
        detail: errorText(error),
      });
    } finally {
      setDeleting(false);
    }
  };

  if (!spaceId) {
    return (
      <div className={styles.frame} data-shell-scroll="contained">
        <div className={styles.page}>
          <div className={styles.state}>{t(treeError ? "rework.wiki.notFound" : "rework.wiki.missingTeam")}</div>
        </div>
      </div>
    );
  }

  if (treeLoading) {
    return (
      <div className={styles.frame} data-shell-scroll="contained">
        <div className={styles.page}>
          <div className={styles.state}>
            <Spinner />
          </div>
        </div>
      </div>
    );
  }

  // The URL always names its page, so moving a page in the tree cannot change
  // which page is open and close a draft. Replaced, so Back does not return here.
  if (!slug && treeState.homeSlug) return <Navigate to={pagePath(treeState.homeSlug)} replace />;

  const hasPages = pages.some((page) => page.kind !== "rules");

  return (
    <div className={styles.frame} data-shell-scroll="contained">
      {/* Keep the selected file through the access refresh triggered by the OS file picker. */}
      {importing && editOffered && !editing && (
        <WikiImport
          key={spaceId}
          spaceId={spaceId}
          canImport={canEdit}
          onClose={() => setImporting(false)}
          onImported={(rootSlug) => {
            setImporting(false);
            navigate(`/team/${routeTeamId}/wiki/${rootSlug}`);
          }}
        />
      )}
      {proposalsSpace === spaceId && (
        <WikiProposals
          key={spaceId}
          spaceId={spaceId}
          canEdit={canEdit}
          pages={localTree.currentData?.pages ?? []}
          onClose={() => setProposalsSpace(null)}
        />
      )}
      <div className={styles.page}>
        <div
          className={styles.railColumn}
          ref={railRef}
          style={{ width: `min(${railResize.width}px, 45vw)` }}
          data-dragging={railResize.dragging ? "true" : undefined}
        >
          <div className={styles.railHeader}>
            <span className={styles.railTitleGroup}>
              <span className={styles.railTitle}>{t("rework.wiki.title")}</span>
            </span>
            {/* Not while a draft is open: creating a page navigates to it, and
                the prompt would come after the page already existed. */}
            {editOffered && !editing && (
              <Button
                color="primary"
                variant="text"
                size="small"
                icon={{ category: "outlined", type: "add" }}
                disabled={!canEdit}
                onClick={() => openCreate(null)}
                data-tour={TOUR_ANCHORS.wikiNewPage}
              >
                {t("rework.wiki.newPage")}
              </Button>
            )}
          </div>
          <Button color="primary" variant="text" size="small" onClick={() => setProposalsSpace(spaceId)}>
            {t("rework.wiki.proposals.title")}
          </Button>
          {editOffered && !editing && (
            <Button color="primary" variant="text" size="small" disabled={!canEdit} onClick={() => setImporting(true)}>
              {t("rework.wiki.import.title")}
            </Button>
          )}
          <TextInput
            aria-label={t("rework.resourceScope.search")}
            placeholder={t("rework.resourceScope.search")}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            maxLength={255}
            showCharacterCount={false}
          />
          <div
            className={styles.sources}
            data-tour={
              (space?.kind === "team" || space?.kind === "project") && sources.length > 1
                ? TOUR_ANCHORS.wikiSources
                : undefined
            }
          >
            {sources.map((origin) => (
              <WikiSourceTree
                key={origin.id}
                source={origin}
                treeStorage={treeStorage}
                local={origin.id === spaceId}
                activeSlug={origin.id === sourceId ? slug : undefined}
                search={search.trim()}
                canEdit={origin.id === spaceId && canEdit && !editing}
                onSelect={(target) => goTo(target, origin.id)}
                onAddChild={openCreate}
              />
            ))}
          </div>
          <div
            className={styles.resizeHandle}
            role="separator"
            aria-orientation="vertical"
            aria-label={t("rework.wiki.resizeRail")}
            {...railResize.handleProps}
          />
        </div>

        {/* First, and from captured values: a refetch landing mid-draft must not
            swap the editor for a spinner and take the text with it. */}
        {/* The editor is code-split; an empty fallback would blank the whole
            pane, Save and Cancel included, for the length of the chunk fetch. */}
        {editingTarget ? (
          <Suspense
            fallback={
              <div className={styles.state}>
                <Spinner />
              </div>
            }
          >
            <WikiEditor
              key={editorGeneration}
              title={editingTarget.title}
              placement={
                isRules
                  ? undefined
                  : {
                      parentId: editingTarget.parentId,
                      parentOptions,
                      onDelete: () => setDeleteTarget(detail?.page ?? null),
                    }
              }
              initialContent={editingTarget.content}
              initialFormat={editingTarget.format}
              initialError={editingTarget.formatError}
              onPrepare={
                isRules
                  ? undefined
                  : (request) => prepareDocument({ spaceId, prepareWikiDocumentRequest: request }).unwrap()
              }
              maxChars={isRules ? MAX_RULES_CHARS : MAX_PAGE_CHARS}
              saving={savingPage || savingRules}
              conflict={conflict}
              hint={isRules && !editingTarget.revisionId ? t("rework.wiki.rules.templateHint") : undefined}
              onSave={handleSave}
              onCancel={() => {
                cancelRequestedTour(WIKI_TOUR.id);
                leaveEditor();
              }}
              onTakeTheirs={() => {
                if (!conflict) return;
                setEditingTarget((current) =>
                  current
                    ? {
                        ...current,
                        content: conflict.currentContentMd,
                        format: conflict.currentFormat,
                        formatError: null,
                        revisionId: conflict.currentRevisionId,
                      }
                    : current,
                );
                setConflict(null);
                setEditorGeneration((n) => n + 1);
              }}
            />
          </Suspense>
        ) : !hasPages && !isRules && !slug && !treeError ? (
          <PageEmptyState
            icon="book_2"
            message={t(editOffered ? "rework.wiki.empty.editor" : "rework.wiki.empty.member")}
            action={
              editOffered
                ? { label: t("rework.wiki.newPage"), disabled: !canEdit, onClick: () => openCreate(null) }
                : undefined
            }
          />
        ) : (pageLoading || rulesLoading) && !detail ? (
          <div className={styles.state}>
            <Spinner />
          </div>
        ) : !detail ? (
          <div className={styles.state}>{t("rework.wiki.notFound")}</div>
        ) : (
          <WikiArticle
            key={`${sourceId}:${detail.page.page_id}:${detail.revision_id}`}
            spaceId={sourceId}
            inheritedFrom={inherited ? source : undefined}
            pageHref={(target, hash) => buildFrontendPath(pagePath(target, sourceId, hash))}
            detail={detail}
            pages={pages}
            canEdit={canEdit && !inherited}
            editOffered={editOffered && !inherited}
            isRules={isRules}
            onDelete={setDeleteTarget}
            onEdit={() => {
              if (inherited || !canEdit) return;
              activeEditor.current = {};
              setEditingTarget({
                pageId: detail.page.page_id,
                title: isRules ? t("rework.wiki.rules.title") : detail.page.title,
                parentId: pages.some((p) => p.page_id === detail.page.parent_page_id)
                  ? (detail.page.parent_page_id ?? "")
                  : "",
                // The rules page opens on a starting outline the first time, so
                // an editor is not asked to invent the shape of the one page
                // every agent reads. Nothing is stored until they save.
                content: isRules ? rulesDraft(detail, t("rework.wiki.rules.template")) : detail.content_md,
                format: isRules ? null : detail.format,
                formatError: isRules ? null : detail.format_error,
                revisionId: detail.revision_id ?? null,
              });
            }}
            onOpenHistory={() => setShowHistory((shown) => !shown)}
            onNavigate={(target, hash) => goTo(target, sourceId, hash)}
            onNavigateRoot={() => goTo(null)}
          />
        )}

        {detail?.revision_id && (
          <WikiRevisions
            // A new page id already needs a fresh walk; folding it into the key
            // (rather than a separate effect keyed on the prop) means a local
            // mutation and a page change are the same "start over" mechanism,
            // not two. Changing page already closes the panel (below),
            // so this never fights the close-on-navigate behavior.
            key={`${sourceId}:${detail.page.page_id}-${historyGeneration}`}
            open={showHistory}
            spaceId={sourceId}
            pageId={detail.page.page_id}
            currentRevisionId={detail.revision_id ?? null}
            canRestore={canEdit && !inherited}
            onClose={() => setShowHistory(false)}
          />
        )}

        <Dialog
          open={creating}
          title={
            newParent
              ? t("rework.wiki.newPageDialog.childTitle", { parent: newParent.title })
              : t("rework.wiki.newPageDialog.title")
          }
          confirmLabel={t("rework.wiki.newPageDialog.confirm")}
          tourAnchor={TOUR_ANCHORS.wikiNewPageDialog}
          confirmDisabled={!canEdit || !newTitle.trim() || creatingPage}
          onConfirm={() => void handleCreate()}
          onCancel={() => {
            cancelRequestedTour(WIKI_TOUR.id);
            closeCreate();
          }}
        >
          <TextInput
            label={t("rework.wiki.newPageDialog.label")}
            value={newTitle}
            onChange={(event) => setNewTitle(event.target.value)}
            autoFocus
          />
        </Dialog>

        <ConfirmationDialog
          open={leaveBlocker.state === "blocked"}
          title={t("rework.wiki.leaveDialog.title")}
          message={t("rework.wiki.leaveDialog.message", { title: editingTarget?.title ?? "" })}
          confirmLabel={t("rework.wiki.leaveDialog.confirm")}
          cancelLabel={t("rework.wiki.leaveDialog.cancel")}
          criticalAction
          onConfirm={() => {
            leaveEditor();
            leaveBlocker.proceed?.();
          }}
          onCancel={() => leaveBlocker.reset?.()}
        />

        <ConfirmationDialog
          open={deleteTarget !== null}
          title={t(deleteTarget?.kind === "file" ? "rework.wiki.files.deleteTitle" : "rework.wiki.deleteDialog.title")}
          message={t(
            deleteTarget?.kind === "file" ? "rework.wiki.files.deleteMessage" : "rework.wiki.deleteDialog.message",
            { title: deleteTarget?.title ?? "" },
          )}
          confirmLabel={t(
            deleteTarget?.kind === "file" ? "rework.resources.action.delete" : "rework.wiki.deleteDialog.confirm",
          )}
          cancelLabel={t("common.cancel")}
          confirmDisabled={!canEdit || deleting}
          dismissible={!deleting}
          criticalAction
          onConfirm={() => void handleDelete()}
          onCancel={() => {
            if (!deleting) setDeleteTarget(null);
          }}
        />
      </div>
    </div>
  );
}

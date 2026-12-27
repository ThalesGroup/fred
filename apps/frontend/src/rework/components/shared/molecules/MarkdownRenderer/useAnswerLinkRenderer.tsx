// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useMemo, type AnchorHTMLAttributes } from "react";
import { useTranslation } from "react-i18next";
import type { VectorSearchHit } from "../../../../../slices/runtime/runtimeOpenApi";
import type { RawUiPart } from "@rework/types/parts";
import { safeHttpUrl } from "@rework/utils/externalUrl";
import { isSafeRootPath, resolveSourceHref } from "@rework/utils/frontendPath";
import { Tooltip } from "@shared/atoms/Tooltip/Tooltip";
import { useTraceDrawer } from "../ThoughtTrace/traceDrawerContext";
import { ArtifactLinkChip, conversationArtifactForHref } from "../ArtifactLinks/ArtifactLinkChip";

const NO_PARTS: readonly RawUiPart[] = [];
const NO_SOURCES: readonly VectorSearchHit[] = [];

/** Only explicit destinations participate: never resolve a relative model guess. */
function answerUrl(href: string | null | undefined): URL | undefined {
  if (!href || (!isSafeRootPath(href) && !safeHttpUrl(href))) return;
  const url = new URL(resolveSourceHref(href), window.location.origin);
  if (!url.username && !url.password) return url;
}

export function classifyAnswerLink(
  href: string | undefined,
  emitted: ReadonlySet<string>,
): { kind: "emitted" | "external" | "text"; href?: string } {
  if (href && /^mailto:/i.test(href)) return { kind: "external", href };
  const url = answerUrl(href);
  if (!url) return { kind: "text" };
  const target = href!.startsWith("/") ? url.pathname + url.search + url.hash : url.href;
  if (emitted.has(url.href)) return { kind: "emitted", href: target };
  return url.origin !== window.location.origin ? { kind: "external", href: target } : { kind: "text" };
}

/** Shared by model prose, questions and reasoning; human Markdown keeps its own links. */
export function useAnswerLinkRenderer(
  parts: readonly RawUiPart[] = NO_PARTS,
  sources: readonly VectorSearchHit[] = NO_SOURCES,
) {
  const { t } = useTranslation();
  const { linkAliases } = useTraceDrawer();
  return useMemo(() => {
    const emitted = new Set<string>();
    for (const href of [
      ...parts.flatMap((part) => (part.type === "link" && typeof part.href === "string" ? [part.href] : [])),
      ...sources.map((source) => source.citation_url),
    ]) {
      const url = answerUrl(href);
      if (url) emitted.add(url.href);
    }
    const aliases = new Map<string, string | null>();
    for (const [source, target] of Object.entries(linkAliases ?? {})) {
      const from = answerUrl(source);
      const to = answerUrl(target);
      if (from?.origin !== window.location.origin) continue;
      // A spelling change grants nothing: the copied destination must still be
      // same-origin and emitted by this turn, using the existing URL normalization.
      if (target !== null && (to?.origin !== window.location.origin || !emitted.has(to.href))) continue;
      const previous = aliases.get(from.href);
      aliases.set(from.href, aliases.has(from.href) && answerUrl(previous)?.href !== to?.href ? null : target);
    }
    return function AnswerLink({ href, children, title }: AnchorHTMLAttributes<HTMLAnchorElement>) {
      const original = answerUrl(href);
      const copied = original ? aliases.get(original.href) : undefined;
      if (copied === null)
        return (
          <Tooltip content={t("chatbot.artifactLinks.unavailable")} asChild>
            <span tabIndex={0}>{children}</span>
          </Tooltip>
        );
      if (copied !== undefined) href = copied;
      const artifact = href ? conversationArtifactForHref(href, parts) : undefined;
      if (artifact)
        return (
          <ArtifactLinkChip link={artifact} title={title}>
            {children}
          </ArtifactLinkChip>
        );
      const link = classifyAnswerLink(href, emitted);
      if (link.kind === "text") {
        return (
          <Tooltip content={t("chatbot.links.unverified")} asChild>
            <span tabIndex={0}>{children}</span>
          </Tooltip>
        );
      }
      const external =
        /^mailto:/i.test(link.href!) || new URL(link.href!, window.location.origin).origin !== window.location.origin;
      return (
        <Tooltip content={title} asChild>
          <a
            href={link.href}
            target={external ? "_blank" : undefined}
            rel={external ? "noopener noreferrer" : undefined}
          >
            {children}
          </a>
        </Tooltip>
      );
    };
  }, [parts, sources, t, linkAliases]);
}

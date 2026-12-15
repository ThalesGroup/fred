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

import { Tooltip } from "@shared/atoms/Tooltip/Tooltip";
import { forwardRef, useMemo } from "react";
import { useTranslation } from "react-i18next";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import { safeHttpUrl } from "@rework/utils/externalUrl";
import { isSafeRootPath, resolveSourceHref } from "@rework/utils/frontendPath";
import rehypeKatex from "rehype-katex";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import { CodeBlock } from "../CodeBlock/CodeBlock";
import { HeadingWithAnchor } from "./HeadingWithAnchor";
import { MindMapBlock } from "../MindMapBlock";
import { MermaidBlock } from "../MermaidBlock/MermaidBlock";
import { SourceBadge } from "../../atoms/SourceBadge/SourceBadge";
import styles from "./MarkdownRenderer.module.css";
import { markdownSyntaxPlugins } from "./markdownSyntax";
import { makeReclaimUnknownDirectives } from "./markdownDirectives";
import { getStreamingMarkdownState, type PendingStreamingFence } from "./streamingGuard";

/** Preserve the recorded label without fetching an image in a diagnostic replay. */
export function MarkdownImageLabel({ alt }: { alt?: string }) {
  return <span>{alt}</span>;
}

interface MarkdownRendererProps {
  text: string;
  /** Optional native rendering for explicitly supported fenced blocks. */
  codeBlockRenderer?: (code: string, language?: string) => React.ReactNode;
  imageRenderer?: React.ComponentType<{ src?: string; alt?: string }>;
  linkRenderer?: React.ComponentType<React.AnchorHTMLAttributes<HTMLAnchorElement>>;
  /** Keep document-provided diagrams inert, including their external assets. */
  diagramsAsCode?: boolean;
  /** Present local file references as labels instead of application routes. */
  localLinksAsText?: boolean;
  onSourceClick?: (index: number) => void;
  streaming?: boolean;
  /** Drop the prose reading-width cap so wide content (CSV tables) can fill the
   *  available width. Use in full-page previews, not in the chat transcript. */
  fullWidth?: boolean;
  /** Compact typography for dense tool catalogs. */
  compact?: boolean;
  /** Give h2/h3 headings a slug `id` and a hover copy-link button so deep
   *  links can target them — long-lived documents (Help Center articles),
   *  not chat messages. */
  headingAnchors?: boolean;
  /** Render as phrasing content: the wrapper and every paragraph become
   *  `span`s. For a one- or two-line string sitting inside a line of its own
   *  layout (an announcement banner's short description), where a `p` would
   *  be both wrong semantically and a block in the middle of a flex row.
   *  Block constructs — headings, lists, tables — have nowhere to go in that
   *  context, so do not author them there. */
  inline?: boolean;
  /** Open every link in a new tab, for content shown over the app (a dialog) that
   *  a click must not navigate away from. */
  linksInNewTab?: boolean;
  /** Render an image from another origin as a link: model output must not make
   *  the browser fetch an external URL without the person's click. */
  externalImagesAsLinks?: boolean;
}

interface MdastNode {
  type: string;
  name?: string;
  children?: MdastNode[];
  data?: Record<string, unknown>;
}

interface HastNode {
  type: string;
  tagName?: string;
  children?: HastNode[];
  properties?: Record<string, unknown>;
  value?: string;
}

/**
 * Remark plugin: map :::details[Title] container directives to native
 * <details><summary> elements via hast data properties.
 * Must run after remarkDirective (which parses the directive syntax).
 */
function remarkDetailsDirective() {
  return (tree: MdastNode) => {
    walkMdast(tree, (node: MdastNode) => {
      if (node.type !== "containerDirective" || node.name !== "details") return;
      node.data = { ...node.data, hName: "details" };
      const label = node.children?.find((c: MdastNode) => c.type === "directiveLabel");
      if (label) {
        label.data = { ...label.data, hName: "summary" };
      }
    });
  };
}

function fencedLanguage(codeNode: HastNode): string | undefined {
  const className = codeNode.properties?.className;
  const classes = Array.isArray(className) ? className.join(" ") : String(className ?? "");
  return /language-([\w-]+)/.exec(classes)?.[1];
}

function hastText(node: HastNode): string {
  if (node.type === "text") return node.value ?? "";
  return (node.children ?? []).map(hastText).join("");
}

function walkMdast(node: MdastNode, visitor: (n: MdastNode) => void) {
  visitor(node);
  if (Array.isArray(node.children)) {
    for (const child of node.children) walkMdast(child, visitor);
  }
}

/**
 * Rehype plugin: transform [N] text patterns into <sup class="fred-cite" data-n="N">
 * elements in the hast tree before sanitization. Skips code/pre/kbd/samp nodes.
 * Does not depend on unist-util-visit — uses a plain recursive tree rebuild.
 */
function rehypeCitations() {
  const SKIP_TAGS = new Set(["code", "pre", "kbd", "samp"]);
  const RE = /\[(\d+)\]/g;

  function processChildren(children: HastNode[], parentTagName?: string): HastNode[] {
    if (parentTagName && SKIP_TAGS.has(parentTagName)) return children;

    const result: HastNode[] = [];
    for (const child of children) {
      if (child.type === "element" && child.children) {
        result.push({ ...child, children: processChildren(child.children, child.tagName) });
      } else if (child.type === "text") {
        RE.lastIndex = 0;
        if (!RE.test(child.value)) {
          result.push(child);
          continue;
        }
        RE.lastIndex = 0;
        let last = 0;
        let m: RegExpExecArray | null;
        while ((m = RE.exec(child.value)) !== null) {
          if (m.index > last) result.push({ type: "text", value: child.value.slice(last, m.index) });
          result.push({
            type: "element",
            tagName: "sup",
            properties: { className: ["fred-cite"], "data-n": m[1] },
            children: [{ type: "text", value: `[${m[1]}]` }],
          });
          last = m.index + m[0].length;
        }
        if (last < child.value.length) result.push({ type: "text", value: child.value.slice(last) });
      } else {
        result.push(child);
      }
    }
    return result;
  }

  return (tree: { children?: HastNode[] }) => {
    if (tree.children) {
      tree.children = processChildren(tree.children);
    }
  };
}

// Sanitize schema extended once at module level — never recreated.
// - className added to global (*): rehype-sanitize strips it by default, which
//   breaks KaTeX layout (CSS targets .katex/.base/… class selectors) and
//   language detection on fenced code blocks (language-python class stripped).
// - style on span: KaTeX uses inline styles for vertical positioning
// - data-n on sup: citation badges injected by rehypeCitations
// - details + summary: native collapsible from :::details directives
const sanitizeSchema = {
  ...defaultSchema,
  tagNames: [...(defaultSchema.tagNames ?? []), "details", "summary"],
  attributes: {
    ...defaultSchema.attributes,
    "*": [...(defaultSchema.attributes?.["*"] ?? []), "className"],
    span: [...(defaultSchema.attributes?.span ?? []), "style"],
    sup: [...(defaultSchema.attributes?.sup ?? []), "data-n"],
  },
};

// Plugin arrays are module-level constants so ReactMarkdown receives stable
// references across renders — avoids re-parsing the full content on every
// streaming delta.
const REMARK_PLUGINS: Parameters<typeof ReactMarkdown>[0]["remarkPlugins"] = [
  ...markdownSyntaxPlugins,
  remarkDetailsDirective,
  makeReclaimUnknownDirectives(),
];

const REHYPE_PLUGINS: Parameters<typeof ReactMarkdown>[0]["rehypePlugins"] = [
  rehypeCitations,
  [rehypeKatex, { output: "html" }],
  [rehypeSanitize, sanitizeSchema],
];

function SameOriginImage({ node: _node, ...props }: React.ImgHTMLAttributes<HTMLImageElement> & { node?: unknown }) {
  const src = typeof props.src === "string" ? props.src : "";
  let url: URL | undefined;
  try {
    url = new URL(src, window.location.origin);
  } catch {
    url = undefined;
  }
  if (src && url?.origin === window.location.origin) return <img {...props} />;
  return (
    <a href={src || undefined} target="_blank" rel="noopener noreferrer">
      {props.alt || url?.host}
    </a>
  );
}

// Mermaid fetches the images a diagram names (image shapes, HTML labels) while it
// renders, before any sanitization: with external images as links, a diagram that
// names an external address is shown as source instead of being rendered.
const EXTERNAL_ADDRESS = /(?:\b[a-z][a-z0-9+.-]*:)?\/\/[^\s/]/i;

export const MarkdownRenderer = forwardRef<HTMLDivElement, MarkdownRendererProps>(function MarkdownRenderer(
  {
    text,
    imageRenderer,
    codeBlockRenderer,
    linkRenderer,
    diagramsAsCode = false,
    localLinksAsText = false,
    onSourceClick,
    streaming = false,
    fullWidth = false,
    compact = false,
    headingAnchors = false,
    inline = false,
    linksInNewTab = false,
    externalImagesAsLinks = false,
  },
  ref,
) {
  const { t } = useTranslation();
  const { stableMarkdown, pendingFence } = useMemo(
    () => (streaming ? getStreamingMarkdownState(text) : { stableMarkdown: text, pendingFence: null }),
    [streaming, text],
  );

  // Stable reference across renders — prevents react-markdown from treating
  // component functions as new types on every render, which would remount block
  // components (MermaidBlock, CodeBlock) and cause their effects to re-fire.
  const components = useMemo(
    () => ({
      ...(externalImagesAsLinks ? { img: SameOriginImage } : {}),
      ...(imageRenderer ? { img: imageRenderer } : {}),
      ...(linkRenderer ? { a: linkRenderer } : {}),
      ...(localLinksAsText
        ? {
            a: ({ href, children, title }: { href?: string; children?: React.ReactNode; title?: string }) =>
              href &&
              (/^mailto:/i.test(href) || (safeHttpUrl(href) && new URL(href).origin !== window.location.origin)) ? (
                <Tooltip content={title} asChild>
                  <a href={href} target="_blank" rel="noopener noreferrer">
                    {children}
                  </a>
                </Tooltip>
              ) : (
                <Tooltip content={href} asChild>
                  <span tabIndex={0}>{children}</span>
                </Tooltip>
              ),
          }
        : {}),
      // pre: every fenced/indented block lands here, with or without a language.
      // react-markdown v9 dropped the `inline` prop, so the parent element is
      // the only reliable block-vs-inline signal — a `language-*` class is not.
      pre({ node, children }: { node?: HastNode; children?: React.ReactNode }) {
        const codeNode = node?.children?.find((c) => c.type === "element" && c.tagName === "code");
        if (!codeNode) return <pre>{children}</pre>;
        const lang = fencedLanguage(codeNode);
        const code = hastText(codeNode).replace(/\n$/, "");
        const custom = codeBlockRenderer?.(code, lang);
        if (custom != null) return custom;
        if (!diagramsAsCode && (lang === "mindmap" || lang === "mindmap-json")) {
          return <MindMapBlock code={code} language={lang} />;
        }
        if (!diagramsAsCode && lang === "mermaid" && !(externalImagesAsLinks && EXTERNAL_ADDRESS.test(code))) {
          return <MermaidBlock code={code} />;
        }
        return <CodeBlock code={code} language={lang} />;
      },
      // code: only inline code reaches here — block code is consumed by `pre` above
      code({ children }: { children?: React.ReactNode }) {
        return <CodeBlock code={String(children)} inline />;
      },
      // hr: suppress horizontal rules — visual noise in a chat context
      hr: () => null,
      // sup: citation badges injected by rehypeCitations → SourceBadge
      sup({ children, ...props }: React.HTMLAttributes<HTMLElement>) {
        const n = (props as Record<string, unknown>)["data-n"];
        if (n !== undefined && onSourceClick) {
          return <SourceBadge index={Number(n)} onClick={() => onSourceClick(Number(n))} />;
        }
        return <sup {...props}>{children}</sup>;
      },
      // h2/h3 → anchored headings (slug id + hover copy-link) when enabled
      ...(headingAnchors
        ? {
            h2: ({ children }: { children?: React.ReactNode }) => (
              <HeadingWithAnchor level={2}>{children}</HeadingWithAnchor>
            ),
            h3: ({ children }: { children?: React.ReactNode }) => (
              <HeadingWithAnchor level={3}>{children}</HeadingWithAnchor>
            ),
          }
        : {}),
      ...(inline
        ? {
            p: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
          }
        : {}),
      ...(linksInNewTab
        ? {
            a: ({ node: _node, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { node?: unknown }) => (
              <a {...props} target="_blank" rel="noopener noreferrer" />
            ),
          }
        : {}),
    }),
    [
      onSourceClick,
      headingAnchors,
      inline,
      linksInNewTab,
      externalImagesAsLinks,
      localLinksAsText,
      imageRenderer,
      codeBlockRenderer,
      linkRenderer,
      diagramsAsCode,
    ],
  );

  function pendingFenceLanguage(fence: PendingStreamingFence): string {
    if (fence.kind === "code") {
      return fence.label ?? "plaintext";
    }
    if (fence.kind === "math") {
      return "math";
    }
    return fence.label ?? "directive";
  }

  function pendingFenceStreamingLabel(fence: PendingStreamingFence): string {
    if (fence.kind === "code") {
      return "Generating code block...";
    }
    if (fence.kind === "math") {
      return "Generating math block...";
    }
    return "Generating directive block...";
  }

  function renderPendingFence(fence: PendingStreamingFence | null) {
    if (fence === null) {
      return null;
    }
    if (fence.kind === "code" && fence.label === "mermaid") {
      return <span role="status">{t("mermaid.generating")}</span>;
    }

    return (
      <CodeBlock
        code={fence.content}
        language={pendingFenceLanguage(fence)}
        streaming
        streamingLabel={pendingFenceStreamingLabel(fence)}
      />
    );
  }

  const Wrapper = inline ? "span" : "div";

  return (
    <Wrapper
      ref={ref as React.Ref<HTMLDivElement & HTMLSpanElement>}
      className={`${styles.root}${fullWidth ? ` ${styles.fullWidth}` : ""}${compact ? ` ${styles.compact}` : ""}${inline ? ` ${styles.inline}` : ""}`}
      data-copyable-content
    >
      {stableMarkdown ? (
        <ReactMarkdown
          remarkPlugins={REMARK_PLUGINS}
          rehypePlugins={REHYPE_PLUGINS}
          components={components}
          urlTransform={(url, key) => {
            const safe = defaultUrlTransform(url);
            if (safe.startsWith("/") && !isSafeRootPath(safe)) return "";
            return key === "href" && !localLinksAsText ? resolveSourceHref(safe) : safe;
          }}
        >
          {stableMarkdown}
        </ReactMarkdown>
      ) : null}
      {renderPendingFence(pendingFence)}
    </Wrapper>
  );
});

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

import { lazy, memo, Suspense, useState, type ComponentType } from "react";
import { useTranslation } from "react-i18next";
import type { SyntaxHighlighterProps } from "react-syntax-highlighter";
import { oneDark, oneLight } from "react-syntax-highlighter/dist/esm/styles/prism";
import { useIsDark } from "../../../../core/hooks/useIsDark";
import { writeRichClipboard } from "@rework/utils/clipboardUtils";
import { LoadErrorBoundary } from "@shared/molecules/LoadErrorBoundary/LoadErrorBoundary";
import styles from "./CodeBlock.module.css";

// Prism and its grammars load with the first code block; until then the code
// shows as plain text in the same frame.
const SyntaxHighlighter = lazy<ComponentType<SyntaxHighlighterProps>>(async () => ({
  default: (await import("react-syntax-highlighter")).Prism,
}));

interface CodeBlockProps {
  code: string;
  /** Optional source copied by the button when it must differ from the rendered representation. */
  copyText?: string;
  language?: string;
  inline?: boolean;
  streaming?: boolean;
  streamingLabel?: string;
  /** Hide the built-in copy button — use when the host already offers one (e.g. in a drawer header). */
  hideCopy?: boolean;
}

export const CodeBlock = memo(function CodeBlock({
  code,
  copyText,
  language,
  inline = false,
  streaming = false,
  streamingLabel = "Generating code block...",
  hideCopy = false,
}: CodeBlockProps) {
  const [copied, setCopied] = useState(false);
  const isDark = useIsDark();
  const { t } = useTranslation();

  if (inline) {
    return <code className={styles.inline}>{code}</code>;
  }

  function handleCopy() {
    writeRichClipboard("", copyText ?? code).then((ok) => {
      if (ok) {
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      }
    });
  }

  // Same box, wrapping and scrolling as the highlighted block, so nothing moves when colors arrive.
  const plainCode = (
    <pre className={styles.plainSource}>
      <code>{code}</code>
    </pre>
  );

  return (
    <div className={styles.block}>
      <div className={styles.header} data-clipboard-ignore>
        <span className={styles.lang}>{language ?? "plaintext"}</span>
        {!hideCopy && (
          <button type="button" className={styles.copy} onClick={handleCopy} aria-label={t("common.copyCode")}>
            {copied ? `✓ ${t("common.copied")}` : t("common.copy")}
          </button>
        )}
      </div>
      {streaming ? (
        <div className={`${styles.body} ${styles.streamingBody}`}>
          <span className={styles.loading}>{streamingLabel}</span>
          <pre className={styles.streamingSource}>{code || " "}</pre>
        </div>
      ) : (
        <LoadErrorBoundary
          fallback={
            <>
              <p className={styles.highlightFailed} role="alert">
                {t("common.codeHighlightFailed")}
              </p>
              {plainCode}
            </>
          }
        >
          <Suspense fallback={plainCode}>
            <SyntaxHighlighter
              language={language ?? "plaintext"}
              style={isDark ? oneDark : oneLight}
              customStyle={{
                margin: 0,
                padding: "var(--spacing-m)",
                background: "var(--surface-container)",
                fontSize: "0.875rem",
                lineHeight: "1.6",
                fontFamily: '"Geist Mono", "Fira Code", ui-monospace, monospace',
                overflowX: "auto",
                borderRadius: 0,
              }}
              codeTagProps={{ style: { fontFamily: "inherit" } }}
            >
              {code}
            </SyntaxHighlighter>
          </Suspense>
        </LoadErrorBoundary>
      )}
    </div>
  );
});

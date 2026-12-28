// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import Button from "@shared/atoms/Button/Button";
import { MaterialIcon } from "@shared/atoms/Icon/Icon";
import TextInput from "@shared/atoms/TextInput/TextInput";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { isAlias, isMap, isNode, parseDocument, visit } from "yaml";
import { ProcessYamlEditor } from "../../ProcessPages/ProcessYamlEditor";
import styles from "./ModelCatalog.module.css";

const key = "rework.admin.capabilities.organizationModels.metadata.parameters";
const catalog = {
  temperature: 0,
  max_tokens: 4096,
  top_p: 0.9,
  seed: 42,
  "chat_template_kwargs.preserve_thinking": true,
  "chat_template_kwargs.truncate_history_thinking": false,
  "chat_template_kwargs.enable_thinking": true,
  "chat_template_kwargs.thinking_budget": 1024,
  stop: ["<end>"],
  frequency_penalty: 0,
  presence_penalty: 0,
  top_k: 40,
  min_p: 0.05,
  repetition_penalty: 1,
  logprobs: true,
  top_logprobs: 5,
  "response_format.type": "json_object",
  parallel_tool_calls: true,
};

const managed = new Set(
  "model messages input instructions system prompt tools functions function_call tool_choice stream stream_options extra_body extra_query reasoning reasoning_effort reasoning_content previous_response_id conversation store include background max_output_tokens max_completion_tokens n user metadata url endpoint models route provider fallbacks chat_template".split(
    " ",
  ),
);
const forbidden = new Set(
  "__proto__ prototype constructor authorization api_key apikey password secret token access_token headers extra_headers base_url api_root credentials api_version api_base auth".split(
    " ",
  ),
);

export function parseParameters(text: string, omitEmptyTemplate = false) {
  if (text.length > 16384) return { error: "size" } as const;
  try {
    const doc = parseDocument(text.trim() ? text : "{}", { stringKeys: true, strict: true });
    if (doc.errors.length || doc.warnings.length || !isMap(doc.contents)) {
      return { error: "syntax", line: doc.errors[0]?.linePos?.[0]?.line } as const;
    }
    visit(doc, (kind, node) => {
      if (isAlias(node) || (isNode(node) && node.tag)) throw new Error();
      if (kind === "key" && (!node || !/^[a-zA-Z0-9_-]{1,80}$/.test(String(node)))) throw new Error();
    });
    const data: Record<string, unknown> = doc.toJS({ maxAliasCount: 0 });
    // Keep the editable placeholder out of the provider payload and its size limits.
    const templateNode = doc.get("chat_template_kwargs", true);
    if (omitEmptyTemplate && isMap(templateNode) && !templateNode.items.length) {
      delete data.chat_template_kwargs;
      templateNode.flow = false;
    }
    const valid = (value: unknown, depth: number): boolean => {
      if (depth > 8) return false;
      if (Array.isArray(value)) return value.length <= 128 && value.every((item) => valid(item, depth + 1));
      if (value && typeof value === "object") {
        const entries = Object.entries(value);
        return (
          entries.length <= 64 &&
          entries.every(
            ([name, item]) => !forbidden.has(name.toLowerCase().replaceAll("-", "_")) && valid(item, depth + 1),
          )
        );
      }
      if (typeof value === "number")
        return Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value));
      return typeof value !== "string" || !value.includes("\0");
    };
    if (!valid(data, 0)) return { error: "invalid" } as const;
    if (Object.keys(data).some((name) => managed.has(name.toLowerCase().replaceAll("-", "_"))))
      return { error: "reserved" } as const;
    if (new TextEncoder().encode(JSON.stringify(data)).length > 16384) return { error: "size" } as const;
    const { temperature, top_p: topP, max_tokens: max, chat_template_kwargs: template } = data;
    if (
      (temperature !== undefined && (typeof temperature !== "number" || temperature < 0)) ||
      (topP !== undefined && (typeof topP !== "number" || topP < 0 || topP > 1)) ||
      (max !== undefined && (typeof max !== "number" || !Number.isSafeInteger(max) || max < 1)) ||
      (template !== undefined && (!template || typeof template !== "object" || Array.isArray(template)))
    )
      return { error: "invalid" } as const;
    return { data, json: JSON.stringify(data, null, 2), doc } as const;
  } catch {
    return { error: "syntax" } as const;
  }
}

export function ModelParameters({
  text,
  parsed,
  onChange,
  disabled,
  onReset,
}: {
  text: string;
  parsed: ReturnType<typeof parseParameters>;
  onChange: (text: string) => void;
  disabled: boolean;
  onReset: () => void;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const [preview, setPreview] = useState(false);
  const normalize = (s: string) =>
    s
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replaceAll("_", " ");
  const terms = normalize(query).trim().split(/\s+/);
  const items = Object.entries(catalog)
    .map(([name, value]) => {
      const path = name.split(".");
      const label = t(key + ".keys." + path[path.length - 1]);
      const added = parsed.doc?.hasIn(path);
      const parent = path.slice(0, -1);
      const conflict = parent.length > 0 && parsed.doc?.hasIn(parent) && !isMap(parsed.doc.getIn(parent, true));
      return { name, value, path, label, added, conflict };
    })
    .filter(({ name, label }) => terms.every((word) => normalize(name + " " + label).includes(word)))
    .sort((a, b) => Number(a.added) - Number(b.added));
  return (
    <section className={styles.defaultSection}>
      <div className={styles.parameterLayout}>
        <div className={styles.editorColumn}>
          <div className={styles.parameterActions}>
            <h3>{t(key + ".title")}</h3>
            <Button
              size="small"
              variant="text"
              color="on-surface"
              disabled={disabled}
              onClick={() => {
                onReset();
                setPreview(false);
              }}
            >
              {t(key + ".reset")}
            </Button>
            <Button
              size="small"
              variant="text"
              color="primary"
              disabled={!parsed.doc}
              onClick={() => setPreview(!preview)}
            >
              {t(key + (preview ? ".edit" : ".preview"))}
            </Button>
          </div>
          <div className={styles.yamlEditor}>
            {preview && parsed.doc ? (
              <pre>{parsed.json}</pre>
            ) : (
              <ProcessYamlEditor value={text} onChange={onChange} ariaLabel={t(key + ".title")} readOnly={disabled} />
            )}
          </div>
          {parsed.error ? (
            <span className={styles.invalid} role="alert">
              {t(key + "." + parsed.error)} {parsed.line && t(key + ".line", { line: parsed.line })}
            </span>
          ) : preview ? (
            <span className={styles.hint}>{t(key + ".previewHint")}</span>
          ) : null}
        </div>
        <div className={styles.keyCatalog}>
          <TextInput
            compact
            size="small"
            type="search"
            value={query}
            label={t(key + ".catalog")}
            placeholder={t(key + ".search")}
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className={styles.keyList}>
            {items.map(({ name, label, path, value, added, conflict }) => (
              <Button
                key={name}
                size="2xs"
                variant="text"
                color="on-surface"
                disabled={disabled || !parsed.doc || added || conflict}
                aria-label={t(key + (added ? ".added" : ".insert"), { name })}
                onClick={() => {
                  if (!parsed.doc) return;
                  const doc = parsed.doc.clone();
                  doc.setIn(path, value);
                  onChange(doc.toString());
                  setPreview(false);
                  setQuery("");
                }}
              >
                <span className={styles.keyItem}>
                  <code>
                    {path.length > 1 && (
                      <>
                        {path.slice(0, -1).join(".")}.<wbr />
                      </>
                    )}
                    {path[path.length - 1]}
                  </code>
                  <span>{conflict ? t(key + ".conflict") : label}</span>
                </span>
                <MaterialIcon type={added ? "check" : "add"} />
              </Button>
            ))}
            {!items.length && <span className={styles.hint}>{t(key + ".empty")}</span>}
          </div>
        </div>
      </div>
    </section>
  );
}

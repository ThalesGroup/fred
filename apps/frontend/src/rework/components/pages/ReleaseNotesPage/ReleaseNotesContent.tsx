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

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button.tsx";
import CodenameModal from "@shared/molecules/CodenameModal/CodenameModal";
import { writeRichClipboard } from "@rework/utils/clipboardUtils";
import CODENAME from "../../../../releases/weaver.json";
import styles from "./ReleaseNotesContent.module.css";

export default function ReleaseNotesContent() {
  const { t } = useTranslation();
  const [codenameOpen, setCodenameOpen] = useState(false);
  const [copyStatus, setCopyStatus] = useState<"copied" | "copyFailed" | null>(null);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { version, branch, commit, date } = __FRED_BUILD_INFO__;
  const release = version ? { ...CODENAME, version } : CODENAME;
  const unknown = t("rework.releaseNotes.unknown");
  const rows = [
    { label: t("rework.releaseNotes.branch"), value: branch, display: branch },
    {
      label: t("rework.releaseNotes.commit"),
      value: commit,
      display: commit && (
        <a
          className={styles.commit}
          href={`https://github.com/ThalesGroup/fred/commit/${commit}`}
          target="_blank"
          rel="noopener noreferrer"
          title={commit}
        >
          {commit.slice(0, 9)}
        </a>
      ),
    },
    {
      label: t("rework.releaseNotes.date"),
      value: date,
      display: date && <time dateTime={date}>{date.replace("T", " ").replace(/(?:\.\d+)?Z$/, " UTC")}</time>,
    },
  ];

  useEffect(() => () => clearTimeout(copiedTimer.current ?? undefined), []);

  const handleCopy = async () => {
    const lines = rows.map(({ label, value }) => `${label}: ${value ?? unknown}`);
    if (version) lines.unshift(`${release.codename} · ${version}`);
    const ok = await writeRichClipboard("", lines.join("\n"));
    clearTimeout(copiedTimer.current ?? undefined);
    setCopyStatus(ok ? "copied" : "copyFailed");
    if (ok) copiedTimer.current = setTimeout(() => setCopyStatus(null), 2000);
  };

  return (
    <section className={styles.root} aria-labelledby="build-title">
      <div className={styles.toolbar}>
        <h2 id="build-title" className={styles.title}>
          {t("rework.releaseNotes.build")}
        </h2>
        <Button color="secondary" variant="outlined" size="small" onClick={() => setCodenameOpen(true)}>
          {release.codename} · {release.version}
        </Button>
      </div>
      <dl className={styles.details}>
        {rows.map(({ label, display }) => (
          <div key={label} className={styles.row}>
            <dt>{label}</dt>
            <dd>{display ?? unknown}</dd>
          </div>
        ))}
      </dl>
      <div className={styles.actions}>
        <Button
          color="on-surface"
          variant="text"
          size="small"
          icon={{ category: "outlined", type: "content_copy" }}
          onClick={handleCopy}
        >
          {t("rework.releaseNotes.copy")}
        </Button>
        <span className={styles.status} role="status">
          {copyStatus && t(`rework.releaseNotes.${copyStatus}`)}
        </span>
      </div>
      <CodenameModal open={codenameOpen} onClose={() => setCodenameOpen(false)} data={release} />
    </section>
  );
}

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

import styles from "./FilenameLabel.module.css";

export function FilenameLabel({ name }: { name: string }) {
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return name;

  return (
    <span className={styles.filename}>
      <span className={styles.stem}>{name.slice(0, dot)}</span>
      <span className={styles.extension}>{name.slice(dot)}</span>
    </span>
  );
}

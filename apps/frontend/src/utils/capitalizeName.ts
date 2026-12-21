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

// Separators include typographic apostrophes and Unicode hyphens some directories emit.
const SEPARATOR = /[\s'’\-‐‑]+/u;
const PART_START = /(^|[\s'’\-‐‑])\p{L}/gu;
// Name particles stay lowercase after the first word: "Jean de la Fontaine", "Charles d'Artagnan".
const PARTICLES = new Set(["de", "du", "des", "la", "le", "d", "van", "von", "der", "di", "da"]);

const isParticle = (part: string): boolean => PARTICLES.has(part.toLowerCase());

/** "DANIEL", "tEST-MAJ test" or "JEAN DE LA FONTAINE" -> "Daniel", "Test-Maj Test", "Jean de la Fontaine". */
export const capitalizeName = (name: string): string => {
  const lower = name.toLowerCase();
  // Mixed case whose every part starts with a capital ("JoAnne", "Daniel DUPONT") is a deliberate spelling.
  const deliberate =
    name !== lower &&
    name !== name.toUpperCase() &&
    name.split(SEPARATOR).every((part) => isParticle(part) || part.charAt(0) === part.charAt(0).toUpperCase());
  if (deliberate) return name;
  const capitalized = lower.replace(PART_START, (letter) => letter.toUpperCase());
  return capitalized
    .split(" ")
    .map((word, index) => {
      if (index === 0) return word;
      if (isParticle(word)) return word.toLowerCase();
      // "D'Artagnan" after the first word reads "d'Artagnan".
      return /^d['’]/iu.test(word) ? word.charAt(0).toLowerCase() + word.slice(1) : word;
    })
    .join(" ");
};

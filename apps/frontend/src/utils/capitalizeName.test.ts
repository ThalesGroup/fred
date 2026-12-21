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

import { describe, expect, it } from "vitest";
import { capitalizeName } from "./capitalizeName";

describe("capitalizeName", () => {
  it.each([
    ["DANIEL", "Daniel"],
    ["daniel", "Daniel"],
    ["Daniel", "Daniel"],
    ["ÉLODIE", "Élodie"],
    ["JEAN-PIERRE", "Jean-Pierre"],
    ["MARIE ANNE", "Marie Anne"],
    ["D'ANGELO", "D'Angelo"],
    ["D’ANGELO", "D’Angelo"],
    ["JEAN\u2011PIERRE", "Jean\u2011Pierre"],
    ["JEAN\u2010PIERRE", "Jean\u2010Pierre"],
    ["", ""],
  ])("%j -> %j", (input, expected) => {
    expect(capitalizeName(input)).toBe(expected);
  });

  it.each([
    ["JOHN", "John"],
    ["mary-jane", "Mary-Jane"],
    ["O'BRIEN", "O'Brien"],
    ["MARY ELIZABETH", "Mary Elizabeth"],
  ])("English name %j -> %j", (input, expected) => {
    expect(capitalizeName(input)).toBe(expected);
  });

  it.each([
    ["dANIEL", "Daniel"],
    ["tEST-MAJ", "Test-Maj"],
    ["jEAN-pIERRE", "Jean-Pierre"],
    ["Jean-pierre", "Jean-Pierre"],
  ])("rewrites caps-lock or uncapitalized mixed case %j -> %j", (input, expected) => {
    expect(capitalizeName(input)).toBe(expected);
  });

  it.each([
    ["tEST-MAJ test", "Test-Maj Test"],
    ["DANIEL DUPONT", "Daniel Dupont"],
    ["JEAN DE LA FONTAINE", "Jean de la Fontaine"],
    ["charles d'artagnan", "Charles d'Artagnan"],
    ["LUDWIG VAN BEETHOVEN", "Ludwig van Beethoven"],
    ["DE GAULLE", "De Gaulle"],
  ])("formats full name %j -> %j", (input, expected) => {
    expect(capitalizeName(input)).toBe(expected);
  });

  it.each(["JoAnne", "McKenzie", "MaryKate", "Jean-Pierre", "D'Angelo", "Daniel DUPONT", "Jean de La Fontaine"])(
    "keeps mixed-case %j as the directory spells it",
    (input) => {
      expect(capitalizeName(input)).toBe(input);
    },
  );
});

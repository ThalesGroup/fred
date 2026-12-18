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

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { inspectMaterialSymbols } from "../scripts/inspect-material-symbols.mjs";
import { packUi } from "../scripts/pack-ui.mjs";
import { run } from "../scripts/process.mjs";
import { validateUiArchive } from "../scripts/validate-ui-archive.mjs";

async function mutateArchive(sourceArchive, context, mutate) {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "fred-invalid-ui-"));
  context.after(() => rm(temporary, { recursive: true, force: true }));
  await run("tar", ["-xzf", sourceArchive, "-C", temporary]);
  await mutate(path.join(temporary, "package"));
  const archive = path.join(temporary, "invalid.tgz");
  await run("tar", ["-czf", archive, "-C", temporary, "package"]);
  return archive;
}

async function editJson(filePath, edit) {
  const value = JSON.parse(await readFile(filePath, "utf8"));
  edit(value);
  await writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

const { archivePath } = await packUi();

test("accepts the actual packed UI archive", async () => {
  const evidence = await validateUiArchive(archivePath);
  const manifest = JSON.parse(
    await readFile(
      path.join(import.meta.dirname, "../ui/package.json"),
      "utf8",
    ),
  );
  assert.equal(evidence.package, `${manifest.name}@${manifest.version}`);
  const sourceGlyphs = await inspectMaterialSymbols();
  assert.equal(evidence.glyphCount, sourceGlyphs.glyphCount);
  assert.deepEqual(evidence.externalModules, [
    "react",
    "react-dom",
    "react/jsx-runtime",
  ]);
});

for (const file of [
  "dist/index.js",
  "dist/styles.css",
  "dist/fonts/MaterialSymbolsOutlined.woff2",
  "dist/types/src/index.d.ts",
  "dist/types/.generated/src/rework/components/shared/molecules/DataTable/DataTable.d.ts",
  "dist/types/.generated/src/hooks/useLocalStorageState.d.ts",
  "licenses/Material-Symbols-Apache-2.0.txt",
  "THIRD_PARTY_NOTICES.md",
]) {
  test(`rejects missing ${file}`, async (context) => {
    const archive = await mutateArchive(archivePath, context, (root) =>
      rm(path.join(root, file)),
    );
    await assert.rejects(
      validateUiArchive(archive),
      /packed inventory differs/,
    );
  });
}

test("rejects unexpected files", async (context) => {
  const archive = await mutateArchive(archivePath, context, (root) =>
    writeFile(path.join(root, "source.tsx"), "export {};\n"),
  );
  await assert.rejects(validateUiArchive(archive), /packed inventory differs/);
});

test("rejects symbolic links in the packed package", async (context) => {
  const archive = await mutateArchive(archivePath, context, async (root) => {
    const file = path.join(root, "dist/index.js");
    await rm(file);
    await symlink("../../README.md", file);
  });
  await assert.rejects(validateUiArchive(archive), /link/);
});

test("rejects an export that escapes the package", async (context) => {
  const archive = await mutateArchive(archivePath, context, (root) =>
    editJson(path.join(root, "package.json"), (manifest) => {
      manifest.exports["./styles.css"] = "../styles.css";
    }),
  );
  await assert.rejects(validateUiArchive(archive), /escapes the package/);
});

test("rejects an absent export target", async (context) => {
  const archive = await mutateArchive(archivePath, context, (root) =>
    editJson(path.join(root, "package.json"), (manifest) => {
      manifest.exports["./styles.css"] = "./dist/missing.css";
    }),
  );
  await assert.rejects(validateUiArchive(archive), /is absent/);
});

for (const peerMutation of [
  [
    "bundled React",
    (manifest) => {
      manifest.dependencies = { react: "19.2.4" };
    },
    /must use peers/,
  ],
  [
    "invalid React peer",
    (manifest) => {
      manifest.peerDependencies.react = "*";
    },
    /deep-equal/,
  ],
  [
    "workspace protocol",
    (manifest) => {
      manifest.peerDependencies.react = "workspace:*";
    },
    /deep-equal|local dependency/,
  ],
  [
    "local Git checkout",
    (manifest) => {
      manifest.peerDependencies.react =
        "\tGiT+FiLe:///tmp/fred-frontend-checkout";
    },
    /deep-equal|local dependency/,
  ],
]) {
  test(`rejects ${peerMutation[0]}`, async (context) => {
    const archive = await mutateArchive(archivePath, context, (root) =>
      editJson(path.join(root, "package.json"), peerMutation[1]),
    );
    await assert.rejects(validateUiArchive(archive), peerMutation[2]);
  });
}

test("rejects an undeclared JS module", async (context) => {
  const archive = await mutateArchive(archivePath, context, async (root) => {
    const file = path.join(root, "dist/index.js");
    await writeFile(
      file,
      `import "left-pad";\n${await readFile(file, "utf8")}`,
    );
  });
  await assert.rejects(
    validateUiArchive(archive),
    /undeclared bare module left-pad/,
  );
});

test("rejects a runtime import resolved only by a declaration", async (context) => {
  const archive = await mutateArchive(archivePath, context, async (root) => {
    const file = path.join(root, "dist/index.js");
    await writeFile(
      file,
      `import "./types/src/index";\n${await readFile(file, "utf8")}`,
    );
  });
  await assert.rejects(
    validateUiArchive(archive),
    /runtime reference.*executable module/,
  );
});

test("accepts an executable runtime relative reference", async (context) => {
  const archive = await mutateArchive(archivePath, context, async (root) => {
    const file = path.join(root, "dist/index.js");
    await writeFile(
      file,
      `import "./index.js";\n${await readFile(file, "utf8")}`,
    );
  });
  await assert.doesNotReject(validateUiArchive(archive));
});

for (const forbidden of [
  "customAgent",
  "customPlatformSkill",
  "react-i18next",
  "OptionModel",
  "Aucune option disponible",
  "material-symbols-rounded",
  "material-symbols-sharp",
  "/images/icons/",
]) {
  test(`rejects application-only icon behavior ${forbidden}`, async (context) => {
    const archive = await mutateArchive(archivePath, context, async (root) => {
      const file = path.join(root, "dist/index.js");
      await writeFile(
        file,
        `${await readFile(file, "utf8")}\n/* ${forbidden} */\n`,
      );
    });
    await assert.rejects(
      validateUiArchive(archive),
      /application-only icon behavior/,
    );
  });
}

test("rejects application-only icon declarations", async (context) => {
  const archive = await mutateArchive(archivePath, context, async (root) => {
    const file = path.join(
      root,
      "dist/types/.generated/src/rework/components/shared/atoms/Icon/Icon.d.ts",
    );
    await writeFile(
      file,
      `${await readFile(file, "utf8")}\nexport type IconCategory = "rounded";\n`,
    );
  });
  await assert.rejects(
    validateUiArchive(archive),
    /application-only declarations/,
  );
});

for (const forbidden of ["react-i18next", "OptionModel"]) {
  test(`rejects application-only declaration ${forbidden}`, async (context) => {
    const archive = await mutateArchive(archivePath, context, async (root) => {
      const file = path.join(root, "dist/types/src/index.d.ts");
      await writeFile(
        file,
        `${await readFile(file, "utf8")}\n/* ${forbidden} */\n`,
      );
    });
    await assert.rejects(
      validateUiArchive(archive),
      /application-only declarations/,
    );
  });
}

for (const forbidden of [
  "@shared/atoms/Icon",
  "apps/frontend/src/index.scss",
  "/Users/example/fred/source.tsx",
]) {
  test(`rejects generated FRED reference ${forbidden}`, async (context) => {
    const archive = await mutateArchive(archivePath, context, async (root) => {
      const file = path.join(root, "dist/index.js");
      await writeFile(
        file,
        `${await readFile(file, "utf8")}\n/* ${forbidden} */\n`,
      );
    });
    await assert.rejects(
      validateUiArchive(archive),
      /forbidden FRED\/local reference|undeclared bare module/,
    );
  });
}

test("rejects an unresolved declaration reference", async (context) => {
  const archive = await mutateArchive(archivePath, context, async (root) => {
    const file = path.join(root, "dist/types/src/index.d.ts");
    await writeFile(
      file,
      `export type X = import("./missing.ts").X;\n${await readFile(file, "utf8")}`,
    );
  });
  await assert.rejects(validateUiArchive(archive), /unresolved reference/);
});

test("rejects a declaration reference whose only packed target is executable JavaScript", async (context) => {
  const archive = await mutateArchive(archivePath, context, async (root) => {
    const file = path.join(root, "dist/types/src/index.d.ts");
    await writeFile(
      file,
      `export type X = import("../../index.js").X;\n${await readFile(file, "utf8")}`,
    );
  });
  await assert.rejects(validateUiArchive(archive), /unresolved reference/);
});

test("accepts a declaration reference to a packed declaration", async (context) => {
  const archive = await mutateArchive(archivePath, context, async (root) => {
    const file = path.join(root, "dist/types/src/index.d.ts");
    await writeFile(
      file,
      `export type X = import("../.generated/src/rework/components/shared/molecules/Select/Select").SelectOption<string>;\n${await readFile(file, "utf8")}`,
    );
  });
  await assert.doesNotReject(validateUiArchive(archive));
});

test("rejects an escaping declaration reference", async (context) => {
  const archive = await mutateArchive(archivePath, context, async (root) => {
    const file = path.join(root, "dist/types/src/index.d.ts");
    await writeFile(
      file,
      `export type X = import("../../../../../outside").X;\n${await readFile(file, "utf8")}`,
    );
  });
  await assert.rejects(validateUiArchive(archive), /escaping reference/);
});

test("rejects a declaration reference that resolves to a directory", async (context) => {
  const archive = await mutateArchive(archivePath, context, async (root) => {
    const file = path.join(root, "dist/types/src/index.d.ts");
    await writeFile(
      file,
      `export type X = import("..").X;\n${await readFile(file, "utf8")}`,
    );
  });
  await assert.rejects(validateUiArchive(archive), /unresolved reference/);
});

for (const cssMutation of [
  [
    "mixed-case imports",
    '@ImPoRt "./missing.css";',
    /must not contain @import/,
  ],
  [
    "external assets",
    '.fred-ui .material-symbols-outlined { background: url("https://fonts.example/font.woff2"); }',
    /non-package URL/,
  ],
  ["document selectors", "html body { overflow: hidden; }", /shell selector/],
  [
    "unscoped base rules",
    "* { box-sizing: border-box; }",
    /unscoped non-module selector/,
  ],
  [
    "selectors escaping the UI root",
    ".fred-ui + #outside-probe { box-sizing: border-box; }",
    /unscoped non-module selector/,
  ],
  [
    "shell behavior",
    ".fred-ui { overflow: hidden; }",
    /shell behavior overflow/,
  ],
  [
    "unresolved custom properties",
    ".fred-ui ._broken { color: var(--missing-reviewed-token); }",
    /custom-property references without a definition or fallback/,
  ],
  [
    "optional custom properties without a fallback",
    ".fred-ui ._broken { border-radius: var(--optional-radius); }",
    /custom-property references without a definition or fallback/,
  ],
  [
    "functional negation scope bypass",
    "*:not(._unused) { margin: 0 !important; }",
    /not contained in the permitted UI scope/,
  ],
  [
    "functional selector branch scope bypass",
    ":is(._unused, #outside-probe) { margin: 0 !important; }",
    /not contained in the permitted UI scope/,
  ],
]) {
  test(`rejects UI CSS ${cssMutation[0]}`, async (context) => {
    const archive = await mutateArchive(archivePath, context, async (root) => {
      const file = path.join(root, "dist/styles.css");
      await writeFile(
        file,
        `${await readFile(file, "utf8")}\n${cssMutation[1]}\n`,
      );
    });
    await assert.rejects(validateUiArchive(archive), cssMutation[2]);
  });
}

test("accepts UI CSS consumer properties with fallbacks", async (context) => {
  const archive = await mutateArchive(archivePath, context, async (root) => {
    const file = path.join(root, "dist/styles.css");
    await writeFile(
      file,
      `${await readFile(file, "utf8")}\n.fred-ui ._optional { border-radius: var(--optional-radius, var(--radius-m)); }\n`,
    );
  });
  await validateUiArchive(archive);
});

test("rejects a modified Material font", async (context) => {
  const archive = await mutateArchive(archivePath, context, async (root) => {
    const file = path.join(root, "dist/fonts/MaterialSymbolsOutlined.woff2");
    const content = await readFile(file);
    content[100] ^= 1;
    await writeFile(file, content);
  });
  await assert.rejects(validateUiArchive(archive), /differs from provenance/);
});

test("rejects an unsupported declared glyph", async (context) => {
  const archive = await mutateArchive(archivePath, context, async (root) => {
    const file = path.join(
      root,
      "dist/types/.generated/src/rework/components/shared/utils/Type.d.ts",
    );
    const content = await readFile(file, "utf8");
    await writeFile(
      file,
      content.replace('"book_2"]', '"book_2", "not_a_fred_symbol"]'),
    );
  });
  await assert.rejects(
    validateUiArchive(archive),
    /unsupported packed Material Symbols names/,
  );
});

for (const input of [
  "LICENSE",
  "licenses/Material-Symbols-Apache-2.0.txt",
  "THIRD_PARTY_NOTICES.md",
]) {
  for (const kind of ["truncated", "modified"]) {
    test(`rejects ${kind} ${input}`, async (context) => {
      const archive = await mutateArchive(
        archivePath,
        context,
        async (root) => {
          const file = path.join(root, input);
          const content = await readFile(file);
          if (kind === "truncated")
            await writeFile(file, content.subarray(0, 100));
          else {
            content[50] ^= 1;
            await writeFile(file, content);
          }
        },
      );
      await assert.rejects(
        validateUiArchive(archive),
        /approved complete content/,
      );
    });
  }
}

test("accepts structurally scoped generated component selectors", async (context) => {
  const archive = await mutateArchive(archivePath, context, async (root) => {
    const file = path.join(root, "dist/styles.css");
    await writeFile(
      file,
      `${await readFile(file, "utf8")}\n.fred-ui ._button:hover:not(:disabled) > ._stateLayer { margin: 0; }\n`,
    );
  });
  await assert.doesNotReject(validateUiArchive(archive));
});

test("rejects build evidence that marks React internal", async (context) => {
  const archive = await mutateArchive(archivePath, context, (root) =>
    editJson(path.join(root, "build-evidence.json"), (evidence) => {
      evidence.modules.find(({ id }) => id === "react").external = false;
    }),
  );
  await assert.rejects(
    validateUiArchive(archive),
    /react is not proven external/,
  );
});

test("rejects a missing hosted component runtime export", async (context) => {
  const archive = await mutateArchive(archivePath, context, async (root) => {
    const file = path.join(root, "dist/index.js");
    const source = await readFile(file, "utf8");
    await writeFile(file, source.replace(/\b\w+ as StatusBadge,?/, ""));
  });
  await assert.rejects(validateUiArchive(archive), /runtime exports differ/);
});

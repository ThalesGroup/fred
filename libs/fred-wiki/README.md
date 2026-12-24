# fred-wiki

Native Wiki page parsing, lossless frontmatter editing and offline bundles. The
library owns format validation; Control Plane owns identity, access, publication
and trust. See the [architecture contract](../../docs/architecture/A9-documents.md).

## Author pages without running Fred

Install from the Fred checkout with Rust and Cargo:

```bash
cargo install --path libs/fred-wiki --locked
fred-wiki init ./my-wiki
# Edit the generated Markdown files in your editor; keep them in Git if desired.
fred-wiki validate ./my-wiki
fred-wiki pack ./my-wiki /tmp/my-wiki.zip
```

The commands need no Fred service, account or model. Outputs must not already
exist. Keep the ZIP outside the source directory. In the destination space's Wiki,
choose **Import pages**, select the ZIP, inspect the tree and confirm. This requires
Editor rights and an enabled Wiki, including for an organization. Admin or Owner
alone does not grant content write access.

## Native bundle profile

This is a bounded Fred authoring profile based on OKF 0.3, not a generic OKF
importer or a backup format. A ZIP contains the source directory's contents at its
root, with no enclosing directory. There is no separate manifest.

- Every directory contains exactly one Markdown page with `type: hub` in its YAML
  frontmatter. That page parents the directory's other pages and its child hubs.
  The root hub becomes one new root branch in the destination Wiki.
- Every page has a native type (`topic`, `procedure`, `decision`, `reference`,
  `source`, `hub` or `untyped`) and starts its body with `# Page title`. The heading
  supplies its catalogue title. Sibling titles must be distinct; paths determine
  their order. The source filename is not a Fred identity.
- Paths use ASCII letters, digits, `-`, `_`, `.`, and `/` between directories;
  filenames end in `.md`. Hidden files, symlinks, special files, empty directories,
  attachments and OKF's reserved `index.md`/`log.md` are excluded. Pack only the
  content subtree, never the whole Git repository. ZIP64 and multidisk archives
  are outside this small-bundle profile.
- Local Markdown links name bundled `.md` pages, relative to their page or to the
  bundle root with `/`. Parent references must stay inside the bundle. Fragments
  are retained. External HTTP(S) and mailto links remain unchanged. Images and
  `sources.resource` must use external URLs; raw HTML is unsupported.
- At most 100 pages, four page levels, 4 MiB compressed and expanded, and the
  ordinary native limit of 100,000 Unicode characters per page. Titles have
  1..300 characters. Native validation rejects catalogue-owned metadata such as
  `generated`, `verified`, `status`, `superseded_by` and `title`.

Packing keeps source bytes unchanged. Import assigns new identities and rewrites
local Markdown links to them. Only those links are serialized again; frontmatter
and surrounding body text stay byte-identical. Git sources remain untouched.
Import publishes ordinary human-authored, unverified pages. It imports no history,
authors, permissions, files or special Rules page.

Preview writes nothing. Confirmation creates the whole branch and its search
projection in one transaction. Any conflict or failure rolls back every page;
existing pages are never overwritten. Repeating an import whose root title is
already present returns a conflict. After a lost response, refresh the Wiki before
retrying. Updating an existing branch and export are outside this command.

## Develop

```bash
make -C libs/fred-wiki code-quality
make -C libs/fred-wiki test
```

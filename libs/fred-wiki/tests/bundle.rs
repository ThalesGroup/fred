// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

use fred_wiki::bundle::{Bundle, MAX_BYTES};
use pulldown_cmark::{Event, Parser, Tag};
use std::{
    collections::BTreeMap,
    io::{Cursor, Read, Write},
};

fn page(kind: &str, title: &str, body: &str) -> String {
    format!("---\ntype: {kind}\nx-example: 999999999999999999999\n---\n# {title}\n\n{body}\n")
}

fn sources() -> BTreeMap<String, String> {
    BTreeMap::from([
        (
            "welcome.md".into(),
            page(
                "hub",
                "Handbook",
                "[Guide][g]\n\n[g]: guide/start.md#steps\n\n`[literal](missing.md)`",
            ),
        ),
        (
            "guide/start.md".into(),
            page("hub", "Guide", "[Home](../welcome.md) [Next](./first.md)"),
        ),
        (
            "guide/first.md".into(),
            page(
                "procedure",
                "First steps",
                "[Outside](https://example.org/ref.md)",
            ),
        ),
    ])
}

#[test]
fn pack_preserves_source_and_import_resolves_references_without_touching_code_or_yaml() {
    let files = sources();
    let bundle = Bundle::from_files(files.clone()).unwrap();
    let bytes = bundle.archive().unwrap();
    let mut archive = zip::ZipArchive::new(Cursor::new(&bytes)).unwrap();
    for (path, expected) in &files {
        let mut actual = String::new();
        archive
            .by_name(path)
            .unwrap()
            .read_to_string(&mut actual)
            .unwrap();
        assert_eq!(&actual, expected);
    }
    let bundle = Bundle::parse(&bytes).unwrap();
    assert_eq!(
        bundle
            .entries()
            .iter()
            .map(|page| page.parent)
            .collect::<Vec<_>>(),
        [None, Some(0), Some(1)]
    );
    let targets = vec![
        "/wiki/root".into(),
        "/wiki/guide".into(),
        "/wiki/first".into(),
    ];
    let rendered = bundle.render(&targets).unwrap();
    let root = fred_wiki::Page::parse(&rendered[0]).unwrap();
    assert!(rendered[0].starts_with("---\ntype: hub\nx-example: 999999999999999999999\n---\n"));
    let events = Parser::new(root.body()).collect::<Vec<_>>();
    assert!(events.iter().any(|event| matches!(event, Event::Start(Tag::Link { dest_url, .. }) if dest_url.as_ref() == "/wiki/guide#steps")));
    assert!(events.iter().any(
        |event| matches!(event, Event::Code(text) if text.as_ref() == "[literal](missing.md)")
    ));
    assert_eq!(&rendered[2], &files["guide/first.md"]);
}

#[test]
fn rejects_broken_links_unsupported_content_and_trust_claims_before_packaging() {
    for body in [
        "[x](missing.md)",
        "[x](../outside.md)",
        "[x](%2e%2e/outside.md)",
        "[x](file:///tmp/x)",
        "![x](welcome.md)",
        "<a href='welcome.md'>x</a>",
    ] {
        let mut files = sources();
        files.insert("welcome.md".into(), page("hub", "Handbook", body));
        assert!(Bundle::from_files(files).is_err(), "{body}");
    }
    let mut files = sources();
    files.insert(
        "welcome.md".into(),
        "---\ntype: hub\nverified: []\n---\n# Handbook".into(),
    );
    assert!(Bundle::from_files(files).is_err());
}

#[test]
fn link_rewriting_keeps_surrounding_math_tables_and_directives_byte_identical() {
    let mut files = sources();
    let body = "$$[literal](missing.md)$$\n\n| Heading |\n| --- |\n| [Go](guide/start.md) |\n\n:::details\n\nUntouched text.\n\n:::\n";
    let source = page("hub", "Handbook", body);
    files.insert("welcome.md".into(), source.clone());
    let bundle = Bundle::from_files(files).unwrap();
    let targets = vec![
        "/wiki/root".into(),
        "/wiki/guide".into(),
        "/wiki/first".into(),
    ];
    assert_eq!(
        bundle.render(&targets).unwrap()[0],
        source.replace("guide/start.md", "/wiki/guide")
    );
}

#[test]
fn hierarchy_requires_hubs_distinct_siblings_and_four_levels_at_most() {
    let mut files = sources();
    files.insert("another.md".into(), page("hub", "Another hub", ""));
    assert!(Bundle::from_files(files).is_err());
    let mut files = sources();
    files.insert(
        "guide/duplicate.md".into(),
        page("topic", "FIRST  steps", ""),
    );
    assert!(Bundle::from_files(files).is_err());
    let mut files = sources();
    files.insert("guide/next/hub.md".into(), page("hub", "Next", ""));
    files.insert("guide/next/deep/hub.md".into(), page("hub", "Deep", ""));
    assert!(Bundle::from_files(files.clone()).is_ok());
    files.insert(
        "guide/next/deep/too-deep.md".into(),
        page("topic", "Too deep", ""),
    );
    assert!(Bundle::from_files(files).is_err());
}

#[test]
fn archives_never_extract_paths_and_enforce_expanded_size() {
    for name in [
        "../welcome.md",
        "/welcome.md",
        "folder\\welcome.md",
        "index.md",
        ".hidden.md",
    ] {
        let mut archive = zip::ZipWriter::new(Cursor::new(Vec::new()));
        archive
            .start_file(name, zip::write::SimpleFileOptions::default())
            .unwrap();
        archive
            .write_all(page("hub", "Handbook", "").as_bytes())
            .unwrap();
        assert!(
            Bundle::parse(&archive.finish().unwrap().into_inner()).is_err(),
            "{name}"
        );
    }
    let mut archive = zip::ZipWriter::new(Cursor::new(Vec::new()));
    archive
        .start_file(
            "welcome.md",
            zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Deflated),
        )
        .unwrap();
    archive.write_all(&vec![b'a'; MAX_BYTES + 1]).unwrap();
    assert!(Bundle::parse(&archive.finish().unwrap().into_inner()).is_err());
}

#[test]
fn duplicate_zip_names_are_rejected_before_the_reader_collapses_them() {
    let mut archive = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for name in ["hub.md", "alt.md"] {
        archive
            .start_file(name, zip::write::SimpleFileOptions::default())
            .unwrap();
        archive
            .write_all(page("hub", "Handbook", "").as_bytes())
            .unwrap();
    }
    let mut bytes = archive.finish().unwrap().into_inner();
    // Rewrite both local and central names without changing lengths or data CRCs.
    let positions = bytes
        .windows(6)
        .enumerate()
        .filter_map(|(at, name)| (name == b"alt.md").then_some(at))
        .collect::<Vec<_>>();
    assert_eq!(positions.len(), 2);
    for at in positions {
        bytes[at..at + 6].copy_from_slice(b"hub.md");
    }
    assert_eq!(zip::ZipArchive::new(Cursor::new(&bytes)).unwrap().len(), 1);
    assert!(Bundle::parse(&bytes).is_err());
}

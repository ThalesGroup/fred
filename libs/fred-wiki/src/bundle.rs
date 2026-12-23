// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! Portable native pages. No filesystem, catalogue identifiers or trust claims.
//! Each directory has one `hub` page; its other pages and child hubs sit below it.
use crate::{Error, Page, invalid};
use pulldown_cmark::{Event, HeadingLevel, LinkType, Options, Parser, Tag, TagEnd};
use std::{
    collections::BTreeMap,
    io::{Cursor, Read, Write},
};
use unicode_normalization::UnicodeNormalization;

pub const MAX_BYTES: usize = 4 * 1024 * 1024;
pub const MAX_PAGES: usize = 100;

#[derive(Debug)]
pub struct Entry {
    pub path: String,
    pub title: String,
    /// Index of the parent, always before this entry. Only the root has none.
    pub parent: Option<usize>,
    content: String,
}

#[derive(Debug)]
pub struct Bundle {
    entries: Vec<Entry>,
}

/// A deliberately portable path vocabulary: no escaping, hidden files or OS-specific paths.
pub fn validate_path(path: &str) -> Result<(), Error> {
    if path.len() > 240
        || path.split('/').any(|part| {
            part.is_empty()
                || part.starts_with('.')
                || !part
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        })
        || !path.ends_with(".md")
    {
        return Err(invalid(
            path,
            "expected a relative .md path using letters, digits, -, _ and .",
        ));
    }
    if matches!(path.rsplit('/').next(), Some("index.md" | "log.md")) {
        return Err(invalid(
            path,
            "OKF index.md and log.md are not concept pages; exclude them from this native bundle",
        ));
    }
    Ok(())
}

fn directory(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(parent, _)| parent)
}

/// Bound the ZIP directory before the dependency allocates it. Its name map
/// collapses duplicate entries, so compare its length with this original count.
/// ZIP64 and multidisk are unnecessary for this small native bundle profile.
fn archive_entries(bytes: &[u8]) -> Result<usize, Error> {
    let bad = || {
        invalid(
            "bundle",
            "expected a single-disk ZIP with at most 200 distinct entries (no ZIP64)",
        )
    };
    let end = (bytes.len().saturating_sub(65557)..bytes.len().saturating_sub(21))
        .rev()
        .find(|at| {
            bytes.get(*at..*at + 4) == Some(b"PK\x05\x06")
                && *at + 22 + usize::from(u16::from_le_bytes([bytes[*at + 20], bytes[*at + 21]]))
                    == bytes.len()
        })
        .ok_or_else(bad)?;
    let footer = &bytes[end..end + 22];
    let word = |at| usize::from(u16::from_le_bytes([footer[at], footer[at + 1]]));
    let dword = |at| {
        u32::from_le_bytes([footer[at], footer[at + 1], footer[at + 2], footer[at + 3]]) as u64
    };
    let count = word(10);
    if word(4) != 0
        || word(6) != 0
        || word(8) != count
        || count > 2 * MAX_PAGES
        || dword(12) + dword(16) != end as u64
    {
        return Err(bad());
    }
    Ok(count)
}

impl Bundle {
    pub fn entries(&self) -> &[Entry] {
        &self.entries
    }

    pub fn parse(bytes: &[u8]) -> Result<Self, Error> {
        if bytes.len() > MAX_BYTES {
            return Err(invalid("bundle", "ZIP exceeds 4 MiB"));
        }
        let count = archive_entries(bytes)?;
        let mut archive = zip::ZipArchive::new(Cursor::new(bytes))
            .map_err(|_| invalid("bundle", "invalid ZIP"))?;
        if archive.len() != count {
            return Err(invalid("bundle", "duplicate ZIP entries"));
        }
        let mut files = BTreeMap::new();
        let mut directories = std::collections::BTreeSet::new();
        let mut total = 0;
        for i in 0..archive.len() {
            let mut file = archive
                .by_index(i)
                .map_err(|_| invalid("bundle", "unreadable or encrypted ZIP entry"))?;
            let path = file
                .name()
                .map_err(|_| invalid("bundle", "invalid ZIP filename"))?
                .into_owned();
            if file.is_symlink()
                || file
                    .unix_mode()
                    .is_some_and(|mode| !matches!(mode & 0o170000, 0 | 0o100000 | 0o040000))
            {
                return Err(invalid(
                    &path,
                    "only regular files and directories are supported",
                ));
            }
            if file.is_dir() {
                validate_path(&format!("{}page.md", path))?;
                if file.size() != 0 || !directories.insert(path.clone()) {
                    return Err(invalid(&path, "invalid or duplicate directory entry"));
                }
                continue;
            }
            validate_path(&path)?;
            if file.size() > (MAX_BYTES - total) as u64 {
                return Err(invalid(&path, "expanded bundle exceeds 4 MiB"));
            }
            let mut content = String::new();
            file.by_ref()
                .take((MAX_BYTES - total + 1) as u64)
                .read_to_string(&mut content)
                .map_err(|_| invalid(&path, "unreadable UTF-8 page"))?;
            total += content.len();
            if total > MAX_BYTES || files.len() == MAX_PAGES {
                return Err(invalid(
                    "bundle",
                    "expected at most 100 pages and 4 MiB expanded",
                ));
            }
            if files.insert(path.clone(), content).is_some() {
                return Err(invalid(&path, "duplicate ZIP path"));
            }
        }
        for directory in directories {
            if !files.keys().any(|path| path.starts_with(&directory)) {
                return Err(invalid(&directory, "empty directories need a hub page"));
            }
        }
        Self::from_files(files)
    }

    pub fn from_files(files: BTreeMap<String, String>) -> Result<Self, Error> {
        if files.is_empty()
            || files.len() > MAX_PAGES
            || files.values().map(String::len).sum::<usize>() > MAX_BYTES
        {
            return Err(invalid(
                "bundle",
                "expected 1..100 pages and at most 4 MiB expanded",
            ));
        }
        let mut hubs = BTreeMap::new();
        let mut entries = Vec::new();
        for (path, content) in files {
            validate_path(&path)?;
            let page = Page::parse(&content).map_err(|e| invalid(&path, e.to_string()))?;
            page.validate_native()
                .map_err(|e| invalid(&path, e.to_string()))?;
            let authored = page.authored();
            let kind = authored
                .page_type
                .as_deref()
                .ok_or_else(|| invalid(&path, "a native type is required"))?;
            for source in &authored.sources {
                if !external(&source.resource) {
                    return Err(invalid(
                        &path,
                        "sources.resource must be an absolute http(s) or mailto URL in this bundle profile",
                    ));
                }
            }
            let dir = directory(&path);
            if kind == "hub" && hubs.insert(dir.to_owned(), path.clone()).is_some() {
                return Err(invalid(
                    &path,
                    "each directory must contain exactly one hub page",
                ));
            }
            let title = page_title(&path, page.body())?;
            entries.push(Entry {
                path,
                title,
                parent: None,
                content,
            });
        }
        // Parents before children; source paths define the sibling order.
        entries.sort_by_key(|entry| {
            (
                entry.path.matches('/').count(),
                hubs.get(directory(&entry.path)) != Some(&entry.path),
                entry.path.clone(),
            )
        });
        let indices: BTreeMap<_, _> = entries
            .iter()
            .enumerate()
            .map(|(i, entry)| (entry.path.clone(), i))
            .collect();
        let mut depths = Vec::new();
        let mut titles = std::collections::BTreeSet::new();
        for entry in &mut entries {
            let dir = directory(&entry.path);
            let hub = hubs.get(dir).ok_or_else(|| {
                invalid(
                    &entry.path,
                    "each directory must contain exactly one hub page",
                )
            })?;
            let parent_path =
                if hub == &entry.path {
                    if dir.is_empty() {
                        None
                    } else {
                        Some(hubs.get(directory(dir)).ok_or_else(|| {
                            invalid(&entry.path, "parent directory needs a hub page")
                        })?)
                    }
                } else {
                    Some(hub)
                };
            entry.parent = parent_path.map(|path| indices[path]);
            let depth = entry.parent.map_or(0, |parent| depths[parent] + 1);
            if depth > 3 {
                return Err(invalid(
                    &entry.path,
                    "the Wiki supports four levels of pages",
                ));
            }
            depths.push(depth);
            let key = entry
                .title
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
                .to_lowercase();
            if !titles.insert((entry.parent, key)) {
                return Err(invalid(&entry.path, "duplicate sibling title"));
            }
        }
        let bundle = Self { entries };
        // Validate every local reference before either preview or publication.
        for entry in &bundle.entries {
            bundle.rewrite(entry, None)?;
        }
        Ok(bundle)
    }

    /// Deterministic ZIP with source pages unchanged. The caller owns filesystem writes.
    pub fn archive(&self) -> Result<Vec<u8>, Error> {
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated)
            .last_modified_time(zip::DateTime::default())
            .unix_permissions(0o644);
        for entry in &self.entries {
            zip.start_file(&entry.path, options)
                .map_err(|_| invalid("bundle", "cannot create ZIP entry"))?;
            zip.write_all(entry.content.as_bytes())
                .map_err(|_| invalid("bundle", "cannot write ZIP entry"))?;
        }
        let bytes = zip
            .finish()
            .map_err(|_| invalid("bundle", "cannot finish ZIP"))?
            .into_inner();
        if bytes.len() > MAX_BYTES {
            return Err(invalid("bundle", "ZIP exceeds 4 MiB"));
        }
        Ok(bytes)
    }

    /// Resolve portable Markdown links against caller-owned destination URLs.
    pub fn render(&self, destinations: &[String]) -> Result<Vec<String>, Error> {
        if destinations.len() != self.entries.len() {
            return Err(invalid(
                "bundle",
                "one destination is required for every page",
            ));
        }
        self.entries
            .iter()
            .map(|entry| self.rewrite(entry, Some(destinations)))
            .collect()
    }

    fn rewrite(&self, entry: &Entry, destinations: Option<&[String]>) -> Result<String, Error> {
        let page = Page::parse(&entry.content)?;
        let prefix = entry.content.len() - page.body().len();
        let mut content = String::new();
        let mut copied = 0;
        let mut pending = None;
        for (mut event, range) in Parser::new_ext(
            page.body(),
            Options::ENABLE_TABLES
                | Options::ENABLE_STRIKETHROUGH
                | Options::ENABLE_TASKLISTS
                | Options::ENABLE_FOOTNOTES
                | Options::ENABLE_MATH,
        )
        .into_offset_iter()
        {
            match &mut event {
                Event::Html(_) | Event::InlineHtml(_) => {
                    return Err(invalid(
                        &entry.path,
                        "raw HTML is unsupported in native bundles; use Markdown",
                    ));
                }
                Event::Start(Tag::Image { dest_url, .. }) if !external(dest_url) => {
                    return Err(invalid(
                        &entry.path,
                        "images must use absolute http(s) URLs; attachments are unsupported",
                    ));
                }
                Event::Start(Tag::Link {
                    dest_url,
                    link_type,
                    ..
                }) => {
                    if let Some((index, suffix)) = self.target(&entry.path, dest_url)?
                        && let Some(destinations) = destinations
                    {
                        *dest_url = format!("{}{suffix}", destinations[index]).into();
                        *link_type = LinkType::Inline;
                        if pending.is_none() {
                            pending = Some((range, 0usize, Vec::new()));
                        }
                    }
                }
                _ => {}
            }
            if let Some((_, depth, events)) = &mut pending {
                // A reference-style image inside a rewritten link must stay
                // inline too; emitting its definition here would split the body.
                if let Event::Start(Tag::Image { link_type, .. } | Tag::Link { link_type, .. }) =
                    &mut event
                {
                    *link_type = LinkType::Inline;
                }
                match &event {
                    Event::Start(Tag::Link { .. }) => *depth += 1,
                    Event::End(TagEnd::Link) => *depth -= 1,
                    _ => {}
                }
                events.push(event);
            }
            if pending.as_ref().is_some_and(|(_, depth, _)| *depth == 0)
                && let Some((range, _, events)) = pending.take()
            {
                // Serialize only this link, never its surrounding Markdown. This
                // preserves table layout, code, math, directives and frontmatter.
                content.push_str(&entry.content[copied..prefix + range.start]);
                pulldown_cmark_to_cmark::cmark(events.into_iter(), &mut content)
                    .map_err(|_| invalid(&entry.path, "cannot render page link"))?;
                copied = prefix + range.end;
            }
        }
        content.push_str(&entry.content[copied..]);
        Page::parse(&content)?.validate_native()?;
        Ok(content)
    }

    fn target<'a>(&self, path: &str, url: &'a str) -> Result<Option<(usize, &'a str)>, Error> {
        if url.starts_with('#') || external(url) {
            return Ok(None);
        }
        let (target, suffix) = url
            .find('#')
            .map_or((url, ""), |at| (&url[..at], &url[at..]));
        if target.is_empty() || target.contains(['?', ':', '\\']) || target.starts_with("//") {
            return Err(invalid(path, format!("unsupported link: {url}")));
        }
        let target = percent_encoding::percent_decode_str(target)
            .decode_utf8()
            .map_err(|_| invalid(path, "invalid link encoding"))?;
        let mut parts: Vec<_> = if target.starts_with('/') {
            Vec::new()
        } else {
            directory(path)
                .split('/')
                .filter(|part| !part.is_empty())
                .collect()
        };
        for part in target.trim_start_matches('/').split('/') {
            match part {
                "." => {}
                ".." => {
                    if parts.pop().is_none() {
                        return Err(invalid(path, "link escapes the bundle"));
                    }
                }
                _ => parts.push(part),
            }
        }
        let target = parts.join("/");
        let index = self
            .entries
            .iter()
            .position(|entry| entry.path == target)
            .ok_or_else(|| invalid(path, format!("link target is not a bundled page: {url}")))?;
        Ok(Some((index, suffix)))
    }
}

fn external(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    lower.starts_with("https://") || lower.starts_with("http://") || lower.starts_with("mailto:")
}

fn page_title(path: &str, body: &str) -> Result<String, Error> {
    let mut events = Parser::new(body);
    if !matches!(
        events.next(),
        Some(Event::Start(Tag::Heading {
            level: HeadingLevel::H1,
            ..
        }))
    ) {
        return Err(invalid(
            path,
            "start the body with a level-one heading for the page title",
        ));
    }
    let mut title = String::new();
    for event in events {
        match event {
            Event::End(TagEnd::Heading(_)) => break,
            Event::Text(text) | Event::Code(text) => title.push_str(&text),
            Event::SoftBreak | Event::HardBreak => title.push(' '),
            _ => {}
        }
    }
    let title: String = title.trim().nfc().collect();
    if title.is_empty() || title.chars().count() > 300 || title.chars().any(char::is_control) {
        return Err(invalid(
            path,
            "title must contain 1..300 characters without controls",
        ));
    }
    Ok(title)
}

// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! The process laid out in the project's own content: a Resources folder per
//! phase and activity (with `Entrants` and `Livrables`), and Wiki pages under a
//! page named after the process. Activities are numbered `phase.activity` in YAML
//! order. Keys are stable across renames, so the maps stored on the instance find
//! the same folder or page again to rename it. Nothing is ever deleted: a removed
//! phase or activity leaves its folder and page, documents included.
//!
//! The platform never moves a folder: an activity moved to another phase gets a new
//! folder under that phase, the old one stays where it is. A folder a person moved
//! keeps its id, so the map still finds it. A mapped
//! folder or page the person deleted is created again. A live sibling with the
//! planned name is reused, never overwritten.
//!
//! Wiki pages are created whether or not the project enables the Wiki capability:
//! enablement is an application check of the Wiki routes, not a storage rule, and
//! the pages become visible once the Wiki is enabled.
//!
//! Each activity page ends with a « Suivi automatique » section where the platform
//! appends one dated line per validation or reopening, in the action's transaction.
//! People write above it; the platform never changes a line it did not write,
//! and re-creates the heading at the end of the page when someone removed it.
//! The log never vetoes a decision: when the page would exceed its size limit,
//! the platform first drops its own oldest lines of the section, and skips the
//! new line when that is not enough. The process journal keeps every decision.
//!
//! The same pass previews an application: it then only reads, counts what it
//! would create or rename, and gives anything it would create a placeholder id
//! under which nothing lives yet.

use std::collections::{BTreeMap, BTreeSet};

use fred_business_process::process::{ProcessDefinition, ProcessState};
use sqlx::{PgConnection, types::Json as SqlJson};
use uuid::Uuid;

use super::*;
use crate::{knowledge_bases::documents::require_manual_folder, spaces};

const INPUTS: &str = "Entrants";
const DELIVERABLES: &str = "Livrables";
const FOLLOW_UP: &str = "## Suivi automatique";
/// How every line the platform writes in the follow-up section starts.
const VALIDATED: &str = "- Validée le ";
const REOPENED: &str = "- Rouverte le ";

/// Folder names keep the numbering and replace the slashes a folder refuses.
fn folder_name(name: &str) -> AppResult<String> {
    spaces::folder_name(
        &name
            .replace(['/', '\\'], "-")
            .chars()
            .take(255)
            .collect::<String>(),
    )
}

fn phase_name(def: &ProcessDefinition, phase: usize) -> String {
    format!("{} {}", phase + 1, def.phases[phase].name)
}

fn activity_name(def: &ProcessDefinition, phase: usize, activity: usize) -> String {
    format!(
        "{}.{} {}",
        phase + 1,
        activity + 1,
        def.phases[phase].activities[activity].name
    )
}

/// A pass over the project's content: `write` applies, otherwise it only counts.
struct Pass {
    write: bool,
    plan: ProcessCorpusPlan,
}

impl Pass {
    fn write() -> Self {
        Self {
            write: true,
            plan: ProcessCorpusPlan::default(),
        }
    }
}

/// What applying `def` would create or rename, without writing anything.
pub(super) async fn preview(
    conn: &mut PgConnection,
    space: Uuid,
    person: &str,
    def: &ProcessDefinition,
    folders: &ProcessFolders,
    pages: &ProcessWikiPages,
) -> AppResult<ProcessCorpusPlan> {
    let mut pass = Pass {
        write: false,
        plan: ProcessCorpusPlan::default(),
    };
    folder_tree(conn, space, def, folders, &mut pass).await?;
    page_tree(conn, space, person, def, pages, &[], &mut pass).await?;
    Ok(pass.plan)
}

/// Ensure the folder tree; returns the map to store.
pub(super) async fn folders(
    conn: &mut PgConnection,
    space: Uuid,
    def: &ProcessDefinition,
    mapped: &ProcessFolders,
) -> AppResult<ProcessFolders> {
    folder_tree(conn, space, def, mapped, &mut Pass::write()).await
}

async fn folder_tree(
    conn: &mut PgConnection,
    space: Uuid,
    def: &ProcessDefinition,
    mapped: &ProcessFolders,
    pass: &mut Pass,
) -> AppResult<ProcessFolders> {
    let mut next = mapped.clone();
    for (p, phase) in def.phases.iter().enumerate() {
        let phase_id = folder(
            conn,
            space,
            None,
            mapped.phases.get(&phase.key).copied(),
            &phase_name(def, p),
            pass,
        )
        .await?;
        next.phases.insert(phase.key.clone(), phase_id);
        for (a, activity) in phase.activities.iter().enumerate() {
            let old = mapped.activities.get(&activity.key);
            let folder_id = folder(
                conn,
                space,
                Some(phase_id),
                old.map(|f| f.folder_id),
                &activity_name(def, p, a),
                pass,
            )
            .await?;
            let inputs_folder_id = folder(
                conn,
                space,
                Some(folder_id),
                old.map(|f| f.inputs_folder_id),
                INPUTS,
                pass,
            )
            .await?;
            let deliverables_folder_id = folder(
                conn,
                space,
                Some(folder_id),
                old.map(|f| f.deliverables_folder_id),
                DELIVERABLES,
                pass,
            )
            .await?;
            next.activities.insert(
                activity.key.clone(),
                ActivityFolders {
                    folder_id,
                    inputs_folder_id,
                    deliverables_folder_id,
                },
            );
        }
    }
    // A removed phase or activity keeps its folder, without its number, so
    // it no longer looks like part of the current process.
    let removed = mapped
        .phases
        .iter()
        .filter(|(key, _)| !def.phases.iter().any(|p| &p.key == *key))
        .map(|(_, id)| *id)
        .chain(
            mapped
                .activities
                .iter()
                .filter(|(key, _)| {
                    !def.phases
                        .iter()
                        .any(|p| p.activities.iter().any(|a| &a.key == *key))
                })
                .map(|(_, f)| f.folder_id),
        )
        .collect::<Vec<_>>();
    for id in removed {
        unnumber(conn, space, id, pass).await?;
    }
    Ok(next)
}

/// A mapped live folder still under `parent` is kept and renamed when its name is
/// free; otherwise a live sibling of that name is reused, else one is created.
async fn folder(
    conn: &mut PgConnection,
    space: Uuid,
    parent: Option<Uuid>,
    mapped: Option<Uuid>,
    name: &str,
    pass: &mut Pass,
) -> AppResult<Uuid> {
    let name = folder_name(name)?;
    if let Some(id) = mapped {
        let current: Option<String> = sqlx::query_scalar(
            "select name from folder where id = $1 and space_id = $2
                and parent_id is not distinct from $3 and deletion_id is null for update",
        )
        .bind(id)
        .bind(space)
        .bind(parent)
        .fetch_optional(&mut *conn)
        .await?;
        if let Some(current) = current {
            if current != name && sibling_folder(conn, space, parent, &name).await?.is_none() {
                require_manual_folder(&mut *conn, id).await?;
                pass.plan.folders_renamed += 1;
                if pass.write {
                    crate::db::rename_folder(&mut *conn, id, &name).await?;
                }
            }
            return Ok(id);
        }
    }
    if let Some(id) = sibling_folder(conn, space, parent, &name).await? {
        require_manual_folder(&mut *conn, id).await?;
        return Ok(id);
    }
    pass.plan.folders_created += 1;
    if !pass.write {
        return Ok(Uuid::new_v4());
    }
    Ok(
        spaces::create_folder_in_transaction(conn, space, parent, name)
            .await?
            .id,
    )
}

/// Drop the "1." or "1.2 " number prefix of a live folder, when the plain
/// name is free among its siblings.
async fn unnumber(
    conn: &mut PgConnection,
    space: Uuid,
    id: Uuid,
    pass: &mut Pass,
) -> AppResult<()> {
    let current: Option<(String, Option<Uuid>)> = sqlx::query_as(
        "select name, parent_id from folder
            where id = $1 and space_id = $2 and deletion_id is null for update",
    )
    .bind(id)
    .bind(space)
    .fetch_optional(&mut *conn)
    .await?;
    let Some((name, parent)) = current else {
        return Ok(());
    };
    let Some(plain) = strip_number(&name) else {
        return Ok(());
    };
    if sibling_folder(conn, space, parent, plain).await?.is_none() {
        require_manual_folder(&mut *conn, id).await?;
        pass.plan.folders_renamed += 1;
        if pass.write {
            crate::db::rename_folder(&mut *conn, id, &folder_name(plain)?).await?;
        }
    }
    Ok(())
}

/// "3.2 Relire" → "Relire"; `None` when the name carries no number.
fn strip_number(name: &str) -> Option<&str> {
    let (number, rest) = name.split_once(' ')?;
    let numbered = !number.is_empty()
        && number
            .split('.')
            .all(|part| !part.is_empty() && part.chars().all(|c| c.is_ascii_digit()));
    (numbered && !rest.trim().is_empty()).then_some(rest)
}

async fn sibling_folder(
    conn: &mut PgConnection,
    space: Uuid,
    parent: Option<Uuid>,
    name: &str,
) -> AppResult<Option<Uuid>> {
    Ok(sqlx::query_scalar(
        "select id from folder where space_id = $1 and parent_id is not distinct from $2
            and name = $3 and deletion_id is null for update",
    )
    .bind(space)
    .bind(parent)
    .bind(name)
    .fetch_optional(&mut *conn)
    .await?)
}

/// Ensure the process page, the phase pages, the activity pages already created
/// (renamed when needed) and those of `open`; returns the map to store.
pub(super) async fn pages(
    conn: &mut PgConnection,
    space: Uuid,
    person: &str,
    def: &ProcessDefinition,
    mapped: &ProcessWikiPages,
    open: &[&str],
) -> AppResult<ProcessWikiPages> {
    page_tree(conn, space, person, def, mapped, open, &mut Pass::write()).await
}

async fn page_tree(
    conn: &mut PgConnection,
    space: Uuid,
    person: &str,
    def: &ProcessDefinition,
    mapped: &ProcessWikiPages,
    open: &[&str],
    pass: &mut Pass,
) -> AppResult<ProcessWikiPages> {
    if pass.write {
        // The ordinary Wiki writer lock of this space, as Wiki routes take it.
        sqlx::query("select id from space where id = $1 for no key update")
            .bind(space)
            .execute(&mut *conn)
            .await?;
    }
    let mut next = mapped.clone();
    let root = Target {
        parent: None,
        mapped: mapped.root_page_id,
        title: &def.name,
        position: 0,
    };
    let Some(root) = page(conn, space, person, root, pass).await? else {
        return Ok(next);
    };
    next.root_page_id = Some(root);
    for (p, phase) in def.phases.iter().enumerate() {
        let target = Target {
            parent: Some(root),
            mapped: mapped.phases.get(&phase.key).copied(),
            title: &phase_name(def, p),
            position: p as i32,
        };
        let Some(phase_id) = page(conn, space, person, target, pass).await? else {
            continue;
        };
        next.phases.insert(phase.key.clone(), phase_id);
        for (a, activity) in phase.activities.iter().enumerate() {
            let old = mapped.activities.get(&activity.key).copied();
            let live = match old {
                Some(id) => live_page(conn, space, id).await?.is_some(),
                None => false,
            };
            if !live && !open.contains(&activity.key.as_str()) {
                next.activities.remove(&activity.key);
                continue;
            }
            let target = Target {
                parent: Some(phase_id),
                mapped: old,
                title: &activity_name(def, p, a),
                position: a as i32,
            };
            match page(conn, space, person, target, pass).await? {
                Some(id) => next.activities.insert(activity.key.clone(), id),
                None => next.activities.remove(&activity.key),
            };
        }
    }
    Ok(next)
}

/// A mapped live page is kept wherever the person placed it, and renamed when its
/// title is free there; otherwise a sibling page of that title is reused, else one
/// is created. `None` when a Wiki file holds the title: the page is skipped.
async fn page(
    conn: &mut PgConnection,
    space: Uuid,
    person: &str,
    target: Target<'_>,
    pass: &mut Pass,
) -> AppResult<Option<Uuid>> {
    let Target {
        parent,
        mapped,
        title,
        position,
    } = target;
    let title: String = title.chars().take(300).collect();
    if let Some(id) = mapped
        && let Some((current, current_parent)) = live_page(conn, space, id).await?
    {
        if current != title
            && sibling_page(conn, space, current_parent, &title)
                .await?
                .is_none()
        {
            pass.plan.pages_renamed += 1;
            if pass.write {
                crate::wiki::rename_page_in_transaction(conn, space, person, id, &title).await?;
            }
        }
        // Renumbering moves the page among its siblings; a page someone moved
        // elsewhere keeps its place.
        if pass.write && current_parent == parent {
            sqlx::query(
                "update wiki_page set position = $3
                 where page_id = $1 and space_id = $2 and position <> $3",
            )
            .bind(id)
            .bind(space)
            .bind(position)
            .execute(&mut *conn)
            .await?;
        }
        return Ok(Some(id));
    }
    if let Some((id, kind)) = sibling_page(conn, space, parent, &title).await? {
        return Ok((kind == "page").then_some(id));
    }
    pass.plan.pages_created += 1;
    if !pass.write {
        return Ok(Some(Uuid::new_v4()));
    }
    let id = crate::wiki::create_page_in_transaction(
        conn,
        space,
        person,
        crate::wiki::CreateWikiPageRequest {
            title: title.clone(),
            content_md: format!("# {title}\n"),
            parent_page_id: parent,
            position,
        },
    )
    .await?;
    Ok(Some(id))
}

/// What the follow-up line of an activity records.
pub(super) enum FollowUp {
    Validated,
    Reopened,
}

/// Appends the action's line to the activity's page, which is created when
/// missing; returns the page map to store. `author` is the person's display name.
#[allow(clippy::too_many_arguments)]
pub(super) async fn follow_up(
    conn: &mut PgConnection,
    space: Uuid,
    person: &str,
    author: &str,
    def: &ProcessDefinition,
    state: &ProcessState,
    mapped: &ProcessWikiPages,
    activity: &str,
    event: FollowUp,
) -> AppResult<ProcessWikiPages> {
    let pages = pages(conn, space, person, def, mapped, &[activity]).await?;
    // A Wiki file holding the page title leaves the activity without a page.
    let Some(&page) = pages.activities.get(activity) else {
        return Ok(pages);
    };
    // Process pages are written in French: French date, French time zone.
    let date: String = sqlx::query_scalar(
        "select to_char(clock_timestamp() at time zone 'Europe/Paris', 'DD/MM/YYYY')",
    )
    .fetch_one(&mut *conn)
    .await?;
    let line = match event {
        FollowUp::Reopened => format!("{REOPENED}{date} par {author}"),
        FollowUp::Validated => {
            let linked: Vec<&str> = def
                .activity(activity)
                .map(|(_, a)| {
                    a.deliverables
                        .iter()
                        .filter(|d| {
                            state
                                .deliverables
                                .get(&d.key)
                                .is_some_and(|link| link.document_id.is_some())
                        })
                        .map(|d| d.name.trim())
                        .collect()
                })
                .unwrap_or_default();
            if linked.is_empty() {
                format!("{VALIDATED}{date} par {author}")
            } else {
                format!(
                    "{VALIDATED}{date} par {author} — livrables : {}",
                    linked.join(", ")
                )
            }
        }
    };
    let edited = crate::wiki::edit_page_in_transaction(conn, space, person, page, |content| {
        follow_up_within(content, &line, crate::wiki::MAX_PAGE_CHARS)
    })
    .await;
    match edited {
        // The line is a record of the decision, never a condition of it: a page
        // that changed under it goes without the line rather than undo the decision.
        Err(AppError::Conflict(_)) => {
            tracing::warn!(%space, %page, "process follow-up line skipped: the page changed");
        }
        other => other?,
    }
    Ok(pages)
}

/// The follow-up section: its heading's line index and the index where it ends,
/// at the next heading or the end of the page.
fn follow_up_section(lines: &[&str]) -> Option<(usize, usize)> {
    let heading = lines.iter().rposition(|l| l.trim() == FOLLOW_UP)?;
    let end = lines[heading + 1..]
        .iter()
        .position(|l| l.starts_with('#'))
        .map_or(lines.len(), |i| heading + 1 + i);
    Some((heading, end))
}

/// The page with `line` appended within `max` characters: the platform's own
/// oldest lines of the section go first, people's text never does. None when
/// the line still does not fit; the page then stays as it is.
fn follow_up_within(content: &str, line: &str, max: usize) -> Option<String> {
    let appended = append_follow_up(content, line);
    let mut excess = appended.chars().count().saturating_sub(max);
    if excess == 0 {
        return Some(appended);
    }
    let lines: Vec<&str> = content.lines().collect();
    let (heading, end) = follow_up_section(&lines)?;
    let mut dropped = BTreeSet::new();
    for (index, text) in lines.iter().enumerate().take(end).skip(heading + 1) {
        if excess == 0 {
            break;
        }
        if text.starts_with(VALIDATED) || text.starts_with(REOPENED) {
            dropped.insert(index);
            excess = excess.saturating_sub(text.chars().count() + 1);
        }
    }
    let kept: Vec<&str> = lines
        .iter()
        .enumerate()
        .filter(|(index, _)| !dropped.contains(index))
        .map(|(_, text)| *text)
        .collect();
    let trimmed = append_follow_up(&(kept.join("\n") + "\n"), line);
    (trimmed.chars().count() <= max).then_some(trimmed)
}

/// `line` goes after the last line of the follow-up section, which runs to the
/// next heading or the end of the page; every other line stays as it was.
fn append_follow_up(content: &str, line: &str) -> String {
    let lines: Vec<&str> = content.lines().collect();
    let Some((heading, end)) = follow_up_section(&lines) else {
        let body = content.trim_end();
        let gap = if body.is_empty() { "" } else { "\n\n" };
        return format!("{body}{gap}{FOLLOW_UP}\n\n{line}\n");
    };
    let last = (heading..end)
        .rev()
        .find(|&i| !lines[i].trim().is_empty())
        .unwrap_or(heading);
    let mut out = lines[..=last].to_vec();
    if last == heading {
        out.push("");
    }
    out.push(line);
    out.extend_from_slice(&lines[last + 1..]);
    out.join("\n") + "\n"
}

/// The page `page` ensures: under `parent`, the `mapped` one if still live.
struct Target<'a> {
    parent: Option<Uuid>,
    mapped: Option<Uuid>,
    title: &'a str,
    position: i32,
}

async fn live_page(
    conn: &mut PgConnection,
    space: Uuid,
    id: Uuid,
) -> AppResult<Option<(String, Option<Uuid>)>> {
    Ok(sqlx::query_as(
        "select title, parent_page_id from wiki_page
         where page_id = $1 and space_id = $2 and kind = 'page' for update",
    )
    .bind(id)
    .bind(space)
    .fetch_optional(&mut *conn)
    .await?)
}

async fn sibling_page(
    conn: &mut PgConnection,
    space: Uuid,
    parent: Option<Uuid>,
    title: &str,
) -> AppResult<Option<(Uuid, String)>> {
    Ok(sqlx::query_as(
        "select page_id, kind::text from wiki_page where space_id = $1
            and parent_page_id is not distinct from $2 and wiki_title_key(title) = wiki_title_key($3)
         for update",
    )
    .bind(space)
    .bind(parent)
    .bind(title)
    .fetch_optional(&mut *conn)
    .await?)
}

pub(super) async fn store(
    conn: &mut PgConnection,
    space: Uuid,
    folders: Option<&ProcessFolders>,
    pages: &ProcessWikiPages,
) -> AppResult<()> {
    sqlx::query(
        "update process_instance set folders = coalesce($2, folders), wiki_pages = $3
         where space_id = $1",
    )
    .bind(space)
    .bind(folders.map(SqlJson))
    .bind(SqlJson(pages))
    .execute(conn)
    .await?;
    Ok(())
}

/// Only what still exists is shown: a folder deleted with its activity's
/// subfolders drops the activity until the next application recreates it.
pub(super) async fn live(
    conn: &mut PgConnection,
    space: Uuid,
    def: &ProcessDefinition,
    folders: &ProcessFolders,
    pages: &ProcessWikiPages,
) -> AppResult<(ProcessFolders, ProcessWikiPages)> {
    // Removed phases and activities keep their mapping (a key that comes back
    // finds its folder again) but are no longer shown.
    let phase_keys: BTreeSet<&str> = def.phases.iter().map(|p| p.key.as_str()).collect();
    let activity_keys: BTreeSet<&str> = def
        .phases
        .iter()
        .flat_map(|p| p.activities.iter().map(|a| a.key.as_str()))
        .collect();
    let folder_ids: Vec<Uuid> = folders
        .phases
        .values()
        .copied()
        .chain(
            folders
                .activities
                .values()
                .flat_map(|f| [f.folder_id, f.inputs_folder_id, f.deliverables_folder_id]),
        )
        .collect();
    let live_folders: BTreeSet<Uuid> = sqlx::query_scalar(
        "select id from folder where id = any($1) and space_id = $2 and deletion_id is null",
    )
    .bind(&folder_ids)
    .bind(space)
    .fetch_all(&mut *conn)
    .await?
    .into_iter()
    .collect();
    let page_ids: Vec<Uuid> = pages
        .root_page_id
        .into_iter()
        .chain(pages.phases.values().copied())
        .chain(pages.activities.values().copied())
        .collect();
    let live_pages: BTreeSet<Uuid> = sqlx::query_scalar(
        "select page_id from wiki_page where page_id = any($1) and space_id = $2",
    )
    .bind(&page_ids)
    .bind(space)
    .fetch_all(&mut *conn)
    .await?
    .into_iter()
    .collect();
    let folders = ProcessFolders {
        phases: keep(&folders.phases, &live_folders, &phase_keys),
        activities: folders
            .activities
            .iter()
            .filter(|(key, _)| activity_keys.contains(key.as_str()))
            .filter(|(_, f)| {
                [f.folder_id, f.inputs_folder_id, f.deliverables_folder_id]
                    .iter()
                    .all(|id| live_folders.contains(id))
            })
            .map(|(key, f)| (key.clone(), f.clone()))
            .collect(),
    };
    let pages = ProcessWikiPages {
        root_page_id: pages.root_page_id.filter(|id| live_pages.contains(id)),
        phases: keep(&pages.phases, &live_pages, &phase_keys),
        activities: keep(&pages.activities, &live_pages, &activity_keys),
    };
    Ok((folders, pages))
}

fn keep(
    map: &BTreeMap<String, Uuid>,
    live: &BTreeSet<Uuid>,
    keys: &BTreeSet<&str>,
) -> BTreeMap<String, Uuid> {
    map.iter()
        .filter(|(key, id)| keys.contains(key.as_str()) && live.contains(id))
        .map(|(key, id)| (key.clone(), *id))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::{append_follow_up, follow_up_within, strip_number};

    #[test]
    fn follow_up_appends_under_its_heading_and_nowhere_else() {
        let page = "# 1.1 Analyser\n\nNotes de l'équipe.\n";
        let once = append_follow_up(page, "- Validée le 01/12/2026 par A");
        assert_eq!(
            once,
            "# 1.1 Analyser\n\nNotes de l'équipe.\n\n## Suivi automatique\n\n- Validée le 01/12/2026 par A\n"
        );
        let twice = append_follow_up(&once, "- Rouverte le 02/12/2026 par B");
        assert!(twice.starts_with(&once.trim_end().to_string()));
        assert!(twice.ends_with("- Validée le 01/12/2026 par A\n- Rouverte le 02/12/2026 par B\n"));
        // A section someone wrote after the log keeps its place.
        let after = format!("{twice}\n## Annexe\n\nTexte\n");
        assert_eq!(
            append_follow_up(&after, "- Validée le 03/12/2026 par A"),
            format!(
                "{}- Validée le 03/12/2026 par A\n\n## Annexe\n\nTexte\n",
                twice
            )
        );
        assert_eq!(append_follow_up("", "- x"), "## Suivi automatique\n\n- x\n");
    }

    #[test]
    fn a_full_page_drops_the_oldest_platform_lines_only() {
        let notes = "# 1.1 Analyser\n\nNotes.\n\n## Suivi automatique\n\nNote manuelle\n";
        let page =
            format!("{notes}- Validée le 01/12/2026 par A\n- Rouverte le 02/12/2026 par B\n");
        let line = "- Validée le 03/12/2026 par A";
        let max = append_follow_up(&page, line).chars().count();
        assert_eq!(
            follow_up_within(&page, line, max),
            Some(append_follow_up(&page, line))
        );
        // One character short: the oldest platform line goes, the manual one stays.
        assert_eq!(
            follow_up_within(&page, line, max - 1).as_deref(),
            Some(
                format!("{notes}- Rouverte le 02/12/2026 par B\n- Validée le 03/12/2026 par A\n")
                    .as_str()
            )
        );
        // People's text alone over the limit: nothing is written.
        assert_eq!(follow_up_within(notes, line, notes.chars().count()), None);
    }

    #[test]
    fn strips_only_a_leading_number() {
        assert_eq!(
            strip_number("3.2 Relire le mémoire"),
            Some("Relire le mémoire")
        );
        assert_eq!(strip_number("4 Dépôt"), Some("Dépôt"));
        assert_eq!(strip_number("Relire le mémoire"), None);
        assert_eq!(strip_number("3.a Relire"), None);
        assert_eq!(strip_number("3.2 "), None);
    }
}

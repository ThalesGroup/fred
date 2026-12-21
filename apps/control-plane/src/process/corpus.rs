// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! The process laid out in the project's own content: a Resources folder per
//! phase and activity, nested as the work is, with an inputs and a deliverables folder
//! in each leaf (work without activities), a folder per checkpoint that has
//! deliverables, under one folder of decisions, and Wiki pages under a page named after
//! the process. Work is numbered in YAML order (`1`, `1.2`, `1.2.1`). Keys are stable
//! across renames and unique across the process, so the maps stored on the instance
//! find the same folder or page again to rename it. Nothing is ever deleted: a removed
//! phase or activity leaves its folder and page, documents included; so does a leaf
//! that gets activities, whose inputs and deliverables folders stay where they are.
//!
//! The platform never moves a folder: an activity moved elsewhere gets a new folder
//! under its new parent, the old one stays where it is. A folder a person moved
//! keeps its id, so the map still finds it. A mapped
//! folder or page the person deleted is created again. A live sibling with the
//! planned name is reused, never overwritten.
//!
//! Wiki pages are created whether or not the project enables the Wiki capability:
//! enablement is an application check of the Wiki routes, not a storage rule, and
//! the pages become visible once the Wiki is enabled.
//!
//! Each leaf's page ends with a follow-up section where the platform appends
//! one dated line each time it is finished or reopened, in the action's transaction; a
//! phase page gets one per decision of a checkpoint that needs it, with the checkpoint's
//! deliverables linked by then, and one when that decision is reopened. Lines written before activities were finished without a
//! validation keep their wording and stay the platform's.
//! People write above it; the platform never changes a line it did not write,
//! and re-creates the heading at the end of the page when someone removed it.
//! The log never vetoes a decision: when the page would exceed its size limit,
//! the platform first drops its own oldest lines of the section, and skips the
//! new line when that is not enough. The process journal keeps every decision.
//!
//! What the platform writes itself (folder names, the follow-up section) is in the
//! process's language, fixed by its first application: a later application never
//! renames those folders into another language, and a page never mixes two.
//!
//! The same pass previews an application: it then only reads, counts what it
//! would create or rename, and gives anything it would create a placeholder id
//! under which nothing lives yet.

use std::collections::{BTreeMap, BTreeSet};

use fred_business_process::process::{
    self as bp, ActionKind, CheckpointRecord, ProcessDefinition, ProcessState,
};
use sqlx::{PgConnection, types::Json as SqlJson};
use uuid::Uuid;

use super::*;
use crate::{
    knowledge_bases::documents::require_manual_folder, spaces, user_preferences::Language,
};

/// The words the platform writes in a process's content, in one language.
struct Words {
    inputs: &'static str,
    deliverables: &'static str,
    /// The folder holding the checkpoints' folders.
    decisions: &'static str,
    follow_up: &'static str,
    /// How every line the platform writes in the follow-up section starts.
    finished: &'static str,
    reopened: &'static str,
    decided: &'static str,
    cancelled: &'static str,
    /// How a line written when activities were validated starts.
    validated: &'static str,
    by: &'static str,
    linked: &'static str,
    /// A checkpoint decision: its outcomes, then its parts after the outcome.
    go: &'static str,
    go_with_conditions: &'static str,
    no_go: &'static str,
    recorded_by: &'static str,
    conditions: &'static str,
    comment: &'static str,
    /// Before the outcome, the language's way.
    colon: &'static str,
    /// Separates the parts of a line.
    then: &'static str,
    /// A PostgreSQL `to_char` pattern.
    date: &'static str,
}

const FRENCH: Words = Words {
    inputs: "Entrants",
    deliverables: "Livrables",
    decisions: "Décisions",
    follow_up: "## Suivi automatique",
    finished: "- Terminée le ",
    reopened: "- Rouverte le ",
    decided: "- Décision du ",
    cancelled: "- Décision annulée le ",
    validated: "- Validée le ",
    by: " par ",
    linked: " — livrables : ",
    go: "Go",
    go_with_conditions: "Go sous conditions",
    no_go: "No-Go",
    recorded_by: ", enregistrée par ",
    conditions: "conditions : ",
    comment: "commentaire : ",
    colon: " : ",
    then: " — ",
    date: "DD/MM/YYYY",
};

const ENGLISH: Words = Words {
    inputs: "Inputs",
    deliverables: "Deliverables",
    decisions: "Decisions",
    follow_up: "## Automatic follow-up",
    finished: "- Done on ",
    reopened: "- Reopened on ",
    decided: "- Decision of ",
    cancelled: "- Decision cancelled on ",
    validated: "- Validated on ",
    by: " by ",
    linked: " — deliverables: ",
    go: "Go",
    go_with_conditions: "Go with conditions",
    no_go: "No-Go",
    recorded_by: ", recorded by ",
    conditions: "conditions: ",
    comment: "comment: ",
    colon: ": ",
    then: " — ",
    date: "YYYY-MM-DD",
};

/// The day of a follow-up line is the one of the teams the platform serves, whatever
/// the process's language: one page shows one calendar, not each reader's.
const FOLLOW_UP_TIME_ZONE: &str = "Europe/Paris";

fn words(language: Language) -> &'static Words {
    match language {
        Language::Fr => &FRENCH,
        Language::En => &ENGLISH,
    }
}

impl Words {
    fn is_platform_line(&self, line: &str) -> bool {
        [
            self.finished,
            self.reopened,
            self.decided,
            self.cancelled,
            self.validated,
        ]
        .iter()
        .any(|start| line.starts_with(start))
    }
}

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

/// What a folder or page of a phase or activity is titled: its number, then its name.
fn work_title(item: &bp::WorkItem<'_>) -> String {
    format!("{} {}", item.number(), item.work.name)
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
    language: Language,
    def: &ProcessDefinition,
    folders: &ProcessFolders,
    pages: &ProcessWikiPages,
) -> AppResult<ProcessCorpusPlan> {
    let mut pass = Pass {
        write: false,
        plan: ProcessCorpusPlan::default(),
    };
    folder_tree(conn, space, language, def, folders, &mut pass).await?;
    page_tree(conn, space, person, def, pages, &[], &mut pass).await?;
    Ok(pass.plan)
}

/// Ensure the folder tree; returns the map to store.
pub(super) async fn folders(
    conn: &mut PgConnection,
    space: Uuid,
    language: Language,
    def: &ProcessDefinition,
    mapped: &ProcessFolders,
) -> AppResult<ProcessFolders> {
    folder_tree(conn, space, language, def, mapped, &mut Pass::write()).await
}

async fn folder_tree(
    conn: &mut PgConnection,
    space: Uuid,
    language: Language,
    def: &ProcessDefinition,
    mapped: &ProcessFolders,
    pass: &mut Pass,
) -> AppResult<ProcessFolders> {
    let words = words(language);
    let mut next = mapped.clone();
    let tree = def.tree();
    // Depth first: a parent's folder is ensured before its activities'.
    for item in tree.work() {
        let parent = match item.parent() {
            None => None,
            Some(parent) => match next.work.get(&parent.key) {
                Some(folders) => Some(folders.folder_id),
                None => continue,
            },
        };
        let old = mapped.work.get(&item.work.key);
        let folder_id = folder(
            conn,
            space,
            parent,
            old.map(|f| f.folder_id),
            &work_title(item),
            pass,
        )
        .await?;
        // A leaf files its inputs and deliverables; a parent works through its activities.
        let (inputs_folder_id, deliverables_folder_id) = if item.work.is_leaf() {
            let inputs = folder(
                conn,
                space,
                Some(folder_id),
                old.and_then(|f| f.inputs_folder_id),
                words.inputs,
                pass,
            )
            .await?;
            let deliverables = folder(
                conn,
                space,
                Some(folder_id),
                old.and_then(|f| f.deliverables_folder_id),
                words.deliverables,
                pass,
            )
            .await?;
            (Some(inputs), Some(deliverables))
        } else {
            // A leaf that got activities keeps its folders with their documents,
            // neither moved nor deleted: they are no longer shown in the process,
            // and they serve again if it becomes a leaf once more.
            (
                old.and_then(|f| f.inputs_folder_id),
                old.and_then(|f| f.deliverables_folder_id),
            )
        };
        next.work.insert(
            item.work.key.clone(),
            WorkFolders {
                folder_id,
                inputs_folder_id,
                deliverables_folder_id,
            },
        );
    }
    // A checkpoint with deliverables files them in its own folder, under the folder of
    // decisions: checkpoints are not numbered, they stand between phases or activities.
    let filing: Vec<&bp::Checkpoint> = def
        .all_checkpoints()
        .into_iter()
        .filter(|c| !c.deliverables.is_empty())
        .collect();
    if !filing.is_empty() {
        let decisions = folder(
            conn,
            space,
            None,
            mapped.decisions_folder_id,
            words.decisions,
            pass,
        )
        .await?;
        next.decisions_folder_id = Some(decisions);
        // Plan against one snapshot: earlier writes must not change later choices.
        let existing: BTreeMap<Uuid, String> = sqlx::query_as::<_, (Uuid, String)>(
            "select id, name from folder where space_id = $1 and parent_id = $2
                and id = any($3) and deletion_id is null",
        )
        .bind(space)
        .bind(decisions)
        .bind(mapped.checkpoints.values().copied().collect::<Vec<_>>())
        .fetch_all(&mut *conn)
        .await?
        .into_iter()
        .collect();
        let mut names = BTreeSet::new();
        for checkpoint in filing {
            let plain = folder_name(&checkpoint.name)?;
            let mut name = plain.clone();
            // Keep an assigned suffix when another checkpoint releases the plain name.
            // Each retained key (removed ones included) reserves at most two names:
            // its old name and its planned name. This bounds every assigned suffix.
            if let Some(current) = mapped
                .checkpoints
                .get(&checkpoint.key)
                .and_then(|id| existing.get(id))
                .filter(|current| *current != &plain)
            {
                for number in (2..).take(2 * mapped.checkpoints.len()) {
                    let numbered = folder_name(&crate::documents::names::numbered(&plain, number))?;
                    if &numbered == current {
                        name = numbered;
                        break;
                    }
                }
            }
            let mut number = 2;
            loop {
                let reserved = mapped
                    .checkpoints
                    .iter()
                    .any(|(key, id)| key != &checkpoint.key && existing.get(id) == Some(&name));
                if !reserved && names.insert(name.clone()) {
                    break;
                }
                name = folder_name(&crate::documents::names::numbered(&plain, number))?;
                number += 1;
            }
            let id = folder(
                conn,
                space,
                Some(decisions),
                mapped.checkpoints.get(&checkpoint.key).copied(),
                &name,
                pass,
            )
            .await?;
            next.checkpoints.insert(checkpoint.key.clone(), id);
        }
    }
    // A removed phase or activity keeps its folder, without its number, so
    // it no longer looks like part of the current process.
    let current: BTreeSet<&str> = tree.work().iter().map(|i| i.work.key.as_str()).collect();
    let removed = mapped
        .work
        .iter()
        .filter(|(key, _)| !current.contains(key.as_str()))
        .map(|(_, f)| f.folder_id)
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
/// (renamed when needed) and those of `open` with the pages of the activities above
/// them; returns the map to store.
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
    let tree = def.tree();
    let work = tree.work();
    // An activity's page goes under its parent's: opening it opens the pages above it.
    let mut opened: BTreeSet<&str> = BTreeSet::new();
    for item in work.iter().filter(|i| open.contains(&i.work.key.as_str())) {
        opened.insert(item.work.key.as_str());
        opened.extend(item.ancestors.iter().map(|a| a.key.as_str()));
    }
    for item in work {
        let key = &item.work.key;
        let parent = match item.parent() {
            None => root,
            Some(parent) => match next.work.get(&parent.key) {
                Some(id) => *id,
                None => {
                    next.work.remove(key);
                    continue;
                }
            },
        };
        let old = mapped.work.get(key).copied();
        if !item.is_phase() {
            let live = match old {
                Some(id) => live_page(conn, space, id).await?.is_some(),
                None => false,
            };
            if !live && !opened.contains(key.as_str()) {
                next.work.remove(key);
                continue;
            }
        }
        let target = Target {
            parent: Some(parent),
            mapped: old,
            title: &work_title(item),
            position: *item.position.last().unwrap_or(&0) as i32,
        };
        match page(conn, space, person, target, pass).await? {
            Some(id) => next.work.insert(key.clone(), id),
            None => next.work.remove(key),
        };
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

/// What a follow-up line records: an activity finished or reopened, a checkpoint's
/// decision or its reopening.
pub(super) enum FollowUp<'a> {
    Finished,
    Reopened,
    /// The checkpoint, by name, whose decision was reopened.
    Cancelled(&'a str),
    Decided {
        checkpoint: &'a bp::Checkpoint,
        action: ActionKind,
        record: &'a CheckpointRecord,
    },
}

/// Appends the action's line to the page of `target`, a phase or an activity, which is
/// created when missing; returns the page map to store. `author` is the person's
/// display name.
#[allow(clippy::too_many_arguments)]
pub(super) async fn follow_up(
    conn: &mut PgConnection,
    space: Uuid,
    person: &str,
    author: &str,
    language: Language,
    def: &ProcessDefinition,
    state: &ProcessState,
    mapped: &ProcessWikiPages,
    target: &str,
    event: FollowUp<'_>,
) -> AppResult<ProcessWikiPages> {
    let tree = def.tree();
    let item = tree.item(target);
    let pages = pages(conn, space, person, def, mapped, &[target]).await?;
    // A Wiki file holding the page title leaves the phase or activity without a page.
    let Some(&page) = pages.work.get(target) else {
        return Ok(pages);
    };
    let words = words(language);
    // The day in the follow-up time zone, written the process's language's way; a
    // decision is dated by the day its committee decided.
    let decided_on = match &event {
        FollowUp::Decided { record, .. } => Some(record.decided_on.as_str()),
        _ => None,
    };
    let date: String = sqlx::query_scalar(
        "select to_char(coalesce($3::date, (clock_timestamp() at time zone $1)::date), $2)",
    )
    .bind(FOLLOW_UP_TIME_ZONE)
    .bind(words.date)
    .bind(decided_on)
    .fetch_one(&mut *conn)
    .await?;
    // What was produced by then: a finished leaf's deliverables, a decision's own.
    let produced = match (&event, &item) {
        (FollowUp::Finished, Some(item)) => item.work.deliverables.as_slice(),
        (FollowUp::Decided { checkpoint, .. }, _) => checkpoint.deliverables.as_slice(),
        _ => &[],
    };
    let linked: Vec<&str> = produced
        .iter()
        .filter(|d| {
            state
                .deliverables
                .get(&d.key)
                .is_some_and(|link| link.document_id.is_some())
        })
        .map(|d| d.name.trim())
        .collect();
    let line = match &event {
        FollowUp::Decided {
            checkpoint,
            action,
            record,
        } => decision_line(
            words,
            &checkpoint.name,
            *action,
            record,
            &date,
            author,
            &linked,
        ),
        _ => follow_up_line(words, &event, &date, author, &linked),
    };
    let edited = crate::wiki::edit_page_in_transaction(conn, space, person, page, |content| {
        follow_up_within(words, content, &line, crate::wiki::MAX_PAGE_CHARS)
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

/// The line recording `event` on `date`, with the deliverables linked when finished.
fn follow_up_line(
    words: &Words,
    event: &FollowUp<'_>,
    date: &str,
    author: &str,
    linked: &[&str],
) -> String {
    let start = match event {
        FollowUp::Reopened => words.reopened,
        FollowUp::Cancelled(_) => words.cancelled,
        _ => words.finished,
    };
    let mut line = format!("{start}{date}");
    if let FollowUp::Cancelled(checkpoint) = event {
        line.push_str(&format!(
            " ({})",
            checkpoint.split_whitespace().collect::<Vec<_>>().join(" ")
        ));
    }
    line.push_str(words.by);
    line.push_str(author);
    if !linked.is_empty() {
        line.push_str(words.linked);
        line.push_str(&linked.join(", "));
    }
    line
}

/// The line recording a checkpoint's decision: its day and name, the outcome and who
/// recorded it, then its conditions, comment and the checkpoint's deliverables linked,
/// when given.
fn decision_line(
    words: &Words,
    checkpoint: &str,
    action: ActionKind,
    record: &CheckpointRecord,
    date: &str,
    author: &str,
    linked: &[&str],
) -> String {
    let outcome = match action {
        ActionKind::DecideGoWithConditions => words.go_with_conditions,
        ActionKind::DecideNoGo => words.no_go,
        _ => words.go,
    };
    // One line: a line break in a person's text would split it.
    let flat = |text: &str| text.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut line = format!(
        "{}{date} ({}){}{outcome}{}{author}",
        words.decided,
        flat(checkpoint),
        words.colon,
        words.recorded_by
    );
    let parts = [
        record
            .conditions
            .as_deref()
            .map(|c| format!("{}{}", words.conditions, flat(c))),
        record
            .comment
            .as_deref()
            .map(|c| format!("{}{}", words.comment, flat(c))),
    ];
    for part in parts.into_iter().flatten() {
        line.push_str(words.then);
        line.push_str(&part);
    }
    if !linked.is_empty() {
        line.push_str(words.linked);
        line.push_str(
            &linked
                .iter()
                .map(|name| flat(name))
                .collect::<Vec<_>>()
                .join(", "),
        );
    }
    line
}

/// The follow-up section: its heading's line index and the index where it ends,
/// at the next heading or the end of the page.
fn follow_up_section(words: &Words, lines: &[&str]) -> Option<(usize, usize)> {
    let heading = lines.iter().rposition(|l| l.trim() == words.follow_up)?;
    let end = lines[heading + 1..]
        .iter()
        .position(|l| l.starts_with('#'))
        .map_or(lines.len(), |i| heading + 1 + i);
    Some((heading, end))
}

/// The page with `line` appended within `max` characters: the platform's own
/// oldest lines of the section go first, people's text never does. None when
/// the line still does not fit; the page then stays as it is.
fn follow_up_within(words: &Words, content: &str, line: &str, max: usize) -> Option<String> {
    let appended = append_follow_up(words, content, line);
    let mut excess = appended.chars().count().saturating_sub(max);
    if excess == 0 {
        return Some(appended);
    }
    let lines: Vec<&str> = content.lines().collect();
    let (heading, end) = follow_up_section(words, &lines)?;
    let mut dropped = BTreeSet::new();
    for (index, text) in lines.iter().enumerate().take(end).skip(heading + 1) {
        if excess == 0 {
            break;
        }
        if words.is_platform_line(text) {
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
    let trimmed = append_follow_up(words, &(kept.join("\n") + "\n"), line);
    (trimmed.chars().count() <= max).then_some(trimmed)
}

/// `line` goes after the last line of the follow-up section, which runs to the
/// next heading or the end of the page; every other line stays as it was.
fn append_follow_up(words: &Words, content: &str, line: &str) -> String {
    let lines: Vec<&str> = content.lines().collect();
    let Some((heading, end)) = follow_up_section(words, &lines) else {
        let body = content.trim_end();
        let gap = if body.is_empty() { "" } else { "\n\n" };
        return format!("{body}{gap}{}\n\n{line}\n", words.follow_up);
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
    let tree = def.tree();
    let work = tree.work();
    let work_keys: BTreeSet<&str> = work.iter().map(|i| i.work.key.as_str()).collect();
    let checkpoint_keys: BTreeSet<&str> = def
        .all_checkpoints()
        .into_iter()
        .map(|c| c.key.as_str())
        .collect();
    let all = |f: &WorkFolders| {
        [
            Some(f.folder_id),
            f.inputs_folder_id,
            f.deliverables_folder_id,
        ]
        .into_iter()
        .flatten()
    };
    let folder_ids: Vec<Uuid> = folders
        .work
        .values()
        .flat_map(all)
        .chain(folders.decisions_folder_id)
        .chain(folders.checkpoints.values().copied())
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
        .chain(pages.work.values().copied())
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
    // A leaf shows once its inputs and deliverables folders live too; a leaf mapped
    // before it got activities shows as the parent it is now.
    let leaves: BTreeSet<&str> = work
        .iter()
        .filter(|i| i.work.is_leaf())
        .map(|i| i.work.key.as_str())
        .collect();
    let folders = ProcessFolders {
        work: folders
            .work
            .iter()
            .filter(|(key, _)| work_keys.contains(key.as_str()))
            .filter_map(|(key, f)| {
                let shown = if leaves.contains(key.as_str()) {
                    f.clone()
                } else {
                    WorkFolders {
                        inputs_folder_id: None,
                        deliverables_folder_id: None,
                        ..f.clone()
                    }
                };
                let complete = shown.inputs_folder_id.is_some() == leaves.contains(key.as_str())
                    && shown.deliverables_folder_id.is_some() == leaves.contains(key.as_str());
                (complete && all(&shown).all(|id| live_folders.contains(&id)))
                    .then(|| (key.clone(), shown))
            })
            .collect(),
        decisions_folder_id: folders
            .decisions_folder_id
            .filter(|id| live_folders.contains(id)),
        checkpoints: keep(&folders.checkpoints, &live_folders, &checkpoint_keys),
    };
    let pages = ProcessWikiPages {
        root_page_id: pages.root_page_id.filter(|id| live_pages.contains(id)),
        work: keep(&pages.work, &live_pages, &work_keys),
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
    use fred_business_process::process::{ActionKind, CheckpointRecord};

    use super::{
        ENGLISH, FRENCH, FollowUp, append_follow_up, decision_line, follow_up_line,
        follow_up_within, strip_number,
    };

    #[test]
    fn decision_lines_say_the_outcome_and_its_details_in_one_line() {
        let record = CheckpointRecord {
            recorded_by: "u1".into(),
            decided_on: "2026-12-14".into(),
            conditions: Some("Marge\nminimale 18 %".into()),
            comment: Some("Accord du comité".into()),
        };
        let line = |words, action| {
            decision_line(
                words,
                "Go / No-Go",
                action,
                &record,
                "14/12/2026",
                "Camille",
                &["Compte rendu\ndu comité"],
            )
        };
        assert_eq!(
            line(&FRENCH, ActionKind::DecideGoWithConditions),
            "- Décision du 14/12/2026 (Go / No-Go) : Go sous conditions, enregistrée par Camille \
             — conditions : Marge minimale 18 % — commentaire : Accord du comité \
             — livrables : Compte rendu du comité"
        );
        assert!(
            line(&ENGLISH, ActionKind::DecideNoGo).starts_with(
                "- Decision of 14/12/2026 (Go / No-Go): No-Go, recorded by Camille — "
            )
        );
        for words in [&FRENCH, &ENGLISH] {
            assert!(words.is_platform_line(&line(words, ActionKind::DecideGo)));
            let cancelled = follow_up_line(
                words,
                &FollowUp::Cancelled("Go / No-Go"),
                "15/12/2026",
                "Camille",
                &[],
            );
            assert!(words.is_platform_line(&cancelled));
        }
        assert_eq!(
            follow_up_line(
                &FRENCH,
                &FollowUp::Cancelled("Go /\nNo-Go"),
                "15/12/2026",
                "Camille",
                &[]
            ),
            "- Décision annulée le 15/12/2026 (Go / No-Go) par Camille"
        );
    }

    #[test]
    fn follow_up_lines_are_written_in_the_process_language() {
        let linked = ["Synthèse", "Risques"];
        assert_eq!(
            follow_up_line(&FRENCH, &FollowUp::Finished, "01/12/2026", "A", &linked),
            "- Terminée le 01/12/2026 par A — livrables : Synthèse, Risques"
        );
        assert_eq!(
            follow_up_line(&FRENCH, &FollowUp::Reopened, "02/12/2026", "B", &[]),
            "- Rouverte le 02/12/2026 par B"
        );
        assert_eq!(
            follow_up_line(&ENGLISH, &FollowUp::Finished, "2026-12-01", "A", &linked),
            "- Done on 2026-12-01 by A — deliverables: Synthèse, Risques"
        );
        assert_eq!(
            follow_up_line(&ENGLISH, &FollowUp::Finished, "2026-12-01", "A", &[]),
            "- Done on 2026-12-01 by A"
        );
        assert_eq!(
            follow_up_line(&ENGLISH, &FollowUp::Reopened, "2026-12-02", "B", &[]),
            "- Reopened on 2026-12-02 by B"
        );
        for words in [&FRENCH, &ENGLISH] {
            for event in [FollowUp::Finished, FollowUp::Reopened] {
                assert!(words.is_platform_line(&follow_up_line(words, &event, "d", "A", &linked)));
            }
        }
        // Lines written when activities were validated stay the platform's.
        assert!(FRENCH.is_platform_line("- Validée le 01/12/2026 par A"));
        assert!(ENGLISH.is_platform_line("- Validated on 2026-12-01 by A"));
    }

    #[test]
    fn follow_up_appends_under_its_heading_and_nowhere_else() {
        let page = "# 1.1 Analyser\n\nNotes de l'équipe.\n";
        let once = append_follow_up(&FRENCH, page, "- Validée le 01/12/2026 par A");
        assert_eq!(
            once,
            "# 1.1 Analyser\n\nNotes de l'équipe.\n\n## Suivi automatique\n\n- Validée le 01/12/2026 par A\n"
        );
        let twice = append_follow_up(&FRENCH, &once, "- Rouverte le 02/12/2026 par B");
        assert!(twice.starts_with(&once.trim_end().to_string()));
        assert!(twice.ends_with("- Validée le 01/12/2026 par A\n- Rouverte le 02/12/2026 par B\n"));
        // A section someone wrote after the log keeps its place.
        let after = format!("{twice}\n## Annexe\n\nTexte\n");
        assert_eq!(
            append_follow_up(&FRENCH, &after, "- Validée le 03/12/2026 par A"),
            format!(
                "{}- Validée le 03/12/2026 par A\n\n## Annexe\n\nTexte\n",
                twice
            )
        );
        assert_eq!(
            append_follow_up(&FRENCH, "", "- x"),
            "## Suivi automatique\n\n- x\n"
        );
    }

    #[test]
    fn an_english_process_keeps_its_own_section() {
        let page = "# 1.1 Analyse\n\nTeam notes.\n\n## Automatic follow-up\n\n- Validated on 2026-12-01 by A\n\n## Appendix\n";
        assert_eq!(
            append_follow_up(&ENGLISH, page, "- Reopened on 2026-12-02 by B"),
            "# 1.1 Analyse\n\nTeam notes.\n\n## Automatic follow-up\n\n- Validated on 2026-12-01 by A\n- Reopened on 2026-12-02 by B\n\n## Appendix\n"
        );
        assert_eq!(
            append_follow_up(&ENGLISH, "", "- x"),
            "## Automatic follow-up\n\n- x\n"
        );
    }

    #[test]
    fn a_full_page_drops_the_oldest_platform_lines_only() {
        for (words, heading, old, older, line) in [
            (
                &FRENCH,
                "## Suivi automatique",
                "- Validée le 01/12/2026 par A",
                "- Rouverte le 02/12/2026 par B",
                "- Terminée le 03/12/2026 par A",
            ),
            (
                &ENGLISH,
                "## Automatic follow-up",
                "- Validated on 2026-12-01 by A",
                "- Reopened on 2026-12-02 by B",
                "- Done on 2026-12-03 by A",
            ),
        ] {
            let notes = format!("# 1.1 Analyser\n\nNotes.\n\n{heading}\n\nNote manuelle\n");
            let page = format!("{notes}{old}\n{older}\n");
            let max = append_follow_up(words, &page, line).chars().count();
            assert_eq!(
                follow_up_within(words, &page, line, max),
                Some(append_follow_up(words, &page, line))
            );
            // One character short: the oldest platform line goes, the manual one stays.
            assert_eq!(
                follow_up_within(words, &page, line, max - 1),
                Some(format!("{notes}{older}\n{line}\n"))
            );
            // People's text alone over the limit: nothing is written.
            assert_eq!(
                follow_up_within(words, &notes, line, notes.chars().count()),
                None
            );
        }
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

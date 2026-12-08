// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
use super::{access::Access, *};
use crate::{
    authorization,
    domain::SpaceKind,
    error::{AppError, AppResult},
    roles::SpacePermission,
};
use sqlx::types::Json;
use std::collections::HashSet;

#[derive(sqlx::FromRow)]
struct Row {
    instance_id: Uuid,
    definition: Json<WorkspaceDefinition>,
    framework_source: Json<WorkspaceSourceReference>,
    source_content_md: String,
    revision: i32,
    state: Json<WorkspaceState>,
    folders: Json<Vec<WorkspaceFolderMapping>>,
    pages: Json<Vec<WorkspacePageMapping>>,
    created_by: String,
    created_at: DateTime<Utc>,
}

pub(super) async fn definitions(a: &mut Access) -> AppResult<Vec<PublishedWorkspace>> {
    let spaces = a.method_spaces().await?;
    let rows: Vec<(Uuid, Uuid, Uuid, String, String)> = sqlx::query_as(
        "select p.space_id,p.page_id,r.revision_id,p.title,r.content_md from wiki_page p
         join wiki_revision r on r.revision_id=p.current_revision_id
         where p.space_id=any($1) and p.kind='page' and r.status='published'
         and r.content_md like '%x-fred-workspace:%' order by p.title,p.page_id limit 101",
    )
    .bind(spaces)
    .fetch_all(&mut *a.tx)
    .await?;
    if rows.len() > 100 {
        return Err(invalid("Workspace catalogue exceeds 100 candidate pages."));
    }
    Ok(rows
        .into_iter()
        .filter_map(|(space_id, page_id, revision_id, title, content)| {
            let definition: WorkspaceDefinition = serde_json::from_value(
                crate::wiki::procedure_extension(&content, "x-fred-workspace")?,
            )
            .ok()?;
            validate_workspace(&definition)
                .valid
                .then_some(PublishedWorkspace {
                    space_id,
                    page_id,
                    revision_id,
                    title,
                    definition,
                })
        })
        .collect())
}

fn evidence_ref(id: impl ToString, sha: &str) -> EvidenceRef {
    EvidenceRef {
        id: id.to_string(),
        version: sha.into(),
    }
}

/// Workspace sources may be shared Resources or accepted Wiki file copies.
/// Workspace evidence deliberately retain their existing Resources-only contract.
pub(super) async fn resolve_sources(
    a: &mut Access,
    ids: &[Uuid],
) -> AppResult<Vec<EvidenceDocument>> {
    if ids.len() > 100 {
        return Err(invalid("Resolve at most 100 source documents per request."));
    }
    let mut docs = documents::source_documents(a, ids).await?;
    let wiki_spaces = a.method_spaces().await?;
    docs.extend(
        crate::wiki::published_file_sources(&mut a.tx, &wiki_spaces, ids)
            .await?
            .into_iter()
            .map(|source| EvidenceDocument {
                id: source.document_id.to_string(),
                space_id: source.space_id,
                name: source.title,
                version: source.sha256,
            }),
    );
    Ok(docs)
}

async fn source_issues(
    a: &mut Access,
    definition: &WorkspaceDefinition,
) -> AppResult<Vec<Diagnostic>> {
    let refs: Vec<_> = definition
        .sources
        .iter()
        .filter_map(|s| s.document_id.as_ref().map(|id| evidence_ref(id, &s.sha256)))
        .collect();
    let ids: Vec<Uuid> = refs
        .iter()
        .filter_map(|r| Uuid::parse_str(&r.id).ok())
        .collect();
    let mut docs = Vec::new();
    for batch in ids.chunks(100) {
        docs.extend(resolve_sources(a, batch).await?);
    }
    Ok(definition.sources.iter().enumerate()
        .filter(|(_, s)| !docs.iter().any(|d| Some(&d.id)==s.document_id.as_ref() && d.version==s.sha256))
        .map(|(i, _)| Diagnostic {
            code: "workspace_source_unavailable".into(), path: format!("sources[{i}]"),
            message: "Bind this source to an accessible Resources document or currently published Wiki file with its exact SHA-256 before applying the framework.".into(),
        }).collect())
}

pub(super) async fn preview(
    a: &mut Access,
    definition: &WorkspaceDefinition,
) -> AppResult<WorkspacePreview> {
    let mut result = preview_workspace(definition);
    if result.validation.valid {
        result
            .validation
            .errors
            .extend(placement_errors(a, definition).await?);
        result.validation.valid = result.validation.errors.is_empty();
        if !result.validation.valid {
            result.definition = None;
            result.counts = WorkspaceCounts::default();
            return Ok(result);
        }
        result
            .validation
            .warnings
            .extend(destination_issues(a, definition).await?);
        let source_issues = source_issues(a, definition).await?;
        // The pure core cannot inspect storage. Replace that uncertainty with
        // this adapter's exact access, publication and content-version checks.
        result
            .validation
            .warnings
            .retain(|issue| issue.code != "source_not_verified");
        result.validation.warnings.extend(source_issues);
    }
    Ok(result)
}

pub(super) async fn detail(a: &mut Access, lock: bool) -> AppResult<Option<WorkspaceDetail>> {
    // Match structural adoption's space -> workspace lock order before checking documents.
    // SHARE permits concurrent readers and prevents an apply retry from reversing this order.
    sqlx::query("select id from space where id=$1 for share")
        .bind(a.space.id)
        .execute(&mut *a.tx)
        .await?;
    let row: Option<Row> = sqlx::query_as(if lock {
        "select instance_id,definition,framework_source,source_content_md,revision,state,folders,pages,created_by,created_at from business_process_workspace where space_id=$1 for update"
    } else {
        "select instance_id,definition,framework_source,source_content_md,revision,state,folders,pages,created_by,created_at from business_process_workspace where space_id=$1 for share"
    }).bind(a.space.id).fetch_optional(&mut *a.tx).await?;
    let Some(row) = row else {
        return Ok(None);
    };
    let decisions = sqlx::query_as("select id,request_id,title,outcome,comment,contexts,
        (select coalesce(jsonb_object_agg(c->>'id',c->>'title'),'{}'::jsonb)
         from jsonb_array_elements(snapshot->'definition'->'contexts') c
         where c->>'id'=any(contexts)) as context_titles,
        evidence,actor_user_id,decided_at,workspace_revision
        from business_process_workspace_decision where space_id=$1 order by decided_at,id limit 100")
        .bind(a.space.id).fetch_all(&mut *a.tx).await?;
    let refs: Vec<_> = row
        .state
        .evidence
        .iter()
        .map(|e| evidence_ref(e.document_id, &e.sha256))
        .collect();
    let evidence_documents = documents::documents(a, &refs).await?;
    let mut issues = source_issues(a, &row.definition).await?;
    for (i, e) in row.state.evidence.iter().enumerate() {
        if !evidence_documents
            .iter()
            .any(|d| d.id == e.document_id.to_string() && d.version == e.sha256)
        {
            issues.push(Diagnostic {code: "workspace_evidence_unavailable".into(),path:format!("evidence[{i}]"),
                message:"This pinned shared document is unavailable or its content changed; the recorded appraisal is historical.".into()});
        }
    }
    Ok(Some(WorkspaceDetail {
        instance_id: row.instance_id,
        definition: row.definition.0,
        framework_source: row.framework_source.0,
        source_content_md: row.source_content_md,
        revision: row.revision,
        state: row.state.0,
        folders: row.folders.0,
        pages: row.pages.0,
        created_by: row.created_by,
        created_at: row.created_at,
        decisions,
        issues,
        evidence_documents,
    }))
}

fn json(value: &impl Serialize) -> AppResult<serde_json::Value> {
    serde_json::to_value(value).map_err(|e| AppError::Internal(e.into()))
}

pub(super) async fn apply(a: &mut Access, request: ApplyWorkspace) -> AppResult<WorkspaceDetail> {
    apply_confirmed(a, request, None).await
}

pub(super) async fn apply_confirmed(
    a: &mut Access,
    request: ApplyWorkspace,
    base_revision_id: Option<Uuid>,
) -> AppResult<WorkspaceDetail> {
    if a.delegated {
        return Err(AppError::Forbidden);
    }
    if a.space.kind != SpaceKind::Project {
        return Err(invalid("Apply a framework to an existing project."));
    }
    // Same lock as Wiki/folder structural writers: atomic adoption and retries across replicas.
    sqlx::query("select id from space where id=$1 for no key update")
        .bind(a.space.id)
        .execute(&mut *a.tx)
        .await?;
    let fingerprint = json(&request)?;
    let prior: Option<(serde_json::Value, String)> = sqlx::query_as(
        "select request,created_by from business_process_workspace where space_id=$1",
    )
    .bind(a.space.id)
    .fetch_optional(&mut *a.tx)
    .await?;
    if let Some((old, actor)) = &prior {
        if *old == fingerprint && *actor == a.person {
            return detail(a, false).await?.ok_or(AppError::NotFound);
        }
        if base_revision_id.is_none() {
            return Err(AppError::Conflict("This project already has an organization; edit its source Wiki proposal or reset it first.".into()));
        }
    }
    let existing = if prior.is_some() {
        detail(a, true).await?
    } else {
        None
    };
    let source = &request.framework_source;
    let spaces = a.method_spaces().await?;
    if !spaces.contains(&a.space.id) {
        return Err(AppError::Forbidden);
    }
    if !spaces.contains(&source.space_id) {
        return Err(AppError::NotFound);
    }
    // Publication locks its source space before the page; keep that same order.
    sqlx::query("select id from space where id=$1 for share")
        .bind(source.space_id)
        .execute(&mut *a.tx)
        .await?;
    let content: String = sqlx::query_scalar("select r.content_md from wiki_page p join wiki_revision r on r.revision_id=p.current_revision_id
        where p.space_id=$1 and p.page_id=$2 and r.revision_id=$3 and p.kind='page' and r.status='published' for share of p,r")
        .bind(source.space_id).bind(source.page_id).bind(source.revision_id).fetch_optional(&mut *a.tx).await?
        .ok_or_else(||AppError::Conflict("The selected published framework changed or is unavailable; select it again.".into()))?;
    let definition: WorkspaceDefinition = serde_json::from_value(
        crate::wiki::procedure_extension(&content, "x-fred-workspace")
            .ok_or_else(|| invalid("A published x-fred-workspace procedure is required."))?,
    )
    .map_err(|_| invalid("Invalid workspace definition."))?;
    if !validate_workspace(&definition).valid || !placement_errors(a, &definition).await?.is_empty()
    {
        return Err(invalid("The published framework is invalid."));
    }
    if !source_issues(a, &definition).await?.is_empty() {
        return Err(invalid(
            "Every framework source must be an accessible Resources document or currently published Wiki file with its exact SHA-256.",
        ));
    }
    if let Some(old) = &existing {
        if old.framework_source.space_id != source.space_id
            || old.framework_source.page_id != source.page_id
            || Some(old.framework_source.revision_id) != base_revision_id
            || old.definition.id != definition.id
            || definition.version <= old.definition.version
        {
            return Err(AppError::Conflict("Edit the adopted source Wiki page from its pinned revision, preserving the definition ID and increasing its version; otherwise reset the organization first.".into()));
        }
        check_state(&definition, &old.state).map_err(|_| AppError::Conflict(
            "This edit removes or changes fields used by the current register. Preserve those IDs/options or explicitly reset the organization first.".into()))?;
    }
    let (folders, pages) = arrange(a, &definition, existing.as_ref(), source.page_id).await?;
    if existing.is_some() {
        sqlx::query("update business_process_workspace set definition=$2,framework_source=$3,source_content_md=$4,folders=$5,pages=$6,revision=revision+1,updated_at=clock_timestamp() where space_id=$1")
            .bind(a.space.id).bind(Json(&definition)).bind(Json(source)).bind(content)
            .bind(Json(&folders)).bind(Json(&pages)).execute(&mut *a.tx).await?;
        return detail(a, false).await?.ok_or(AppError::NotFound);
    }
    let state = WorkspaceState::default();
    sqlx::query("insert into business_process_workspace(space_id,request_id,request,definition,framework_source,source_content_md,state,folders,pages,created_by) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)")
        .bind(a.space.id).bind(request.request_id).bind(fingerprint).bind(Json(&definition)).bind(Json(source)).bind(content)
        .bind(Json(&state)).bind(Json(&folders)).bind(Json(&pages)).bind(&a.person).execute(&mut *a.tx).await?;
    detail(a, false).await?.ok_or(AppError::NotFound)
}

fn unique<'a>(values: impl Iterator<Item = &'a str>) -> bool {
    let mut seen = HashSet::new();
    values.into_iter().all(|v| seen.insert(v))
}

fn check_state(def: &WorkspaceDefinition, state: &WorkspaceState) -> AppResult<()> {
    if json(state)?.to_string().len() > 100_000 || state.evidence.len() > 500 {
        return Err(invalid(
            "Workspace state exceeds the bounded shared-text or 500-evidence limit.",
        ));
    }
    if !unique(state.contexts.iter().map(String::as_str))
        || !unique(state.fields.iter().map(|v| v.field_id.as_str()))
        || !unique(state.roles.iter().map(|v| v.role_id.as_str()))
        || !unique(state.questions.iter().map(|v| v.question_id.as_str()))
    {
        return Err(invalid("Workspace facts require unique references."));
    }
    if state
        .contexts
        .iter()
        .any(|id| !def.contexts.iter().any(|v| &v.id == id))
    {
        return Err(invalid("Unknown context."));
    }
    for value in &state.fields {
        let field = def
            .case_fields
            .iter()
            .find(|f| f.id == value.field_id)
            .ok_or_else(|| invalid("Unknown case field."))?;
        if value.value.trim().is_empty()
            || value.value.chars().count() > 10000
            || (!field.options.is_empty() && !field.options.contains(&value.value))
        {
            return Err(invalid(
                "Case field value is empty, too long or outside its options.",
            ));
        }
    }
    if state
        .roles
        .iter()
        .any(|r| !def.roles.iter().any(|v| v.id == r.role_id))
    {
        return Err(invalid("Unknown responsibility."));
    }
    let mut evidence = HashSet::new();
    for value in &state.evidence {
        if !evidence.insert((
            value.document_id,
            &value.sha256,
            &value.category_id,
            &value.context_id,
        )) || !def.documents.iter().any(|d| {
            d.id == value.category_id && d.uses.iter().any(|u| u.context == value.context_id)
        }) || value.sha256.len() != 64
            || !value.sha256.bytes().all(|b| b.is_ascii_hexdigit())
            || value.note.chars().count() > 10000
        {
            return Err(invalid(
                "Invalid or duplicate evidence reference, category/context use, hash or note.",
            ));
        }
    }
    for value in &state.questions {
        if !def.questions.iter().any(|q| q.id == value.question_id)
            || value.answer.chars().count() > 10000
            || (value.status == WorkspaceQuestionStatus::Resolved && value.answer.trim().is_empty())
        {
            return Err(invalid(
                "Unknown question, oversized answer or resolved question without an answer.",
            ));
        }
    }
    Ok(())
}

/// Agent contributions can retain human facts but never edit, remove or manufacture them.
fn check_delegated(old: &WorkspaceState, new: &WorkspaceState) -> AppResult<()> {
    let adopted = |s: &WorkspaceState| {
        s.fields
            .iter()
            .filter(|v| v.status == WorkspaceValueStatus::Adopted)
            .cloned()
            .collect::<Vec<_>>()
    };
    let resolved = |s: &WorkspaceState| {
        s.questions
            .iter()
            .filter(|v| v.status == WorkspaceQuestionStatus::Resolved)
            .cloned()
            .collect::<Vec<_>>()
    };
    let validated = |s: &WorkspaceState| {
        s.evidence
            .iter()
            .filter(|v| {
                matches!(
                    v.status,
                    WorkspaceEvidenceStatus::Validated | WorkspaceEvidenceStatus::NotApplicable
                )
            })
            .cloned()
            .collect::<Vec<_>>()
    };
    if old.contexts != new.contexts
        || old.roles != new.roles
        || adopted(old) != adopted(new)
        || resolved(old) != resolved(new)
        || validated(old) != validated(new)
    {
        return Err(AppError::Forbidden);
    }
    Ok(())
}

fn expected(workspace: &WorkspaceDetail, instance_id: Uuid, revision: i32) -> AppResult<()> {
    if workspace.instance_id != instance_id || workspace.revision != revision {
        return Err(AppError::Conflict(
            "This workspace changed; reload before retrying.".into(),
        ));
    }
    Ok(())
}

pub(super) async fn update(
    a: &mut Access,
    request: UpdateWorkspace,
    draft_only: bool,
) -> AppResult<WorkspaceDetail> {
    let workspace = detail(a, true).await?.ok_or(AppError::NotFound)?;
    expected(
        &workspace,
        request.expected_instance_id,
        request.expected_revision,
    )?;
    check_state(&workspace.definition, &request.state)?;
    if draft_only || a.delegated {
        check_delegated(&workspace.state, &request.state)?;
    }
    for role in &request.state.roles {
        if a.delegated && workspace.state.roles.contains(role) {
            continue;
        }
        let facts = authorization::load_facts(&mut *a.tx, &role.user_id, a.space.id).await?;
        authorization::decide(&facts, SpacePermission::Read)?;
    }
    let refs: Vec<_> = request
        .state
        .evidence
        .iter()
        .map(|e| evidence_ref(e.document_id, &e.sha256))
        .collect();
    let docs = documents::documents(a, &refs).await?;
    for evidence in &request.state.evidence {
        if workspace.state.evidence.contains(evidence) {
            continue;
        }
        if !docs
            .iter()
            .any(|d| d.id == evidence.document_id.to_string() && d.version == evidence.sha256)
        {
            return Err(invalid(
                "Evidence must reference an accessible shared source document with its exact current SHA-256.",
            ));
        }
    }
    sqlx::query("update business_process_workspace set state=$2,revision=revision+1,updated_at=clock_timestamp() where space_id=$1")
        .bind(a.space.id).bind(Json(&request.state)).execute(&mut *a.tx).await?;
    detail(a, false).await?.ok_or(AppError::NotFound)
}

pub(super) async fn decide(
    a: &mut Access,
    request: RecordWorkspaceDecision,
) -> AppResult<WorkspaceDetail> {
    if a.delegated {
        return Err(AppError::Forbidden);
    }
    let workspace = detail(a, true).await?.ok_or(AppError::NotFound)?;
    expected(&workspace, request.expected_instance_id, workspace.revision)?;
    let fingerprint = json(&request)?;
    let prior:Option<(serde_json::Value,String)>=sqlx::query_as("select request,actor_user_id from business_process_workspace_decision where space_id=$1 and request_id=$2")
        .bind(a.space.id).bind(request.request_id).fetch_optional(&mut *a.tx).await?;
    if let Some((old, actor)) = prior {
        if old != fingerprint || actor != a.person {
            return Err(AppError::Conflict(
                "This decision request ID already belongs to a different request.".into(),
            ));
        }
        return Ok(workspace);
    }
    expected(
        &workspace,
        request.expected_instance_id,
        request.expected_revision,
    )?;
    if workspace.decisions.len() >= 100 {
        return Err(invalid("A workspace supports at most 100 decisions."));
    }
    if request.title.trim().is_empty()
        || request.title.chars().count() > 200
        || request.outcome.trim().is_empty()
        || request.outcome.chars().count() > 200
        || request.comment.chars().count() > 10000
        || request.evidence.len() > 500
        || !unique(request.contexts.iter().map(String::as_str))
        || request
            .contexts
            .iter()
            .any(|id| !workspace.definition.contexts.iter().any(|c| &c.id == id))
    {
        return Err(invalid(
            "Invalid decision title, outcome, scope or documentary basis.",
        ));
    }
    let refs: Vec<_> = request
        .evidence
        .iter()
        .map(|e| evidence_ref(e.document_id, &e.sha256))
        .collect();
    let docs = documents::documents(a, &refs).await?;
    let mut seen = HashSet::new();
    for evidence in &request.evidence {
        if !seen.insert((evidence.document_id, &evidence.sha256))
            || !workspace
                .state
                .evidence
                .iter()
                .any(|e| e.document_id == evidence.document_id && e.sha256 == evidence.sha256)
            || !docs
                .iter()
                .any(|d| d.id == evidence.document_id.to_string() && d.version == evidence.sha256)
        {
            return Err(invalid(
                "Decision basis must reference distinct available pinned workspace evidence.",
            ));
        }
    }
    let snapshot = serde_json::json!({"definition":workspace.definition,"framework_source":workspace.framework_source,"state":workspace.state});
    sqlx::query("insert into business_process_workspace_decision(id,space_id,request_id,request,title,outcome,comment,contexts,evidence,actor_user_id,workspace_revision,snapshot) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)")
        .bind(Uuid::new_v4()).bind(a.space.id).bind(request.request_id).bind(fingerprint).bind(request.title.trim()).bind(request.outcome.trim()).bind(&request.comment)
        .bind(&request.contexts).bind(Json(&request.evidence)).bind(&a.person).bind(workspace.revision).bind(snapshot).execute(&mut *a.tx).await?;
    sqlx::query("update business_process_workspace set revision=revision+1,updated_at=clock_timestamp() where space_id=$1")
        .bind(a.space.id).execute(&mut *a.tx).await?;
    detail(a, false).await?.ok_or(AppError::NotFound)
}

fn page_content(page: &fred_business_process::WorkspacePage) -> String {
    let mut content_md = String::new();
    for section in &page.sections {
        content_md.push_str(&format!("## {}\n\n", section.title));
        if let Some(text) = &section.text {
            content_md.push_str(text);
        }
        if let Some(view) = &section.view {
            let name = match view {
                WorkspaceView::Case => "case",
                WorkspaceView::Evidence => "evidence",
                WorkspaceView::Decisions => "decisions",
                WorkspaceView::Questions => "questions",
            };
            content_md.push_str(&format!("```fred-workspace\n{name}\n```"));
        }
        content_md.push_str("\n\n");
    }
    content_md
}

async fn placement_errors(
    a: &mut Access,
    definition: &WorkspaceDefinition,
) -> AppResult<Vec<Diagnostic>> {
    let mut errors = Vec::new();
    let mut folders = HashSet::new();
    for (i, folder) in definition.workspace.folders.iter().enumerate() {
        let name = crate::spaces::folder_name(&folder.title);
        if name.as_ref().is_err() || !folders.insert(name.unwrap_or_default()) {
            errors.push(Diagnostic {
                code: "workspace_folder_name".into(),
                path: format!("workspace.folders[{i}].title"),
                message:
                    "Folder names must be distinct, 1..255 characters, without slashes or controls."
                        .into(),
            });
        }
    }
    let titles: Vec<String> = definition
        .workspace
        .pages
        .iter()
        .map(|p| crate::wiki::title(&p.title).unwrap_or_default())
        .collect();
    // The existing Wiki SQL function owns sibling-name normalization.
    let keys: Vec<String> =
        sqlx::query_scalar("select wiki_title_key(title) from unnest($1::text[]) title")
            .bind(titles)
            .fetch_all(&mut *a.tx)
            .await?;
    let mut pages = HashSet::new();
    for (i, (page, key)) in definition.workspace.pages.iter().zip(keys).enumerate() {
        if crate::wiki::title(&page.title).is_err()
            || !pages.insert(key)
            || crate::wiki::content(&page_content(page), false).is_err()
        {
            errors.push(Diagnostic {code:"workspace_page_content".into(),path:format!("workspace.pages[{i}]"),
                message:"Wiki page names must be distinct and satisfy the existing title and rendered content limits.".into()});
        }
    }
    Ok(errors)
}

async fn destination_issues(
    a: &mut Access,
    definition: &WorkspaceDefinition,
) -> AppResult<Vec<Diagnostic>> {
    let folders: Vec<String> = definition
        .workspace
        .folders
        .iter()
        .filter_map(|f| crate::spaces::folder_name(&f.title).ok())
        .collect();
    let pages: Vec<String> = definition
        .workspace
        .pages
        .iter()
        .filter_map(|p| crate::wiki::title(&p.title).ok())
        .collect();
    let conflict: bool = sqlx::query_scalar("select exists(select 1 from folder where space_id=$1 and parent_id is null and deletion_id is null and name=any($2)) or exists(select 1 from wiki_page where space_id=$1 and parent_page_id is null and wiki_title_key(title) in (select wiki_title_key(t) from unnest($3::text[]) t))")
        .bind(a.space.id).bind(folders).bind(pages).fetch_one(&mut *a.tx).await?;
    Ok(if conflict {
        vec![Diagnostic {code:"workspace_destination_reuse".into(),path:"workspace".into(),
        message:"Existing manual root folders and Wiki pages with matching names will be reused without overwriting content. A conflicting Wiki file or managed folder must be renamed in the proposal.".into()}]
    } else {
        vec![]
    })
}

/// Reset the register only. Wiki, Resources and conversations have independent ownership.
pub(super) async fn reset(a: &mut Access, request: ResetWorkspace) -> AppResult<()> {
    if a.delegated {
        return Err(AppError::Forbidden);
    }
    sqlx::query("select id from space where id=$1 for no key update")
        .bind(a.space.id)
        .execute(&mut *a.tx)
        .await?;
    if let Some(workspace) = detail(a, true).await? {
        expected(
            &workspace,
            request.expected_instance_id,
            request.expected_revision,
        )?;
        sqlx::query("delete from business_process_workspace where space_id=$1")
            .bind(a.space.id)
            .execute(&mut *a.tx)
            .await?;
    }
    Ok(())
}

/// Stable mappings win on edits; matching root names allow safe recreation after reset.
/// Shared owner primitives create missing content; reused content is never overwritten.
async fn arrange(
    a: &mut Access,
    definition: &WorkspaceDefinition,
    existing: Option<&WorkspaceDetail>,
    source_page_id: Uuid,
) -> AppResult<(Vec<WorkspaceFolderMapping>, Vec<WorkspacePageMapping>)> {
    let mut folders = Vec::new();
    for folder in &definition.workspace.folders {
        let mapped = existing
            .and_then(|w| w.folders.iter().find(|f| f.id == folder.id))
            .map(|f| f.folder_id);
        let name = crate::spaces::folder_name(&folder.title)?;
        let reused: Option<Uuid> = sqlx::query_scalar("select id from folder where space_id=$1 and deletion_id is null and (id=$2 or (parent_id is null and name=$3)) order by (id=$2) desc nulls last limit 1 for update")
            .bind(a.space.id).bind(mapped).bind(name).fetch_optional(&mut *a.tx).await?;
        let folder_id = if let Some(id) = reused {
            crate::knowledge_bases::documents::require_manual_folder(&mut *a.tx, id).await?;
            id
        } else {
            crate::spaces::create_folder_in_transaction(
                &mut a.tx,
                a.space.id,
                None,
                folder.title.clone(),
            )
            .await?
            .id
        };
        if folders
            .iter()
            .any(|f: &WorkspaceFolderMapping| f.folder_id == folder_id)
        {
            return Err(invalid(
                "Two planned folders resolve to the same existing folder.",
            ));
        }
        folders.push(WorkspaceFolderMapping {
            id: folder.id.clone(),
            folder_id,
        });
    }
    let mut pages = Vec::new();
    for (position, page) in definition.workspace.pages.iter().enumerate() {
        let mapped = existing
            .and_then(|w| w.pages.iter().find(|p| p.id == page.id))
            .map(|p| p.page_id);
        let title =
            crate::wiki::title(&page.title).map_err(|_| invalid("Invalid Wiki page title."))?;
        let reused: Option<(Uuid, String)> = sqlx::query_as("select page_id,kind::text from wiki_page where space_id=$1 and (page_id=$2 or (parent_page_id is null and wiki_title_key(title)=wiki_title_key($3))) order by (page_id=$2) desc nulls last limit 1 for update")
            .bind(a.space.id).bind(mapped).bind(title).fetch_optional(&mut *a.tx).await?;
        let page_id = if let Some((id, kind)) = reused {
            if kind != "page" || id == source_page_id {
                return Err(AppError::Conflict("A planned Wiki page conflicts with a file or the source procedure; choose another title.".into()));
            }
            id
        } else {
            crate::wiki::create_page_in_transaction(
                &mut a.tx,
                a.space.id,
                &a.person,
                crate::wiki::CreateWikiPageRequest {
                    title: page.title.clone(),
                    content_md: page_content(page),
                    parent_page_id: None,
                    position: position as i32,
                },
            )
            .await?
        };
        if pages
            .iter()
            .any(|p: &WorkspacePageMapping| p.page_id == page_id)
        {
            return Err(invalid(
                "Two planned pages resolve to the same existing Wiki page.",
            ));
        }
        pages.push(WorkspacePageMapping {
            id: page.id.clone(),
            page_id,
        });
    }
    Ok((folders, pages))
}

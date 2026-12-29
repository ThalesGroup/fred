// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! A chat proposal is an edit of the applied plan and/or leaf actions, or a
//! single committee decision. Rebuild the preview under lock before writing.
use super::*;
use crate::agent_actions::{ActionRequest, AgentActionFolder, AgentActionPreview, Proposal};
use crate::authorization::HumanActor;

#[derive(Clone, Debug, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct Change {
    /// From the latest read_process_state.
    state_revision: i32,
    /// Edits to the applied YAML, in order, before the actions.
    #[serde(default)]
    operations: Vec<bp::ProcessOperation>,
    #[serde(default)]
    actions: Vec<ProposedAction>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ProposedAction {
    /// finish_activity, reopen_activity, decide_go, decide_go_with_conditions or decide_no_go.
    action: ActionKind,
    /// Stable activity or checkpoint key, not its position.
    target: String,
    comment: Option<String>,
    decision: Option<CheckpointDecisionRequest>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct ProcessReview {
    pub application: Option<ProcessApplyPreview>,
    pub operations: Vec<bp::ProcessOperation>,
    pub actions: Vec<ReviewedAction>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct ReviewedAction {
    pub name: String,
    pub request: ProposedAction,
}

impl ProposedAction {
    fn checked(&self) -> AppResult<bp::ProcessAction> {
        checked_action(
            self.action,
            Some(self.target.clone()),
            self.comment.clone(),
            None,
            self.decision.clone(),
        )
    }
}

fn review_actions(
    change: &Change,
    def: &ProcessDefinition,
    state: &ProcessState,
    actor: &bp::Actor<'_>,
) -> AppResult<Vec<ReviewedAction>> {
    let tree = def.tree();
    let mut seen = BTreeSet::new();
    let mut reviewed = Vec::new();
    for request in &change.actions {
        let key = &request.target;
        if !seen.insert(key) {
            return Err(AppError::Unprocessable("Use each target only once.".into()));
        }
        let name = match request.action {
            ActionKind::FinishActivity | ActionKind::ReopenActivity => tree
                .item(key)
                .map(|item| format!("{} {}", item.number(), item.work.name)),
            ActionKind::DecideGo | ActionKind::DecideGoWithConditions | ActionKind::DecideNoGo => {
                if change.actions.len() != 1 || !change.operations.is_empty() {
                    return Err(AppError::Unprocessable(
                        "Propose a decision on its own card.".into(),
                    ));
                }
                let conditions = request
                    .decision
                    .as_ref()
                    .and_then(|d| d.conditions.as_ref());
                if conditions.is_some() && request.action != ActionKind::DecideGoWithConditions {
                    return Err(AppError::Unprocessable(
                        "Only a conditional Go can include conditions.".into(),
                    ));
                }
                def.checkpoint(key).map(|c| c.name.clone())
            }
            _ => {
                return Err(AppError::Unprocessable(
                    "Unsupported action for a process proposal.".into(),
                ));
            }
        }
        .ok_or_else(|| {
            AppError::Unprocessable("Use an existing activity or checkpoint key.".into())
        })?;
        // Distinct leaves never unlock one another. Only a separate decision can.
        bp::apply_action(def, state, &request.checked()?, actor).map_err(refusal)?;
        reviewed.push(ReviewedAction {
            name,
            request: request.clone(),
        });
    }
    Ok(reviewed)
}

async fn review(
    tx: &mut PgConnection,
    space: &Space,
    uid: &str,
    change: &Change,
    row: &mut InstanceRow,
    original: ProcessDefinition,
) -> AppResult<(ProcessReview, ProcessDefinition)> {
    if row.state_revision != change.state_revision {
        return Err(AppError::Conflict(
            "The process changed. Read it again before proposing changes.".into(),
        ));
    }
    if change.actions.len() > 20 || (change.actions.is_empty() && change.operations.is_empty()) {
        return Err(AppError::Unprocessable(
            "Provide edits or up to 20 actions.".into(),
        ));
    }
    let (def, application) = if change.operations.is_empty() {
        (original, None)
    } else {
        if row.draft_yaml != row.applied_yaml {
            return Err(AppError::Conflict(
                "The project has unpublished edits. Review them in the editor first.".into(),
            ));
        }
        let edited =
            bp::apply_operations(&row.applied_yaml, ProcessScope::Project, &change.operations)
                .map_err(|e| AppError::Unprocessable(e.message))?;
        check_yaml(&edited.yaml)?;
        let draft = edited
            .report
            .valid_definition()
            .ok_or_else(|| invalid(&edited.report))?;
        row.draft_yaml = edited.yaml;
        let preview = apply_preview(tx, uid, space, row, &original, draft).await?;
        if !preview.plan.agents_to_create.is_empty()
            || !preview.plan.team_agents.is_empty()
            || preview
                .plan
                .to_confirm
                .iter()
                .any(|c| c.rule == "team_agent_unavailable")
        {
            return Err(AppError::Unprocessable(
                "Use the process editor to provision or attach agents.".into(),
            ));
        }
        row.state.0 = bp::reconcile_state(draft, &row.state);
        (draft.clone(), Some(preview))
    };
    let (roles, is_owner) = person(tx, row, uid, space.id).await?;
    let actor = bp::Actor {
        user: uid,
        roles: &roles,
        is_owner,
    };
    let actions = review_actions(change, &def, &row.state, &actor)?;
    let review = ProcessReview {
        application,
        operations: change.operations.clone(),
        actions,
    };
    Ok((review, def))
}

pub(crate) async fn propose(
    s: &AppState,
    space: &Space,
    uid: &str,
    change: Change,
) -> AppResult<Proposal> {
    let (mut tx, space) =
        spaces::authorized_mutation(&s.pool, uid, space.id, Permission::Write).await?;
    let mut row = load(&mut tx, space.id, false).await?;
    let original = applied(&row)?;
    let name = original.name.clone();
    let (process, _) = review(&mut tx, &space, uid, &change, &mut row, original).await?;
    let mut preview = AgentActionPreview::new((&space).into(), AgentActionFolder::default(), name);
    preview.process = Some(process);
    Ok(Proposal::Action(Box::new((
        ActionRequest::ProcessChange { change },
        preview,
    ))))
}

pub(crate) async fn accept(
    s: &AppState,
    actor: &HumanActor,
    id: Uuid,
    change: &Change,
    expected: Option<&ProcessReview>,
    mut join: impl spaces::Join<()>,
) -> AppResult<()> {
    let user = actor.token();
    let (mut tx, space) =
        spaces::governance_mutation(&s.pool, &user.uid, id, Permission::Write).await?;
    require_kind(&space, SpaceKind::Project)?;
    join.begin(&mut tx).await?;
    let mut row = load(&mut tx, id, true).await?;
    let original = applied(&row)?;
    let (current, draft) = review(&mut tx, &space, &user.uid, change, &mut row, original).await?;
    if Some(&current) != expected {
        return Err(AppError::Conflict(
            "The proposal changed. Review a new proposal.".into(),
        ));
    }
    if let Some(preview) = current.application {
        apply_reviewed(&mut tx, user, &space, &row, &draft, preview.plan, &[]).await?;
    }
    for action in &change.actions {
        act_in_transaction(
            &mut tx,
            &space,
            actor,
            Uuid::new_v4(),
            &action.checked()?,
            None,
        )
        .await?;
    }
    let joined = join.written(&mut tx, &()).await?;
    tx.commit().await?;
    spaces::Joined::committed(joined);
    Ok(())
}

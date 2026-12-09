// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
use super::*;

fn memory(space: Uuid, agent: Uuid) -> String {
    format!("/spaces/{space}/agent-instances/{agent}/memory")
}

fn bound(agent: Uuid, session: Uuid) -> String {
    format!("person=reader&run=test-run&agent={agent}&session_id={session}")
}

async fn decide(
    d: &Documents,
    who: &str,
    base: &str,
    proposal: &Value,
    decision: &str,
) -> (u16, Value) {
    person_json(
        d,
        who,
        "POST",
        &format!(
            "{base}/proposals/{}",
            proposal["proposal_id"].as_str().unwrap()
        ),
        json!({ "decision": decision }),
    )
    .await
}

/// Editors change notes directly; a member's change, from their conversation or
/// their own call, waits for an editor. A member's own conversation with this
/// instance writes through its workload, bound to that conversation.
#[tokio::test]
#[ignore = "needs disposable Postgres and S3"]
async fn agent_memory_rights_and_conversation_binding() {
    let (d, space, session, agent, token) = delegated_outputs(Default::default()).await;
    let base = memory(space, agent);
    let empty = person_json(&d, "reader", "GET", &base, Value::Null).await;
    assert_eq!(empty, (200, json!({"notes": [], "proposals": []})));
    for content in [json!("   "), json!("a".repeat(501))] {
        let invalid = person_json(&d, "writer", "POST", &base, json!({ "content": content })).await;
        assert_eq!(invalid.0, 422, "{invalid:?}");
    }
    let edited = person_json(
        &d,
        "writer",
        "POST",
        &base,
        json!({"content":"  Answer in French  "}),
    )
    .await;
    assert_eq!(edited.0, 201, "{edited:?}");
    assert_eq!(edited.1["content"], "Answer in French");
    assert_eq!(edited.1["created_by"], "writer");
    assert_eq!(edited.1["created_session_id"], Value::Null);
    let edited_id = edited.1["note_id"].as_str().unwrap().to_owned();

    // A member's note is a proposal; a retry returns the same pending proposal.
    let delegated = format!("{base}?{}", bound(agent, session));
    let proposed = delegated_json(
        &d,
        &token,
        "POST",
        &delegated,
        json!({"content":"Weekly report on Monday"}),
        Uuid::new_v4(),
    )
    .await;
    assert_eq!(proposed.0, 202, "{proposed:?}");
    assert_eq!(proposed.1["kind"], "remember");
    assert_eq!(proposed.1["proposed_by"], "reader");
    assert_eq!(proposed.1["proposed_session_id"], session.to_string());
    assert_eq!(proposed.1["decision"], Value::Null);
    let again = delegated_json(
        &d,
        &token,
        "POST",
        &delegated,
        json!({"content":" Weekly report on Monday "}),
        Uuid::new_v4(),
    )
    .await;
    assert_eq!(
        (again.0, &again.1["proposal_id"]),
        (202, &proposed.1["proposal_id"])
    );
    // The agent reads notes only; the proposal waits beside them.
    let listed = delegated_json(&d, &token, "GET", &delegated, Value::Null, Uuid::new_v4()).await;
    assert_eq!(listed.0, 200, "{listed:?}");
    assert_eq!(listed.1["notes"].as_array().unwrap().len(), 1);
    assert_eq!(
        listed.1["proposals"][0]["proposal_id"],
        proposed.1["proposal_id"]
    );

    // The same change by another member keeps independent authorship and withdrawal.
    let other = person_json(
        &d,
        "analyst",
        "POST",
        &base,
        json!({"content":"Weekly report on Monday"}),
    )
    .await;
    assert_eq!(other.0, 202, "{other:?}");
    assert_ne!(other.1["proposal_id"], proposed.1["proposal_id"]);
    assert_eq!(other.1["proposed_by"], "analyst");
    assert_eq!(
        decide(&d, "analyst", &base, &proposed.1, "withdrawn")
            .await
            .0,
        403
    );
    assert_eq!(
        decide(&d, "analyst", &base, &other.1, "withdrawn").await.0,
        200
    );
    let pending = person_json(&d, "reader", "GET", &base, Value::Null).await;
    assert_eq!(pending.1["proposals"].as_array().unwrap().len(), 1);
    assert_eq!(
        pending.1["proposals"][0]["proposal_id"],
        proposed.1["proposal_id"]
    );

    // Only its proposer withdraws it; only an editor approves or rejects.
    assert_eq!(
        decide(&d, "writer", &base, &proposed.1, "withdrawn")
            .await
            .0,
        403
    );
    assert_eq!(
        decide(&d, "reader", &base, &proposed.1, "approved").await.0,
        403
    );
    for _ in 0..2 {
        let withdrawn = decide(&d, "reader", &base, &proposed.1, "withdrawn").await;
        assert_eq!(
            (withdrawn.0, &withdrawn.1["decision"]),
            (200, &json!("withdrawn"))
        );
    }
    let late = decide(&d, "writer", &base, &proposed.1, "approved").await;
    assert_eq!(
        (late.0, late.1["code"].clone()),
        (409, json!("memory_proposal_decided"))
    );

    // Approved, the note is the proposer's, from their conversation.
    let proposed = delegated_json(
        &d,
        &token,
        "POST",
        &delegated,
        json!({"content":"Weekly report on Monday"}),
        Uuid::new_v4(),
    )
    .await;
    assert_eq!(proposed.0, 202, "{proposed:?}");
    let approved = decide(&d, "writer", &base, &proposed.1, "approved").await;
    assert_eq!(approved.0, 200, "{approved:?}");
    assert_eq!(approved.1["decision"], "approved");
    assert_eq!(approved.1["decided_by"], "writer");
    let learned_id = approved.1["result_note_id"].as_str().unwrap().to_owned();
    let listed = person_json(&d, "writer", "GET", &base, Value::Null).await;
    assert_eq!(listed.1["proposals"], json!([]));
    let notes = listed.1["notes"].as_array().unwrap();
    assert_eq!(notes.len(), 2);
    assert_eq!(notes[0]["note_id"], edited_id.as_str());
    assert_eq!(notes[1]["note_id"], learned_id.as_str());
    assert_eq!(notes[1]["created_by"], "reader");
    assert_eq!(notes[1]["created_session_id"], session.to_string());
    // Re-remembering an active fact returns the note, not a proposal.
    let same = delegated_json(
        &d,
        &token,
        "POST",
        &delegated,
        json!({"content":"Weekly report on Monday"}),
        Uuid::new_v4(),
    )
    .await;
    assert_eq!(
        (same.0, same.1["note_id"].as_str()),
        (200, Some(learned_id.as_str()))
    );

    // A member's removal is a proposal too, from their own call or their conversation.
    let removal = person_json(
        &d,
        "reader",
        "DELETE",
        &format!("{base}/{edited_id}"),
        Value::Null,
    )
    .await;
    assert_eq!(
        (removal.0, &removal.1["kind"]),
        (202, &json!("forget")),
        "{removal:?}"
    );
    let rejected = decide(&d, "writer", &base, &removal.1, "rejected").await;
    assert_eq!(rejected.1["decision"], "rejected");
    let removal = delegated_json(
        &d,
        &token,
        "DELETE",
        &format!("{base}/{edited_id}?{}", bound(agent, session)),
        Value::Null,
        Uuid::new_v4(),
    )
    .await;
    assert_eq!(removal.0, 202, "{removal:?}");
    let approved = decide(&d, "writer", &base, &removal.1, "approved").await;
    assert_eq!(
        (approved.0, &approved.1["result_note_id"]),
        (200, &Value::Null)
    );
    let provenance: (String, Option<Uuid>) = sqlx::query_as(
        "select forgotten_by,forgotten_session_id from agent_memory_note where note_id=$1::uuid",
    )
    .bind(&edited_id)
    .fetch_one(&d.e.pool)
    .await
    .unwrap();
    assert_eq!(provenance, ("reader".into(), Some(session)));
    // An editor forgets directly, idempotently.
    for _ in 0..2 {
        let forgotten = person_json(
            &d,
            "writer",
            "DELETE",
            &format!("{base}/{learned_id}"),
            Value::Null,
        )
        .await;
        assert_eq!(forgotten.0, 204, "{forgotten:?}");
    }
    for path in [
        format!("{base}/{}", Uuid::new_v4()),
        format!("{base}/proposals/{}", Uuid::new_v4()),
    ] {
        let method = if path.contains("/proposals/") {
            "POST"
        } else {
            "DELETE"
        };
        let missing =
            person_json(&d, "writer", method, &path, json!({"decision":"approved"})).await;
        assert_eq!(missing.0, 404, "{path}: {missing:?}");
    }
    assert_eq!(
        person_json(&d, "writer", "GET", &base, Value::Null).await,
        (200, json!({"notes": [], "proposals": []}))
    );
    let history = person_json(
        &d,
        "writer",
        "GET",
        &format!("{base}?include_forgotten=true"),
        Value::Null,
    )
    .await;
    assert_eq!(history.0, 200, "{history:?}");
    let notes = history.1["notes"].as_array().unwrap();
    assert_eq!(notes.len(), 2);
    assert!(notes.iter().all(|note| note["forgotten_at"].is_string()));
    let decisions: Vec<_> = history.1["proposals"]
        .as_array()
        .unwrap()
        .iter()
        .map(|proposal| proposal["decision"].as_str().unwrap())
        .collect();
    assert_eq!(
        decisions,
        ["approved", "rejected", "approved", "withdrawn", "withdrawn"]
    );

    // The binding names the person's own conversation with this very instance.
    let foreign = conversation(&d, "writer", space).await;
    let foreign_agent: Uuid =
        sqlx::query_scalar("select agent_instance_id from session_metadata where session_id=$1")
            .bind(foreign)
            .fetch_one(&d.e.pool)
            .await
            .unwrap();
    for path in [
        format!("{base}?person=reader&run=test-run&agent={foreign_agent}&session_id={session}"),
        format!("{base}?{}", bound(agent, foreign)),
        format!(
            "{}?{}",
            memory(space, foreign_agent),
            bound(foreign_agent, session)
        ),
    ] {
        let wrong = delegated_json(
            &d,
            &token,
            "POST",
            &path,
            json!({"content":"Injected"}),
            Uuid::new_v4(),
        )
        .await;
        assert_eq!(wrong.0, 404, "{path}: {wrong:?}");
    }
    let unbound = delegated_json(
        &d,
        &token,
        "POST",
        &format!("{base}?person=reader&run=test-run&agent={agent}"),
        json!({"content":"x"}),
        Uuid::new_v4(),
    )
    .await;
    assert_eq!(unbound.0, 422, "{unbound:?}");
    // Called by another agent (a child conversation), the agent reads its notes
    // but changes nothing, whatever it asks.
    let child = Uuid::new_v4();
    sqlx::query("insert into session_metadata(session_id,user_id,space_id,agent_instance_id,template_id,runtime_id,agent_display_name,agent_configuration_revision,parent_session_id,parent_exchange_id) select $1,user_id,space_id,agent_instance_id,template_id,runtime_id,agent_display_name,1,session_id,'exchange-1' from session_metadata where session_id=$2")
        .bind(child)
        .bind(session)
        .execute(&d.e.pool)
        .await
        .unwrap();
    let called = format!("{base}?{}", bound(agent, child));
    let read = delegated_json(&d, &token, "GET", &called, Value::Null, Uuid::new_v4()).await;
    assert_eq!(read.0, 200, "{read:?}");
    let refused = delegated_json(
        &d,
        &token,
        "POST",
        &called,
        json!({"content":"Remember this"}),
        Uuid::new_v4(),
    )
    .await;
    assert_eq!(
        (refused.0, refused.1["code"].as_str()),
        (409, Some("agent_memory_read_only")),
        "{refused:?}"
    );
    let outsider = delegated_json(
        &d,
        &token,
        "GET",
        &format!("{base}?person=stranger&run=test-run&agent={agent}&session_id={session}"),
        Value::Null,
        Uuid::new_v4(),
    )
    .await;
    // Admission owns the person's rights; a conversation they do not own is unknown.
    assert_eq!(outsider.0, 404, "{outsider:?}");
    let human_session = person_json(
        &d,
        "writer",
        "GET",
        &format!("{base}?session_id={session}"),
        Value::Null,
    )
    .await;
    // A person's own call ignores a conversation binding.
    assert_eq!(human_session, (200, json!({"notes": [], "proposals": []})));
    assert_eq!(status(&d, "stranger", "GET", &base).await, 403);
    let refused = person_json(&d, "stranger", "POST", &base, json!({"content":"x"})).await;
    assert_eq!(refused.0, 403, "{refused:?}");
}

/// Project conversations can read an inherited instance's memory but neither
/// apply changes nor propose them, even for an editor of the owning team.
#[tokio::test]
#[ignore = "needs disposable Postgres and S3"]
async fn agent_memory_inherited_conversations_are_read_only() {
    let (d, team, _, agent, token) = delegated_outputs(Default::default()).await;
    let project = control_plane::spaces::create_space(
        &d.e.pool,
        "owner",
        control_plane::domain::SpaceKind::Project,
        team,
        "Tender".into(),
        "owner",
    )
    .await
    .unwrap();
    let base = memory(team, agent);
    let seeded = person_json(&d, "writer", "POST", &base, json!({"content":"Team fact"})).await;
    assert_eq!(seeded.0, 201, "{seeded:?}");
    let note = seeded.1["note_id"].as_str().unwrap();
    for (person, owner_status) in [("reader", 202), ("writer", 201)] {
        sqlx::query("insert into space_role_grant(space_id,subject,role) values($1,$2,'member')")
            .bind(project.id)
            .bind(person)
            .execute(&d.e.pool)
            .await
            .unwrap();
        let before = person_json(&d, "writer", "GET", &base, Value::Null).await;
        let inherited_session = Uuid::new_v4();
        let owner_session = Uuid::new_v4();
        for (session, space) in [(inherited_session, project.id), (owner_session, team)] {
            sqlx::query("insert into session_metadata(session_id,user_id,space_id,agent_instance_id,template_id,runtime_id,agent_display_name,agent_configuration_revision)
                select $1,$2,$3,agent_instance_id,template_id,source_runtime_id,display_name,1 from agent_instance where agent_instance_id=$4")
                .bind(session).bind(person).bind(space).bind(agent).execute(&d.e.pool).await.unwrap();
        }
        let binding =
            format!("person={person}&run=test-run&agent={agent}&session_id={inherited_session}");
        let inherited = format!("{base}?{binding}");
        let read = delegated_json(&d, &token, "GET", &inherited, Value::Null, Uuid::new_v4()).await;
        assert_eq!(read, before);
        for (method, path, body) in [
            ("POST", inherited.clone(), json!({"content":"Project fact"})),
            (
                "PATCH",
                format!("{base}/{note}?{binding}"),
                json!({"content":"Changed from project"}),
            ),
            ("DELETE", format!("{base}/{note}?{binding}"), Value::Null),
        ] {
            let refused = delegated_json(&d, &token, method, &path, body, Uuid::new_v4()).await;
            assert_eq!(
                (refused.0, refused.1["code"].as_str()),
                (409, Some("agent_memory_read_only")),
                "{person} {method}: {refused:?}"
            );
        }
        assert_eq!(
            person_json(&d, "writer", "GET", &base, Value::Null).await,
            before
        );
        // The same person in the owning team still writes or proposes normally.
        let own = delegated_json(
            &d,
            &token,
            "POST",
            &format!(
                "{base}?person={person}&run=test-run&agent={agent}&session_id={owner_session}"
            ),
            json!({"content":format!("Team fact from {person}")}),
            Uuid::new_v4(),
        )
        .await;
        assert_eq!(own.0, owner_status, "{own:?}");
    }
}

/// The active-note and pending-proposal caps hold for every path, approval included;
/// deleting the instance removes its memory.
#[tokio::test]
#[ignore = "needs disposable Postgres and S3"]
async fn agent_memory_cap_and_instance_cascade() {
    let (d, space, session, agent, token) = delegated_outputs(Default::default()).await;
    let base = memory(space, agent);
    sqlx::query(
        "insert into agent_memory_note(note_id,space_id,agent_instance_id,content,created_by)
        select gen_random_uuid(),$1,$2,'note '||n,'writer' from generate_series(1,20) n",
    )
    .bind(space)
    .bind(agent)
    .execute(&d.e.pool)
    .await
    .unwrap();
    let full = person_json(&d, "writer", "POST", &base, json!({"content":"One more"})).await;
    assert_eq!(full.0, 409, "{full:?}");
    assert_eq!(full.1["code"], "memory_full");
    // A full memory still accepts a proposal; approving it waits for room.
    let delegated = format!("{base}?{}", bound(agent, session));
    let proposed = delegated_json(
        &d,
        &token,
        "POST",
        &delegated,
        json!({"content":"One more"}),
        Uuid::new_v4(),
    )
    .await;
    assert_eq!(proposed.0, 202, "{proposed:?}");
    let blocked = decide(&d, "writer", &base, &proposed.1, "approved").await;
    assert_eq!(
        (blocked.0, blocked.1["code"].clone()),
        (409, json!("memory_full"))
    );
    let first = person_json(&d, "writer", "GET", &base, Value::Null).await.1["notes"][0]["note_id"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(
        person_json(
            &d,
            "writer",
            "DELETE",
            &format!("{base}/{first}"),
            Value::Null
        )
        .await
        .0,
        204
    );
    let approved = decide(&d, "writer", &base, &proposed.1, "approved").await;
    assert_eq!(approved.0, 200, "{approved:?}");

    sqlx::query(
        "insert into agent_memory_proposal(proposal_id,space_id,agent_instance_id,kind,content,proposed_by)
        select gen_random_uuid(),$1,$2,'remember','proposal '||n,'reader' from generate_series(1,20) n",
    )
    .bind(space)
    .bind(agent)
    .execute(&d.e.pool)
    .await
    .unwrap();
    let crowded = delegated_json(
        &d,
        &token,
        "POST",
        &delegated,
        json!({"content":"Yet another"}),
        Uuid::new_v4(),
    )
    .await;
    assert_eq!(
        (crowded.0, crowded.1["code"].clone()),
        (409, json!("memory_proposals_full"))
    );
    let removed = status(
        &d,
        "writer",
        "DELETE",
        &format!("/spaces/{space}/agent-instances/{agent}"),
    )
    .await;
    assert!(matches!(removed, 202 | 204), "{removed}");
    let left: (i64, i64) = sqlx::query_as(
        "select (select count(*) from agent_memory_note),(select count(*) from agent_memory_proposal)",
    )
    .fetch_one(&d.e.pool)
    .await
    .unwrap();
    assert_eq!(left, (0, 0));
}

/// An edit replaces the note in one step: the replacement keeps the place and the
/// original date of the first version, names what it revises, and the old version
/// moves to history. A member's edit applies once an editor approves it.
#[tokio::test]
#[ignore = "needs disposable Postgres and S3"]
async fn agent_memory_edit_keeps_place_and_history() {
    let (d, space, session, agent, token) = delegated_outputs(Default::default()).await;
    let base = memory(space, agent);
    let mut ids = Vec::new();
    for content in ["First", "Second"] {
        let added = person_json(&d, "writer", "POST", &base, json!({ "content": content })).await;
        assert_eq!(added.0, 201, "{added:?}");
        assert_eq!(added.1["revises_note_id"], Value::Null);
        assert_eq!(added.1["origin_created_at"], added.1["created_at"]);
        ids.push(added.1);
    }
    let first_id = ids[0]["note_id"].as_str().unwrap().to_owned();
    let second_id = ids[1]["note_id"].as_str().unwrap().to_owned();

    let invalid = person_json(
        &d,
        "writer",
        "PATCH",
        &format!("{base}/{first_id}"),
        json!({"content":"  "}),
    )
    .await;
    assert_eq!(invalid.0, 422, "{invalid:?}");
    // Unchanged trimmed content writes nothing, for an editor and a member alike.
    for who in ["writer", "reader"] {
        let same = person_json(
            &d,
            who,
            "PATCH",
            &format!("{base}/{first_id}"),
            json!({"content":" First "}),
        )
        .await;
        assert_eq!(same, (200, ids[0].clone()), "{who}");
    }

    let edited = person_json(
        &d,
        "writer",
        "PATCH",
        &format!("{base}/{first_id}"),
        json!({"content":"First, revised"}),
    )
    .await;
    assert_eq!(edited.0, 200, "{edited:?}");
    assert_eq!(edited.1["content"], "First, revised");
    assert_eq!(edited.1["revises_note_id"], first_id.as_str());
    assert_eq!(edited.1["origin_created_at"], ids[0]["origin_created_at"]);
    assert_ne!(edited.1["note_id"], first_id.as_str());
    assert_eq!(edited.1["forgotten_at"], Value::Null);
    let edited_id = edited.1["note_id"].as_str().unwrap().to_owned();

    // The conversation proposes an edit; approved, the chain keeps the first date.
    let proposed = delegated_json(
        &d,
        &token,
        "PATCH",
        &format!("{base}/{edited_id}?{}", bound(agent, session)),
        json!({"content":"First, revised twice"}),
        Uuid::new_v4(),
    )
    .await;
    assert_eq!(proposed.0, 202, "{proposed:?}");
    assert_eq!(proposed.1["kind"], "edit");
    assert_eq!(proposed.1["note_id"], edited_id.as_str());
    let approved = decide(&d, "writer", &base, &proposed.1, "approved").await;
    assert_eq!(approved.0, 200, "{approved:?}");
    let latest_id = approved.1["result_note_id"].as_str().unwrap().to_owned();

    let listed = person_json(&d, "writer", "GET", &base, Value::Null).await;
    assert_eq!(listed.0, 200, "{listed:?}");
    let active = listed.1["notes"].as_array().unwrap();
    let ids_listed: Vec<_> = active
        .iter()
        .map(|note| note["note_id"].as_str().unwrap().to_owned())
        .collect();
    assert_eq!(ids_listed, [latest_id.clone(), second_id.clone()]);
    assert_eq!(active[0]["created_by"], "reader");
    assert_eq!(active[0]["created_session_id"], session.to_string());
    assert_eq!(active[0]["revises_note_id"], edited_id.as_str());
    assert_eq!(active[0]["origin_created_at"], ids[0]["origin_created_at"]);

    let history = person_json(
        &d,
        "writer",
        "GET",
        &format!("{base}?include_forgotten=true"),
        Value::Null,
    )
    .await;
    let history: Vec<_> = history.1["notes"].as_array().unwrap()[2..].to_vec();
    assert_eq!(history.len(), 2);
    assert_eq!(history[0]["note_id"], edited_id.as_str());
    assert_eq!(history[0]["forgotten_by"], "reader");
    assert_eq!(history[1]["note_id"], first_id.as_str());
    assert_eq!(history[1]["forgotten_by"], "writer");
    let provenance: Option<Uuid> = sqlx::query_scalar(
        "select forgotten_session_id from agent_memory_note where note_id=$1::uuid",
    )
    .bind(&edited_id)
    .fetch_one(&d.e.pool)
    .await
    .unwrap();
    assert_eq!(provenance, Some(session));

    // An edit proposed against a note that changed meanwhile cannot be approved.
    let stale = person_json(
        &d,
        "reader",
        "PATCH",
        &format!("{base}/{latest_id}"),
        json!({"content":"Mine"}),
    )
    .await;
    assert_eq!(stale.0, 202, "{stale:?}");
    let replaced = person_json(
        &d,
        "writer",
        "PATCH",
        &format!("{base}/{latest_id}"),
        json!({"content":"Theirs"}),
    )
    .await;
    assert_eq!(replaced.0, 200, "{replaced:?}");
    let conflict = decide(&d, "writer", &base, &stale.1, "approved").await;
    assert_eq!(
        (conflict.0, conflict.1["code"].clone()),
        (409, json!("memory_note_forgotten"))
    );
    // A replaced or forgotten note cannot be edited again; an unknown one is not found.
    let stale = person_json(
        &d,
        "writer",
        "PATCH",
        &format!("{base}/{first_id}"),
        json!({"content":"Stale"}),
    )
    .await;
    assert_eq!(
        (stale.0, stale.1["code"].clone()),
        (409, json!("memory_note_forgotten"))
    );
    let missing = person_json(
        &d,
        "writer",
        "PATCH",
        &format!("{base}/{}", Uuid::new_v4()),
        json!({"content":"Ghost"}),
    )
    .await;
    assert_eq!(missing.0, 404, "{missing:?}");

    // Revisions and proposals go with the instance.
    let removed = status(
        &d,
        "writer",
        "DELETE",
        &format!("/spaces/{space}/agent-instances/{agent}"),
    )
    .await;
    assert!(matches!(removed, 202 | 204), "{removed}");
    let left: (i64, i64) = sqlx::query_as(
        "select (select count(*) from agent_memory_note),(select count(*) from agent_memory_proposal)",
    )
    .fetch_one(&d.e.pool)
    .await
    .unwrap();
    assert_eq!(left, (0, 0));
}

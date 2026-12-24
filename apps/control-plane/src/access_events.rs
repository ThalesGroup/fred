// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! A committed role change wakes only the affected person's open tabs.
//! Hints carry no permissions. The ordinary membership read also covers missed events.
use std::{convert::Infallible, sync::Arc, time::Duration};

use axum::{
    Extension,
    extract::State,
    response::{
        IntoResponse, Sse,
        sse::{Event, KeepAlive},
    },
};
use sha2::{Digest, Sha256};
use sqlx::{PgConnection, PgPool, postgres::PgListener};
use tokio::sync::{Mutex, broadcast};

use crate::{api::AppState, error::AppResult, onboarding::AdmittedUser};

const CHANNEL: &str = "fred_access_changed";

fn recipient(subject: &str) -> String {
    format!("{:x}", Sha256::digest(subject.as_bytes()))
}

pub(crate) async fn notify(conn: &mut PgConnection, subject: &str) -> sqlx::Result<()> {
    // PostgreSQL folds identical notifications in a transaction and discards rollbacks.
    sqlx::query("select pg_notify($1, $2)")
        .bind(CHANNEL)
        .bind(recipient(subject))
        .execute(conn)
        .await?;
    Ok(())
}

#[derive(Clone, Default)]
pub(crate) struct Feed(Arc<Mutex<Option<broadcast::WeakSender<String>>>>);

impl Feed {
    async fn subscribe(&self, pool: &PgPool) -> sqlx::Result<broadcast::Receiver<String>> {
        let mut current = self.0.lock().await;
        if let Some(tx) = current.as_ref().and_then(broadcast::WeakSender::upgrade) {
            return Ok(tx.subscribe());
        }
        // A single LISTEN connection per serving replica, released with the last tab.
        let mut listener = PgListener::connect_with(pool).await?;
        listener.listen(CHANNEL).await?;
        let (tx, rx) = broadcast::channel(128);
        *current = Some(tx.downgrade());
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = tx.closed() => break,
                    result = listener.try_recv() => match result {
                        Ok(Some(msg)) => { let _ = tx.send(msg.payload().to_owned()); }
                        // End streams on a gap. Clients revalidate on reconnect.
                        _ => break,
                    }
                }
            }
        });
        Ok(rx)
    }
}

async fn changed(rx: &mut broadcast::Receiver<String>, who: &str) -> Option<()> {
    loop {
        match rx.recv().await {
            Ok(id) if id != who => continue,
            Ok(_) | Err(broadcast::error::RecvError::Lagged(_)) => return Some(()),
            Err(broadcast::error::RecvError::Closed) => return None,
        }
    }
}

#[utoipa::path(get, path="/me/access-events", responses(
    (status=200,description="Permission refresh hints for the signed-in person",content_type="text/event-stream",body=String),
    (status=401,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),
    (status=500,body=crate::error::ErrorBody)
))]
pub(crate) async fn access_events(
    State(state): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    Extension(feed): Extension<Feed>,
) -> AppResult<impl IntoResponse> {
    let rx = feed.subscribe(&state.pool).await?;
    let who = recipient(&user.uid);
    // Bound the admission lifetime, including for quiet streams.
    let deadline = tokio::time::Instant::now() + Duration::from_secs(300);
    let stream = futures::stream::unfold((rx, who), move |(mut rx, who)| async move {
        tokio::time::timeout_at(deadline, changed(&mut rx, &who))
            .await
            .ok()??;
        Some((
            Ok::<_, Infallible>(Event::default().data("true")),
            (rx, who),
        ))
    });
    Ok((
        [("cache-control", "no-store"), ("x-accel-buffering", "no")],
        Sse::new(stream).keep_alive(KeepAlive::default()),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn only_wake_the_recipient_and_recover_from_a_gap() {
        let (tx, mut rx) = broadcast::channel(2);
        tx.send(recipient("other")).unwrap();
        drop(tx);
        assert!(changed(&mut rx, &recipient("member")).await.is_none());
        let (tx, mut rx) = broadcast::channel(1);
        tx.send(recipient("member")).unwrap();
        assert!(changed(&mut rx, &recipient("member")).await.is_some());
        for _ in 0..2 {
            tx.send(recipient("other")).unwrap();
        }
        assert!(changed(&mut rx, &recipient("member")).await.is_some());
    }
}

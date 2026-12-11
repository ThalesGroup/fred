// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
use super::*;

#[test]
fn relay_and_content_policy_survive_bounded_finalization() {
    let lane = json!({"ref":"12345678901234567890123456789012","started_ms":0,"end_ms":1,
        "availability":"captured","ending":"completed","frame_count":1,
        "relay":{"counts_ms":{"0":2048},"pair_count":2048}});
    let value = json!({"outcome":"failed","failure_category":"http_400","content_policy_blocked":true,
        "duration_ms":1,"checkpoint_status":"unknown","sse":{"provider":[lane]}});
    let facts: TraceFinalization = decode(value.clone()).unwrap();
    assert!(validate_facts(&facts).is_ok());
    assert_eq!(wire(&facts).unwrap()["content_policy_blocked"], true);
    assert_eq!(
        wire(&facts).unwrap()["sse"]["provider"][0]["relay"]["counts_ms"]["0"],
        2048
    );
    let mut invalid = value.clone();
    invalid["sse"]["provider"][0]["relay"]["counts_ms"]["0"] = json!(2049);
    assert!(validate_facts(&decode(invalid).unwrap()).is_err());
    let mut invalid = value.clone();
    invalid["sse"]["outgoing"] = invalid["sse"]["provider"][0].clone();
    assert!(validate_facts(&decode(invalid).unwrap()).is_err());
    let mut invalid = value.clone();
    invalid["sse"]["provider"]
        .as_array_mut()
        .unwrap()
        .push(lane);
    assert!(validate_facts(&decode(invalid).unwrap()).is_err());
    let minimal: TraceFinalizationFacts = decode(value).unwrap();
    assert_eq!(wire(minimal).unwrap()["content_policy_blocked"], true);
}

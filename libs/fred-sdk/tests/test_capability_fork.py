"""Private editor manifests contain bounded JSON and immutable object digests."""

import pytest
from fred_sdk.contracts.capability.fork import FORK_MAX_BYTES, CapabilityForkState
from pydantic import ValidationError


@pytest.mark.parametrize(
    "objects",
    [
        {"../source": 1},
        {"a" * 64: -1},
        {"a" * 64: FORK_MAX_BYTES + 1},
        {"a" * 64: FORK_MAX_BYTES, "b" * 64: 1},
    ],
)
def test_invalid_or_unbounded_manifest_is_rejected(objects):
    with pytest.raises(ValidationError):
        CapabilityForkState(state={}, objects=objects)


def test_manifest_round_trip_has_no_conversation_identity_or_binary():
    value = CapabilityForkState(
        state={"version": 1, "base": "a" * 64}, objects={"a" * 64: 50}
    )
    assert CapabilityForkState.model_validate_json(value.model_dump_json()) == value
    assert set(value.model_dump()) == {"state", "objects"}

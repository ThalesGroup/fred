# Copyright Thales 2025
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

"""Temporal ingestion workflows (sandboxed).

These workflow definitions run under Temporal's default *sandboxed* workflow
runner. The module is intentionally kept import-light — only `hashlib`,
`datetime`, and `temporalio` — and treats workflow payloads as **plain data**
(`Any` + `_wf_get`) rather than importing the domain models (`FileToProcess`,
`PipelineDefinition`, `DocumentMetadata`, …) into the sandbox.

Why plain-data instead of typed signatures:
- Annotating a `@workflow.run` parameter with a domain model makes the Temporal
  pydantic data converter reconstruct that model, which requires importing it
  here — pulling its (potentially heavy / non-deterministic) transitive imports
  into the workflow sandbox. Keeping payloads as plain data avoids that and keeps
  the workflow boundary deterministic and cheap to load.
- The activities (which run *outside* the sandbox) own the strongly typed view of
  these payloads; the workflow layer only routes and orchestrates them.

Change this boundary only together with a Temporal integration test, since it
alters runtime deserialization and the sandbox import set.
"""

import asyncio
import hashlib
from collections import deque
from datetime import timedelta
from typing import Any

from temporalio import workflow
from temporalio.common import RetryPolicy
from temporalio.exceptions import ApplicationError, is_cancelled_exception


def _wf_get(item: Any, key: str, default=None):
    """Read one field from a plain-data workflow payload (dict or object).

    Why: payloads cross the Temporal boundary untyped (see module docstring), so
    they may arrive as a dict or a simple object depending on the converter — this
    reads either uniformly without importing the domain model into the sandbox.
    """
    if isinstance(item, dict):
        return item.get(key, default)
    return getattr(item, key, default)


def _wf_document_uid(file: Any) -> str | None:
    doc_uid = _wf_get(file, "document_uid", None)
    if doc_uid:
        return doc_uid
    return None


# Child workflow ids are scoped to their submission from this patch on. Histories
# recorded before it replay with the ids they started.
CHILD_IDS_PER_SUBMISSION = "child-ids-per-submission"


def _wf_child_id(prefix: str, file: Any, file_index: int, submission: str) -> str:
    """
    Build a deterministic, collision-resistant child workflow id, unique to its
    submission (the parent workflow id): two submissions of one document, such as
    a new version's processing started while the run it superseded is still being
    cancelled, never compete for one child id.
    """
    display_name = _wf_get(file, "display_name", None) or "unknown"
    doc_uid = _wf_document_uid(file) or f"idx-{file_index}"
    raw = f"{prefix}|{file_index}|{display_name}|{doc_uid}"
    if workflow.patched(CHILD_IDS_PER_SUBMISSION):
        raw = f"{raw}|{submission}"
    digest = hashlib.sha256(raw.encode()).hexdigest()[:12]
    return f"{prefix}-{file_index}-{digest}"


def _wf_profile_value(file: Any) -> str | None:
    raw = _wf_get(file, "profile", None)
    if raw is None:
        return None
    if isinstance(raw, str):
        return raw
    value = getattr(raw, "value", None)
    if isinstance(value, str):
        return value
    if isinstance(raw, (list, tuple)) and raw and all(isinstance(item, str) and len(item) == 1 for item in raw):
        return "".join(raw)
    return str(raw)


def _wf_extraction_task_queue(file: Any) -> str:
    """The queue carrying this document's extraction activity.

    Resolved at submission from the file's profile and carried in the payload:
    the workflow never reads deployment configuration, which would make it
    non-deterministic. Missing means the submission side did not route this
    document — failing beats parking the activity on the common queue, where
    extraction is not registered and nothing would ever pick it up.

    ApplicationError, not a plain exception: only a FailureError fails the
    workflow. Anything else fails the workflow *task* and Temporal retries it
    forever, leaving the document running with no terminal event to show for it.
    """
    queue = _wf_get(file, "extraction_task_queue", None)
    if isinstance(queue, str) and queue.strip():
        return queue
    display_name = _wf_get(file, "display_name", None) or "unknown"
    raise ApplicationError(
        f"No extraction task queue on the payload for {display_name}; the submission did not route this document.",
        non_retryable=True,
    )


def _wf_timeout_seconds(value: Any, *, default_seconds: int = 3600) -> int:
    """
    Resolve workflow-supplied timeout values into positive seconds.

    Why this exists:
    - Workflow payloads may carry timeout values as native integers or as
      loosely typed serialized values after crossing the Temporal boundary.

    How to use:
    - Pass the raw payload value and an optional fallback.
    - The helper returns `default_seconds` whenever the input is missing or invalid.
    """
    try:
        parsed = int(value)
        if parsed > 0:
            return parsed
    except (TypeError, ValueError):
        # Missing/invalid input: fall through to default_seconds below.
        pass
    return default_seconds


def _wf_activity_retry_policy(file: Any) -> RetryPolicy:
    """
    Build one Temporal activity retry policy from one file payload.

    Why this exists:
    - Processing profiles already own ingestion behavior in Knowledge Flow, so
      retry settings should stay attached to the serialized file payload rather
      than introducing a second global scheduler config path.

    How to use:
    - Pass the serialized `FileToProcess` payload.
    - The helper falls back to conservative defaults when retry settings are
      absent from the file.

    Example:
    - `_wf_activity_retry_policy(file)`
    """
    initial_interval_seconds = _wf_timeout_seconds(
        _wf_get(file, "retry_initial_interval_seconds", None),
        default_seconds=30,
    )
    maximum_interval_seconds = _wf_timeout_seconds(
        _wf_get(file, "retry_maximum_interval_seconds", None),
        default_seconds=600,
    )

    backoff_raw = _wf_get(file, "retry_backoff_coefficient", 2.0)
    if isinstance(backoff_raw, (int, float, str)):
        try:
            backoff_coefficient = float(backoff_raw)
        except ValueError:
            backoff_coefficient = 2.0
    else:
        backoff_coefficient = 2.0
    if backoff_coefficient < 1.0:
        backoff_coefficient = 1.0

    maximum_attempts_raw = _wf_get(file, "retry_maximum_attempts", 6)
    if isinstance(maximum_attempts_raw, (int, float, str)):
        try:
            maximum_attempts = int(maximum_attempts_raw)
        except ValueError:
            maximum_attempts = 6
    else:
        maximum_attempts = 6
    if maximum_attempts < 1:
        maximum_attempts = 1

    non_retryable_error_types = _wf_get(file, "retry_non_retryable_error_types", []) or []
    if not isinstance(non_retryable_error_types, list):
        non_retryable_error_types = []

    return RetryPolicy(
        initial_interval=timedelta(seconds=initial_interval_seconds),
        backoff_coefficient=backoff_coefficient,
        maximum_interval=timedelta(seconds=maximum_interval_seconds),
        maximum_attempts=maximum_attempts,
        non_retryable_error_types=[str(error_type) for error_type in non_retryable_error_types if str(error_type).strip()],
    )


def _wf_activity_context_args(file: Any) -> list[Any]:
    """Carry the optional diagnostic context without importing domain types."""
    header = _wf_get(file, "logging_context", None)
    return [header] if isinstance(header, str) else []


def _wf_log_policy(file: Any) -> None:
    workflow.logger.info(
        "document=%s profile=%s extraction_queue=%s "
        "metadata_attempt_s=%s extraction_attempt_s=%s output_attempt_s=%s "
        "attempts=%s retry_initial_s=%s retry_backoff=%s retry_max_s=%s heartbeat_s=%s non_retryable_types=%s",
        _wf_document_uid(file),
        _wf_profile_value(file),
        _wf_get(file, "extraction_task_queue"),
        _wf_get(file, "push_metadata_activity_timeout_seconds"),
        _wf_get(file, "input_activity_timeout_seconds"),
        _wf_get(file, "output_activity_timeout_seconds"),
        _wf_get(file, "retry_maximum_attempts"),
        _wf_get(file, "retry_initial_interval_seconds"),
        _wf_get(file, "retry_backoff_coefficient"),
        _wf_get(file, "retry_maximum_interval_seconds"),
        _wf_get(file, "heartbeat_timeout_seconds"),
        _wf_get(file, "retry_non_retryable_error_types"),
    )


def _wf_admission_window(file: Any) -> str:
    """The window a document is admitted through.

    Its extraction queue, not its raw profile: the queue is what the documents
    actually compete for, and it was derived at submission from the *normalized*
    profile. Bucketing on the raw value instead would give a document carrying no
    profile its own window while its extraction lands on the default profile's
    queue — two windows onto one pool, admitting twice what the bound allows.
    """
    return _wf_get(file, "extraction_task_queue", None) or _wf_profile_value(file) or "unknown"


async def _wf_stop_in_flight(tasks: list[Any]) -> None:
    """Cancel the documents still running and collect every outcome.

    A list, in admission order, never a set: cancelling a child emits a command,
    and a set is iterated in address order, so a replay after a worker restart
    would emit those commands in a different order than the history records.

    Their results are read although nothing uses them: an unretrieved task
    exception is logged later as an unhandled error, on the very path already
    reporting the cancellation. A second cancellation landing here must not leave
    that half-done, so it is absorbed and the collection re-entered — the caller
    re-raises the first one regardless.
    """
    if not tasks:
        return
    for task in tasks:
        task.cancel()
    while True:
        try:
            await asyncio.gather(*tasks, return_exceptions=True)
            return
        except asyncio.CancelledError:
            continue


async def _wf_run_parent_pipeline(
    *,
    definition: Any,
    child_workflow_run,
    child_prefix: str,
) -> dict:
    """
    Orchestrate one parent ingestion workflow over its child file workflows.

    Admission is bounded per processing profile, not globally. Each profile is
    served by its own worker pool, so one shared window could be filled entirely
    by rich documents and the fast ones behind them would wait for pods that were
    never busy. The loop therefore admits the first document whose own profile
    has room — not the head of the queue — and reuses a freed slot on the next
    turn rather than at the end of a batch.

    Bounds: `max_parallelism` per profile, and that many times the number of
    profiles present in this submission overall.

    A document's failure is contained here: it is recorded and the remaining
    documents keep being admitted. Cancellation is not — it stops admission and
    takes the running documents with it, which is what tells the two apart. It
    is handled the same way whether a child reports it or it lands on this
    workflow itself while it waits.
    """
    pipeline_name = _wf_get(definition, "name", "unknown")
    files = _wf_get(definition, "files", []) or []
    per_profile_limit = max(1, int(_wf_get(definition, "max_parallelism", 1) or 1))
    workflow_id = workflow.info().workflow_id

    pending: dict[str, deque[tuple[int, Any]]] = {}
    for index, file in enumerate(files):
        pending.setdefault(_wf_admission_window(file), deque()).append((index, file))
    workflow.logger.info(
        "Ingesting pipeline: %s (%d documents, %d per profile, %d profiles)",
        pipeline_name,
        len(files),
        per_profile_limit,
        len(pending),
    )

    running: dict[str, int] = {profile: 0 for profile in pending}
    # A list, and `workflow.wait`'s lists are kept as they come back: everything
    # this loop does with the children ends up as a Temporal command, and a set
    # is iterated in address order, which no replay can reproduce.
    in_flight: list[Any] = []
    processed = 0
    failed = 0

    async def _run_one(file: Any, file_index: int, profile: str) -> bool:
        """True when the document succeeded. Never raises for a document failure —
        Control Plane tracks each attempt, and the siblings must keep running."""
        try:
            handle = await workflow.start_child_workflow(
                child_workflow_run,
                args=[workflow_id, file, file_index],
                id=_wf_child_id(child_prefix, file, file_index, workflow_id),
                retry_policy=RetryPolicy(maximum_attempts=1),
            )
            await handle
            return True
        except Exception as exc:
            # Cancellation arrives wrapped in a Temporal error here, and must not
            # be read as this document failing: it means the submission is being
            # stopped, so admission has to stop with it. (asyncio.CancelledError
            # is a BaseException and already passes through untouched.)
            if is_cancelled_exception(exc):
                raise
            workflow.logger.warning(
                "Document %s failed; the submission continues: %s",
                _wf_get(file, "display_name", None) or file_index,
                exc,
            )
            return False
        finally:
            running[profile] -= 1

    try:
        while pending or in_flight:
            while True:
                eligible = [profile for profile in pending if running[profile] < per_profile_limit]
                if not eligible:
                    break
                # Compare at most three queue heads, preserving submission order
                # among admissible documents without rescanning the whole lot.
                profile = min(eligible, key=lambda key: pending[key][0][0])
                file_index, file = pending[profile].popleft()
                if not pending[profile]:
                    del pending[profile]
                running[profile] += 1
                in_flight.append(asyncio.create_task(_run_one(file, file_index, profile)))

            if not in_flight:
                # Nothing running and nothing admissible would spin forever; with
                # per-profile windows and a positive limit this cannot happen, but a
                # silent infinite loop is not a failure mode worth leaving open.
                if pending:
                    raise ApplicationError("No document could be admitted and none is running.", non_retryable=True)
                break

            done, still_running = await workflow.wait(in_flight, return_when=asyncio.FIRST_COMPLETED)
            in_flight = still_running
            cancellation: BaseException | None = None
            for task in done:
                processed += 1
                try:
                    if not task.result():
                        failed += 1
                except BaseException as exc:  # noqa: BLE001 - collect failures, then re-raise
                    # Includes asyncio.CancelledError, which is not an Exception.
                    # Every result is read even when one of them is a cancellation:
                    # leaving a sibling's exception unretrieved logs it later as an
                    # unhandled task error, on the very path already reporting a
                    # cancellation. The first exception is re-raised once all
                    # results are retrieved; none is converted into success.
                    cancellation = cancellation or exc
            if cancellation is not None:
                raise cancellation
    except BaseException:
        # Two ways out of that loop that are not a document's business: a child
        # reporting cancellation, and the submission being cancelled at the
        # parent itself, in `workflow.wait`. Either way admission stops here and
        # the children still running have to stop with it — nothing else would
        # ever tally them.
        await _wf_stop_in_flight(in_flight)
        raise

    if failed:
        workflow.logger.warning("Pipeline %s: %d of %d document(s) failed", pipeline_name, failed, processed)
    # Control Plane reconciles each processing attempt from its callbacks and Temporal outcome.
    return {"total": len(files), "processed": processed, "failed": failed}


@workflow.defn
class GetPushFileMetadata:
    @workflow.run
    async def run(self, file: Any) -> Any:
        """
        Resolve metadata for one push document with scheduler-configured retries.

        Why:
            Uploaded-file ingestion should not fail permanently on the first
            transient worker interruption.
        How:
            Pass the serialized file payload carrying the profile retry settings.
        """
        workflow.logger.info("GetPushFileMetadata: %s", _wf_get(file, "display_name", "unknown"))
        return await workflow.execute_activity(
            "get_push_file_metadata",
            args=[file],
            # Queue waiting does not consume the per-attempt execution budget.
            start_to_close_timeout=timedelta(seconds=_wf_timeout_seconds(_wf_get(file, "push_metadata_activity_timeout_seconds"), default_seconds=300)),
            retry_policy=_wf_activity_retry_policy(file),
        )


@workflow.defn
class PushInputProcess:
    @workflow.run
    async def run(
        self,
        file: Any,
        user: Any,
        metadata: Any,
        profile: Any = None,
        input_activity_timeout_seconds: int = 3600,
        heartbeat_timeout_seconds: int = 300,
    ) -> Any:
        """
        Run one push input activity with per-profile timeouts and shared retries.

        Why:
            Push ingestion must be able to recover from worker pressure without
            surfacing a hard failure to the uploading user.
        How:
            Pass the file payload first, then the activity inputs and the
            computed timeout values in seconds.
        """
        task_queue = _wf_extraction_task_queue(file)
        workflow.logger.info("PushInputProcess: restoring authorized original on queue=%s", task_queue)
        timeout_seconds = _wf_timeout_seconds(input_activity_timeout_seconds)
        return await workflow.execute_activity(
            "push_input_process",
            args=[user, metadata, profile, *_wf_activity_context_args(file)],
            # The one hop off the common queue: extraction runs on the pods
            # dedicated to this document's profile. The control plane authorizes
            # the original download for this attempt.
            task_queue=task_queue,
            start_to_close_timeout=timedelta(seconds=timeout_seconds),
            heartbeat_timeout=timedelta(seconds=heartbeat_timeout_seconds),
            retry_policy=_wf_activity_retry_policy(file),
            # Wait until the activity drains its child process before completing cancellation.
            cancellation_type=workflow.ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
        )


@workflow.defn
class OutputProcess:
    @workflow.run
    async def run(self, file: Any, metadata: Any) -> None:
        """
        Persist one processed document with scheduler-configured retries.

        Why:
            Output persistence is part of the user-visible success path and
            should retry after transient worker interruptions.
        How:
            Pass the file payload so the output activity reuses the same retry
            policy as the rest of the ingestion pipeline.
        """
        workflow.logger.info("OutputProcess: %s", _wf_get(file, "display_name", "unknown"))
        await workflow.execute_activity(
            "output_process",
            args=[file, metadata],
            # Per attempt, not schedule-to-close: indexing is the longest stage
            # and used to lose its budget to time spent queued behind others.
            start_to_close_timeout=timedelta(seconds=_wf_timeout_seconds(_wf_get(file, "output_activity_timeout_seconds"))),
            # Same heartbeat contract as the input activities: the activity now
            # heartbeats (`to_thread_with_heartbeat`), which is also how Temporal
            # delivers cancellation to it — without a heartbeating activity, a
            # user's cancel never reached the vectorization stage and it ran to
            # completion for a deleted document (#2315). The timeout additionally
            # frees the slot when a worker dies mid-output.
            heartbeat_timeout=timedelta(seconds=_wf_timeout_seconds(_wf_get(file, "heartbeat_timeout_seconds"), default_seconds=300)),
            retry_policy=_wf_activity_retry_policy(file),
            # Wait for the last thread write before completing cancellation.
            # The control plane coordinates generation cleanup.
            cancellation_type=workflow.ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
        )


@workflow.defn
class ProcessPushFile:
    @workflow.run
    async def run(self, workflow_id: str, file: Any, file_index: int) -> dict:
        """
        Process one push document end to end inside a child workflow.

        Why:
            Upload ingestion should isolate document-level failures while
            reusing the scheduler retry policy for all activity stages.
        How:
            Pass the workflow/document identifiers and the file payload carrying
            the profile-derived retry policy.
        """
        display_name = _wf_get(file, "display_name", None) or "unknown"
        document_uid: str | None = _wf_get(file, "document_uid")
        _wf_log_policy(file)

        workflow.logger.info("Processing push file: %s", display_name)
        metadata = await workflow.execute_child_workflow(
            GetPushFileMetadata.run,
            args=[file],
            id=_wf_child_id("GetPushFileMetadata", file, file_index, workflow_id),
            retry_policy=RetryPolicy(maximum_attempts=1),
        )

        metadata = await workflow.execute_child_workflow(
            PushInputProcess.run,
            args=[
                file,
                _wf_get(file, "processed_by"),
                metadata,
                _wf_profile_value(file),
                _wf_timeout_seconds(_wf_get(file, "input_activity_timeout_seconds")),
                _wf_timeout_seconds(_wf_get(file, "heartbeat_timeout_seconds"), default_seconds=300),
            ],
            id=_wf_child_id("PushInputProcess", file, file_index, workflow_id),
            retry_policy=RetryPolicy(maximum_attempts=1),
        )
        await workflow.execute_child_workflow(
            OutputProcess.run,
            args=[file, metadata],
            id=_wf_child_id("OutputProcess", file, file_index, workflow_id),
            retry_policy=RetryPolicy(maximum_attempts=1),
        )
        workflow.logger.info("Completed file: %s", display_name)
        final_uid = _wf_get(metadata, "document_uid") or document_uid
        return {"document_uid": final_uid, "filename": display_name}


@workflow.defn
class ProcessPush:
    @workflow.run
    async def run(self, definition: Any) -> dict:
        return await _wf_run_parent_pipeline(
            definition=definition,
            child_workflow_run=ProcessPushFile.run,
            child_prefix="ProcessPushFile",
        )

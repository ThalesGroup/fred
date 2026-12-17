# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""One fenced writer, then repeatable projection verification and SQL confirmation.

The projection writes the document's current inclusion and placement on its chunks, so
an inclusion command started by a move also carries the new placement. A command that can
never be applied is abandoned: Control Plane ends it failed.
"""

from contextlib import contextmanager
from uuid import UUID, uuid5

from temporalio import activity

from knowledge_flow_worker.features.manager_processing.client import ManagerClient, ManagerError, raise_permanent_failure
from knowledge_flow_worker.features.manager_processing.contracts import RetrievalAbandon, RetrievalConfirmation, RetrievalWork


@contextmanager
def manager(command):
    from knowledge_flow_worker.application_context import ApplicationContext

    try:
        context = ApplicationContext.get_instance()
        settings = context.configuration.manager_processing
        if settings is None:
            raise ManagerError("worker_failed", permanent=True)
        with ManagerClient(settings) as client:
            yield context, client, f"/document-processing/retrievable/{UUID(command['document_id'])}"
    except Exception as error:
        raise_permanent_failure(error)
        raise


@contextmanager
def retrieval_work(command):
    with manager(command) as (context, client, path):
        operation_id = UUID(command["operation_id"])
        work = RetrievalWork.model_validate(client.get(f"{path}?operation_id={operation_id}"))
        if work.document_id != UUID(command["document_id"]) or work.operation_id != operation_id:
            raise ManagerError("integrity_failure", permanent=True)
        ids = [str(uuid5(work.manifest.generation, str(i))) for i in work.manifest.vector_ordinals]
        if len(ids) != work.manifest.vectors or len(set(ids)) != len(ids) or (work.retrievable and not ids):
            raise ManagerError("integrity_failure", permanent=True)
        yield context, client, path, work, ids


def callback(client, path, work, step):
    client.post(path, RetrievalConfirmation(operation_id=work.operation_id, retrievable=work.retrievable, step=step))


@activity.defn(name="set_document_retrievable")
def set_document_retrievable(command: dict) -> bool:
    with retrieval_work(command) as (context, client, path, work, ids):
        if work.confirmed or work.phase == "applied":
            return False
        if work.phase != "ready":
            raise ManagerError("retrieval_projection_uncertain", permanent=True)
        # Claim is deliberately not replayable: a lost claim response cannot admit a writer.
        callback(client, path, work, "claim")
        if not ids:
            raise ManagerError("indexing_failed", permanent=True)
        context.get_corpus_store(work.organization_id, corpus_generation=work.corpus_generation).set_chunk_facts(document_uid=str(work.document_id), chunk_ids=ids, facts=work.facts)
        return True


@activity.defn(name="record_retrievable_applied")
def record_retrievable_applied(command: dict) -> None:
    # Only scheduled after the writer activity successfully returns in Temporal history.
    with retrieval_work(command) as (_, client, path, work, _ids):
        if not work.confirmed:
            callback(client, path, work, "applied")


@activity.defn(name="confirm_document_retrievable")
def confirm_document_retrievable(command: dict) -> None:
    with retrieval_work(command) as (context, client, path, work, ids):
        if work.confirmed:
            return
        if work.phase != "applied":
            raise ManagerError("retrieval_projection_uncertain", permanent=True)
        if ids:
            context.get_corpus_store(work.organization_id, corpus_generation=work.corpus_generation).verify_chunk_facts(document_uid=str(work.document_id), chunk_ids=ids, facts=work.facts)
        callback(client, path, work, "confirm")


@activity.defn(name="abandon_document_retrievable")
def abandon_document_retrievable(command: dict) -> None:
    # Reads no work first: its author's lost access may be why the command failed.
    with manager(command) as (_, client, path):
        client.post(f"{path}/abandon", RetrievalAbandon(operation_id=UUID(command["operation_id"])))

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

# Copyright Thales 2025
import logging
from typing import Annotated, Optional

from fastapi import APIRouter, Depends, FastAPI, Request, status
from fastapi.params import Query
from fastapi.responses import JSONResponse
from fred_core import KeycloakUser, get_current_user
from fred_core.common import OwnerFilter
from pydantic import BaseModel, Field

from knowledge_flow_backend.core.stores.tags.base_tag_store import (
    TagAlreadyExistsError,
    TagNotFoundError,
)
from knowledge_flow_backend.features.metadata.service import MetadataNotFound
from knowledge_flow_backend.features.tag.structure import (
    MissingTeamIdError,
    ResourceTypeStatsEntry,
    ResourceTypeStatsResponse,
    ShareTargetResource,
    TagCreate,
    TagMembersResponse,
    TagShareRequest,
    TagType,
    TagUpdate,
    TagWithItemsId,
    TagWithPermissions,
)
from knowledge_flow_backend.features.tag.synchronized import FolderIsSynchronized
from knowledge_flow_backend.features.tag.tag_service import TagService


class DocumentScopeSelection(BaseModel):
    library_ids: list[str] = Field(default_factory=list, max_length=256)
    document_uids: list[str] = Field(default_factory=list, max_length=256)


class ResolveDocumentScopeRequest(DocumentScopeSelection):
    team_id: str = Field(min_length=1, max_length=255)


logger = logging.getLogger(__name__)


class TagController:
    """
    Controller for CRUD operations on Tag resource.
    Tags are used to group various items like documents and prompts.
    The TagController provides endpoints to easily retrieve tags with their items.
    """

    def __init__(self, app: FastAPI, router: APIRouter):
        self.service = TagService()
        self._register_exception_handlers(app)
        self._register_routes(router)

    def _register_exception_handlers(self, app: FastAPI):
        """Register specific exception handlers for tag-related exceptions."""

        @app.exception_handler(TagNotFoundError)
        async def tag_not_found_handler(request: Request, exc: TagNotFoundError) -> JSONResponse:
            return JSONResponse(status_code=404, content={"detail": "Tag not found"})

        @app.exception_handler(TagAlreadyExistsError)
        async def tag_already_exists_handler(request: Request, exc: TagAlreadyExistsError) -> JSONResponse:
            return JSONResponse(status_code=409, content={"detail": "Tag already exists"})

        @app.exception_handler(FolderIsSynchronized)
        async def folder_is_synchronized_handler(request: Request, exc: FolderIsSynchronized) -> JSONResponse:
            # Not 403: the caller's right was already checked and may well be
            # held. What they need is which machine owns this folder.
            return JSONResponse(status_code=409, content={"detail": str(exc), "synchronized_by": exc.machine})

        @app.exception_handler(MetadataNotFound)
        async def metadata_not_found_handler(request: Request, exc: MetadataNotFound) -> JSONResponse:
            return JSONResponse(status_code=404, content={"detail": str(exc)})

        @app.exception_handler(MissingTeamIdError)
        async def missing_team_id_handler(request: Request, exc: MissingTeamIdError) -> JSONResponse:
            return JSONResponse(status_code=400, content={"detail": str(exc)})

    def _register_routes(self, router: APIRouter):
        @router.post(
            "/tags/resolve-document-scope",
            response_model=DocumentScopeSelection,
            tags=["Tags"],
            summary="Resolve saved document selections in the caller's current team corpus",
            operation_id="resolve_document_scope",
        )
        async def resolve_document_scope(request: ResolveDocumentScopeRequest, user: KeycloakUser = Depends(get_current_user)):
            libraries, documents = await self.service.resolve_document_scope(user, request.team_id, request.library_ids, request.document_uids)
            return DocumentScopeSelection(library_ids=libraries, document_uids=documents)

        @router.get(
            "/tags",
            response_model=list[TagWithPermissions],
            response_model_exclude_none=True,
            tags=["Tags"],
            summary=("List tags (optionally filter by type or path prefix). Supports pagination to avoid huge payloads."),
            operation_id="list_tags",
        )
        async def list_all_tags(
            type: Annotated[Optional[TagType], Query(description="Filter by tag type")] = None,
            path_prefix: Annotated[
                Optional[str],
                Query(description="Filter by hierarchical path prefix, e.g. 'Sales' or 'Sales/HR'"),
            ] = None,
            limit: Annotated[int, Query(ge=1, le=10000, description="Max items to return")] = 10000,
            offset: Annotated[int, Query(ge=0, description="Items to skip")] = 0,
            owner_filter: Annotated[
                Optional[OwnerFilter],
                Query(description="Filter by ownership: 'personal' for user-owned tags, 'team' for team-owned tags"),
            ] = None,
            team_id: Annotated[
                Optional[str],
                Query(description="Team ID, required when owner_filter is 'team'"),
            ] = None,
            user: KeycloakUser = Depends(get_current_user),
        ) -> list[TagWithPermissions]:
            return await self.service.list_all_tags_for_user(
                user,
                tag_type=type,
                path_prefix=path_prefix,
                limit=limit,
                offset=offset,
                owner_filter=owner_filter,
                team_id=team_id,
            )

        @router.get(
            "/tags/stats",
            response_model=ResourceTypeStatsResponse,
            tags=["Tags"],
            summary="Corpus usage by file type (files-by-type histogram, size-by-type pie chart)",
            operation_id="get_tag_corpus_type_stats",
        )
        async def get_corpus_type_stats(
            team_id: Annotated[
                Optional[str],
                Query(description="Team ID, or omit/'personal' for the caller's personal corpus"),
            ] = None,
            user: KeycloakUser = Depends(get_current_user),
        ) -> ResourceTypeStatsResponse:
            stats = await self.service.get_corpus_type_stats(user, team_id)
            return ResourceTypeStatsResponse(entries=[ResourceTypeStatsEntry(bucket=bucket.value, count=count, size_bytes=size) for bucket, (count, size) in stats.items()])

        @router.get(
            "/tags/{tag_id}",
            response_model=TagWithItemsId,
            response_model_exclude_none=True,
            tags=["Tags"],
            summary="Get a tag by ID",
            operation_id="get_tag",
        )
        async def get_tag(tag_id: str, user: KeycloakUser = Depends(get_current_user)):
            return await self.service.get_tag_for_user(tag_id, user)

        @router.get(
            "/tags/{tag_id}/members",
            response_model=TagMembersResponse,
            tags=["Tags"],
            summary="List users and groups who can access a tag",
            operation_id="list_tag_members",
        )
        async def list_tag_members(tag_id: str, user: KeycloakUser = Depends(get_current_user)):
            users = await self.service.list_tag_members(tag_id, user)
            return TagMembersResponse(users=users)

        @router.post(
            "/tags",
            response_model=TagWithItemsId,
            response_model_exclude_none=True,
            status_code=status.HTTP_201_CREATED,
            tags=["Tags"],
            summary="Create a new tag",
            operation_id="create_tag",
        )
        async def create_tag(tag: TagCreate, user: KeycloakUser = Depends(get_current_user)):
            # Consider normalizing tag.path in the service if not already done
            logger.info(f"Creating tag: {tag} for user: {user.uid}")
            return await self.service.create_tag_for_user(tag, user)

        @router.put(
            "/tags/{tag_id}",
            response_model=TagWithItemsId,
            response_model_exclude_none=True,
            tags=["Tags"],
            summary="Update a tag (can rename/move via name/path)",
            operation_id="update_tag",
        )
        async def update_tag(tag_id: str, tag: TagUpdate, user: KeycloakUser = Depends(get_current_user)):
            return await self.service.update_tag_for_user(tag_id, tag, user)

        @router.delete(
            "/tags/{tag_id}",
            tags=["Tags"],
            status_code=status.HTTP_204_NO_CONTENT,
            summary="Delete a tag",
            operation_id="delete_tag",
        )
        async def delete_tag(tag_id: str, user: KeycloakUser = Depends(get_current_user)):
            await self.service.delete_tag_for_user(tag_id, user)

        @router.post(
            "/tags/{tag_id}/share",
            status_code=status.HTTP_204_NO_CONTENT,
            tags=["Tags"],
            summary="Share a tag with another user",
            operation_id="share_tag",
        )
        async def share_tag(
            tag_id: str,
            share_request: TagShareRequest,
            user: KeycloakUser = Depends(get_current_user),
        ):
            await self.service.share_tag_with_user(
                user,
                tag_id,
                share_request.target_id,
                share_request.target_type.to_resource(),
                share_request.relation,
            )

        @router.delete(
            "/tags/{tag_id}/share/{target_id}",
            status_code=status.HTTP_204_NO_CONTENT,
            tags=["Tags"],
            summary="Stop sharing a tag with a user",
            operation_id="unshare_tag",
        )
        async def unshare_tag(
            tag_id: str,
            target_id: str,
            target_type: ShareTargetResource,
            user: KeycloakUser = Depends(get_current_user),
        ):
            await self.service.unshare_tag_with_user(user, tag_id, target_id, target_type.to_resource())

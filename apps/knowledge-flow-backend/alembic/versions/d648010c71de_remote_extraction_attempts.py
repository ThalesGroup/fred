# Copyright Thales 2026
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

"""Persist remote document extraction attempts in the base installation."""

import sqlalchemy as sa

from alembic import op

revision = "d648010c71de"  # pragma: allowlist secret
down_revision = "02d556a6f182"  # pragma: allowlist secret
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "kf_remote_extraction",
        sa.Column("job_id", sa.String(36), primary_key=True),
        sa.Column("document_uid", sa.String(255), nullable=False),
        sa.Column("source_sha256", sa.String(64), nullable=False),
        sa.Column("attempt", sa.Integer(), nullable=False),
        sa.Column("credential_sha256", sa.String(64), nullable=False),
        sa.Column("claim_id", sa.String(36)),
        sa.Column("deadline", sa.DateTime(timezone=True), nullable=False),
        sa.Column("lease_until", sa.DateTime(timezone=True), nullable=False),
        sa.Column("cleanup_after", sa.DateTime(timezone=True), nullable=False),
        sa.Column("upload_sha256", sa.String(64)),
        sa.Column("result_sha256", sa.String(64)),
        sa.Column("result_object_id", sa.String(36)),
        sa.Column("failure", sa.String(40)),
        sa.Column("cancelled", sa.Boolean(), nullable=False, server_default=sa.false()),
    )
    op.create_index("ix_kf_remote_extraction_cleanup_after", "kf_remote_extraction", ["cleanup_after"])


def downgrade() -> None:
    op.drop_table("kf_remote_extraction")

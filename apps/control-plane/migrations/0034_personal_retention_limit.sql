-- Copyright Thales 2026
-- SPDX-License-Identifier: Apache-2.0

alter table space add constraint personal_retention_limit
    check (personal_retention_days <= 365);

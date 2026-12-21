-- Copyright Thales 2026
-- SPDX-License-Identifier: Apache-2.0
-- Retire the separate workspace register. Wiki pages, folders and documents are
-- ordinary space content and remain untouched; schema 2 process tables remain.
set local lock_timeout = '5s';

drop table business_process_workspace_decision;
drop table business_process_workspace;
drop function protect_business_process_workspace();

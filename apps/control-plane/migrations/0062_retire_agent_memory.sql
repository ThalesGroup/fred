-- Copyright Thales 2026
-- SPDX-License-Identifier: Apache-2.0
-- Fresh Weaver initialization only. Collective knowledge uses Wiki proposals
-- and published pages. The separate per-agent memory has no remaining consumer.
-- Keep 0061 immutable; no import of its notes or legacy installations is supported.
set local lock_timeout = '5s';
drop table agent_memory_note;

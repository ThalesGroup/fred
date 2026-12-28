-- Copyright Thales 2026
-- SPDX-License-Identifier: Apache-2.0
-- Process proposals share the existing immutable card and acceptance lifecycle.
alter table agent_action drop constraint agent_action_kind_check,
    add constraint agent_action_kind_check check (kind in (
        'folder.create', 'folder.rename', 'folder.delete', 'folder.move',
        'document.copy', 'document.version', 'document.rename', 'document.move',
        'document.delete', 'process.link_deliverable', 'process.change'));

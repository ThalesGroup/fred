# Technical diagrams

Create, inspect and revise native single-page draw.io diagrams in chat. Tools stage bounded revisions; the runtime publishes their final heads with a successful reply. Read routes authorize the conversation through Control Plane. Historical replies and forks retain exact published files and undo history.

Limits: 150 nodes, 400 edges, 100 diagrams per conversation, 512 KiB per graph plus XML, 16 MiB of pending revisions per conversation. XML import and individual diagram deletion are not supported.

Run `make code-quality` and `uv run pytest`. PostgreSQL tests use only their explicitly supplied disposable test database.

# 5. Documents and knowledge

Fred distinguishes documents stored in a space's drive from working documents
authored in a conversation. Drive documents retain their original file and can
produce derived results, such as extracted text and search indexes. Conversation
documents support drafting and revision with an assistant.

## 5.1. Organize and import

Drive documents belong to a space and are organized into folders in its drive.
Their access rights come from that space, not from individual folders.
Readers can consult content; editors can import documents and manage folders.
From a collective workspace, readers also browse and search the drives of its
readable ancestors. Each origin keeps its folder tree; inherited documents are
read-only in that view. No copy is made, and conversation attachments remain
private. Creation targets the current space; an explicit copy still requires
Read on the source and Write on the destination.

An import checks the destination, filename and available quota. A name conflict
does not overwrite an existing document. Each file has its own outcome: one
failed upload does not undo the others. Once stored, the original is preserved
unchanged. The [coordination overview](01-system-overview.md#13-coordinating-document-writes)
explains how Control Plane protects these reservations and publications when
several editors write concurrently.

A document can be copied into a folder the person can write, in its space or in
another space of the same organization; reading the original is enough. The copy
is a new document, stored, counted and processed like an upload of the same
bytes, so the original never changes place. A name already used in the folder
gets a number. From the conversation's Files panel, a person saves an attachment,
a produced file or a draft still being written into a folder the same way; drafts
stay in the conversation until then.

An editor can add a new version of a document, from a file, another document, or
a conversation's file or draft. The document stays the same document: its name,
folder and links from processes, conversations and the Wiki do not change, and the
version keeps its file extension. The new version is stored, counted and processed
like an upload. A document never processed takes it at once; a processed one keeps
its current version, and search keeps its index, until the new version's
processing succeeds. If processing fails, the previous version remains active and
the failed candidate is cleaned up; the editor adds a new version manually when
ready. The version replaced stays listed and downloadable for the space's deletion
retention period; restoring it adds it again as the newest version. Previous
versions count in no quota. One version is transferred at a time. Adding a version supersedes any
processing still in flight; that older attempt can no longer publish its results.

An agent with the document folders capability can browse the folders of its
conversation's space, create a folder, save a document there, add a new
version of one of its documents, or rename, move or delete a document or a folder.
Every write stops
on an approval card: the person reads the action, the name, the folder and the
space, and the write runs only if they accept, with their own rights at that
moment. A write that fails can be tried again from the card; an unanswered card
expires after seven days. Only these
accepted agent actions record the conversation's agent, shown next to the person
who added the document or version. An agent never writes outside its
conversation's space. Its version replaces the version current when it proposed
it: if the person changed the document meanwhile, accepting changes nothing.
A draft of the conversation is copied from its pod with the person's own credential
when they accept, never with the agent's run. So that no card offers a draft the pod
does not hold, the runtime lists the conversation's drafts with each proposal, and
Control Plane refuses one of a listed kind that is not there; this list grants nothing,
and a kind it does not list is checked only at acceptance. Tools of one model step run
together, so a draft written in the same step as its proposal may not be listed yet: the
refusal tells the agent to propose again. A listed written document's id given where a
document of the space is expected is answered with the argument that takes it
(`writable_document_id`), not as an unknown id.
A deletion card shows the critical style; accepting it deletes as the person
would, with the same retention, and a folder that still holds documents is
refused before any card.

## 5.2. Process the content

```mermaid
flowchart TB
    original["Original stored"] -->|"Processing requested"| processing["Extract and index"]
    processing -->|"Success"| result["Results available"]
    processing -->|"Failure"| failed["Original retained"]
    failed -->|"Retry processing"| processing

    classDef default fill:#F1F5F9,stroke:#64748B,color:#0F172A
```

Processing can start with the upload or later from a stored document. The chosen
profile determines how the content is processed. Control Plane coordinates every
attempt; Knowledge Flow extracts and indexes its authorized original. A failed
processing of the current original can be retried without uploading it again.
Progress and results remain available after reloading the page.

## 5.3. Read the result

The drive lists the stored documents and their processing state. Users can
download the original and, after successful processing, view the available file
preview and extracted text. Current access rights are checked when reading.

Published results included in search can be used by agents within the corpus
authorized at the start of their turn. An upload alone, or the presence of indexed
vectors, does not make a document available to agent search. The
[document journey](02.2-document-journey.md) illustrates import and preview with a PDF.

## 5.4. Rename, move, remove and clean up

Folders and documents can be renamed. A renamed document stays the same
document: links from processes, conversations and the Wiki remain valid, and
search results show its new name.

An editor can move a document to another folder of its space, or a folder, with
everything it holds, under another folder or to the top level. The document stays
the same document, as for a rename. A move stays inside the space: another space
has its own quota, processes and Wiki, so a document goes there as a copy. A move
waits for processing, or a search inclusion, under way; it is refused onto a name
already used there, into the moved folder itself, and for knowledge-base folders.
A document in search leaves it for the moment its index takes its new place, then
search finds it there; search never shows it from where it was. Editors can delete a document: it leaves the
drive at once and is purged after the retention period. A folder subtree can be
deleted only when it contains neither documents nor pending uploads; space
retirement has the same restriction.

Automatic cleanup removes abandoned upload data and obsolete processing outputs,
while preserving stored originals and published results. Cancelling a queued
upload does not delete a stored document.

For drive documents, see [Security](03-security.md) for permissions and the
[technical annex](A9-documents.md) for storage layout, processing states,
retry and cleanup contracts, and implementation references.

## 5.5. Documents authored in a conversation

Files belong to the conversation, not to everyone in its space. Its owner can
find attachments, working files and published deliverables in the file panel.

**Legend:** 🟦 Fred · 🟨 COTS · ⬜ Concepts

```mermaid
flowchart TB
    conversation["Private conversation"] --> inputs["Attachments<br/>Files supplied by the person"]
    conversation --> work["Working files<br/>Edited with the agent"]
    work -->|"Publish a copy"| outputs["Deliverables<br/>Files to download"]
    conversation --> outputs
    classDef neutral fill:#F1F5F9,stroke:#64748B,color:#0F172A
    class conversation,inputs,work,outputs neutral
```

Deep's working files persist between turns and offer text preview and download.
Publishing a deliverable creates a separately managed file: later workspace
edits do not change it. A deliverable is neither a drive document nor searchable
knowledge. The document editor also supports drafting with the assistant and
Word or Markdown export.

### Who controls the files?

Control Plane owns conversation access and the published-file catalogue. The
Agent Pod owns the working filesystem. Object storage holds bytes, never rights.
Independent browsing and downloads check current conversation access; this is
separate from the authority of an already admitted turn.

```mermaid
flowchart TB
    pod["Agent Pod<br/>Working files"] -->|"Check access / publish"| cp["Control Plane<br/>Rights and file catalogue"]
    pod -->|"Working bytes"| storage["Object storage"]
    cp -->|"Published bytes"| storage
    classDef fred fill:#DBEAFE,stroke:#2563EB,color:#172554
    classDef cots fill:#FEF3C7,stroke:#B45309,color:#451A03
    class pod,cp fred
    class storage cots
```

Deleting the conversation withdraws access immediately; physical cleanup runs
in the background. See the [implementation reference](A9-documents.md#documents-authored-in-a-conversation)
for storage, reads and export contracts.

### Sharing a page or file in the Wiki

```mermaid
flowchart TB
    private["Private conversation"] -->|"Person confirms sharing"| proposal["Wiki proposal"]
    proposal -->|"Editor accepts"| wiki["Space Wiki<br/>pages and files"]
    wiki -->|"Delete source conversation"| kept["Content and provenance retained"]
    classDef neutral fill:#F1F5F9,stroke:#64748B,color:#0F172A
    class private,proposal,wiki,kept neutral
```

The Wiki holds the pages and files a space's members share. Only editors accept
or refuse proposals; their own proposals are accepted at once. The Wiki's
published pages and files are also readable from descendant workspaces whose
members can read the source. Each source retains its tree and editing rights;
reading a page or following its links does not switch workspace. Pending proposals
are excluded from inherited views. This does not automatically add inherited
Wiki rules to agent instructions. The
Proposals view lists the member's pending contributions, or all pending
contributions for an editor, for inspection before publication or refusal.
Members can withdraw their own pending contributions. A file proposal
is a frozen copy counted in the space quota; refusal or withdrawal deletes it.
Accepted content retains author and agent provenance without opening the source
conversation. Wiki files are never indexed. Publication records a sharing decision,
not verification of the content; a review deadline expresses freshness separately.
Publication and chat continuation are separate: a failed continuation does not undo
published content. A partial batch must preserve each proposal's actual outcome;
withdrawing an unpublished proposal does not cancel its published siblings.

To retain a fact for the team, an assistant reads the relevant page completely
and proposes an addition, or a short new page when none fits.
Other authorized agents retrieve published contributions through Wiki search,
without systematic injection into every turn.

---
title: Documents
order: 30
description: Upload the team's documents, organize them, understand how an agent reads them.
icon: folder
---

# Documents

The **Documents** page gathers your team's documents. They are what lets an agent talk about
_your_ content and show you the passages it relies on.

> Uploading, renaming, moving or deleting a document requires the **Editor** role. Any
> member can browse them and question an agent that uses them.

## The team corpus

The **Documents** page holds the **team corpus**: the document base shared
between its members.

Documents go into **libraries**, like folders. Create a library first, then
upload your documents into it.

The **Corpus** panel shows the whole tree: open it from its button, left of the
list. Click a folder to
show it in the list, double-click to expand or collapse it, and double-click a
file to open it. You can fold the panel away and widen it by dragging its edge.

> **A document uploaded outside a library will never be used by an agent.** It
> is the first point to check when a document seems ignored.

Common formats work: PDF, text, Word, OpenDocument, PowerPoint, Excel, CSV,
Markdown, emails, images, videos and audio recordings. An unusual format may be refused;
convert it to a common one.

## Importing videos and audio recordings

A video (**.mp4**, **.mov**, **.mkv**, **.webm**, **.avi**) or an audio
recording (**.mp3**, **.wav**, **.m4a**, **.ogg**, **.flac**, **.aac**) can be
uploaded into a library, up to 100 MB per file. Speech is transcribed, with the
moment each sentence is said.

Depending on the configuration, a video is also split into scenes: for each
one, the agent gets a short description of what is on screen (place, people,
actions, text or slides shown). It can then answer "what does the video show
around minute ten?" as well as "what did the speaker say about the budget?".

A long video takes several minutes to process. The transcript does not tell
speakers apart yet.

## Importing emails

An email saved from Outlook (a **.msg** file) or from another mail client (an
**.eml** file) can be uploaded into a library. To get the file, drag the email
out of your mail client, or use **Save as**.

What is kept: the sender, the recipients, the date, the subject, the text of the
email and **the names** of its attachments. The text of PDF, Word and
PowerPoint attachments is read too; a file attached several times is read only
once. Other attachments (images, archives…) are not read: upload them
separately if the agent needs them. Blind-copy (Bcc) headers are not added to
the extracted recipient list.
An email forwarded as an attachment is read too: its text follows the email's.

> **An uploaded email follows the document's access permissions.** People allowed
> to read it can also see the names and addresses in its content. Check that it
> can be shared before uploading it.

An encrypted email cannot be read and is refused. Emails with detached signatures
(`multipart/signed`) are supported; opaque S/MIME signatures (`signed-data`,
including `.p7m`) are not supported. Export an unencrypted copy with a detached
signature or no signature instead. An email over 25 MB is refused: remove its
heaviest attachments and save it again.

## A document of the same name already exists

If the target library already holds a document of the same name, the platform says so
**before** sending anything, and lets you choose:

- **Replace**: your file becomes a new version of the document already there,
  which keeps its name, folder and links; the previous version stays available
  for a while (see below).
- **Skip**: your file is left out of the import, and the document already there
  is untouched.

You can answer once for every file concerned, or file by file. The same name in
**another** library is not a duplicate: those are two independent documents.

> If someone uploads that name while your import is under way, the question is
> simply put to you again in the follow-up panel: **Replace** or **Skip**. Your
> file is not lost, it is waiting on your answer.

## Following your imports

The dialog closes as soon as you confirm: you can carry on working straight away and
the transfer carries on behind it. A **panel** opens on the right of the page
and follows every file. You can fold it back into a button, reopen it, and widen
it by dragging its left edge. It folds back on its own once the last file it
followed has gone.

Every file goes through four stages. The panel shows them as four markers
that tick off one by one, and names the one under way:

1. **Sending the file** — your browser is transferring it. For as long as this
   lasts, nothing has reached the platform yet.
2. **Preparing the document** — the platform has received the file and is filing it.
3. **Extracting the content** — the platform reads the document. This is almost always
   the longest stage: a large or scanned PDF can stay here for several minutes.
4. **Indexing** — the platform files away what it read so it can find it again.

The platform analyses a few files at a time. When you import several, the ones waiting
their turn read **Waiting…**, in grey, with a still marker: the file has arrived,
and its analysis starts as soon as a slot frees up.

**It is the end of the last stage, not the end of the transfer, that makes the
document usable by an agent.**

Once a file is through, its row reads **Ingestion complete** and then leaves on
its own after a few seconds: the document is in the table and there is nothing
left to follow. Only files that failed, or that are waiting on an answer, stay.

> None of these stages announces a percentage: the platform does not know how long it
> has left, and would rather not invent it. A stage that takes a while is not a
> stage that is stuck.

### If a file fails

It stays in the panel with the reason, and a **Try again** button for as long as
your browser still has the file at hand. If you reloaded the page in between,
the panel asks you to pick it again: a browser cannot reopen a file on its own.

### Cancelling a transfer

Files go a few at a time. The ones still waiting their turn can be cancelled
with one click; the ones already on their way belong to the platform and go through.

### If you close the tab mid-import

What already reached the platform carries on without you. The rest never left: on your
return, the panel **names the files that did not arrive** and offers to let you
pick them again. Only those are sent, to the same library.

## After the upload

On each document's row, a **Processing** tag shows for as long as the analysis
lasts and clears by itself: there is nothing for you to do. A marker may also
appear there when an import is waiting on your decision — one click opens the
panel, which is where the answer is given. Each document also shows where it
came from: **Uploaded**, **Generated** by an agent, or **Shared**.

## Managing documents

From the corpus: **rename**, **move**, **preview**, **delete**, or **exclude from search**
— the agent then stops taking it into account without the document disappearing,
and you can include it again.

Right-click a file or folder to reach these actions. **Copy name** puts its exact
name on the clipboard.

Each team has a **storage allowance**, whose usage the page shows. Near the
limit, an upload can be refused: tidy up, or ask a team Admin for an increase.

### Renaming a document

Open the document's actions, then **Rename**. It stays the same document:
whatever cited it (a process, a conversation, a wiki page) still finds it, and
agents now cite it under its new name.

- The file extension (**.pdf**, **.docx**…) does not change.
- Two documents in the same folder cannot share a name: pick another one.
- A document being processed can be renamed once processing is done.

### Moving a document or a folder

Open the document's or folder's actions, then **Move to…**, and choose the
folder that receives it; a folder can also go to the top level. A folder moves
with everything it holds. The document stays the same document: whatever cited
it (a process, a conversation, a wiki page) still finds it.

- A move stays in the same space. For another space, use **Copy to…**.
- The destination must not already hold an item with the same name: rename it
  first.
- A folder cannot go inside itself or one of its subfolders.
- A document being analysed, or entering or leaving search, moves once that is
  done.
- A document used by search leaves it for a few moments while search files it
  in its new place, then the agent finds it again.
- Folders a knowledge base fills neither move nor receive anything moved.

### Copying a document into another folder

Open the document's actions, then **Copy to…**. Choose the folder that receives
the copy: in the same space, or in another space of your organization (a project,
your personal space…) where you have the **Editor** role. Being able to read the
original is enough: a member can copy a team document into their own space.

- The copy is a new document. The original stays where it is, and changing or
  deleting one does not affect the other.
- If the folder already holds a document with the same name, the copy gets a
  number, for example **Report (2).pdf**. The confirmation message gives the name
  it received.
- The copy is analysed like a document you uploaded, with the same setting as the
  original. An agent can use it once the analysis is done.
- It counts against the storage of the space that receives it.

### Adding a new version of a document

Open the document's actions, then **Manage versions**. Drop the new file: it replaces
the document's content, and the document stays the same document. Its name, its
folder and what cited it (a process, a conversation, a wiki page) do not change.

- The new version keeps the file type (**.pdf**, **.docx**…).
- It is analysed like a document you uploaded. Until the analysis is done, agents
  use the previous version; if the analysis fails, nothing changes.
- Previous versions stay in the list for the space's retention period (one week,
  unless set otherwise): you can **download** or **restore** them. Restoring a
  version adds it as the newest version: nothing is erased.
- Only the current version counts against the space's storage.
- You can add a version while the document is still being analysed, for
  example to correct a file you just uploaded: the analysis under way stops and
  the new version is analysed instead. Search never shows the old content.
- If the document's analysis failed, add a corrected version: it is analysed the
  same way, with nothing else to start.
- Versions are added one at a time. A document filled by a knowledge base is
  updated from its source.

The **Added by** column shows who added each document. When an agent filed it
with a person's approval, it says so: for example **Alice via Legal
assistant**.

## How an agent reads your documents

This behaviour explains the shape of the answers. The choice is not yours: the
agent decides from your request.

- **Search** — finds the most relevant passages and answers from them. Fast, and
  the right reflex for "what do we know about X?". It only surfaces what it
  judges relevant, so **it can miss things**.
- **Read** - retrieves converted document text in portions. Conversion or OCR
  may lose details; these portions are not PDF pages.
- **Summarize** - produces a short overview of the main points, deliberately
  leaving out some details.
- **Extract** - looks for the requested information across text portions, then
  combines and deduplicates the matches. This does not guarantee finding every
  item or counting every occurrence. A failed portion fails the request rather
  than reporting no matches. Above the size limit, only the beginning and end
  are processed; a warning accompanies the result even when it is empty.

Three requests on the same **maintenance contract** show the difference:

| Request                                            | Expected result                                                   |
| -------------------------------------------------- | ----------------------------------------------------------------- |
| "Quote the termination clause."                    | The passage's wording in the converted text.                      |
| "Summarize this contract in two sentences."        | An overview of the main points, leaving out details.              |
| "List deadlines, actions and responsible parties." | A structured list of the items found, with any processing limits. |

Describe your need: the agent selects the tool. The **Attachments** and **Space
documents** packs already group these tools; **Advanced** lets you configure
them separately. Confirmation before summary or extraction is enabled by
default and can be configured on the agent.

A document never used? See
[Common problems](/help/en/troubleshooting/common-problems).

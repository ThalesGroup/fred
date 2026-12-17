# Document Processing Guide (Fast / Medium / Rich + Fast Attachments)

This guide documents the current processing architecture in Knowledge Flow, with emphasis on:

- profile-driven ingestion (`fast`, `medium`, `rich`)
- attachment fast path behavior
- unstructured status
- Docker/runtime dependencies
- offline and air-gapped constraints

It reflects the current code and config layout where processors are configured under:
`processing.profiles.<profile>.input_processors`

Legacy root `input_processors` is no longer supported.

---

## 1) Processing Architecture

There are two distinct ingestion paths:

1. Library ingestion (full pipeline)

- Endpoints like `/upload-process-documents`
- Uses `IngestionProcessingProfile` (`fast` / `medium` / `rich`)
- Selects processors from `processing.profiles.<profile>.input_processors`
- Then runs output processors (chunking, embeddings, vector store, optional summary)

2. Attachment fast path (chat attachments)

- Endpoints `/fast/text` and `/fast/ingest`
- Uses `BaseFastTextProcessor` adapters
- Designed for quick extraction + scoped vectorization
- Separate registry via `attachment_processors` (optional) or built-in fallback map

---

## 2) Current Profile Matrix (Library Ingestion)

Current production and worker templates define:

- `default_profile: fast`
- `generate_summary: false` in all profiles

### Fast

- PDF: `lite_pdf_to_md_processor.LitePdfMarkdownProcessor` (pypdf, no OCR)
- DOCX: `DocxMarkdownProcessor`
- PPTX: `PptxMarkdownProcessor`
- Plus CSV/TXT/MD/XLSM/JSONL processors
- Direct image files: `ImageProcessor` in every profile
- `process_images: false` for images embedded in PDFs
- `do_ocr: false`, `do_table_structure: false`

### Medium

- PDF: `PdfMarkdownProcessor` (Docling) with OCR/table AI disabled by config
- DOCX/PPTX same as above
- `process_images: false`

### Rich

- PDF: `PdfMarkdownProcessor` (Docling) with OCR/table AI enabled
- DOCX/PPTX same as above
- `process_images: true` (image descriptions via configured vision model)

### Mail files (all profiles)

- `.msg` and `.eml`: `EmailMarkdownProcessor`, the same in every profile; chat attachments use `FastEmailProcessor` with the same layout. Document attachments inside a mail are read with the fast text processors in every profile.
- The markdown holds a From / To / Cc / Date / Subject header, the body (plain text preferred, otherwise sanitised HTML) and the attachment names, followed by supported document attachment text; Bcc is never ingested.
- Files over 25 MB are refused before parsing; the library body is capped at 1,000,000 characters. Encrypted (S/MIME, IRM) mails fail permanently. Mails with detached signatures (`multipart/signed`) are ingested; opaque S/MIME signatures (`signed-data`, including `.p7m`) are not supported and fail permanently with an explicit message.

Note:

- Even in `medium`, PDF uses `PdfMarkdownProcessor` in production templates.
- If you want fully lightweight DOCX/PPTX for library ingestion too, you can switch class paths to:
  - `LiteDocxMarkdownProcessor`
  - `LitePptxMarkdownProcessor`
    They implement the same `BaseMarkdownProcessor` contract.

---

## 3) Attachment Fast Path Registry (Current Behavior)

If `attachment_processors` is not configured, built-in fallback is:

- `.pdf` -> `FastLitePdfProcessor`
- `.docx` -> `FastLiteDocxProcessor`
- `.pptx` -> `FastLitePptxProcessor`
- `.csv` -> `FastLiteCsvProcessor`
- Direct PNG/JPEG/GIF/BMP/SVG/WEBP/ICO images -> `FastLiteImageProcessor`

Direct image uploads to Resources and chat attachments share bounded PNG preparation,
SVG facts/rendering and the detailed vision prompt. Their description is capped at
6,000 characters. Without a usable vision result, the indexed text explicitly says
the visual content is unknown. Existing Resources images need manual reindexing to
receive the new description; embedded document images keep their profile behavior.

Important:

- Wildcard fallback to unstructured is intentionally disabled.
- Unsupported suffix now fails fast with clear error:
  `No fast text processor configured for '.ext'`

This is deliberate to avoid silently routing unsupported formats to heavier/less reliable behavior.

---

## 4) Unstructured Status

Current status:

- `FastUnstructuredTextProcessingProcessor` has been removed because it is unreliable and brings in criticzal security breaches.

---

## 5) Processor Dependency Matrix

| Processor                                           | Typical Path                        | External Binaries                                         | Model/Network Risk                                                           |
| :-------------------------------------------------- | :---------------------------------- | :-------------------------------------------------------- | :--------------------------------------------------------------------------- |
| `LitePdfMarkdownProcessor` / `FastLitePdfProcessor` | Fast profile PDF + fast attachments | None required                                             | Low (no OCR model download path)                                             |
| `PdfMarkdownProcessor` (Docling)                    | Medium/Rich PDF                     | None strictly required by processor itself                | Medium/High if OCR/table/image options enabled and models are not pre-cached |
| `DocxMarkdownProcessor`                             | All profiles DOCX (default)         | `pandoc` required, `emf2svg-conv` needed for `.emf` -> `.svg` | Low (no LLM/model downloads)                                                 |
| `PptxMarkdownProcessor`                             | All profiles PPTX (default)         | None                                                      | Low                                                                          |
| `LiteDocxToMd`/`FastLiteDocxProcessor`              | Fast attachment DOCX                | None                                                      | Low                                                                          |
| `LitePptxToMd`/`FastLitePptxProcessor`              | Fast attachment PPTX                | None                                                      | Low                                                                          |
| `FastLiteCsvProcessor`                              | Fast attachment CSV                 | None                                                      | Low                                                                          |
| `EmailMarkdownProcessor` / `FastEmailProcessor`     | All profiles + attachments MSG/EML  | None                                                      | None (no remote content is fetched)                                          |

Additional runtime/model dependencies:

- Cross-encoder reranker may download from Hugging Face unless configured offline.
- The configured vision model describes direct image uploads in Resources and chat, independently of `process_images`. The latter controls embedded PDF image descriptions in the rich profile.
- Chat/embedding/vision providers pointing to external APIs (e.g. OpenAI) require network access.

---

## 6) Docker Dependencies: What You Really Need

### Required for current default processors

- `pandoc` (DOCX heavy processor)
- `emf2svg-conv` (DOCX EMF conversion support)
- Python deps for lite/heavy processors (already in environment)

---

## 7) Offline / Air-Gapped Hardening Checklist

1. Use profile-based config only

- Keep processors under `processing.profiles.<profile>.input_processors`
- Do not use legacy root `input_processors`

2. Prefer deterministic lightweight paths where possible

- `fast` profile for ingestion
- fast attachment map with explicit suffixes
- CSV ingestion passes only DuckDB-native UTF-8, UTF-16, and Latin-1 sources
  directly to DuckDB. Other detected encodings, including Windows-1252, are
  transcoded to UTF-8 before the first DuckDB read, so offline deployments do
  not trigger an encoding-extension download.
- Plain-text and Markdown inputs (corpus and chat attachments) are decoded as
  UTF-8 (BOM stripped), then Windows-1252, then Latin-1, with newlines
  normalised, so legacy Windows files keep their accents.

3. Control Docling model-dependent features

- Set per-profile PDF flags explicitly:
  - `do_ocr: false`
  - `do_table_structure: false`
- Keep `process_images: false` if no vision model is available offline

4. Handle cross-encoder offline

- Configure:
  - `crossencoder_model.settings.online: false`
  - `crossencoder_model.settings.local_path: <preloaded path>`
- Pre-bake model artifacts into image or mounted volume

5. Ensure model/provider availability

- If using OpenAI endpoints, offline operation is not possible
- For offline operation, use local/self-hosted providers and preloaded model assets

6. Preload tokenization/cache assets during build

- Keep tiktoken/crossencoder pre-download steps in image build when running without internet

7. Audio transcription and chat dictation need no extra offline setup

- The Whisper model (`Systran/faster-whisper-base`) is pre-baked into the
  knowledge-flow prod image Hugging Face hub cache at build time
  (`WHISPER_MODEL_SIZE=base` in `dockerfiles/Dockerfile-prod`)
- `AudioProcessor` requests the same `WHISPER_MODEL_SIZE` at runtime and loads it
  with `local_files_only=True` first, so an air-gapped runtime
  (`HF_HUB_OFFLINE=1`) never reaches the network for a model it already has
- The hub-download fallback only runs when that local load fails; under
  `HF_HUB_OFFLINE=1` it fails fast rather than hanging on the network

---

## 8) Recommended Configuration Snippets

### A) Explicit attachment fast map (no wildcard)

```yaml
attachment_processors:
  - suffix: ".pdf"
    class_path: knowledge_flow_backend.core.processors.input.fast_text_processor.fast_lite_pdf_processor.FastLitePdfProcessor
  - suffix: ".docx"
    class_path: knowledge_flow_backend.core.processors.input.fast_text_processor.fast_lite_docx_processor.FastLiteDocxProcessor
  - suffix: ".pptx"
    class_path: knowledge_flow_backend.core.processors.input.fast_text_processor.fast_lite_pptx_processor.FastLitePptxProcessor
  - suffix: ".csv"
    class_path: knowledge_flow_backend.core.processors.input.fast_text_processor.fast_lite_csv_processor.FastLiteCsvProcessor
```

### B) Offline-safe PDF profile defaults

```yaml
processing:
  default_profile: fast
  profiles:
    fast:
      process_images: false
      pdf:
        do_ocr: false
        do_table_structure: false
```

---

## 9) Troubleshooting

### Unsupported attachment extension

Symptom:

- 400 error with message:
  `No fast text processor configured for '.ext'`

Action:

- Add suffix mapping in `attachment_processors`, or use supported suffixes.

### DOCX conversion fails

Symptom examples:

- invalid DOCX zip
- pandoc conversion error
- `FileNotFoundError: [Errno 2] No such file or directory: 'pandoc'`
- EMF image not converted

Action:

1. Validate file is a real DOCX archive.
2. Ensure `pandoc` is on PATH. The processor shells out to it by name; in the
   images it is apt-installed, and locally it comes from the `pypandoc-binary`
   dependency as `.venv/bin/pandoc`. The project Makefile prepends `.venv/bin`
   to PATH, so `make run-worker` / `make run` after `make dev` is enough — a
   worker started outside `make` without activating the venv will raise the
   `FileNotFoundError` above even though the binary is installed.
3. Ensure `emf2svg-conv` is installed if EMF media is expected.

### Unexpected model/network calls in offline setup

Action:

1. Check profile flags (`do_ocr`, `do_table_structure`, `process_images`).
2. Check model providers (chat/embedding/vision).
3. Ensure cross-encoder is configured for offline local path.

### Optional PDF engine

The advanced PDF extractor defaults to Docling. Fast PDF and attachment
extraction use pypdf; PPTX slide rendering uses PDFium in a separate process
per deck. Selecting PyMuPDF requires both the optional package/image and an
explicit processor configuration. See the [installation guide](../../../apps/knowledge-flow-backend/README.md#optional-pymupdf-processing).

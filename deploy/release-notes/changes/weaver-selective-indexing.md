---
schema: 1
title: "Restore only consumed files during document indexing"
impact: minor
configuration: none
configuration_reason: "The worker reuses its configured artifact bucket, credentials, limits and processing profiles; no environment variable, chart or SQL schema changes."
---
## Applicability

Weaver document indexing, including conversation attachments. Port source: Swift
[#3927](https://github.com/ThalesGroup/fred/pull/3927), implementing
[#3925](https://github.com/ThalesGroup/fred/issues/3925), pinned at
`2adee997f50559abbf6c0090522569d9557133af`.

## Prerequisites

Use the existing artifact bucket and worker credentials. For restricted S3
policies, verify and, if necessary, extend the existing policy before deployment:
`s3:GetObject` on predecessor objects and `s3:PutObject` on the
new generation, including server-side copy and multipart create/part/complete
operations. Failed multipart copies also require `s3:AbortMultipartUpload` on the
destination. The S3-compatible service must support these operations; the worker
uses the installed Minio client, including multipart copy above 5 GiB.

## Configuration

No configuration, credential rotation or schema change is introduced. Existing
artifact-count, output-byte and temporary-workspace limits remain enforced.

## Upgrade

Deploy the worker normally. Indexing downloads its policy, selected text and
consumed sidecars; only CSV indexing downloads the original. Other previews,
media and workbook Parquet objects are copied within S3 into the new generation.
Its complete manifest remains independent of the predecessor. Extraction and
previously published documents are unchanged; there is no backfill.

## Validation

On the developer-owned deployment, index a document with media, an Office file,
a workbook and a CSV. Confirm original/native previews, media, workbook queries
and the regenerated CSV preview still work; observe that indexing downloads only
its consumed inputs. Retry on another worker and verify published reads remain
valid after normal predecessor cleanup. A failed or uncertain copy must not
publish a partial manifest or release its pending write receipt for cleanup.

Local tests cover real CSV/workbook processors, selective staging, copied bytes,
retry, concurrency, receipt uncertainty and Minio's multipart dispatch. Remote
storage and Control Plane transport are doubled; these checks do not establish
k3d or integration-platform reception or measured transfer savings.

## Rollback

Use the normal worker rollback procedure. No schema or object rewrite is needed:
published generations retain the existing complete manifest contract. Do not
manually acknowledge uncertain writes or bypass the existing cleanup fences.

## Limitations

Control Plane still verifies every destination object's size and hash before
publication. This reduces worker downloads and temporary files, not the complete
publication verification or retained storage footprint. An uncertain multipart
outcome remains pending under the existing write lifecycle.

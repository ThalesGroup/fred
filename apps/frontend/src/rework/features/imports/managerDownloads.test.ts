// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({
  actor: "one",
  saved: vi.fn(),
  fresh: vi.fn(),
  files: [] as { filename: string; fetchBlob: () => Promise<Blob> }[],
}));
vi.mock("./managerImportRun", () => ({ managerActor: () => h.actor }));
vi.mock("../../../security/KeycloakService", () => ({
  KeyCloakService: { ensureFreshToken: h.fresh, GetToken: () => "test-token" },
}));
vi.mock("../../../common/platformAccess", () => ({ handlePlatformAccessResponse: vi.fn() }));
vi.mock("../../../utils/downloadUtils", () => ({
  downloadManyAsZip: async (files: typeof h.files, _name: string, signal: AbortSignal, active: () => void) => {
    h.files = files;
    for (const file of files) {
      await file.fetchBlob();
      signal.throwIfAborted();
      active();
    }
    active();
    h.saved();
  },
}));
import { downloadManagerDocument, downloadManagerDocuments, MAX_DOWNLOAD_BYTES } from "./managerDocuments";
const document = { id: "one", name: "one.txt", size: 2 };
beforeEach(() => {
  h.actor = "one";
  h.saved.mockClear();
  h.fresh.mockReset().mockResolvedValue(undefined);
  vi.stubGlobal(
    "fetch",
    vi.fn().mockImplementation(() => Promise.resolve(new Response("ok", { headers: { "content-length": "2" } }))),
  );
});
afterEach(() => vi.unstubAllGlobals());
it("uses authorized CP originals, serial token renewal, exact bytes and one shared download slot", async () => {
  const files = [
    { document, filename: "root/one.txt" },
    { document: { ...document, id: "two" }, filename: "two.txt" },
  ];
  const pending = downloadManagerDocuments(files);
  await expect(downloadManagerDocument(document)).rejects.toThrow("download_busy");
  await pending;
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch).toHaveBeenNthCalledWith(
    1,
    "/control-plane/v1/documents/one/content",
    expect.objectContaining({ cache: "no-store", redirect: "error", headers: { Authorization: "Bearer test-token" } }),
  );
  expect(h.saved).toHaveBeenCalledOnce();
  expect(h.fresh).toHaveBeenCalledTimes(2);
  expect(h.files.map((f) => f.filename)).toEqual(["root/one.txt", "two.txt"]);
});
it("rejects aggregate size before fetching", async () => {
  await expect(
    downloadManagerDocuments([
      { document: { ...document, size: MAX_DOWNLOAD_BYTES }, filename: "a" },
      { document, filename: "b" },
    ]),
  ).rejects.toThrow("file_too_large");
  expect(fetch).not.toHaveBeenCalled();
  expect(h.saved).not.toHaveBeenCalled();
});
it.each([0, 1, 3])("rejects a response of %s bytes despite an expected Content-Length", async (size) => {
  vi.mocked(fetch).mockResolvedValue(new Response("x".repeat(size), { headers: { "content-length": "2" } }));
  await expect(downloadManagerDocument(document)).rejects.toThrow("download_integrity_failure");
  expect(h.saved).not.toHaveBeenCalled();
});
it.each([403, 404, 500])("never publishes a partial ZIP after HTTP %s", async (status) => {
  vi.mocked(fetch)
    .mockResolvedValueOnce(new Response("ok", { headers: { "content-length": "2" } }))
    .mockResolvedValueOnce(new Response("", { status }));
  await expect(
    downloadManagerDocuments([
      { document, filename: "a" },
      { document, filename: "b" },
    ]),
  ).rejects.toThrow(`download_failed_${status}`);
  expect(h.saved).not.toHaveBeenCalled();
});
it("stops after account changes during renewal and releases the global slot", async () => {
  h.fresh.mockImplementationOnce(async () => {
    h.actor = "two";
  });
  await expect(downloadManagerDocument(document)).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
  await downloadManagerDocument(document);
  expect(h.saved).toHaveBeenCalledOnce();
});
it("stops after account changes during streaming, before saving or fetching another file", async () => {
  vi.mocked(fetch).mockImplementationOnce(async () => {
    h.actor = "two";
    return new Response("ok", { headers: { "content-length": "2" } });
  });
  await expect(
    downloadManagerDocuments([
      { document, filename: "a" },
      { document, filename: "b" },
    ]),
  ).rejects.toThrow();
  expect(fetch).toHaveBeenCalledOnce();
  expect(h.saved).not.toHaveBeenCalled();
});
it("honors a cancelled view and kept-version paths", async () => {
  const controller = new AbortController();
  controller.abort();
  await expect(downloadManagerDocuments([{ document, filename: "a" }], controller.signal)).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
  await downloadManagerDocument(document, "version/id");
  expect(fetch).toHaveBeenCalledWith(
    "/control-plane/v1/documents/one/versions/version%2Fid/content",
    expect.anything(),
  );
});

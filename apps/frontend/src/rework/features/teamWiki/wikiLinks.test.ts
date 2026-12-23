// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import type { WikiPageSummary } from "../../../slices/controlPlane/controlPlaneOpenApi";
import { wikiLinkTarget } from "./wikiLinks";

const pages = [{ slug: "same-title" }] as WikiPageSummary[];
describe("published Wiki source links", () => {
  it.each(["same-title", "./same-title.md", "/team/acme/wiki/same-title"])("resolves %s in its source", (href) => {
    expect(wikiLinkTarget(href, "acme", pages, "/")).toEqual({ slug: "same-title", hash: "" });
  });
  it.each([
    "same-title#section",
    "./same-title.md#section",
    "/team/acme/wiki/same-title#section",
    "/fred/team/acme/wiki/same-title#section",
  ])("keeps a prefixed source link and its fragment: %s", (href) => {
    expect(wikiLinkTarget(href, "acme", pages, "/fred")).toEqual({ slug: "same-title", hash: "#section" });
  });
  it.each([
    "/team/bid/wiki/same-title",
    "/fred/team/bid/wiki/same-title#section",
    "https://example.com/fred/team/acme/wiki/same-title#section",
    "https://example.com/same-title",
    "//example.com/same-title",
    "missing",
    "#section",
    "%zz",
  ])("does not reinterpret %s as a source page", (href) => {
    expect(wikiLinkTarget(href, "acme", pages, "/fred")).toBeNull();
  });
});

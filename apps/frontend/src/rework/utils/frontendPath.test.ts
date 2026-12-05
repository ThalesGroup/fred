import { describe, expect, it } from "vitest";
import { buildFrontendPath, isSafeRootPath, resolveSourceHref } from "./frontendPath";

describe("source paths outside React Router", () => {
  it.each(["/", "/fred", "/fred/", "/documents", "/team"])("resolves source namespaces with basename %s", (base) => {
    const prefix = base === "/" ? "" : base.replace(/\/$/, "");
    for (const path of ["/team/space/wiki/page?revision=1#section", "/documents/doc?title=Report"]) {
      expect(resolveSourceHref(path, base)).toBe(prefix + path);
      expect(resolveSourceHref(prefix + path, base)).toBe(prefix + path);
    }
    expect(buildFrontendPath("/home", base)).toBe(prefix + "/home");
  });

  it.each([
    "https://example.com/team/s/wiki/p",
    "/control-plane/v1/documents/d/preview",
    "/knowledge-flow/v1/documents/d",
    "/fredish/team/s/wiki/p",
    "#section",
    "mailto:a@example.com",
  ])("leaves non-source target %s unchanged", (href) => {
    expect(resolveSourceHref(href, "/fred/")).toBe(href);
  });

  it.each(["//evil.test/x", "/\\evil.test/x", "/ /evil.test/x", "/\n/evil.test/x", "javascript:alert(1)"])(
    "does not accept unsafe root path %j",
    (href) => {
      expect(isSafeRootPath(href)).toBe(false);
    },
  );
});

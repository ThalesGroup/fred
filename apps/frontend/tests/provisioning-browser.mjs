// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// Real manager journey with unavailable non-migrated services and the complete Fred UI.
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium, expect as baseExpect } from "@playwright/test";
import JSZip from "jszip";
import { promptsJourney } from "./prompts-browser.mjs";
import { documentStorageJourney } from "./document-storage-browser.mjs";
import { assertAccountAtBottom, openSpace, spaceShortcuts, spaceSwitcher } from "./assert-app-layout.mjs";

const manager = process.env.CONTROL_PLANE_BROWSER_URL;
const realm = process.env.CONTROL_PLANE_BROWSER_REALM;
const bundle = process.env.CONTROL_PLANE_BROWSER_BUNDLE;
const port = Number(process.env.CONTROL_PLANE_BROWSER_PORT);
assert(manager && realm && bundle && port, "Run make test-browser in apps/control-plane to create isolated services");
for (const url of [manager, realm]) assert.equal(new URL(url).hostname, "127.0.0.1");
process.env.VITE_BACKEND_URL_CONTROL_PLANE = manager;
const { createServer } = await import("vite");
const server = await createServer({
  cacheDir: `node_modules/.vite-browser-${port}`,
  server: {
    host: "127.0.0.1",
    port,
    strictPort: true,
    proxy: {
      "/control-plane": {
        target: manager,
        configure(proxy) {
          // End upstream SSE too when a test page leaves or its browser closes.
          proxy.on("proxyReq", (upstream, _request, response) => {
            response.once("close", () => upstream.destroy());
          });
        },
      },
    },
  },
  logLevel: "error",
});
let browser;
const unavailableServices = [];
const pageErrors = [];
const assetFailures = [];
const origin = `http://127.0.0.1:${port}`;
const expect = baseExpect.configure({ timeout: 60_000 });

async function login(username, password, path = "/admin/provisioning") {
  const context = await browser.newContext({ locale: "en", viewport: { width: 1280, height: 900 } });
  context.setDefaultTimeout(30_000);
  await context.route(/\/(knowledge-flow|fred-agents|agentic-backend|runtime)\/v1\//, async (route) => {
    unavailableServices.push(new URL(route.request().url()).pathname);
    await route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({ detail: "Service unavailable in manager fixture" }),
    });
  });
  if (username === "root")
    await context.route("**/control-plane/v1/frontend/config", (route) => route.abort(), { times: 1 });
  const page = await context.newPage();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("requestfailed", (request) => {
    if (request.resourceType() === "script")
      assetFailures.push({ path: new URL(request.url()).pathname, error: request.failure()?.errorText });
  });
  let bearer;
  page.on("request", (request) => {
    if (request.url() === `${origin}/control-plane/v1/me/onboarding`) bearer = request.headers().authorization;
  });
  await page.goto(origin + path);
  if (username === "root") {
    await expect(page.getByRole("alert")).toContainText("Unable to load your access");
    await page.getByRole("button", { name: "Reload", exact: true }).click();
  }
  await page.locator("#username").fill(username);
  await page.locator("#password").fill(password);
  await page.locator("#kc-login").click();
  await expect.poll(() => bearer).toMatch(/^Bearer /);
  const before = await get(context, bearer, "/me/onboarding");
  assert.equal(before.acceptance, null, "Import must not accept terms for anyone");
  const denied = await context.request.get(`${origin}/control-plane/v1/me/spaces`, {
    headers: { Authorization: bearer },
  });
  assert.equal(denied.status(), 403);
  if (username === "root") {
    // Fresh installations show bootstrap before personal consent on every route.
    for (const accountPath of ["/settings", "/gcu", "/gdpr", "/release-notes"]) {
      await page.goto(origin + accountPath);
      await expect(page.getByLabel("Bootstrap secret", { exact: false })).toBeVisible();
      await page.getByRole("button", { name: /'s account$/ }).click();
      await expect(page.getByRole("menuitem", { name: "Profile", exact: true })).toHaveCount(0);
      await page.keyboard.press("Escape");
    }
    await page.goto(origin + path);
    await expect(page.getByLabel("Bootstrap secret", { exact: false })).toBeVisible();
    // Logout before consent must not imply acceptance when the person returns.
    await logout(page);
    await page.locator("#username").fill(username);
    await page.locator("#password").fill(password);
    await page.locator("#kc-login").click();
    await page.goto(origin + "/settings");
    await expect(page.getByLabel("Bootstrap secret", { exact: false })).toBeVisible();
    await page.goto(origin + path);
    const secret = page.getByLabel("Bootstrap secret", { exact: false });
    await secret.fill("wrong-but-long-enough");
    await page.getByRole("button", { name: "Become platform administrator", exact: true }).click();
    await expect(page.getByText("This bootstrap secret is not valid. Please try again.")).toBeVisible();
    await expect(secret).toHaveValue("");
    await secret.fill(process.env.CONTROL_PLANE_TEST_BOOTSTRAP_TOKEN);
    await page.getByRole("button", { name: "Become platform administrator", exact: true }).click();
    await expect(page.getByText("You are now the platform administrator, root.")).toBeVisible();
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await acceptTerms(page);
    await expect(page.getByRole("heading", { name: "Organizations", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Home", exact: true })).toHaveCount(0);
    assert.deepEqual(await get(context, bearer, "/me/spaces"), []);
    await page.getByRole("link", { name: "Provisioning", exact: true }).click();
  }
  if (username !== "root") await acceptTerms(page);
  if (process.env.CONTROL_PLANE_BROWSER_PROMPTS_ONLY !== "1") {
    await expect(page).toHaveURL(origin + (username === "root" ? "/admin/provisioning" : path));
    await expect(page.getByRole("heading", path === "/home" ? { level: 1 } : { name: "Provisioning" })).toBeVisible();
  }
  return { context, page, bearer };
}

async function logout(page) {
  const trigger = page.getByRole("button", { name: /'s account$/ });
  await trigger.focus();
  await page.keyboard.press("Enter");
  const disconnect = page.getByRole("menuitem", { name: "Disconnect", exact: true });
  await expect(page.getByRole("menuitem").first()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menuitem").first()).toBeFocused();
  await page.keyboard.press("End");
  await expect(disconnect).toBeFocused();
  await page.keyboard.press("Enter");
}

async function assertPreservedNavigation(page) {
  const navigation = page.locator("[data-nav-panel]");
  await expect(navigation).toBeVisible();
  await expect(navigation.getByRole("link", { name: "Marketplace", exact: true })).toBeVisible();
  await expect(navigation.getByRole("link", { name: "Home", exact: true })).toBeVisible();
  for (const path of [
    "/team/unknown/resources",
    "/team/unknown/agents",
    "/team/unknown/prompts",
    "/marketplace/teams",
  ]) {
    await page.goto(origin + path);
    await expect(page).toHaveURL(origin + path);
  }
  await page.goto(origin + "/home");
}

async function acceptTerms(page) {
  const accept = page.getByRole("button", { name: "Accept the TOS", exact: true });
  await expect(accept).toBeVisible();
  await page.locator('[class*="gcuEnd"]').scrollIntoViewIfNeeded();
  await expect(accept).toBeEnabled();
  await accept.click();
  await expect(accept).toHaveCount(0);
}

// A click updates the UI optimistically; reload only after the real write is acknowledged.
async function savePreference(page, patch, action) {
  const [response] = await Promise.all([
    page.waitForResponse((response) => {
      const request = response.request();
      return (
        response.url() === `${origin}/control-plane/v1/users/me/preferences` &&
        request.method() === "PATCH" &&
        Object.entries(patch).every(([key, value]) => request.postDataJSON()[key] === value)
      );
    }),
    action(),
  ]);
  assert.equal(response.status(), 200);
  const saved = await response.json();
  for (const [key, value] of Object.entries(patch)) assert.equal(saved[key], value);
}

// Uses the real shared screens and preferences, preserving governance state.
async function assertAccountPages({ page, context, bearer }, owner) {
  // Back to the app resumes the member's last visited space; platform owners return to administration.
  const resumed = owner ? origin + "/admin/organizations" : page.url();
  const consentBefore = await get(context, bearer, "/me/onboarding");
  const spacesBefore = await get(context, bearer, "/me/spaces");
  let consentWrites = 0;
  const trackConsent = (request) => {
    if (request.url() === `${origin}/control-plane/v1/gcu` && request.method() === "POST") consentWrites++;
  };
  page.on("request", trackConsent);
  const viewport = page.viewportSize();
  await page.setViewportSize({ width: 1280, height: 900 });
  await assertAccountAtBottom(page);
  const trigger = page.getByRole("button", { name: /'s account$/ });
  await trigger.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menuitem", { name: "Profile", exact: true })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(origin + "/settings");
  await expect(page.getByText("Your profile", { exact: true })).toBeVisible();
  await expect(page.getByText(owner ? "Root Admin" : "Test Editor", { exact: true })).toBeVisible();
  await expect(page.getByText(owner ? "root@example.com" : "editor@tests.example", { exact: true })).toBeVisible();
  if (!owner) await expect(page.getByText("root@example.com", { exact: true })).toHaveCount(0);
  const access = page.getByRole("region", { name: "My roles and spaces", exact: true });
  const roles = access.getByText(/^Platform roles:/);
  await expect(roles).toBeVisible();
  if (owner) {
    await expect(access.getByText("Platform admin", { exact: true })).toBeVisible();
  } else {
    await expect(roles).toHaveText("Platform roles: None");
    await expect(page.getByText("Platform admin", { exact: true })).toHaveCount(0);
    await expect(access.getByText(/^Organization\s*:\s*Test Organization$/)).toBeVisible();
  }
  await expect(page.getByText("Profile picture", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "UI theme", exact: true }).click();
  await savePreference(page, { ui_theme_id: "cloud" }, () =>
    page.getByRole("option", { name: "Cloud", exact: true }).click(),
  );
  await page.reload();
  await expect(page.getByRole("button", { name: "UI theme", exact: true })).toContainText("Cloud");
  await expect(page.locator("html")).toHaveAttribute("data-ui-theme", "cloud");
  await savePreference(page, { theme_mode: "dark" }, () =>
    page.getByRole("radio", { name: "Dark", exact: true }).click(),
  );
  await page.reload();
  await expect(page.getByRole("radio", { name: "Dark", exact: true })).toBeChecked();
  await savePreference(page, { language: "fr" }, () =>
    page.getByRole("radio", { name: "French", exact: true }).click(),
  );
  await page.reload();
  await expect(page.getByText("Votre profil", { exact: true })).toBeVisible();
  await savePreference(page, { language: "en" }, () =>
    page.getByRole("radio", { name: "Anglais", exact: true }).click(),
  );
  await expect(page.getByText("Your profile", { exact: true })).toBeVisible();
  await mkdir("target", { recursive: true });
  await page.screenshot({ path: `target/account-${owner ? "owner" : "member"}.png`, fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  assert(await page.locator("body").evaluate((node) => node.scrollWidth <= node.clientWidth));
  await page.screenshot({ path: `target/account-${owner ? "owner" : "member"}-narrow.png`, fullPage: true });
  await savePreference(page, { theme_mode: "light" }, () =>
    page.getByRole("radio", { name: "Light", exact: true }).click(),
  );
  await page.reload();
  await expect(page.getByRole("radio", { name: "Light", exact: true })).toBeChecked();
  await page.screenshot({ path: `target/account-${owner ? "owner" : "member"}-light.png`, fullPage: true });

  for (const path of ["/gcu", "/gdpr", "/release-notes"]) {
    await page.goto(origin + "/settings");
    await page.locator(`a[href="${path}"]`).click();
    await expect(page).toHaveURL(origin + path);
    await page.reload(); // Direct URLs retain the same admitted page.
    await expect(page).toHaveURL(origin + path);
    await expect(page.getByRole("button", { name: "Accept the TOS", exact: true })).toHaveCount(0);
    if (path === "/release-notes") {
      const build = page.getByRole("region", { name: "Build", exact: true });
      await expect(build.getByRole("button", { name: "Copy build information", exact: true })).toBeVisible();
      await expect(build.locator("dt")).toHaveText(["Branch", "Commit", "Build date (UTC)"]);
    } else {
      await expect(page.locator('[class*="gcuContent"], [class*="gdprContent"]')).toContainText(/\S/);
      if (path === "/gdpr") await expect(page.getByText("Privacy information", { exact: true })).toBeVisible();
    }
    assert(await page.locator("body").evaluate((node) => node.scrollWidth <= node.clientWidth));
    await page.screenshot({
      path: `target/account-${owner ? "owner" : "member"}-${path.slice(1)}-narrow.png`,
      fullPage: true,
    });
    await page.getByRole("button", { name: path === "/release-notes" ? "Back" : "Back to app", exact: true }).click();
    await expect(page).toHaveURL(resumed);
  }
  // Build information is bundled; this page must no longer depend on legacy Markdown.
  const missingNotes = /\/release\.md$/;
  let legacyNotesRequests = 0;
  await page.route(missingNotes, (route) => {
    legacyNotesRequests++;
    return route.fulfill({ status: 404, body: "" });
  });
  await page.goto(origin + "/release-notes");
  await expect(page.getByRole("region", { name: "Build", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Copy build information", exact: true })).toBeVisible();
  assert.equal(legacyNotesRequests, 0);
  await page.unroute(missingNotes);
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(page).toHaveURL(resumed);
  assert.deepEqual(await get(context, bearer, "/me/onboarding"), consentBefore);
  assert.deepEqual(await get(context, bearer, "/me/spaces"), spacesBefore);
  assert.equal(consentWrites, 0, "Consultation must not accept terms again");
  page.off("request", trackConsent);
  await page.setViewportSize(viewport);
}

async function importFile(page, file, expectedStatus = 200) {
  await page.locator('input[type="file"]').setInputFiles(file);
  const response = page.waitForResponse((r) => r.url() === `${origin}/control-plane/v1/import-export/import`);
  await page.getByRole("button", { name: "Import the bundle", exact: true }).click();
  const result = await response;
  assert.equal(result.status(), expectedStatus);
  const body = await result.json();
  if (expectedStatus === 200) {
    await expect(page.getByRole("heading", { name: "Import completed" })).toBeVisible();
    const counts = await page.locator("dl dd").allTextContents();
    assert.deepEqual(counts.map(Number), [
      body.identities_resolved,
      body.identities_created,
      body.spaces_reconciled,
      body.grants_acknowledged,
      body.skills_created,
      body.skills_kept,
      body.prompts_created,
      body.prompts_kept,
    ]);
  } else {
    await expect(page.getByRole("alert")).toContainText("The import did not complete successfully.");
    await expect(page.getByRole("heading", { name: "Import completed" })).toHaveCount(0);
  }
  return body;
}

async function get(context, bearer, path) {
  const response = await context.request.get(`${origin}/control-plane/v1${path}`, {
    headers: { Authorization: bearer },
  });
  assert.equal(response.status(), 200);
  return response.json();
}

try {
  await server.listen();
  await server.warmupRequest("/src/common/router.tsx");
  await server.waitForRequestsIdle();
  browser = await chromium.launch({ headless: true });
  const root = await login("root", "it-root", "/admin");
  if (process.env.CONTROL_PLANE_BROWSER_PROMPTS_ONLY === "1") {
    await promptsJourney({ login, root, origin, expect, importFile });
    assert.deepEqual(pageErrors, [], "Browser application errors");
  } else if (process.env.CONTROL_PLANE_BROWSER_DOCUMENTS_ONLY === "1") {
    await importFile(root.page, bundle);
    const teamOwner = await login("test.team-owner", "test-password", "/home");
    const opening = teamOwner.page.waitForResponse((r) => r.url().endsWith("/me/personal-space"));
    await openSpace(teamOwner.page, "My personal space");
    const opened = await opening;
    assert.equal(opened.status(), 201);
    const personal = await opened.json();
    await teamOwner.page.goto(`${origin}/team/${personal.id}/resources`);
    await documentStorageJourney({ ...teamOwner, origin, space: personal.id, expect });
    assert.deepEqual(pageErrors, [], "Browser application errors");
    console.log(
      "Manager document browser acceptance passed: original upload, lost acknowledgment, navigation, reload, conflict skip and identical download without processing services.",
    );
  } else {
    await expect(root.page.getByRole("link", { name: "Provisioning", exact: true })).toBeVisible();
    await expect(root.page.getByRole("link", { name: "Migration", exact: true })).toHaveCount(0);
    await assertAccountPages(root, true);
    await expect(root.page.getByRole("heading", { name: "Organizations", exact: true })).toBeVisible();
    await expect(root.page.getByRole("button", { name: "Home", exact: true })).toHaveCount(0);
    await root.page.goto(origin + "/marketplace");
    await expect(root.page).toHaveURL(origin + "/admin/organizations");
    await root.page.getByRole("link", { name: "Provisioning", exact: true }).click();
    await expect(root.page.getByRole("heading", { name: "Provisioning", exact: true })).toBeVisible();

    // Hold the actual outgoing request, assert pending controls, then allow it to
    // reach the real importer. No fabricated result can satisfy this assertion.
    let release;
    const held = new Promise((resolve) => {
      release = resolve;
    });
    let reached;
    const entering = new Promise((resolve) => {
      reached = resolve;
    });
    await root.page.route(
      "**/control-plane/v1/import-export/import",
      async (route) => {
        reached();
        await held;
        await route.continue();
      },
      { times: 1 },
    );
    const firstPromise = importFile(root.page, bundle);
    await entering;
    await expect(root.page.getByRole("button", { name: "Importing...", exact: true })).toBeDisabled();
    await expect(root.page.locator('input[type="file"]')).toBeDisabled();
    await expect(root.page.getByRole("heading", { name: "Import completed" })).toHaveCount(0);
    release();
    const first = await firstPromise;
    assert.equal(first.identities_resolved, 4);
    assert.equal(first.identities_created, 4);
    assert.equal(first.spaces_reconciled, 3);
    // Registry metadata needs its own platform role, not platform-admin inheritance.
    const registryDenied = await root.context.request.get(`${origin}/control-plane/v1/admin/teams`, {
      headers: { Authorization: root.bearer },
    });
    assert.equal(registryDenied.status(), 403);
    const rootIdentity = await get(root.context, root.bearer, "/me");
    const registryGrant = await root.context.request.put(
      `${origin}/control-plane/v1/users/${rootIdentity.user_id}/platform-roles/feature_manager`,
      { headers: { Authorization: root.bearer } },
    );
    assert.equal(registryGrant.status(), 204);
    // This journey creates its own project before checking project navigation.
    const projectFixture = new JSZip();
    for (const [name, value] of Object.entries({
      manifest: { format_version: 2, users_schema_version: 2, source_platform: "swift" },
      users: [{ username: "test.editor" }],
      organizations: [{ ref: "org", name: "Test Organization", roles: {} }],
      teams: [{ ref: "team", name: "Test Team", organization: "org", roles: {} }],
      projects: [{ ref: "project", name: "Test Project", team: "team", roles: { "test.editor": ["owner", "editor"] } }],
    }))
      projectFixture.file(`${name}.json`, JSON.stringify(value));
    await importFile(root.page, {
      name: "navigation-project.zip",
      mimeType: "application/zip",
      buffer: await projectFixture.generateAsync({ type: "nodebuffer" }),
    });
    const teamsBefore = await get(root.context, root.bearer, "/admin/teams");
    const grantsBefore = await get(root.context, root.bearer, "/users/platform-roles");
    const replay = await importFile(root.page, bundle);
    assert.equal(replay.identities_created, 0);
    assert.equal(replay.grants_acknowledged, first.grants_acknowledged);
    assert.deepEqual(await get(root.context, root.bearer, "/admin/teams"), teamsBefore);
    assert.deepEqual(await get(root.context, root.bearer, "/users/platform-roles"), grantsBefore);

    await mkdir("target", { recursive: true });
    await root.page.screenshot({ path: "target/provisioning-browser.png", fullPage: true });
    await root.page.setViewportSize({ width: 390, height: 844 });
    assert(await root.page.locator("main").evaluate((node) => node.scrollWidth <= node.clientWidth));
    await root.page.screenshot({ path: "target/provisioning-browser-narrow.png", fullPage: true });

    const legacy = new JSZip().file("manifest.json", JSON.stringify({ format_version: 1 })).file("users.json", "[]");
    const failure = await importFile(
      root.page,
      { name: "legacy.zip", mimeType: "application/zip", buffer: await legacy.generateAsync({ type: "nodebuffer" }) },
      422,
    );
    assert.equal(failure.detail, "not_yet_supported");
    await expect(root.page.getByRole("alert")).toContainText("This bundle format is not yet supported.");
    await expect(root.page.getByRole("alert")).toContainText("Some changes may already be applied.");
    assert.deepEqual(await get(root.context, root.bearer, "/admin/teams"), teamsBefore);

    assert.deepEqual(await get(root.context, root.bearer, "/me/spaces"), []);
    // Switch identities in the same browser, exercising logout and fresh Redux state.
    let editorBearer;
    root.page.on("request", (request) => {
      if (request.url() === `${origin}/control-plane/v1/me`) editorBearer = request.headers().authorization;
    });
    await logout(root.page);
    await root.page.locator("#username").fill("test.editor");
    await root.page.locator("#password").fill("test-password");
    await root.page.locator("#kc-login").click();
    // Leave the editor's consent pending; returning to root must not accept it.
    await expect(root.page.getByRole("button", { name: "Accept the TOS", exact: true })).toBeVisible();
    await logout(root.page);
    await root.page.locator("#username").fill("root");
    await root.page.locator("#password").fill("it-root");
    await root.page.locator("#kc-login").click();
    await root.page.goto(origin + "/home");
    await expect(root.page.getByRole("heading", { name: "Organizations", exact: true })).toBeVisible();
    await expect(root.page.getByRole("heading", { name: "Test Project", exact: true })).toHaveCount(0);
    await logout(root.page);
    await root.page.locator("#username").fill("test.editor");
    await root.page.locator("#password").fill("test-password");
    await root.page.locator("#kc-login").click();
    await acceptTerms(root.page);
    await root.page.getByRole("link", { name: "Home", exact: true }).click();
    await expect(root.page).toHaveURL(origin + "/home");
    await expect(root.page.getByRole("heading", { level: 1 })).toBeVisible();
    const editorShortcuts = await spaceShortcuts(root.page);
    // Plain organization membership exposes its resources through the team's workspace.
    await expect(editorShortcuts.getByRole("link", { name: "Test Organization", exact: true })).toHaveCount(0);
    await editorShortcuts.getByRole("button", { name: "My teams", exact: true }).click();
    await editorShortcuts.getByRole("link", { name: "Test Team", exact: true }).click();
    await expect(root.page).toHaveURL(/\/team\/[^/]+\/projects$/);
    const projectLink = root.page
      .getByRole("link")
      .filter({ has: root.page.getByText("Test Project", { exact: true }) });
    const projectHref = await projectLink.getAttribute("href");
    assert.match(projectHref, /^\/team\/[^/]+$/);
    await projectLink.click();
    await expect(root.page).toHaveURL(origin + projectHref + "/agents");
    await expect(root.page.getByRole("link", { name: "Prompts", exact: true })).toBeVisible();
    await expect(root.page.getByRole("link", { name: "Documents", exact: true })).toBeVisible();
    await root.page.screenshot({ path: "target/provisioning-spaces-narrow.png", fullPage: true });
    await root.page.setViewportSize({ width: 1280, height: 900 });
    await root.page.screenshot({ path: "target/provisioning-spaces.png", fullPage: true });
    const editor = { page: root.page, context: root.context, bearer: editorBearer };
    await assertAccountPages(editor, false);
    await assertPreservedNavigation(editor.page);
    await expect(editor.page.getByRole("button", { name: "Technical console", exact: true })).toHaveCount(0);
    await editor.page.goto(origin + "/admin/provisioning");
    await expect(editor.page.getByRole("alert")).toContainText("Provisioning requires a platform administrator role");
    await expect(editor.page.locator('input[type="file"]')).toHaveCount(0);
    await expect(editor.page.getByRole("link", { name: "Provisioning", exact: true })).toHaveCount(0);
    const spaces = await get(editor.context, editor.bearer, "/me/spaces");
    const project = spaces.find((space) => space.name === "Test Project");
    const north = spaces.find((space) => space.name === "Test Team");
    const organization = spaces.find((space) => space.name === "Test Organization");
    assert.deepEqual(organization.roles, ["member"]);
    assert.equal(organization.selectable, false);
    assert.deepEqual(project.path, [organization.id, north.id, project.id]);
    assert.deepEqual([...project.roles].sort(), ["editor", "member", "owner"]);
    assert.deepEqual([...north.roles].sort(), ["editor", "member"]);
    const denied = await editor.context.request.post(`${origin}/control-plane/v1/import-export/import`, {
      headers: { Authorization: editor.bearer },
      multipart: {
        file: { name: "provisioning-test.zip", mimeType: "application/zip", buffer: await readFile(bundle) },
      },
    });
    assert.equal(denied.status(), 403);

    // Organization ownership alone cannot import; explicitly appoint the second platform admin.
    const governance = await get(root.context, root.bearer, `/admin/organizations/${organization.id}`);
    const orgOwnerIdentity = governance.owners.find((owner) => owner.username === "test.org-owner");
    assert(orgOwnerIdentity);
    const adminGrant = await root.context.request.put(
      `${origin}/control-plane/v1/users/${orgOwnerIdentity.id}/platform-roles/platform_admin`,
      { headers: { Authorization: root.bearer } },
    );
    assert.equal(adminGrant.status(), 204);
    const orgOwner = await login("test.org-owner", "test-password");
    // Another platform admin reaches the page and replays the bundle without changes.
    await expect(orgOwner.page.locator('input[type="file"]')).toHaveCount(1);
    await importFile(orgOwner.page, bundle, 200);
    assert.deepEqual(await get(root.context, root.bearer, "/admin/teams"), teamsBefore);
    assert.deepEqual(await get(editor.context, editor.bearer, "/me/spaces"), spaces);
    // Organization membership permits a personal space without ownership.
    await editor.page.goto(origin + "/home");
    await expect(
      (await spaceShortcuts(editor.page)).getByRole("button", { name: "My personal space", exact: true }),
    ).toBeVisible();
    const editorOpen = await editor.context.request.post(`${origin}/control-plane/v1/me/personal-space`, {
      headers: { Authorization: editor.bearer },
      data: { organization_id: organization.id },
    });
    assert.equal(editorOpen.status(), 201);

    const teamOwner = await login("test.team-owner", "test-password", "/home");
    await assertAccountAtBottom(teamOwner.page);
    const beforePersonal = await get(teamOwner.context, teamOwner.bearer, "/me/spaces");
    assert.equal(beforePersonal.filter((space) => space.personal_owner).length, 0);
    const personalShortcut = teamOwner.page.getByRole("button", { name: "My personal space", exact: true });
    // A transport refusal stays visible and requires a fresh deliberate action.
    await teamOwner.page.route(
      "**/control-plane/v1/me/personal-space",
      (route) =>
        route.fulfill({
          status: 401,
          contentType: "application/json",
          body: JSON.stringify({ detail: "expired" }),
        }),
      { times: 1 },
    );
    await openSpace(teamOwner.page, "My personal space");
    await expect(teamOwner.page.getByRole("alert")).toHaveText(
      "Unable to load your access. Retry or reload this page.",
    );
    await expect(personalShortcut).toBeEnabled();
    let personalCalls = 0;
    let releasePersonal;
    let enteredPersonal;
    const personalHeld = new Promise((resolve) => {
      releasePersonal = resolve;
    });
    const personalEntering = new Promise((resolve) => {
      enteredPersonal = resolve;
    });
    await teamOwner.page.route(
      "**/control-plane/v1/me/personal-space",
      async (route) => {
        personalCalls++;
        enteredPersonal();
        await personalHeld;
        await route.continue();
      },
      { times: 1 },
    );
    const firstPersonal = teamOwner.page.waitForResponse((r) => r.url().endsWith("/me/personal-space"));
    await openSpace(teamOwner.page, "My personal space");
    await personalEntering;
    // The pending opening disables the shortcuts, so no second request can start.
    await expect(personalShortcut).toBeDisabled();
    releasePersonal();
    const createdPersonal = await firstPersonal;
    assert.equal(createdPersonal.status(), 201);
    const personal = await createdPersonal.json();
    assert.equal(personalCalls, 1);
    await expect(teamOwner.page).toHaveURL(origin + `/team/${personal.id}/agents`);
    await expect(teamOwner.page.getByRole("alert")).toHaveCount(0);
    await expect(spaceSwitcher(teamOwner.page)).toContainText("My personal space");
    const personalMembership = (await get(teamOwner.context, teamOwner.bearer, "/me/spaces")).find(
      (s) => s.id === personal.id,
    );
    assert.equal(personalMembership.organization_id, organization.id);
    assert.deepEqual(personalMembership.path, [personal.id]);
    await openSpace(teamOwner.page, "Home");
    await expect(teamOwner.page).toHaveURL(origin + "/home");
    // Reopening uses the existing space; the creation endpoint also remains idempotent.
    const reused = await teamOwner.context.request.post(`${origin}/control-plane/v1/me/personal-space`, {
      headers: { Authorization: teamOwner.bearer },
      data: { organization_id: organization.id },
    });
    assert.equal(reused.status(), 200);
    assert.equal((await reused.json()).id, personal.id);
    const ownerShortcuts = await spaceShortcuts(teamOwner.page);
    await ownerShortcuts.getByRole("button", { name: "My teams", exact: true }).click();
    await expect(ownerShortcuts.getByRole("link", { name: "Test Team", exact: true })).toBeVisible();
    await openSpace(teamOwner.page, "My personal space");
    await expect(teamOwner.page).toHaveURL(origin + `/team/${personal.id}/agents`);
    await teamOwner.page.reload();
    await expect(spaceSwitcher(teamOwner.page)).toContainText("My personal space");
    await teamOwner.page.screenshot({ path: "target/personal-space.png", fullPage: true });
    await teamOwner.page.setViewportSize({ width: 390, height: 844 });
    await expect
      .poll(() => teamOwner.page.locator("main").evaluate((node) => node.scrollWidth <= node.clientWidth))
      .toBe(true);
    await teamOwner.page.screenshot({ path: "target/personal-space-narrow.png", fullPage: true });
    // Storage is exercised once by the dedicated Documents journey.
    await teamOwner.page.setViewportSize({ width: 1280, height: 900 });
    await openSpace(teamOwner.page, "Home");
    await openSpace(teamOwner.page, "My personal space");
    await teamOwner.page.getByRole("link", { name: "Documents", exact: true }).click();
    await expect(teamOwner.page).toHaveURL(origin + `/team/${personal.id}/resources`);
    await expect(teamOwner.page.getByRole("button", { name: "Create folder", exact: true }).first()).toBeVisible();
    assert(!(await get(editor.context, editor.bearer, "/me/spaces")).some((item) => item.id === personal.id));
    assert.deepEqual(pageErrors, [], "Browser application errors");
    console.log(
      "Manager browser acceptance passed: admission, account pages, provisioning/replay, memberships, personal opening, isolation and retained product navigation with unavailable non-migrated services.",
    );
  }
} catch (error) {
  console.error({ pageErrors, assetFailures, unavailableServices });
  throw error;
} finally {
  await browser?.close();
  await server.close();
}

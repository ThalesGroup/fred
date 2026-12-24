// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
// Real Chromium and production components; HTTP/identity are explicit test doubles.
// Run from apps/frontend: node tests/fork-browser.mjs. No live backend or database.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { chromium, expect as baseExpect } from "@playwright/test";
const expect = baseExpect.configure({ timeout: 20000 });

const root = fileURLToPath(new URL("../", import.meta.url));
const output = `${root}target/fork-browser`;
const space = "00000000-0000-0000-0000-000000000001";
const agent = "00000000-0000-0000-0000-000000000004";
const source = "00000000-0000-0000-0000-000000000010";
const oldExchange = "00000000-0000-0000-0000-000000000020";
const recentExchange = "00000000-0000-0000-0000-000000000021";
const cp = "/control-plane/v1";
const spacePath = `${cp}/spaces/${space}`;
const chatPath = `/team/${space}/managed-chat/${agent}`;
const timestamp = "2026-12-12T10:00:00Z";
const requests = [];
const unknown = [];
const browserErrors = [];
const sessions = new Map();
const forkPosts = [];
let sourceAvailable = true;
let target;

function session(id, fork = null) {
  return {
    session_id: id,
    space_id: space,
    agent_instance_id: agent,
    agent_space_id: space,
    agent_display_name: "Saved Agent",
    agent_deleted: false,
    agent_disabled: false,
    agent_configuration_changed: false,
    agent_configuration_revision: 1,
    runtime_id: "pod",
    template_id: "00000000-0000-0000-0000-000000000003",
    title: fork ? "Branch of historical conversation" : "Historical conversation",
    created_at: timestamp,
    updated_at: timestamp,
    parent_session_id: null,
    messages_url: `/runtime/sessions/${id}/messages`,
    fork,
  };
}
sessions.set(source, session(source));
function history(id) {
  const exchanges = id === source ? [oldExchange, recentExchange] : [oldExchange];
  return exchanges.flatMap((exchange, i) =>
    [
      { role: "user", channel: "final", parts: [{ type: "text", text: `Question ${i + 1}` }] },
      {
        role: "assistant",
        channel: "final",
        parts: [{ type: "text", text: i ? "Most recent answer" : "Historical answer to branch" }],
        metadata: { forkable: true },
      },
    ].map((message, rank) => ({ ...message, exchange_id: exchange, session_id: id, rank: i * 2 + rank, timestamp })),
  );
}

// Inline, disposable test fixture imports production sources through Vite. Its
// only replacements are identity and HTTP; store/hooks/components remain real.
const html = `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1">
<style>html,body,#root{margin:0;height:100%;width:100%}.fixture{display:flex;height:100%;min-width:0}.fixture aside{width:260px;flex-shrink:0;padding:16px}.fixture main{flex:1;min-width:0;height:100%}@media(max-width:600px){.fixture aside{display:none}}</style>
</head><body><div id="root"></div><script type="module">
import RefreshRuntime from '/@react-refresh';
RefreshRuntime.injectIntoGlobalHook(window); window.$RefreshReg$ = () => {}; window.$RefreshSig$ = () => type => type; window.__vite_plugin_react_preamble_installed__ = true;
const {loadConfig} = await import('/src/common/config.tsx'); await loadConfig();
const {KeyCloakService} = await import('/src/security/KeycloakService.ts');
Object.assign(KeyCloakService,{GetUserId:()=> 'browser-reader',GetUserGivenName:()=> 'Browser',GetSessionIdentity:()=> 'browser-reader',GetToken:()=> 'mock-token',ensureFreshToken:async()=>true,hasRole:()=>false});
const [{default:React},{createRoot},{Provider},{BrowserRouter,Routes,Route},{store},{ApplicationContextProvider},{ToastProvider},{ConfirmationDialogProvider},{default:ManagedChatPage},{default:ChatList},{applyResolvedTheme},{SPACES,INSTANCE}] = await Promise.all([
import('react'),import('react-dom/client'),import('react-redux'),import('react-router-dom'),
import('/src/common/store.tsx'),import('/src/app/ApplicationContextProvider.tsx'),
import('/src/rework/components/shared/molecules/Toast/ToastProvider.tsx'),import('/src/rework/components/shared/molecules/ConfirmationDialog/ConfirmationDialogProvider.tsx'),
import('/src/rework/components/pages/ManagedChatPage/ManagedChatPage.tsx'),import('/src/rework/components/shared/organisms/ChatList/ChatList.tsx'),import('/src/app/uiThemes.ts'),import('/src/rework/components/pages/TeamAgentsPage/weaverAgentFixtures.ts')]);
window.fixtureData={spaces:SPACES,instance:INSTANCE};
await Promise.all([import('@fontsource/inter/400.css'),import('@fontsource/inter/500.css'),import('@fontsource/inter/600.css'),import('@fontsource/nunito/400.css')]);
await Promise.all(['/src/i18n.ts','/src/styles.css','/src/styles/utils.css','/src/styles/index.css','/src/index.scss'].map(path=>import(/* @vite-ignore */ path)));
applyResolvedTheme(null);
const e=React.createElement;
createRoot(document.getElementById('root')).render(e(Provider,{store},e(ApplicationContextProvider,null,e(BrowserRouter,null,e(ConfirmationDialogProvider,null,e(ToastProvider,null,
e('div',{className:'fixture'},e('aside',{'aria-label':'Conversations'},e(ChatList,{teamId:'${space}',spaceId:'${space}'})),e('main',null,e(Routes,null,e(Route,{path:'/team/:teamId/managed-chat/:agentInstanceId',element:e(ManagedChatPage)}))))))))));
</script></body></html>`;

await mkdir(output, { recursive: true });
const fixtureModule = html.split('<script type="module">')[1].split("</script>")[0];
const fixtureHtml = html.replace(
  /<script type="module">[\s\S]*?<\/script>/,
  '<script type="module" src="/fork-fixture.tsx"></script>',
);
const server = await createServer({
  root,
  plugins: [
    {
      name: "fork-browser-fixture",
      resolveId: (id) => (id === "/fork-fixture.tsx" ? id : undefined),
      load: (id) => (id === "/fork-fixture.tsx" ? fixtureModule : undefined),
    },
  ],
  configFile: `${root}vite.fork-browser.config.ts`,
  server: { port: 5197 },
  css: { preprocessorOptions: { scss: { loadPaths: [root] } } },
});
let browser;
let page;
try {
  await server.listen();
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: "en-US" });
  page = await context.newPage();
  page.on("pageerror", (error) => {
    browserErrors.push(error.message);
    console.error(error.message);
  });
  await context.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();
    const reply = (data, status = 200) =>
      route.fulfill({ status, contentType: "application/json", body: JSON.stringify(data) });
    if (url.origin !== origin) {
      unknown.push(`${method} ${request.url()}`);
      return route.abort();
    }
    if (request.isNavigationRequest()) return route.fulfill({ contentType: "text/html", body: fixtureHtml });
    if (method === "GET" && path === "/config.json") return reply({ properties: {}, feature_flags: {} });
    if (method === "GET" && path === "/theme-properties.json") return reply({});
    if (method === "GET" && path === "/theme-catalog.json") return reply({ themes: [] });
    if (path.startsWith(cp) || path.startsWith("/runtime/") || path.startsWith("/knowledge-flow/")) {
      requests.push(`${method} ${path}`);
      if (method === "GET" && path === `${cp}/frontend/config`)
        return reply({ user_auth: { enabled: false }, root_bootstrap_required: false });
      if (method === "GET" && path === `${cp}/frontend/bootstrap`)
        return reply({
          feature_flags: {},
          properties: {},
          permissions: { platform_roles: [] },
          current_user: { id: "browser-reader" },
          active_team: { id: space },
          available_teams: [],
          team_admin_charter_enabled: false,
        });
      const fixture = await page.evaluate(() => window.fixtureData);
      if (method === "GET" && path === `${cp}/me` && !url.search)
        return reply({
          user_id: "browser-reader",
          username: "browser-reader",
          platform_roles: [],
          upload_warning: null,
        });
      if (
        method === "GET" &&
        path === `${spacePath}/mcp-oauth/connections` &&
        url.search === `?agent_instance_id=${agent}`
      )
        return reply([]);
      if (method === "GET" && path === `${cp}/me/spaces`) return reply(fixture.spaces);
      if (method === "GET" && path === `${spacePath}/agent-instances`)
        return reply({ items: [fixture.instance], next_cursor: null });
      if (method === "GET" && path === `${spacePath}/context-chain`) return reply([]);
      if (method === "GET" && path === `${spacePath}/sessions`) return reply([...sessions.values()]);
      const forkRequest = path.match(new RegExp(`^${spacePath}/sessions/([^/]+)/forks$`));
      if (method === "POST" && forkRequest) {
        const body = request.postDataJSON();
        assert.match(body.session_id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
        assert.deepEqual(Object.keys(body).sort(), ["session_id", "source_exchange_id"]);
        forkPosts.push({ source: forkRequest[1], ...body });
        target = body.session_id;
        sessions.set(
          target,
          session(target, {
            state: "pending",
            source_session_id: forkRequest[1],
            source_exchange_id: body.source_exchange_id,
            error: null,
            warnings: [],
          }),
        );
        return reply(sessions.get(target), 202);
      }
      if (method === "POST" && path === `${spacePath}/agent-instances/${agent}/prepare-execution`)
        return reply({
          agent_configuration_revision: 1,
          agent_instance_id: agent,
          space_id: space,
          runtime_id: "pod",
          capability_base_urls: {},
          chat_controls: [],
          dictation_available: false,
          execute_stream_url: "/runtime/execute",
          execute_url: null,
          execution_transport: "sse",
          inference: null,
          max_chat_input_chars: 10000,
          messages_url_template: "/runtime/sessions/{session_id}/messages",
          model_choice: null,
          model_error: null,
          models: { default: null, fallback: null, recommendation: null, offers: [], options: {} },
          skills: null,
          skill_detail_url_template: null,
          supports_hitl: false,
          supports_streaming: true,
          supports_ui_parts: true,
        });
      const detail = path.match(new RegExp(`^${spacePath}/sessions/([^/]+)$`));
      if (method === "GET" && detail)
        return reply(sessions.get(detail[1]) ?? {}, detail[1] === source && !sourceAvailable ? 404 : 200);
      if (method === "GET" && /^\/runtime\/sessions\/[^/]+\/workspace\/files$/.test(path)) return reply([]);
      if (
        method === "GET" &&
        [`${spacePath}/prompts`, `${cp}/spaces/00000000-0000-0000-0000-000000000002/prompts`].includes(path)
      )
        return reply({ items: [], next_cursor: null });
      const messages = path.match(/^\/runtime\/sessions\/([^/]+)\/messages$/);
      if (method === "GET" && messages)
        return reply(sessions.get(messages[1])?.fork?.state === "pending" ? [] : history(messages[1]));
      if (method === "GET" && new RegExp(`^${spacePath}/sessions/[^/]+/attachments$`).test(path)) return reply([]);
      if (method === "GET" && new RegExp(`^${spacePath}/sessions/[^/]+/files$`).test(path)) return reply([]);
      unknown.push(`${method} ${path}`);
      return reply({ error: `Unexpected API ${method} ${path}` }, 500);
    }
    if (method !== "GET" || ["fetch", "xhr", "eventsource"].includes(request.resourceType())) {
      unknown.push(`${method} ${path}`);
      return route.abort();
    }
    return route.continue();
  });
  await page.goto(`${origin}${chatPath}?session=${source}`);
  await Promise.race([
    expect(page.getByText("Historical answer to branch", { exact: true })).toBeVisible({ timeout: 30000 }),
    page.waitForEvent("pageerror").then((error) => {
      throw error;
    }),
  ]);
  await page.screenshot({ path: `${output}/source-desktop.png`, fullPage: true });
  const main = page.getByRole("main");
  const composer = main.locator("[contenteditable]");
  const branch = page.getByRole("button", { name: "Branch from this reply", exact: true });
  await expect(branch).toHaveCount(2);
  await branch.first().click();
  await expect.poll(() => forkPosts.length).toBe(1);
  assert.equal(forkPosts[0].source, source);
  assert.equal(forkPosts[0].source_exchange_id, oldExchange, "Old reply, not latest exchange, is selected");
  await expect(page).toHaveURL(`${origin}${chatPath}?session=${target}`);
  await expect(main.getByRole("status").filter({ hasText: "Preparing conversation…" })).toContainText(
    "Preparing conversation…",
  );
  await expect(composer).toHaveAttribute("contenteditable", "false");
  const sidebarTarget = page
    .getByRole("complementary")
    .getByRole("link")
    .filter({ hasText: "Branch of historical conversation" });
  await expect(sidebarTarget).toContainText("Preparing conversation…");
  await expect(sidebarTarget.locator('[aria-label="Thinking…"]')).toBeVisible();
  await page.screenshot({ path: `${output}/pending-desktop.png`, fullPage: true });
  await page.reload();
  await expect(main.getByRole("status").filter({ hasText: "Preparing conversation…" })).toContainText(
    "Preparing conversation…",
  );
  await expect(composer).toHaveAttribute("contenteditable", "false");
  assert.equal(forkPosts.length, 1, "Reload must not recreate or retry a pending fork");

  sessions.get(target).fork.state = "failed";
  sessions.get(target).fork.error = "runtime_temporarily_unavailable";
  await expect(main.getByText("The conversation could not be prepared.", { exact: true })).toBeVisible({
    timeout: 10000,
  });
  assert.equal(forkPosts.length, 1, "Failure requires explicit retry");
  await expect(composer).toHaveAttribute("contenteditable", "false");
  await page.getByRole("button", { name: "Retry preparation", exact: true }).click();
  await expect.poll(() => forkPosts.length).toBe(2);
  assert.deepEqual(forkPosts[1], forkPosts[0], "Explicit retry preserves source, exchange and target UUID");
  await expect(main.getByRole("status").filter({ hasText: "Preparing conversation…" })).toContainText(
    "Preparing conversation…",
  );

  sessions.get(target).fork.state = "ready";
  sessions.get(target).fork.warnings = ["source_file_unavailable"];
  await expect(main.getByText("Some source files are unavailable in this copy.", { exact: true })).toBeVisible({
    timeout: 10000,
  });
  await expect(main.getByRole("link", { name: "Branched from: Historical conversation" })).toHaveAttribute(
    "href",
    `${chatPath}?session=${source}`,
  );
  await expect(composer).toHaveAttribute("contenteditable", "true");
  await expect(branch).toHaveCount(1);
  await page.screenshot({ path: `${output}/ready-desktop.png`, fullPage: true });
  sessions.get(source).title = "Source".repeat(24);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(main.getByRole("link", { name: /^Branched from:/ })).toContainText("Source".repeat(24));
  const noticeFits = await main
    .getByRole("status")
    .filter({ hasText: "Some source files" })
    .evaluate((node) => node.scrollWidth <= node.clientWidth + 1);
  assert(noticeFits, "A long source title must wrap inside the narrow notice, even when the shell hides overflow");
  await page.screenshot({ path: `${output}/ready-narrow.png`, fullPage: true });
  assert(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    "Narrow page has no horizontal overflow",
  );

  sourceAvailable = false;
  await page.reload();
  await expect(main.getByText("Original conversation unavailable", { exact: true })).toBeVisible();
  await expect(main.getByRole("link", { name: /^Branched from:/ })).toHaveCount(0);
  await expect(composer).toHaveAttribute("contenteditable", "true");
  const firstTarget = target;
  await branch.click();
  await expect.poll(() => forkPosts.length).toBe(3);
  assert.equal(forkPosts[2].source, firstTarget, "A ready branch can itself be branched");
  assert.notEqual(forkPosts[2].session_id, firstTarget);
  await expect(page).toHaveURL(`${origin}${chatPath}?session=${target}`);

  sessions.get(target).fork.state = "failed";
  sessions.get(target).fork.error = "fork_snapshot_unavailable";
  await expect(
    main.getByText("This reply is no longer available for branching. Choose another reply.", { exact: true }),
  ).toBeVisible({ timeout: 10000 });
  await expect(page.getByRole("button", { name: "Retry preparation", exact: true })).toHaveCount(0);
  assert.deepEqual(unknown, [], "Every API call must have an explicit fixture");
  assert.deepEqual(browserErrors, [], "No uncaught browser errors");
  console.log(
    "Fork browser passed: historical reply, pending/reload/sidebar, failed explicit idempotent retry, ready/provenance/warnings, unavailable source, recursive fork, terminal snapshot failure and narrow layout. HTTP and identity were mocked.",
  );
} catch (error) {
  await page?.screenshot({ path: `${output}/failure.png`, fullPage: true }).catch(() => {});
  console.error({
    unknown,
    browserErrors,
    body: await page
      ?.locator("body")
      .innerText()
      .catch(() => "unavailable"),
  });
  throw error;
} finally {
  await writeFile(`${output}/requests.json`, JSON.stringify({ requests, unknown, browserErrors }, null, 2) + "\n");
  await browser?.close();
  await server.close();
}

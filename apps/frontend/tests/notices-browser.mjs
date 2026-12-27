// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
// Chromium + production UI/store/client. Identity and HTTP are explicit synthetic
// fixtures; real CP/Postgres authorization is tested by integration notices::.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { chromium, expect as baseExpect } from "@playwright/test";
const expect = baseExpect.configure({ timeout: 20000 });
const root = fileURLToPath(new URL("../", import.meta.url));
const output = `${root}target/notices-browser`;
const orgA = "00000000-0000-0000-0000-000000000001";
const orgB = "00000000-0000-0000-0000-000000000002";
const cp = "/control-plane/v1";
const notices = new Map();
const closures = new Set();
const requests = [];
const unknown = [];
const errors = [];
let sequence = 10;
let failClosure = false;
const fixture = `
import RefreshRuntime from '/@react-refresh';
RefreshRuntime.injectIntoGlobalHook(window); window.$RefreshReg$=()=>{}; window.$RefreshSig$=()=>type=>type; window.__vite_plugin_react_preamble_installed__=true;
const {loadConfig}=await import('/src/common/config.tsx'); await loadConfig();
const parameters=new URLSearchParams(location.search); const actor=parameters.get('actor')??'reader';
const {KeyCloakService}=await import('/src/security/KeycloakService.ts');
Object.assign(KeyCloakService,{GetUserId:()=>actor,GetSessionIdentity:()=>actor,GetToken:()=>actor,ensureFreshToken:async()=>true,hasRole:()=>false});
const [{default:React},{createRoot},{Provider},{configureStore},{enhancedControlPlaneApi:api},{ApplicationContextProvider},{default:NoticesPage},{NoticeStack},{applyResolvedTheme}]=await Promise.all([
import('react'),import('react-dom/client'),import('react-redux'),import('@reduxjs/toolkit'),import('/src/slices/controlPlane/controlPlaneApiEnhancements.ts'),import('/src/app/ApplicationContextProvider.tsx'),import('/src/rework/features/notices/NoticesPage.tsx'),import('/src/rework/features/notices/NoticeStack.tsx'),import('/src/app/uiThemes.ts')]);
await Promise.all([import('@fontsource/inter/400.css'),import('@fontsource/inter/500.css'),import('@fontsource/inter/600.css')]);
await Promise.all(['/src/i18n.ts','/src/styles.css','/src/styles/utils.css','/src/styles/index.css','/src/index.scss'].map(path=>import(/* @vite-ignore */ path)));
applyResolvedTheme(null);
const store=configureStore({reducer:{[api.reducerPath]:api.reducer},middleware:defaults=>defaults().concat(api.middleware)});
const e=React.createElement;
function Fixture(){const [org,setOrg]=React.useState(parameters.get('scope')==='platform'?undefined:'${orgA}');return e('main',null,
e('label',null,'Test scope',e('select',{'aria-label':'Test scope',value:org??'platform',onChange:event=>setOrg(event.target.value==='platform'?undefined:event.target.value)},e('option',{value:'${orgA}'},'Organization A'),e('option',{value:'${orgB}'},'Organization B'),e('option',{value:'platform'},'Platform'))),
parameters.get('mode')==='manage'?e(NoticesPage,{organizationId:org}):e(NoticeStack,{key:org??'platform',organizationId:org}));}
createRoot(document.getElementById('root')).render(e(Provider,{store},e(ApplicationContextProvider,null,e(Fixture))));`;
const html = `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>body{margin:0}main{padding:24px;min-width:0}main>label{display:block;margin-bottom:24px}</style></head><body><div id="root"></div><script type="module" src="/notices-fixture.tsx"></script></body></html>`;
await mkdir(output, { recursive: true });
const server = await createServer({
  root,
  configFile: `${root}vite.fork-browser.config.ts`,
  server: { host: "127.0.0.1", port: 0 },
  plugins: [
    {
      name: "notices-browser-fixture",
      resolveId: (id) => (id === "/notices-fixture.tsx" ? id : undefined),
      load: (id) => (id === "/notices-fixture.tsx" ? fixture : undefined),
    },
  ],
  css: { preprocessorOptions: { scss: { loadPaths: [root] } } },
});
let browser;
try {
  await server.listen();
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  browser = await chromium.launch({ headless: true });
  async function client(actor, mode = "read", scope = "organization", mobile = false) {
    const context = await browser.newContext({
      viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 1000 },
      locale: "en-US",
    });
    const page = await context.newPage();
    page.on("pageerror", (error) => errors.push(error.message));
    await context.route("**/*", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      const path = url.pathname;
      const method = request.method();
      const reply = (data, status = 200) =>
        route.fulfill({ status, contentType: "application/json", body: status === 204 ? "" : JSON.stringify(data) });
      if (url.origin !== origin) {
        unknown.push(`${method} ${url.origin}${path}`);
        return route.abort();
      }
      if (request.isNavigationRequest()) return route.fulfill({ contentType: "text/html", body: html });
      if (method === "GET" && path === "/config.json") return reply({ properties: {}, feature_flags: {} });
      if (method === "GET" && path === "/theme-properties.json") return reply({});
      if (method === "GET" && path === "/theme-catalog.json") return reply({ themes: [] });
      if (path.startsWith(cp)) {
        requests.push(`${actor} ${method} ${path}${url.search}`);
        if (method === "GET" && path === `${cp}/frontend/config`)
          return reply({ user_auth: { enabled: false }, root_bootstrap_required: false });
        const organization = url.searchParams.get("organization_id");
        if (method === "GET" && [`${cp}/notices`, `${cp}/notices/manage`].includes(path)) {
          const manage = path.endsWith("/manage");
          const items = [...notices.values()].filter((n) =>
            manage
              ? n.organization_id === organization
              : (n.organization_id === null || n.organization_id === organization) &&
                Date.parse(n.starts_at) <= Date.now() &&
                Date.parse(n.ends_at) > Date.now() &&
                !closures.has(`${actor}:${n.id}`),
          );
          return reply({ items, next_cursor: null });
        }
        if (method === "POST" && path === `${cp}/notices`) {
          const id = `00000000-0000-0000-0000-${String(sequence++).padStart(12, "0")}`;
          const notice = {
            ...request.postDataJSON(),
            id,
            organization_id: organization,
            created_at: new Date().toISOString(),
          };
          notices.set(id, notice);
          return reply(notice, 201);
        }
        const acknowledgement = path.match(/\/notices\/([^/]+)\/acknowledgement$/);
        if (method === "PUT" && acknowledgement) {
          if (failClosure) return reply({ detail: "Synthetic refusal" }, 403);
          closures.add(`${actor}:${acknowledgement[1]}`);
          return reply(null, 204);
        }
        unknown.push(`${method} ${path}${url.search}`);
        return reply({ detail: "Unknown test request" }, 500);
      }
      return route.continue();
    });
    await page.goto(`${origin}/?actor=${actor}&mode=${mode}&scope=${scope}`);
    return { page, context };
  }
  const publisher = await client("owner", "manage");
  await publisher.page.getByRole("button", { name: "Create an announcement", exact: true }).click();
  const body =
    "Scheduled maintenance — " +
    "a long announcement without interpreted markup <script>alert('x')</script> ".repeat(4);
  await publisher.page.getByRole("textbox", { name: "Message *", exact: true }).fill(body);
  await publisher.page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(publisher.page.getByText(body, { exact: true })).toBeVisible();
  assert.equal(notices.size, 1);
  await publisher.page.screenshot({ path: `${output}/publisher-wide.png`, fullPage: true });
  const reader = await client("member");
  await expect(reader.page.getByText(body, { exact: true })).toBeVisible();
  failClosure = true;
  await reader.page.getByRole("button", { name: "Dismiss announcement" }).click();
  await expect(reader.page.getByRole("alert")).toHaveText("Could not save your dismissal. Please retry.");
  await expect(reader.page.getByText(body, { exact: true })).toBeVisible();
  failClosure = false;
  await reader.page.getByRole("button", { name: "Dismiss announcement" }).click();
  await expect(reader.page.getByText(body, { exact: true })).toHaveCount(0);
  assert.equal(closures.size, 1);
  const fresh = await client("member");
  await expect
    .poll(() => requests.filter((r) => r.startsWith("member GET") && r.includes("/notices?")).length)
    .toBeGreaterThanOrEqual(3);
  await expect(fresh.page.getByText(body, { exact: true })).toHaveCount(0);
  const other = await client("other-reader", "read", "organization", true);
  await expect(other.page.getByText(body, { exact: true })).toBeVisible();
  await other.page.screenshot({ path: `${output}/reader-mobile.png`, fullPage: true });
  assert.ok(
    await other.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    "no horizontal overflow",
  );
  await other.page.getByLabel("Test scope").selectOption(orgB);
  await expect(other.page.getByText(body, { exact: true })).toHaveCount(0);
  await other.page.getByLabel("Test scope").selectOption(orgA);
  await expect(other.page.getByText(body, { exact: true })).toBeVisible();
  const platform = await client("platform-admin", "manage", "platform");
  await platform.page.getByRole("button", { name: "Create an announcement", exact: true }).click();
  await platform.page.getByRole("textbox", { name: "Message *", exact: true }).fill("Platform maintenance");
  await platform.page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(platform.page.getByText("Platform maintenance", { exact: true })).toBeVisible();
  await other.page.getByLabel("Test scope").selectOption(orgB);
  await expect(other.page.getByText("Platform maintenance", { exact: true })).toBeVisible();
  assert.equal([...notices.values()].filter((n) => n.organization_id === null).length, 1);
  assert.deepEqual(unknown, []);
  assert.deepEqual(errors, []);
  console.log(
    "PASS: publish, read, failed/successful dismissal, fresh-client persistence, cross-organization isolation, platform publication, mobile overflow, escaped long text. HTTP/identity synthetic; no live CP.",
  );
} finally {
  await writeFile(
    `${output}/evidence.json`,
    JSON.stringify(
      {
        transport: "synthetic HTTP and identity",
        requests,
        unknown,
        errors,
        publications: notices.size,
        closures: closures.size,
      },
      null,
      2,
    ) + "\n",
  );
  await browser?.close();
  await server.close();
}

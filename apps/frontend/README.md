# Fred Frontend

On `weaver`, the [manager first-user journey](#manager-provisioning)
requires control-plane. Retained non-migrated features keep their existing service
calls and ordinary loading/error states. The Swift gallery and the administration
placeholders for tasks, corpus audit and migration are not available.

Fred frontend is a node React/Typescript application. It uses vite.js.

A makefile is available to help you compile package and run, with or without docker.
Note that the package-lock.json is generated from a dockerfile to avoid macos/linux issues with natives packages. It is then
committed to ensure all developers share the same configuration.

## Math rendering dependencies

The targeted KaTeX overrides reuse the direct dependency for Mermaid,
rehype-katex and micromark-extension-math, including the matching CSS and fonts.
This deliberately exceeds their declared `^0.16` ranges to address
[GHSA-238p-pmpm-9mq7](https://github.com/advisories/GHSA-238p-pmpm-9mq7).
Keep the overrides until upstream ranges accept a corrected KaTeX release.
The current integrations use the public `renderToString` API; local compatibility
is checked by `mathRendering.test.tsx` and `node tests/math-browser.mjs` (installed
Playwright Chromium required). Run these checks when changing the engine or its
consumers. Preserve Markdown sanitation and Mermaid's strict security mode.

## Weaver self-tests

On a pre-production installation, [import the demo provisioning bundle](../control-plane/README.md#import-through-the-frontend). Sign in with a test account that has platform administration access and directly owns at least one organization, team, or project. Complete the first-login terms screen, then open **Platform Administration > Self-test** below **Technical status**.

The menu and the page require both the `platform_admin` role and a direct `owner` role on at least one organization, team, or project. Eligibility is independent of the space selected for a test. Each resource check uses your existing permissions in its selected space. To keep self-tests confined to test environments, reserve this combination of roles for test operators there. The same grants make the page available on any installation.

1. Choose an accessible organization, then optionally one of its teams and a project within that team. You can stop at any level, select a directly accessible team or project, select your personal space, or choose shared checks only.
2. Select **Run selected path**. Platform and session checks run once. Separate results appear for each selected organization, team, or project. The level sections start collapsed. Each collapsed level shows its status and step counts. Running takes precedence while checks are active; afterward any failure makes the level Failed, otherwise a level with passed checks is Passed. Skipped counts remain visible; a level with only skipped checks is Skipped, and an untouched level is Not run. An active level also shows its loading bar. Expand a level and then a test family to inspect the steps during or after the run. Each skipped step explains why. Prompt management runs in each selected space where you can write. The organization level also reads its published prompt marketplace.
3. Under **Manual tests**, start either test separately. **Isolation and role campaign** uses the team on the selected path, even when you select a project. The operator needs both owner and content roles on that team. Select the username of another team member with a content role (member, editor, or analyst), then enter that account's password. This campaign requires Keycloak with direct grants enabled on the test client. The confirmation clears the fields and signs in the test account separately. The campaign checks isolation between the accounts' existing personal spaces and tests roles in a disposable project. **Agent access after your session expires** uses the deepest selected team, project or personal space. It needs the diagnostic agent, permission to upload a searchable fixture, and a session expiring within the displayed time window. Keep the page open through cleanup.
4. Use **Copy full report** before changing the path, leaving or refreshing. The copy includes the results and skip reasons for each level, collapsed steps and each manual test's own run time. If the role campaign is interrupted, return with the same operator and browser to clean up its project.

Use a test space. Each run creates uniquely named resources and requests immediate cleanup at the end, including after a failed check. Diagnostic turns register a disposable conversation through the Control Plane before execution and remove it afterward; a supplied conversation remains owned by its calling test. A new run does not wait for a previous run's fixture cleanup. Cleanup verifies the deletion receipt and removal from the directory; it reports an error if physical deletion does not finish within two minutes. The backend retains its deletion receipt and retries unfinished work. If document cleanup times out, its empty fixture folder may need to be removed separately after deletion finishes. Immediate deletion requires platform administration and the resource's ownership permissions; ordinary deletions keep their configured retention. For an interrupted role campaign, use its recovery control. The browser retains that campaign's identifiers until project retirement is verified. Receipts accepted before immediate cleanup was requested keep their original retention deadline. On a single-node local OpenSearch deployment, configure the vector index with zero replicas so physical cleanup does not wait for an unavailable replica. Keep replica settings appropriate to the topology in shared environments.

The eleven test families are **Platform**, **Identity and session**, **Documents and knowledge**, **Agents**, **Prompts**, **Conversations**, **Teams**, **Web research**, **Security**, **Observability**, and **Authorization**. Each family shown at a level also has its own **Run** button. At the organization level, **Teams** creates one disposable team, verifies the owner's limits, then grants the operator editor on that team for the content checks. It revokes editor and checks access again before retiring the team. Knowledge checks cover document search and SQL reads of disposable CSV and spreadsheet files. They require the corresponding capabilities on the diagnostic agent. A missing capability is reported in that family's result.

The disposable team also exercises wiki page creation, revision history, readback and deletion when its wiki capability is available. The organization prompt checks submit and approve a disposable publication, verify its marketplace snapshot, withdraw it and delete its source prompt. These checks require content write access; they do not grant permissions or enable capabilities on existing spaces. Pending proposals are cancelled during cleanup. Withdrawal and cancellation remove proposal content; only minimal retry receipts remain in the test organization.

The expiry check uploads a disposable document and waits until it is searchable. It starts one agent turn using the captured browser access token, then retrieves the document before and after that token expires. With delegation enabled, the agent calls Knowledge Flow using its service token and the admitted user, run and agent context; it does not forward the browser token for those searches. Normal browser refresh stays enabled. The captured browser token must succeed on the identity endpoint before the turn and be rejected with HTTP 401 before the second retrieval. A still-accepted token makes the result inconclusive. This demonstrates continued admitted execution after the original browser token expires. It does not establish whether the service token expired or was refreshed; the diagnostic API does not expose that information.

The agent status check requires disabled-agent admission to be refused and enabled-agent preparation to succeed. Usage checks validate counter and time-series consistency, and Technical status checks active workload readiness at the snapshot time. Web results must include the fixed probe battery and cannot pass the aggregate with failed children. Focused reads assert non-empty content, SafeSearch checks reported policy metadata, and sampled error responses check recognized stack-trace patterns; these checks do not demonstrate semantic relevance, adult-content classification or the safety of every possible error response.

The browser self-tests cover a subset of the product workflows. Cross-space agent copying, attaching saved prompts to a conversation, team join links, and the platform-wide scrape-target list remain outside the current coverage. A skipped step is not a pass. The browser checks and the command-line validation report run independently.

## Run the Dev Server

```bash
make run               # auto: split mode if 8111+8222 are reachable, else standalone mode
```

The Vite server starts on <http://localhost:5173> with hot module reload.

In standalone mode, frontend backend URLs are overridden at runtime by env vars,
so `frontend/public/config.json` does not need to be edited manually.

## Build information

`/release-notes` shows the codename card and the frontend build's branch, commit
and UTC date. Published images use the image tag on the card and the image
creation time for the build date. Deployment can happen later. Copying includes
the published tag when available and the full commit. Vite embeds these values once;
container startup, browser reloads and theme overlays cannot replace them.
`make build` and `make run` read local Git metadata and record the current UTC
build/start time. A detached checkout has no known branch. Without Git or supplied
values, the page explicitly shows **Unknown** (or **Inconnu**).

Docker builds have no Git checkout. Pass the metadata explicitly from the repository root:

```bash
docker build -f apps/frontend/dockerfiles/Dockerfile-prod \
  --build-arg NODE_VERSION="$(cat .nvmrc)" \
  --build-arg FRED_BUILD_VERSION=local \
  --build-arg FRED_BUILD_BRANCH="$(git branch --show-current)" \
  --build-arg FRED_BUILD_COMMIT="$(git rev-parse HEAD)" \
  --build-arg FRED_BUILD_DATE="$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
  -t fred-frontend:local .
```

Non-empty `FRED_BUILD_*` inputs override local Git discovery. Missing values
without a Git fallback, and invalid commit/date inputs, display as unknown; the
build still succeeds. The commit must be the full SHA, and the date must include
its timezone (prefer UTC `Z`).
The page does not load Markdown release histories or brand-specific release notes.
Operator procedures remain in `deploy/release-notes/`.

## Run the Production Docker Image

```bash
make docker-build
make docker-run
```

The production container serves static assets with nginx and now proxies
`/fred/agents/v2`, `/knowledge-flow`, `/control-plane` to backend
upstreams.
The image defaults are cluster-friendly service DNS names
(`fred-agents`, `knowledge-flow-backend:8000`, and `control-plane-backend:8222`
for both control-plane and manager routes).
`make docker-run` overrides those upstreams for local use and points them to
services running on the host through `host.docker.internal`.

Override the upstreams when your backends run elsewhere:

```bash
make docker-run \
  FRONTEND_DOCKER_NETWORK=fred-shared-network \
  FRONTEND_AGENTIC_UPSTREAM=http://fred-agents \
  FRONTEND_KNOWLEDGE_FLOW_UPSTREAM=http://knowledge-flow-backend:8111 \
  FRONTEND_CONTROL_PLANE_UPSTREAM=http://control-plane-backend:8222
```

Production nginx writes escaped JSON access events to stdout: event time, status-derived
`severity` (`INFO`/`WARNING`/`ERROR`), local nginx request ID, method, bounded route
family, elapsed seconds and response bytes. Raw paths, queries, addresses,
request bodies and request headers are omitted. This proxy ID is local to nginx;
API response reference headers retain their own service identity.

Native nginx error/startup events and entrypoint theme/configuration messages
remain text on their existing streams. Native errors can contain request lines
and filesystem/upstream details; the access-log exclusions do not sanitize them.
Collector parsing and severity/timestamp promotion require a deployment canary.
The emitted access-log fields are configured in [production Dockerfile](dockerfiles/Dockerfile-prod).
No browser telemetry or collector sidecar is introduced.

Applications are independent UI/API deployments registered through **Admin >
Applications** in Control Plane SQL. Vite and nginx forward `/apps/*` and
`/app-services/*` unchanged to the existing Control Plane upstream
(`VITE_BACKEND_URL_CONTROL_PLANE` / `FRONTEND_CONTROL_PLANE_UPSTREAM`). Control
Plane resolves the registered upstream and checks current access. No per-app
frontend environment or restart is needed; the retired application JSON and
feature switch are rejected.

The nginx gateway streams request and response bodies, with a 3600-second
read/send timeout. `FRONTEND_APPLICATION_CLIENT_MAX_BODY_SIZE` defaults to `10m`;
Control Plane and each application still enforce their own body limits. Vite
uses a 180-second timeout. Build each UI with its `/apps/<logical_name>/` base
path and register the full upstream path serving that bundle.

You can force the mode with:

```bash
make run FRONTEND_BACKEND_MODE=multi
make run FRONTEND_BACKEND_MODE=standalone
```

## UI Architecture Overview

### High-Level Flow

```text
index.tsx
`-- loadConfig() (async)
    `-- Keycloak login
        `-- render <FredUi />
              `-- ApplicationContextProvider
                   `-- AppWithTheme (sets [data-theme] light/dark/system on <html>)
                        `-- AuthProvider
                             `-- GcuGuard → BootstrapGuard
                                  |-- ConfirmationDialogProvider + ToastProvider
                                  `-- RouterProvider (createBrowserRouter)
                                       `-- LayoutWithSidebar
                                             |-- SideBar (toggle + cluster + theme)
                                             `-- Outlet (all pages go here)
```

### Component Responsibilities

| Component            | Responsibility                                                                                                         |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `index.tsx`          | Loads config, triggers Keycloak login, renders the root app component                                                  |
| `FredUi.tsx`         | Wraps all providers and initializes routing based on loaded config                                                     |
| `ApplicationContext` | Holds global app state (cluster, theme, sidebar, namespaces, etc.)                                                     |
| `AppWithTheme`       | Resolves light/dark/system to a `[data-theme]` attribute on `<html>`, read by CSS custom properties (no theme library) |
| `RouterProvider`     | Powers the app's route tree using `createBrowserRouter()`                                                              |
| `LayoutWithSidebar`  | Defines app layout with optional sidebar and main outlet                                                               |
| `SideBar`            | Navigation + cluster selection + theme toggle                                                                          |
| `Outlet`             | Displays the active page route                                                                                         |

### Key Features

- **Dark/Light Theme**: Toggles dynamically using `ApplicationContext`
- **Sidebar Toggle**: Can be collapsed or hidden via `isSidebarCollapsed`
- **Cluster Navigation**: Sidebar reflects cluster state, query params updated
- **Feature Flags**: Routes are conditionally included via `isFeatureEnabled`
- **Config Loading**: `/config.json` is loaded before any routing occurs
- **Clean Routing**: Uses `createBrowserRouter` and `Outlet` pattern for clarity
- **Fully Modular**: Providers, theme, layout, and routes are decoupled and testable

### Best Practices Followed

- Single source of truth for theme and cluster state via `ApplicationContext`
- React Router v7 route-centric design using `createBrowserRouter`
- Dynamic route filtering using feature flags
- Layout separation (`LayoutWithSidebar`) with context-aware rendering
- Dynamic import of routes only after config load (avoids runtime crashes)

---

For teams using this structure, onboarding is faster, testing is easier, and feature gates (like Kubernetes or document-centric workflows) are cleanly separated from core logic.

> ✏️ To extend: add lazy-loading for pages, errorElement routes, or a public-only layout if login is skipped.

## Configuration Surfaces

This branch retains the existing product routes under manager admission guards.
The profile/legal pages retain their standalone presentation.
The frontend reads two configuration surfaces during startup:

| Surface                             | Owner                                           | Purpose                                                                                                                                                                                |
| ----------------------------------- | ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/config.json`                      | frontend static asset / Helm frontend ConfigMap | Router base path, backend URLs, and static branding `properties` such as `siteDisplayName`, `siteTitle`, logos, favicons, agent nicknames, support links, and default avatars/banners. |
| `/control-plane/v1/frontend/config` | control-plane                                   | Public pre-auth runtime settings derived from backend config: `user_auth` and `gcu_version`.                                                                                           |

Authenticated manager state comes from `/me/onboarding`, then `/me` and
`/me/spaces` after consent. The former control-plane product bootstrap is not
called by this entry. Branding remains in frontend assets.

### Guided tutorials

**Guided tutorials** in the sidebar opens the Discover tab. The profile menu
remains available. Organization and platform administrators can launch their
respective guides from any page. The guides open the corresponding admin screen
and wait for its controls. SSO membership requires user authentication.
The SSO guide also explains manual membership. Administrators with permission
to manage members can open the same member picker as in organization settings.
The guide disables confirmation while it is running.
When the current organization has no selectable team, the team tour explains
how to join one. Replaying it after joining opens the full walkthrough.

### Security Configuration

The frontend decides whether to use real Keycloak or local dev tokens from the
public manager `/frontend/config` response **before** React renders:

```json
{
  "user_auth": {
    "enabled": false,
    "realm_url": "http://keycloak:8080/realms/fred",
    "client_id": "fred-frontend"
  },
  "gcu_version": null
}
```

| Field                      | Effect                                                                                                                                                                                                    |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `user_auth.enabled: false` | No Keycloak. A local dev token is minted with `admin` role using `VITE_DEV_USERNAME` (defaults to your Unix username via `make run`). All auth code paths still execute — the app runs production-shaped. |
| `user_auth.enabled: true`  | Full Keycloak OIDC PKCE flow. `realm_url` and `client_id` must match your deployment.                                                                                                                     |

**Important:** this is no longer a hand-edited frontend flag. The manager
derives it from backend `security.user`, the same configuration that drives API
JWT validation. For local dev it can be disabled there; for secure deployments it
must match the Keycloak/OIDC deployment.

In Kubernetes, frontend `config.json` is rendered from Helm values — no image
rebuild needed. Use it for static frontend settings and branding only; do not add
`user_auth` or control-plane `ui_settings` branding duplicates.

### Theme overlay (branding assets without a rebuild)

The same ZIP loader runs in Docker and in the local Vite server. For local
development, set these values in `apps/frontend/config/.env` (copy the template
if needed), then run `make run` or the VS Code frontend / All Services PROD task:

```dotenv
FRONTEND_THEME_URL=http://localhost:8333/fred-themes/theme.zip
FRONTEND_THEME_S3_ACCESS_KEY=your-access-key
FRONTEND_THEME_S3_SECRET_KEY=your-secret-key
FRONTEND_THEME_REQUIRED=false
```

Omit both credential settings for a public object. `file:///absolute/path/theme.zip`
also works for a local archive. Shell environment values override `config/.env`.
Local startup requires `curl`, `unzip` and `jq`. Vite serves the validated theme
from a temporary directory ahead of stock assets and never changes `public/`.
After replacing a ZIP, restart the frontend and reload the browser; unset
`FRONTEND_THEME_URL` and restart to return to stock assets. Docker/k3d uses the
same environment settings with its reachable internal storage hostname.

`config.json` selects assets by name, but the files themselves are baked into
the image. A deployment ships its own logos, favicons, default avatars, agent
icons and legal markdown as one **theme archive**: a zip laid out like
`public/`, fetched by the container at startup and served in place of the baked
files.

```
acme-theme-1.0.zip
|-- theme-catalog.json               # selectable themes
|-- themes/
|   |-- acme/
|   |   |-- theme-custom.css          # CSS scoped to acme
|   |   `-- images/acme-logo.svg      # unique image name across the ZIP
|   `-- partner/
|       |-- theme-custom.css
|       `-- images/partner-logo.svg
`-- shared/
    |-- images/icons/customAgent.svg  # image available to every theme
    |-- theme-properties.json         # global branding labels and image names
    |-- theme-translations/en.json    # global English UI label overrides
    |-- theme-translations/fr.json    # global French UI label overrides
    |-- gcu.md  gcu.fr.md  gdpr.md  gdpr.fr.md
    |-- team-admin-charter.md  team-admin-charter.fr.md
    `-- contrib/<brand>/...           # optional branded legal markdown
```

The installer assembles theme folders into the same public URLs as before.
Image paths in CSS and catalog metadata still refer to `/images/`; image names
must be unique across theme folders and `shared/images/`. Existing flat ZIPs
remain supported. Only `/images/**`, `/contrib/**`, root `*.md`, `theme-custom.css`,
`theme-catalog.json`, `theme-properties.json` and `theme-translations/{en,fr}.json` can be overridden;
`index.html`, `config.json` and the bundle never are. Translation JSON can
override UI message keys; omitted keys keep the shipped text. Use CSS selectors such as
`html[data-ui-theme="pebble"][data-theme="light"]` to override any token in
Pebble, Cobalt or Cloud, including colors, fonts and radii. The JSON may set
these branding keys: `siteDisplayName`, `siteTitle`, `siteSubtitle`,
`agentsNicknameSingular`, `agentsNicknamePlural`, `logoName`, `logoNameDark`,
`faviconName`, `faviconNameDark`, `defaultTeamAvatarFile`,
`defaultPersonalAvatarFile`, `agentIconName`, `releaseBrand` and
`contactSupportLink`. It cannot change authentication, feature flags or the
frontend base path. See `theme/` for a working example. Symlinks are dropped and
an archive with entries escaping its root is refused. A zip made from a folder
(`zip -r acme-theme.zip acme-theme/`) is accepted: the wrapper folder is skipped.

To add selectable themes, put entries in `theme-catalog.json`:

```json
{
  "themes": [
    {
      "id": "acme",
      "label": "Acme",
      "base": "pebble",
      "tabTitle": "Acme Portal",
      "faviconName": "acme-icon",
      "faviconNameDark": "acme-icon-dark"
    },
    { "id": "partner", "label": "Partner", "base": "cloud" }
  ]
}
```

Each ID must be unique, lowercase and at most 32 characters; `base` is
`pebble`, `cobalt` or `cloud`. The base supplies all tokens, fonts and shapes.
The optional `tabTitle` (at most 200 characters) and `faviconName` /
`faviconNameDark` (SVG basenames under `images/`, letters, digits, `_` and `-`)
brand the browser tab while that theme is active; without them the tab keeps
`siteDisplayName` and the global favicon, and a missing dark icon reuses the
light one.
Add only the differences in `theme-custom.css`, using selectors such as
`[data-ui-theme="acme"][data-ui-base-theme="pebble"][data-theme="light"]`
and the matching `dark` selector. Include the base attribute so the ZIP rule
wins over the shipped CSS, which loads later. Color tokens always need all
three attributes, even to adjust a shipped theme
(`[data-ui-theme="cobalt"][data-ui-base-theme="cobalt"][data-theme="dark"]`);
only mode-independent rules such as fonts can omit `[data-theme]`. A flat ZIP
holding a root `themes/` or `shared/` directory is read as a structured one. Do not prefix these selectors
with `html`: the admin previews also
need to match them. ZIP themes appear in the profile picker and the admin theme settings,
where an admin can choose a default or hide a theme. Images and fonts placed in
the ZIP are shared assets; CSS can select different assets for each theme.

The page root exposes a clock in the visitor's device time zone. Use
`data-calendar-date="YYYY-MM-DD"` for named dates,
`data-calendar-day-of-year` (1-366) for day-of-year selectors, and
`--fred-seconds-since-midnight` (a unitless number from 0 to 86399) for CSS
calculations. Fred samples on startup, at visible minute boundaries and on
return to the tab. `data-theme-mode` is the selected preference (`system`,
`light`, or `dark`). `data-theme` is the resolved palette.

A catalog entry can opt into scheduled appearance with
`"localDaylight": { "sunrise": "07:30", "sunset": "17:00" }`. Use local
24-hour `HH:MM` with sunrise earlier than sunset. In System mode, Fred uses
Light from sunrise up to sunset and Dark otherwise. Explicit Light and Dark
follow the user's choice. Themes can use the clock to style dawn and dusk
with or without opting in.

Press **Shift+F8** to preview a local date and time in the current tab.
Pick a date or use either day arrow to start at midnight. The minute slider's
24:00 endpoint advances to midnight on the following date. Hiding the
panel keeps the preview active. **Use live time** or a reload restores
the device clock. The preview drives both CSS and scheduled appearance.

The chat also exposes `[data-chat-main]`, `[data-chat-welcome-agent]` and
`[data-chat-agent-icon]` for theme-specific backgrounds and avatars. Scope
these rules under `html[data-ui-theme="<id>"]` so other themes stay unchanged.
The advanced home's section marks are hidden by default: `--home-marker-display:
block` shows them, colored by `--home-marker-color` and sized by
`--home-marker-size`. `--home-marker-rotate` and `--home-marker-radius` shape
both these marks and the banner bullets (a dot by default; `45deg` and `0` give
a diamond). Set them under the same `html[data-ui-theme="<id>"]` scope.
Its featured banner is a large agent card: it reads the theme color tokens
(`--surface-container`, `--secondary`, `--primary`, `--on-surface`…). To give it
its own colors, redefine those tokens on `article[aria-roledescription="slide"]`
under the theme scope, and add a background image there the same way.
The greeting title reads `--home-greeting-color` (default `--on-surface`).

To change UI text, copy a key's nesting from `src/locales/fr/translation.json`
into `theme-translations/fr.json`, for example:

```json
{
  "rework": {
    "uiSettings": { "title": "Mon interface" }
  }
}
```

Use `theme-translations/en.json` for English. Only supplied keys change; the
rest keep their shipped translations. These overrides apply to the whole
deployment, whichever theme is selected: one ZIP carries one set of labels, and
themes in the same ZIP cannot have different labels. Rename "Agents" with the
agent nicknames in `theme-properties.json`. Use `theme-catalog.json` for each theme's display name and
`theme-properties.json` for shared brand labels and image names.

| Variable                                                        | Meaning                                                                                                                                                                                                                                  |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `FRONTEND_THEME_URL`                                            | `https://` (public bucket, presigned URL, or plain S3 object URL) or `file://` (archive mounted from a ConfigMap or volume). Unset: feature off, nothing changes.                                                                        |
| `FRONTEND_THEME_S3_ACCESS_KEY` / `FRONTEND_THEME_S3_SECRET_KEY` | When both are set the request is SigV4-signed, so a private bucket on MinIO, SeaweedFS, AWS or GCS interop works with a plain object URL. The key the control-plane uses for its `content_storage` is enough; a read-only key is better. |
| `FRONTEND_THEME_S3_REGION`                                      | Default `us-east-1`; S3-compatible stores ignore it.                                                                                                                                                                                     |
| `FRONTEND_THEME_REQUIRED`                                       | `false` (default): a fetch or unpack failure logs one warning and the stock assets are served. `true`: the container exits.                                                                                                              |

Behaviour to keep in mind:

- Logo and favicon properties get `.svg` appended; avatars and banners carry
  their extension. A property pointing at a missing file renders a broken
  image, not a 404.
- Browsers cache images: ship a new file name and update the property rather
  than overwriting a file in place. Theme CSS and properties are requested with
  `no-cache`; translation JSON and Markdown are fetched with `no-cache` too.
- A new `gcu.md` does not re-prompt users. Bump `gcu_version` in the
  manager configuration alongside it.
- The archive is applied at container start. After replacing the zip under the
  same name, restart the pods; pointing the URL at a new name rolls them.
- nginx does not listen until the fetch returns, so it gives up after ~16s to
  stay inside the default liveness window: an unreachable store costs a warning,
  not a crashloop. A store that is reachable but slow needs a `startupProbe`,
  which holds the liveness probe off while the archive downloads.

The archive is unpacked into `/var/lib/fred/theme`, outside the web root, and
nginx tries it before the baked file for the supported surfaces above.

Helm wiring is values only, no chart template change:

```yaml
applications:
  frontend:
    extraEnvVars:
      - name: FRONTEND_THEME_URL
        value: "http://minio.data.svc.cluster.local:9000/fred-themes/acme-1.0.zip"
    # Only under readOnlyRootFilesystem: gives the overlay a writable home.
    extraVolumes:
      - name: theme
        emptyDir: { sizeLimit: 256Mi }
    extraVolumeMounts:
      - name: theme
        mountPath: /var/lib/fred/theme
```

**Prefer a prefix your store serves anonymously.** Every byte of the archive is
about to be served unauthenticated by nginx to every browser, so a credential
guarding the fetch protects nothing, and one fewer secret is one fewer thing to
rotate. Grant read on that one prefix and `FRONTEND_THEME_URL` is the whole
configuration. A presigned URL works the same way, until it expires.

When the store insists on authentication, add the two key variables and point
them at a Secret the deployment already has:

```yaml
- name: FRONTEND_THEME_S3_ACCESS_KEY
  valueFrom:
    secretKeyRef: { name: fred-secrets, key: S3_ACCESS_KEY, optional: true }
- name: FRONTEND_THEME_S3_SECRET_KEY
  valueFrom:
    secretKeyRef: { name: fred-secrets, key: S3_SECRET_KEY, optional: true }
```

The Fred chart also creates `s3-credentials` from the control-plane content
storage keys when `applications.frontend.extraEnvVars` configures
`FRONTEND_THEME_URL`. You can reference its `MINIO_ACCESS_KEY` and
`MINIO_SECRET_KEY` keys instead of the example Secret above. It is absent when
the URL is unset or an empty literal, the frontend is disabled, or either key is missing.

`optional: true` matters: without it a missing Secret leaves the pod unschedulable,
which is a hard failure for what is only branding. With it the fetch degrades to
anonymous and the baked assets are served.

The k3d values (fred-deployment-factory's `k3d-apps/fred/values.yaml`) use
`http://seaweedfs:8333/fred-themes/theme.zip`, reusing the stack chart's own
`fred-secrets`.
Upload a new ZIP to the `fred-themes/theme.zip` object in SeaweedFS, then
restart the frontend pods. For example, with an S3 client configured for your
SeaweedFS endpoint and credentials:

```sh
aws --endpoint-url "$SEAWEED_S3_ENDPOINT" s3 cp theme.zip s3://fred-themes/theme.zip
```

`make theme-bundle` packages `theme/` into `theme.zip`, ready to upload. That
directory is a complete working example - round logo and its dark variant, an
agent icon silhouette, a team avatar, and the four legal files - so the target
produces a verifiable archive out of the box; copy it and point `THEME_SRC` at
your own. Its `theme-properties.json` selects `acme-team-avatar.svg` and
`icons/customAgent.svg`; its catalog adds an Acme theme based on Pebble, and
`theme-custom.css` customizes Acme in both light and dark modes.

The target also flags the two layout mistakes that are hard to spot from a
running pod: entries outside the supported surfaces, and an English legal
file with no language variant beside it. `make theme-container-smoke` exercises the whole path against
a locally built image.

## Chat UI

The chat interface is built around the `rework/` component tree and communicates with agent pods via **SSE (Server-Sent Events)** — no WebSocket.

### Rich message rendering

Internal links in model-generated chat text are clickable only when Fred emitted the exact destination during that turn.

Assistant messages are rendered by `rework/components/shared/molecules/MarkdownRenderer` which supports:

| Feature                                            | Syntax                                 |
| -------------------------------------------------- | -------------------------------------- |
| CommonMark + GFM tables, task lists, strikethrough | Standard markdown                      |
| Math (KaTeX)                                       | `$inline$` and `$$block$$`             |
| Mermaid diagrams                                   | ` ```mermaid ` fenced blocks           |
| Syntax-highlighted code                            | ` ```python `, ` ```typescript `, …    |
| Collapsible sections                               | `:::details[Title] … :::`              |
| Citation badges                                    | `[1]`, `[2]`, … linked to source cards |

Citation cards and search-tool details prefer the uploaded filename, preserving
its extension when shortened. The shared detail dialog retains the full filename,
embedded title, author and passage when available. Each retrieved chunk keeps its
own card. Folder paths and attachment labels come from the search contract; storage
references are not display locations. Saved citations without these fields retain
their available metadata rather than guessing their origin.

### Recorded tool details

The execution drawer reads recorded calls and results, including saved conversations
and admin replay. Known tools expose bounded, localized business facts through
`toolDetailProjection`; successful and failed calls share the same input allowlist.
Existing source, document, SQL, web and artifact views keep their own renderers.
Document-read rows show a known filename below the action. Successful paginated
reads distinguish the start, another passage and an exact reread within the same
turn; saved traces reconstruct these cues from completed results. Partial history
does not imply a first read. Calls awaiting approval expose no input details. Unknown tools show a readable
status fallback rather than arbitrary arguments or raw provider responses. Opening
the drawer never runs the tool again.

### SSE transport

`rework/core/hooks/useChatSse.ts` handles the full SSE lifecycle:

- calls control-plane `/prepare-execution` to obtain a short-lived `ExecutionGrant`
- POSTs to the runtime `execute_stream_url` and parses `assistant_delta`, `final`, `tool_call`, `tool_result`, `awaiting_human`, `turn_persisted`, and `node_error` frames
- supports HITL resume via `sendHitlResume()`

## React + TypeScript + Vite

This template provides a minimal setup to get React working in Vite with HMR and some ESLint rules.

Currently, two official plugins are available:

- [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react/README.md) uses [Babel](https://babeljs.io/) for Fast Refresh
- [@vitejs/plugin-react-swc](https://github.com/vitejs/vite-plugin-react-swc) uses [SWC](https://swc.rs/) for Fast Refresh

### Expanding the ESLint configuration

If you are developing a production application, we recommend updating the configuration to enable type aware lint rules:

- Configure the top-level `parserOptions` property like this:

```js
export default {
  // other rules...
  parserOptions: {
    ecmaVersion: "latest",
    sourceType: "module",
    project: ["./tsconfig.json", "./tsconfig.node.json"],
    tsconfigRootDir: __dirname,
  },
};
```

- Replace `plugin:@typescript-eslint/recommended` to `plugin:@typescript-eslint/recommended-type-checked` or `plugin:@typescript-eslint/strict-type-checked`
- Optionally add `plugin:@typescript-eslint/stylistic-type-checked`
- Install [eslint-plugin-react](https://github.com/jsx-eslint/eslint-plugin-react) and add `plugin:react/recommended` & `plugin:react/jsx-runtime` to the `extends` list

## API slices generations

To query our backends, we use [RTK Query](https://redux-toolkit.js.org/rtk-query/overview).
RTK Query hooks (and slices, types...) are generated automaticaly base on our OpenApi specs using [RTK Query code gen](https://redux-toolkit.js.org/rtk-query/usage/code-generation#openapi).

If you need to update one of them, just run one of the command while the corresponding backends is running

- Agentic backend:

  ```sh
  make update-agentic-api
  ```

- Knowledge Flow backend:

  ```sh
  make update-knowledge-flow-api
  ```

- Control Plane backend:

  ```sh
  make update-control-plane-api
  ```

- Fred Runtime:

  ```sh
  make update-runtime-api
  ```

## Manager provisioning

This experimental branch uses Fred's existing `App`, router, layout and sidebar
for manager public configuration, Keycloak login, personal CGU, root bootstrap,
team/personal navigation and `/admin/provisioning` in the administration console. The
generated manager slice is the authority for each step. Root has no implicit
space; imported users accept their own terms and select their declared
teams and projects using the existing team list. For business users, organization
information appears only in Profile; original product routes and non-migrated service
consumers remain mounted. Platform owners land on `/admin/organizations`, beside
Provisioning, and can create an organization with exact existing owner/admin usernames.
This area reuses team-administration components/styles and exposes no business
navigation, including for owners holding team roles. Shared account/preferences,
legal texts and static release notes remain available. The account menu remains
available before admission. The terms assets and `app.gcu_version` are deployed together.

Provisioning imports a ZIP synchronously and shows server counts only after
completion. Errors retain explicit replay guidance because effects can survive
failure. The browser test starts without a prepared root, simulates unavailable
non-migrated services and switches accounts in the same browser.

```sh
make update-control-plane-api       # offline Rust OpenAPI + generated RTK client
make install-test-browser         # install Chromium once
make test-provisioning-browser    # only the isolated real import journey
make test-integration-standalone  # prepare Chromium; run import, prompt and document journeys
```

Browser-test prerequisites and isolation are documented in the
[manager README](../control-plane/README.md#import-through-the-frontend).
For interactive development, Vite proxies `/control-plane` to `http://localhost:8222`;
`VITE_BACKEND_URL_CONTROL_PLANE` overrides this target. Production nginx uses
`FRONTEND_CONTROL_PLANE_UPSTREAM` (default `http://control-plane-backend:8222`).
It resolves that service at request time. Browser calls retain `/control-plane/v1`
and the bearer header in both cases.

## Technical monitor

Platform administrators have a technical status page at `/admin/monitor`. It uses
the separate Rust [monitor](../monitor/README.md), via `/monitor/v1/status`.
`make update-monitor-api` regenerates its client from the Rust OpenAPI contract.
Vite proxies `/monitor` to `VITE_BACKEND_URL_MONITOR` (default port 8223); the
production image uses `FRONTEND_MONITOR_UPSTREAM`. The server also enforces the
platform-admin permission; hiding the navigation item is not an access boundary.

## Conversation forks

Completed replies with a durable native anchor offer a Branch action. It reserves
and opens an independent conversation in the same space with the same agent and
copied title. The original conversation is unchanged, including when a later turn
is still running. Pending forks remain visible in the conversation list with an
accessible preparing indicator; canonical session polling survives navigation and
reload. History and sending remain blocked until ready. Failed preparation has an
explicit retry, and unavailable files appear as warnings.

The provenance link uses the normal source metadata read and becomes unavailable
text when that read is refused. No checkpoint identifiers or message deep links
are exposed. The existing composer restores saved choices, validates them against
current controls and model offers, and reports a fallback to the recommended model
when necessary. A fork's first new turn does not regenerate its copied title.

`node tests/fork-browser.mjs` exercises the real chat and list components in
Chromium with isolated HTTP fixtures and `vite.fork-browser.config.ts`. It does not call deployed services and does
not replace the operator's end-to-end reception.

## Weaver conversation titles

Organization Owners select an optional conversation-title model in the existing
Models settings drawer, using the server's `selectable` facts and the organization's
permitted offers. The complete revisioned policy preserves this choice on other
edits and explicitly clears it when its offer is revoked. English and French labels
explain the default and unavailable-model behavior. Failed writes retain the
server state and show the existing policy error toast.

The chat sends no title authority flag. `session_title` events invalidate canonical
session/list queries only for the originating turn and identity, including detached
turns. They never apply a generated string to the active chat. The editor submits
explicit manual confirmation even for unchanged text, allowing the server to reject
late generated results from other tabs. Navigation and identity guards are shared
with the existing managed chat flow. See the
[Control Plane contract](../control-plane/README.md#automatic-conversation-titles)
for atomicity, eligibility and rollout requirements.

## Local marketplace

The prompts, skills and agents marketplace pages use the generated Control Plane
snapshot API described in [Local marketplace API](../control-plane/README.md#local-marketplace-api).
Catalogue access comes from `/me/marketplaces`, independently of library access.
Resource libraries offer a common proposal dialog; it explicitly distinguishes a
new entry from a replacement of an identified entry. Catalogue pages expose the
server-authorized pending proposals, current publications, decisions and withdrawal
actions. An organization Editor's proposal publishes immediately. Refusal,
cancellation, replacement and withdrawal remove the affected content; the UI has
no publication history. A removed saved submission returns `proposal_removed` and
its detail is unavailable.

Installation creates an independent resource in a compatible writable space.
The receipt is checked before offering navigation to its resource; agents reuse
the library's existing capability-preparation status. A deleted resource is not
recreated by retrying its installation. No installed-copy synchronization exists.
Submission and installation keep only their request and idempotency key in
`sessionStorage`, scoped by the authenticated issuer/subject and source resource
or catalogue entry. Closing/reopening the dialog or reloading the same tab offers
an explicit retry of that exact request, even if the source revision has changed.
The catalogue's saved proposal attempts also open this dialog when the source
resource or space no longer exists. Recovery sends the saved request and key
without consulting source eligibility or reconstructing a new proposal; the
backend checks current replay rights. A new proposal still requires a currently
eligible source. No package, permission or result is persisted. Replaying asks the server for the
retained proposal or installation receipt; a new operation is offered explicitly
only after a result or a definite refusal. Installation recovery and receipt
access do not depend on the current publication detail: a saved request can be
replayed after withdrawal, under the backend's current authorization checks.
A new installation still requires an available publication. Storage failure blocks a new send.
This recovery lasts for the tab's storage lifetime, not after it is cleared.
Discovery revalidation keeps an open prompt proposal mounted. Open marketplace
details revalidate on window focus, explicit catalogue refresh and the existing
60-second polling interval, including details opened from Home. Verification
blocks fresh commands without discarding the open form or a saved attempt;
a confirmed detail refusal removes its package and actions. Identity changes
renew subscriptions and clear local review state; retained callbacks and late
responses cannot operate in the replacement context. Publication conflicts
require an explicit new review and never automatically repeat a decision.

RTK catalogue traversal follows all cursors with the existing bounded resource
catalogue reader (100 pages, 60 seconds); a failed or incomplete traversal never
appears as a complete list. The UI filters that result and displays 20 items per
page. Catalogue, source and destination selectors use identities, not names.

The existing marketplace pages also offer Explore, backed by the organization
resource directory with server-side token search, kind filtering and 20-item pages.
Prompt, skill and agent library editors use the shared `SwitchRow` to opt source
metadata into discovery; the default is off and personal resources are excluded.
Explore displays metadata only. `can_read` offers a link into the existing source
library, without copying, importing or granting access. An Organization Admin
without catalogue access sees Explore without issuing entry/proposal queries.
Team discovery uses the existing Teams page and TeamCard, under the same
organization eligibility and its own visibility/join rules.

Cards reuse `ResourceCard`; frozen prompt and skill previews reuse `PromptContent`
and `SkillFileView` from the libraries. Agent proposals surface portability
rejections, including active source-corpus bindings; they do not silently strip
those dependencies or include skills automatically.

Library prompt favorites remain separate from publication and discovery.
The retired Swift agent likes, direct publication/import and publishing-quota
screens are not mapped to local catalogue entries; the snapshot API has no likes
contract. Functional reception on a deployment is separate from local frontend
checks.

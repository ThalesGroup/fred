# Native web research

Installing this package registers `web_research` through `fred.capabilities`.
This package owns the two tools, their citations and platform settings routes; like every other
capability it calls the typed SDK port (`ctx.services.web_research`). The engine
and search providers are runtime services in `fred_runtime/app/web_research_*.py`.
Deployment configuration and user identity stay outside model arguments.

Select the capability on an agent to use it. Fred starts its engine automatically:
no deployment activation flag, extra process, MCP server, local certificate or
service token is required. Without `proxy_url`, outbound access
is direct. An explicitly configured HTTP(S) forward proxy routes all research
traffic; its operator enforces the final DNS/destination policy.

See the package configuration and capability implementation in
[`fred_capability_web_research`](fred_capability_web_research/).

A platform administrator can edit policy overrides in Admin > Features for the
selected pod. The capability's `/platform/settings` routes use Control Plane
`manage_platform` authorization; the runtime stores overrides in its own SQL
database. Empty fields inherit deployment defaults, and removing all overrides
restores that policy. Proxy settings and provider credentials remain deployment
configuration. Quotas can use calendar days or months and report their reset time.

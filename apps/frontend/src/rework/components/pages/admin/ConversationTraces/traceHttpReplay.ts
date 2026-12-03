// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import type {
  TraceHttpEvidence,
  TraceHttpReplayAuth,
  TraceMaskedDocument,
} from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import { traceBytes } from "./traceControls";

export const traceReplayFormats = ["python", "curl", "powershell"] as const;
type TraceReplayFormat = (typeof traceReplayFormats)[number];

export type ReplayRequest = {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
  auth: TraceHttpReplayAuth;
  requiresUrl?: boolean;
};

type ReplayAvailability = { status: "ready"; request: ReplayRequest } | { status: "incomplete" | "unsupported" };

export function traceReplayAuth(
  auth: TraceHttpReplayAuth | null | undefined,
  legacyBearer?: boolean,
): TraceHttpReplayAuth {
  if (auth?.scheme === "azure_apim" && !auth.subscription_header) return { scheme: "unknown" };
  return auth ?? { scheme: legacyBearer ? "bearer" : "unknown" };
}

export function prepareTraceHttpReplay(exchange: TraceHttpEvidence): ReplayAvailability {
  const { method, target, request_headers: headers, request_body: body } = exchange;
  if (!body?.complete) return { status: "incomplete" };
  const contentType = headers["content-type"];
  const encoding = headers["content-encoding"];
  try {
    const url = new URL(target);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      (encoding && encoding.toLowerCase() !== "identity")
    ) {
      return { status: "unsupported" };
    }
    const replayHeaders: Record<string, string> = {};
    if (contentType) replayHeaders["Content-Type"] = contentType;
    if (headers.accept) replayHeaders.Accept = headers.accept;
    if (!Object.values(replayHeaders).every((value) => /^[\x20-\x7e]+$/.test(value))) {
      return { status: "unsupported" };
    }
    const payload = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(traceBytes(body.data));
    if (payload.includes("\0")) return { status: "unsupported" };
    const legacyBearer =
      exchange.bearer_replay === true &&
      method === "POST" &&
      /\/(?:chat\/completions|responses)\/?$/.test(url.pathname) &&
      contentType?.split(";", 1)[0].trim().toLowerCase() === "application/json";
    return {
      status: "ready",
      request: {
        url: target,
        method,
        headers: replayHeaders,
        body: payload,
        auth: traceReplayAuth(exchange.replay_auth, legacyBearer),
        requiresUrl: exchange.replay_requires_url,
      },
    };
  } catch {
    return { status: "unsupported" };
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === "object" && !Array.isArray(value);
}

export function maskedTraceReplayBody(document: TraceMaskedDocument): string | undefined {
  const body: unknown = document.data;
  if (!isObject(body) || !Array.isArray(body.tools)) return;
  const originalTools: unknown[] = body.tools;
  const maskedSchemas = new Set<number>();
  for (const { parent, key, value_type } of document.annotations ?? []) {
    const [field, index, functionKey] = parent;
    if (
      key === "parameters" &&
      value_type === "object" &&
      parent.length === 3 &&
      field === "tools" &&
      typeof index === "number" &&
      functionKey === "function"
    ) {
      maskedSchemas.add(index);
    }
  }
  const usedNames = new Set<string>();
  for (const tool of originalTools) {
    if (
      isObject(tool) &&
      tool.type === "function" &&
      isObject(tool.function) &&
      typeof tool.function.name === "string"
    ) {
      usedNames.add(tool.function.name);
    }
  }

  let changed = false;
  let nextAlias = 1;
  const tools = originalTools.map((tool, index) => {
    if (!isObject(tool) || tool.type !== "function" || !isObject(tool.function)) return tool;
    const func = { ...tool.function };
    if (maskedSchemas.has(index) && !("parameters" in func)) {
      func.parameters = { type: "object", properties: {}, additionalProperties: false };
    }
    if (func.name === "<redacted>") {
      let alias = `masked_tool_${nextAlias++}`;
      while (usedNames.has(alias)) alias = `masked_tool_${nextAlias++}`;
      func.name = alias;
    }
    if (func.name === tool.function.name && func.parameters === tool.function.parameters) return tool;
    changed = true;
    return { ...tool, function: func };
  });
  return changed ? JSON.stringify({ ...body, tools }, null, 2) : undefined;
}

function pythonString(value: string): string {
  return "'" + JSON.stringify(value).slice(1, -1).replaceAll('\\"', '"').replaceAll("'", "\\'") + "'";
}

function replayCredentials(auth: TraceHttpReplayAuth) {
  if (auth.scheme === "azure_apim" && auth.subscription_header) {
    return { header: auth.subscription_header, prefix: "", env: "AZURE_APIM_SUBSCRIPTION_KEY" };
  }
  if (auth.scheme === "bearer") return { header: "Authorization", prefix: "Bearer ", env: "OPENAI_API_KEY" };
}

const entraPython = [
  "def entra_access_token():",
  "    import json",
  "    import re",
  "    from urllib.parse import urlencode",
  "",
  '    tenant = require_env("AZURE_AD_TENANT_ID")',
  '    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9.-]*", tenant):',
  '        sys.exit("AZURE_AD_TENANT_ID must be a tenant ID or domain name.")',
  "    form = urlencode({",
  '        "grant_type": "client_credentials",',
  '        "client_id": require_env("AZURE_AD_CLIENT_ID"),',
  '        "client_secret": require_env("AZURE_AD_CLIENT_SECRET"),',
  '        "scope": require_env("AZURE_AD_CLIENT_SCOPE"),',
  "    })",
  '    conn = HTTPSConnection("login.microsoftonline.com", timeout=20)',
  "    try:",
  '        conn.request("POST", f"/{tenant}/oauth2/v2.0/token", form,',
  '                     {"Content-Type": "application/x-www-form-urlencoded"})',
  "        with conn.getresponse() as response:",
  "            if response.status != 200:",
  '                sys.exit(f"Microsoft Entra token request failed (HTTP {response.status}).")',
  '            token = json.load(response).get("access_token")',
  "    finally:",
  "        conn.close()",
  "    if not token:",
  '        sys.exit("Microsoft Entra did not return an access token.")',
  "    return token",
  "",
  "",
];

function pythonScript({ url, method, headers, body, auth, requiresUrl }: ReplayRequest): string {
  const credentials = replayCredentials(auth);
  const entra = auth.scheme === "azure_apim" && auth.requires_bearer === true;
  return [
    "from http.client import HTTPConnection, HTTPSConnection",
    "from pathlib import Path",
    "import sys",
    "from urllib.parse import urlsplit",
    "",
    "URL = " + pythonString(url),
    "METHOD = " + pythonString(method),
    ...(credentials
      ? []
      : [
          '# Set AUTH_HEADER, for example "Ocp-Apim-Subscription-Key".',
          "# Choose the .env key with API_KEY_ENV, or supply the key with API_KEY.",
        ]),
    credentials ? "AUTH_HEADER = " + JSON.stringify(credentials.header) : "AUTH_HEADER = None",
    "AUTH_PREFIX = " + JSON.stringify(credentials?.prefix ?? ""),
    credentials ? "API_KEY_ENV = " + JSON.stringify(credentials.env) : "API_KEY_ENV = None",
    "API_KEY = None",
    "HEADERS = " + JSON.stringify(headers),
    "BODY = " + pythonString(body),
    "",
    "def read_env(name):",
    '    env_path = Path(__file__).resolve().with_name(".env")',
    "    if env_path.is_file():",
    '        for line in env_path.read_text(encoding="utf-8-sig").splitlines():',
    '            key, sep, value = line.partition("=")',
    "            if sep and key.strip() == name:",
    '                return value.strip().strip("\'\\\"")',
    "    return None",
    "",
    "def require_env(name):",
    "    value = read_env(name)",
    "    if not value:",
    '        sys.exit(f"Set {name} in the .env file next to this script.")',
    "    return value",
    "",
    "",
    ...(entra ? entraPython : []),
    `url = urlsplit(${requiresUrl ? 'require_env("FRED_REPLAY_URL")' : 'URL or require_env("FRED_REPLAY_URL")'})`,
    'if url.scheme not in ("http", "https") or not url.hostname or url.username or url.password or url.fragment:',
    '    sys.exit("Set URL to the provider endpoint.")',
    'if "{model}" in url.path:',
    "    import json",
    "    import re",
    "    from urllib.parse import quote",
    "    try:",
    '        model = json.loads(BODY).get("model")',
    "    except (ValueError, AttributeError):",
    "        model = None",
    '    if not isinstance(model, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.:-]*", model):',
    '        sys.exit("Set FRED_REPLAY_URL to a concrete endpoint. The request has no usable model for {model}.")',
    '    url = url._replace(path=url.path.replace("{model}", quote(model, safe="")))',
    "",
    "if AUTH_HEADER:",
    "    if API_KEY is None and not API_KEY_ENV:",
    '        sys.exit("Set API_KEY_ENV to the name of the key in .env, or set API_KEY.")',
    "    api_key = API_KEY if API_KEY is not None else read_env(API_KEY_ENV)",
    "    if not api_key:",
    '        sys.exit(f"Set API_KEY or add {API_KEY_ENV} to the .env file next to this script.")',
    "    HEADERS[AUTH_HEADER] = AUTH_PREFIX + api_key",
    ...(entra
      ? ['HEADERS["Authorization"] = "Bearer " + (read_env("AZURE_APIM_BEARER_TOKEN") or entra_access_token())']
      : []),
    "",
    'connection_type = HTTPSConnection if url.scheme == "https" else HTTPConnection',
    "connection = connection_type(url.hostname, url.port, timeout=60)",
    'path = url.path or "/"',
    "if url.query:",
    '    path += "?" + url.query',
    "try:",
    '    connection.request(METHOD, path, body=BODY.encode("utf-8"), headers=HEADERS)',
    "    with connection.getresponse() as response:",
    '        print(f"HTTP {response.status}", flush=True)',
    "        for line in response:",
    "            sys.stdout.buffer.write(line)",
    "            sys.stdout.buffer.flush()",
    "finally:",
    "    connection.close()",
    "",
  ].join("\n");
}

const curlFlags = "--disable --silent --show-error --no-buffer --globoff --path-as-is --proto '=http,https'";
const curlStatus = "\\nHTTP %{http_code}\\n";

function curlOptions({ url, method, headers, requiresUrl }: ReplayRequest): [string, string][] {
  return [
    ...(requiresUrl ? [] : [["url", url] as [string, string]]),
    ["request", method],
    ...Object.entries(headers).map(([name, value]): [string, string] => ["header", name + ": " + value]),
    ["write-out", curlStatus],
  ];
}

function shellString(value: string): string {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

function curlCommand(request: ReplayRequest): string {
  const credentials = replayCredentials(request.auth);
  const entra = request.auth.scheme === "azure_apim" && request.auth.requires_bearer;
  return [
    ...(credentials ? [] : ["# Add any provider-specific authentication headers to the curl command."]),
    ...(request.requiresUrl && request.url ? ["# Captured URL (incomplete): " + JSON.stringify(request.url)] : []),
    "printf '%s' " + shellString(request.body) + " |",
    "  curl " + curlFlags + " \\",
    ...(request.requiresUrl ? ['    --url "${FRED_REPLAY_URL:?Set FRED_REPLAY_URL for this request}" \\'] : []),
    ...curlOptions(request).map(([name, value]) => "    --" + name + " " + shellString(value) + " \\"),
    ...(credentials
      ? [
          `    --header "${credentials.header}: ${credentials.prefix}\${${credentials.env}:?Set ${credentials.env} for this URL}" \\`,
        ]
      : []),
    ...(entra
      ? ['    --header "Authorization: Bearer ${AZURE_APIM_BEARER_TOKEN:?Set AZURE_APIM_BEARER_TOKEN}" \\']
      : []),
    "    --data-binary @-",
    "",
  ].join("\n");
}

function powerShellCommand(request: ReplayRequest): string {
  // Use ASCII source and a UTF-8 file so Windows PowerShell keeps Unicode and exact line endings.
  const body = JSON.stringify({ body: request.body }).replace(/[^\x20-\x7e]/g, (character) => {
    return "\\u" + character.charCodeAt(0).toString(16).padStart(4, "0");
  });
  const credentials = replayCredentials(request.auth);
  const entra = request.auth.scheme === "azure_apim" && request.auth.requires_bearer;
  const authFlags = [
    ...(credentials ? [`--header "${credentials.header}: ${credentials.prefix}$env:${credentials.env}" `] : []),
    ...(entra ? ['--header "Authorization: Bearer $env:AZURE_APIM_BEARER_TOKEN" '] : []),
  ];
  // curl reads quoted options from stdin, bypassing legacy PowerShell's native argument quoting.
  return [
    "& {",
    ...(request.requiresUrl && request.url ? ["  # Captured URL (incomplete): " + JSON.stringify(request.url)] : []),
    credentials
      ? `  if (-not $env:${credentials.env}) { throw 'Set $env:${credentials.env} for this URL.' }`
      : "  # Add any provider-specific authentication headers to the curl options.",
    ...(entra ? ["  if (-not $env:AZURE_APIM_BEARER_TOKEN) { throw 'Set $env:AZURE_APIM_BEARER_TOKEN.' }"] : []),
    ...(request.requiresUrl ? ["  if (-not $env:FRED_REPLAY_URL) { throw 'Set $env:FRED_REPLAY_URL.' }"] : []),
    "  $body = (ConvertFrom-Json -InputObject @'",
    body,
    "'@).body",
    "  $options = @'",
    ...curlOptions(request).map(([name, value]) => name + " = " + JSON.stringify(value)),
    "'@",
    ...(request.requiresUrl
      ? ['  $options += "`nurl = " + (ConvertTo-Json -InputObject $env:FRED_REPLAY_URL -Compress)']
      : []),
    "  $bodyFile = [IO.Path]::GetTempFileName()",
    "  try {",
    "    [IO.File]::WriteAllText($bodyFile, $body, [Text.UTF8Encoding]::new($false))",
    "    $options | curl.exe " + curlFlags + " --config - " + "\x60",
    "      " + authFlags.join("") + '--data-binary "@$bodyFile"',
    "  } finally {",
    "    Remove-Item -LiteralPath $bodyFile -Force",
    "  }",
    "}",
    "",
  ].join("\n");
}

const replayGenerators = { python: pythonScript, curl: curlCommand, powershell: powerShellCommand };

export function formatTraceHttpReplay(request: ReplayRequest, format: TraceReplayFormat): string {
  return replayGenerators[format](request);
}

# fred_core/model/http_clients.py
#
# Copyright Thales 2025
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.


from __future__ import annotations

import asyncio
import atexit
import ipaddress
import logging
import os
import threading
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Any, Dict, Optional, Tuple
from urllib.request import getproxies

import httpx
from fred_core.common import ModelConfiguration
from fred_core.model.diagnostics import (
    observe_async_model_response,
    observe_model_response,
)
from fred_core.model.eval_http import EvalModelClient
from fred_core.model.streamed_tool_call_ids import (
    AsyncToolCallIdTransport,
    ToolCallIdTransport,
)

logger = logging.getLogger(__name__)


@contextmanager
def _silence_asyncio_debug_logs():
    """
    Temporarily suppress asyncio logger output during teardown-only loop creation.

    Why this exists:
    - synchronous shutdown may need a short-lived event loop to close the shared
      async HTTPX client
    - pytest may already have closed captured log streams at process teardown,
      and asyncio emits a debug line when constructing a new loop

    How to use it:
    - wrap `asyncio.run(...)` calls used purely for teardown

    Example:
    - `with _silence_asyncio_debug_logs(): asyncio.run(_close())`
    """
    asyncio_logger = logging.getLogger("asyncio")
    previous_disabled = asyncio_logger.disabled
    asyncio_logger.disabled = True
    try:
        yield
    finally:
        asyncio_logger.disabled = previous_disabled


# ---------------------------------------------------------------------------
# Public types
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class TransportTuning:
    """
    Pure, deterministic representation of transport tuning derived from YAML.
    Safe to log (no secrets). Stable across providers.
    """

    limits: httpx.Limits
    timeout: httpx.Timeout


# ---------------------------------------------------------------------------
# Defaults (single source of truth for transport)
# ---------------------------------------------------------------------------

_DEFAULT_LIMITS = {
    "max_connections": 500,
    "max_keepalive_connections": 50,  # keep-alive ON by default (production-friendly)
    "keepalive_expiry_seconds": 10.0,
}

_DEFAULT_TIMEOUT = {
    # Under load, "pool" timeout prevents infinite wait for a free connection.
    "connect": 10.0,
    "read": 120.0,
    "write": 30.0,
    "pool": 5.0,
}


# ---------------------------------------------------------------------------
# Global singleton state (thread-safe)
# ---------------------------------------------------------------------------

_LOCK = threading.RLock()
_SHARED_TUNING: Optional[TransportTuning] = None
_SYNC_CLIENT: Optional[httpx.Client] = None
_ASYNC_CLIENT: Optional[httpx.AsyncClient] = None


# ---------------------------------------------------------------------------
# Parsing helpers (pure)
# ---------------------------------------------------------------------------


def _as_nonneg_int(v: Any, name: str) -> int:
    try:
        iv = int(v)
    except Exception as e:
        raise ValueError(f"{name} must be an int") from e
    if iv < 0:
        raise ValueError(f"{name} must be >= 0")
    return iv


def _as_nonneg_float(v: Any, name: str) -> float:
    try:
        fv = float(v)
    except Exception as e:
        raise ValueError(f"{name} must be a float") from e
    if fv < 0:
        raise ValueError(f"{name} must be >= 0")
    return fv


def _parse_limits(settings: Dict[str, Any]) -> httpx.Limits:
    cfg = settings.get("http_client_limits")
    if cfg is None:
        cfg = {}
    if not isinstance(cfg, dict):
        logger.warning(
            "[NET] http_client_limits ignored (expected dict, got %s).",
            type(cfg).__name__,
        )
        cfg = {}

    merged = {**_DEFAULT_LIMITS, **cfg}

    return httpx.Limits(
        max_connections=_as_nonneg_int(
            merged["max_connections"], "http_client_limits.max_connections"
        ),
        max_keepalive_connections=_as_nonneg_int(
            merged["max_keepalive_connections"],
            "http_client_limits.max_keepalive_connections",
        ),
        keepalive_expiry=_as_nonneg_float(
            merged["keepalive_expiry_seconds"],
            "http_client_limits.keepalive_expiry_seconds",
        ),
    )


def _parse_timeout(settings: Dict[str, Any]) -> httpx.Timeout:
    # Transport timeouts should come from "timeout".
    # For backward compatibility, if only request_timeout is provided, reuse it for transport.
    raw_timeout = settings.get("timeout", None)
    raw_request = settings.get("request_timeout", None)

    if raw_timeout is None and raw_request is not None:
        logger.warning(
            "[NET] timeout not set; using request_timeout=%s for transport. Set timeout to avoid this fallback.",
            raw_request,
        )
        raw = raw_request
    else:
        raw = raw_timeout

    # Numeric: apply to all phases.
    if isinstance(raw, (int, float)):
        return httpx.Timeout(float(raw))

    # Dict: connect/read/write/pool (recommended).
    if isinstance(raw, dict):
        merged = {**_DEFAULT_TIMEOUT, **raw}
        return httpx.Timeout(
            connect=_as_nonneg_float(merged["connect"], "timeout.connect"),
            read=_as_nonneg_float(merged["read"], "timeout.read"),
            write=_as_nonneg_float(merged["write"], "timeout.write"),
            pool=_as_nonneg_float(merged["pool"], "timeout.pool"),
        )

    # Missing or unsupported type -> defaults
    if raw is not None:
        logger.warning(
            "[NET] timeout ignored (expected number or dict, got %s).",
            type(raw).__name__,
        )

    return httpx.Timeout(
        connect=_DEFAULT_TIMEOUT["connect"],
        read=_DEFAULT_TIMEOUT["read"],
        write=_DEFAULT_TIMEOUT["write"],
        pool=_DEFAULT_TIMEOUT["pool"],
    )


def compute_transport_tuning(settings: Dict[str, Any]) -> TransportTuning:
    """
    Pure function: returns the tuning that SHOULD be applied for a given settings dict.
    Does not mutate settings and does not allocate clients.
    """
    return TransportTuning(
        limits=_parse_limits(settings),
        timeout=_parse_timeout(settings),
    )


def strip_transport_settings(settings: Dict[str, Any]) -> None:
    """
    Mutating helper: removes transport-only keys so they do NOT get forwarded
    into LangChain wrapper kwargs (which may not accept dict timeouts etc.).
    """
    settings.pop("http_client_limits", None)
    settings.pop("timeout", None)
    # keep request_timeout so it can be forwarded to the LLM wrapper as a per-request timeout


# ---------------------------------------------------------------------------
# Singleton allocation + shutdown
# ---------------------------------------------------------------------------


def _environment_proxy_mounts() -> dict[str, str | None]:
    # Supplying a transport disables HTTPX's automatic environment proxy mounts.
    proxies = getproxies()
    bypass = [host.strip() for host in proxies.get("no", "").split(",") if host.strip()]
    if "*" in bypass:
        return {}
    mounts: dict[str, str | None] = {}
    for scheme in ("http", "https", "all"):
        if proxy := proxies.get(scheme):
            mounts[f"{scheme}://"] = proxy if "://" in proxy else f"http://{proxy}"
    for host in bypass:
        if "://" in host:
            pattern = host
        else:
            try:
                address = ipaddress.ip_address(host.split("/", 1)[0])
            except ValueError:
                prefix = "" if host.lower() == "localhost" else "*"
                pattern = f"all://{prefix}{host}"
            else:
                pattern = f"all://[{host}]" if address.version == 6 else f"all://{host}"
        mounts[pattern] = None
    return mounts


def get_shared_stack(
    cfg: ModelConfiguration,
    *,
    settings: Optional[Dict[str, Any]] = None,
) -> Tuple[TransportTuning, httpx.Client, httpx.AsyncClient]:
    """
    Returns (tuning, sync_client, async_client).

    Industrial constraints:
    - single connection pool for the process (predictable, measurable)
    - explicit, bounded timeouts including pool timeout (no silent hangs)
    - safe init in multi-threaded startup
    - deterministic cleanup at process exit

    IMPORTANT:
    - The first call initializes the singleton using the provided settings (or cfg.settings).
    - Subsequent calls return the existing stack; if settings differ, we log and ignore.
    """
    global _SHARED_TUNING, _SYNC_CLIENT, _ASYNC_CLIENT

    # We never want to mutate cfg.settings (could be reused elsewhere)
    effective_settings = dict(
        settings if settings is not None else (cfg.settings or {})
    )
    requested = compute_transport_tuning(effective_settings)

    with _LOCK:
        if _SHARED_TUNING is None:
            proxies = _environment_proxy_mounts()
            sync_client = httpx.Client(
                transport=ToolCallIdTransport(
                    httpx.HTTPTransport(limits=requested.limits)
                ),
                mounts={
                    pattern: ToolCallIdTransport(
                        httpx.HTTPTransport(proxy=proxy, limits=requested.limits)
                    )
                    if proxy is not None
                    else None
                    for pattern, proxy in proxies.items()
                },
                timeout=requested.timeout,
                event_hooks={"response": [observe_model_response]},
            )
            try:
                client_type = (
                    EvalModelClient
                    if os.getenv("FRED_EVAL_MODE", "").lower() == "true"
                    else httpx.AsyncClient
                )
                async_client = client_type(
                    transport=AsyncToolCallIdTransport(
                        httpx.AsyncHTTPTransport(limits=requested.limits)
                    ),
                    mounts={
                        pattern: AsyncToolCallIdTransport(
                            httpx.AsyncHTTPTransport(
                                proxy=proxy, limits=requested.limits
                            )
                        )
                        if proxy is not None
                        else None
                        for pattern, proxy in proxies.items()
                    },
                    timeout=requested.timeout,
                    event_hooks={"response": [observe_async_model_response]},
                )
            except Exception:
                sync_client.close()
                raise
            _SHARED_TUNING = requested
            _SYNC_CLIENT = sync_client
            _ASYNC_CLIENT = async_client

            atexit.register(shutdown_shared_clients)

            logger.info(
                "[NET] Shared HTTPX stack init provider=%s "
                "limits(max_conn=%s keepalive=%s keepalive_expiry=%ss) "
                "timeout(connect=%ss read=%ss write=%ss pool=%ss)",
                cfg.provider,
                _SHARED_TUNING.limits.max_connections,
                _SHARED_TUNING.limits.max_keepalive_connections,
                _SHARED_TUNING.limits.keepalive_expiry,
                _SHARED_TUNING.timeout.connect,
                _SHARED_TUNING.timeout.read,
                _SHARED_TUNING.timeout.write,
                _SHARED_TUNING.timeout.pool,
            )
            logger.debug(
                "[NET][TUNING] provider=%s applied_limits={max=%s keepalive=%s exp=%ss} "
                "applied_timeout={connect=%ss read=%ss write=%ss pool=%ss}",
                cfg.provider,
                _SHARED_TUNING.limits.max_connections,
                _SHARED_TUNING.limits.max_keepalive_connections,
                _SHARED_TUNING.limits.keepalive_expiry,
                _SHARED_TUNING.timeout.connect,
                _SHARED_TUNING.timeout.read,
                _SHARED_TUNING.timeout.write,
                _SHARED_TUNING.timeout.pool,
            )
        else:
            if requested != _SHARED_TUNING:
                logger.warning(
                    "[NET] Shared HTTPX stack already initialized; ignoring new tuning. "
                    "provider=%s requested=%s active=%s",
                    cfg.provider,
                    requested,
                    _SHARED_TUNING,
                )
            else:
                logger.debug(
                    "[NET][TUNING] provider=%s reusing shared stack "
                    "limits(max=%s keepalive=%s exp=%ss) "
                    "timeout(connect=%ss read=%ss write=%ss pool=%ss)",
                    cfg.provider,
                    _SHARED_TUNING.limits.max_connections,
                    _SHARED_TUNING.limits.max_keepalive_connections,
                    _SHARED_TUNING.limits.keepalive_expiry,
                    _SHARED_TUNING.timeout.connect,
                    _SHARED_TUNING.timeout.read,
                    _SHARED_TUNING.timeout.write,
                    _SHARED_TUNING.timeout.pool,
                )

        assert _SHARED_TUNING is not None
        assert _SYNC_CLIENT is not None
        assert _ASYNC_CLIENT is not None
        return _SHARED_TUNING, _SYNC_CLIENT, _ASYNC_CLIENT


def shutdown_shared_clients() -> None:
    """
    Best-effort shutdown. Never raises.

    Why this function exists:
    - tests and short-lived processes must close shared HTTPX clients without
      producing teardown noise once pytest has already closed captured streams

    How to use it:
    - call during synchronous teardown; successful shutdown stays silent, while
      close failures are still logged
    """
    global _SYNC_CLIENT, _ASYNC_CLIENT

    with _LOCK:
        sync_client = _SYNC_CLIENT
        async_client = _ASYNC_CLIENT
        _SYNC_CLIENT = None
        _ASYNC_CLIENT = None

    if sync_client is not None:
        try:
            sync_client.close()
        except Exception:
            logger.exception("[NET] Error closing Sync HTTPX client.")

    if async_client is not None:

        async def _close() -> None:
            await async_client.aclose()

        try:
            try:
                loop = asyncio.get_running_loop()
            except RuntimeError:
                loop = None

            if loop is not None and loop.is_running():
                # Best-effort scheduling; avoids blocking shutdown in async servers.
                loop.create_task(_close())
            else:
                with _silence_asyncio_debug_logs():
                    asyncio.run(_close())
        except Exception:
            logger.exception("[NET] Error closing Async HTTPX client.")


async def async_shutdown_shared_clients() -> None:
    """
    Async variant that awaits async client closure when a running loop is available.

    Why this function exists:
    - async teardown paths should await shared client closure directly without
      adding success-only log noise to tests
    """
    global _SYNC_CLIENT, _ASYNC_CLIENT

    with _LOCK:
        sync_client = _SYNC_CLIENT
        async_client = _ASYNC_CLIENT
        _SYNC_CLIENT = None
        _ASYNC_CLIENT = None

    if sync_client is not None:
        try:
            sync_client.close()
        except Exception:
            logger.exception("[NET] Error closing Sync HTTPX client.")

    if async_client is not None:
        try:
            await async_client.aclose()
        except Exception:
            logger.exception("[NET] Error closing Async HTTPX client.")

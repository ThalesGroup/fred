# Copyright Thales 2026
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

import asyncio
import shutil
import socket
import subprocess
from types import SimpleNamespace

import httpx2
import pytest
import uvicorn
from fastapi import FastAPI, Response
from fred_core.tasks.models import IngestionProcessingProfile
from sqlalchemy.ext.asyncio import create_async_engine

from knowledge_flow_backend.common.remote_extraction import RemoteExtractionConfig, RemoteExtractorConfig
from knowledge_flow_backend.common.structures import AppConfig
from knowledge_flow_backend.features.scheduler.remote_dispatch import RemoteExtractionDispatcher
from knowledge_flow_backend.main_extractor import Extractor


@pytest.mark.integration
@pytest.mark.asyncio
async def test_extraction_clients_require_a_trusted_certificate_and_hostname(tmp_path, monkeypatch):
    openssl = shutil.which("openssl")
    if not openssl:
        pytest.skip("OpenSSL is needed for the loopback TLS test")
    certificate = tmp_path / "certificate.pem"
    key = tmp_path / "key.pem"
    subprocess.run(
        [
            openssl,
            "req",
            "-x509",
            "-newkey",
            "rsa:2048",
            "-nodes",
            "-days",
            "1",
            "-subj",
            "/CN=127.0.0.1",
            "-addext",
            "subjectAltName=IP:127.0.0.1",
            "-out",
            str(certificate),
            "-keyout",
            str(key),
        ],
        check=True,
        capture_output=True,
    )
    app = FastAPI()

    @app.get("/verify")
    async def verify():
        return Response(status_code=204)

    server = uvicorn.Server(uvicorn.Config(app, ssl_certfile=certificate, ssl_keyfile=key, log_level="error"))
    monkeypatch.setenv("TEST_EXTRACTOR_TOKEN", "test-token")
    engine = create_async_engine("postgresql+asyncpg://localhost/unused")
    profile = IngestionProcessingProfile.rich
    context = SimpleNamespace(get_pg_async_engine=lambda: engine)
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        origin = f"https://127.0.0.1:{listener.getsockname()[1]}"
        serving = asyncio.create_task(server.serve(sockets=[listener]))
        try:
            async with asyncio.timeout(5):
                while not server.started:
                    await asyncio.sleep(0.01)
            for ca_file in (None, certificate):
                settings = RemoteExtractionConfig.model_validate({"callback_url": origin, "profiles": {"rich": {"url": origin, "token_env": "TEST_EXTRACTOR_TOKEN", "ca_file": ca_file}}})
                worker_settings = RemoteExtractorConfig.model_validate({"profiles": ["rich"], "callback_url": origin, "token_env": "TEST_EXTRACTOR_TOKEN", "callback_ca_file": ca_file})
                dispatcher = RemoteExtractionDispatcher(settings, context)
                extractor = Extractor(worker_settings, SimpleNamespace(app=AppConfig()))
                try:
                    for client in (dispatcher._client(profile), extractor.client):
                        if ca_file is None:
                            with pytest.raises(httpx2.ConnectError, match="CERTIFICATE_VERIFY_FAILED"):
                                await client.get(f"{origin}/verify")
                        else:
                            assert (await client.get(f"{origin}/verify")).status_code == 204
                            with pytest.raises(httpx2.ConnectError, match="CERTIFICATE_VERIFY_FAILED"):
                                await client.get(f"{origin.replace('127.0.0.1', 'localhost')}/verify")
                finally:
                    await extractor.close()
                    await dispatcher.close()
        finally:
            server.should_exit = True
            await serving
            await engine.dispose()

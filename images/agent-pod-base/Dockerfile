ARG PYTHON_VERSION=3.12.15

# -----------------------------------------------------------------------------
# PYTHON BASE: Ubuntu LTS with CPython from uv's standalone builds, so the
# interpreter version is pinned here rather than following the distribution.
# -----------------------------------------------------------------------------
FROM ghcr.io/astral-sh/uv:0.13.5 AS uv

FROM mirror.gcr.io/ubuntu:24.04 AS python-install
ARG PYTHON_VERSION
COPY --from=uv /uv /usr/local/bin/uv
# Behind TLS inspection (e.g. Zscaler), `make docker-build` lends the host's CA
# bundle as the `ca-bundle` secret; without it, uv keeps its own roots.
RUN --mount=type=secret,id=ca-bundle \
    apt-get update && \
    apt-get install -y --no-install-recommends ca-certificates && \
    rm -rf /var/lib/apt/lists/* && \
    if [ -s /run/secrets/ca-bundle ]; then export SSL_CERT_FILE=/run/secrets/ca-bundle; fi && \
    UV_PYTHON_INSTALL_DIR=/opt/python uv python install ${PYTHON_VERSION}

FROM mirror.gcr.io/ubuntu:24.04 AS python-base
ARG PYTHON_VERSION
ARG DEBIAN_FRONTEND=noninteractive
# The packages python:slim provides. Ubuntu's own `ubuntu` user holds UID/GID
# 1000, which fred-user keeps.
RUN apt-get update && \
    apt-get upgrade -y --no-install-recommends && \
    apt-get install -y --no-install-recommends ca-certificates netbase tzdata && \
    rm -rf /var/lib/apt/lists/* && \
    userdel -r ubuntu
COPY --from=python-install /opt/python /opt/python
# Venvs record /usr/local/bin as their home; ensurepip bootstraps them, so the
# interpreter's own pip is not needed.
RUN ln -s /opt/python/cpython-${PYTHON_VERSION}-*/bin/python3.12 /usr/local/bin/python3 && \
    ln -s python3 /usr/local/bin/python && \
    python3 -m pip uninstall --yes --break-system-packages pip

# -----------------------------------------------------------------------------
# BUILD STAGE
# -----------------------------------------------------------------------------
FROM python-base AS builder
COPY --from=uv /uv /usr/local/bin/uv
ENV UV_PROJECT_ENVIRONMENT=/app/venv
ENV PATH="/app/venv/bin:$PATH"
WORKDIR /workspace/images/agent-pod-base
COPY images/agent-pod-base/pyproject.toml images/agent-pod-base/uv.lock ./
COPY libs/fred-pod/pyproject.toml /workspace/libs/fred-pod/
COPY libs/fred-core/pyproject.toml /workspace/libs/fred-core/
COPY libs/fred-runtime/pyproject.toml /workspace/libs/fred-runtime/
COPY libs/fred-sdk/pyproject.toml /workspace/libs/fred-sdk/
RUN --mount=type=secret,id=ca-bundle \
    if [ -s /run/secrets/ca-bundle ]; then export SSL_CERT_FILE=/run/secrets/ca-bundle; fi && \
    uv sync --locked --no-default-groups --no-install-project --no-install-local

# -----------------------------------------------------------------------------
# FINAL STAGE
# -----------------------------------------------------------------------------
FROM python-base
COPY --from=uv /uv /usr/local/bin/uv

ARG USER_NAME=fred-user
ARG USER_ID=1000
ARG GROUP_ID=1000

# Impress renders presentations; Writer renders Word template previews.
RUN apt-get update && \
    apt-get install -y --no-install-recommends \
        libreoffice-impress-nogui libreoffice-writer-nogui fontconfig \
        fonts-liberation2 fonts-crosextra-carlito fonts-crosextra-caladea fonts-urw-base35 && \
    rm -rf /var/lib/apt/lists/* && \
    for package in fonts-liberation2 fonts-crosextra-carlito fonts-crosextra-caladea fonts-urw-base35; do \
        test -s "/usr/share/doc/${package}/copyright" || exit 1; \
    done && \
    grep -q '^License: AGPL-3 with Font exception$' /usr/share/doc/fonts-urw-base35/copyright && \
    printf '%s\n' \
        '<?xml version="1.0"?>' \
        '<!DOCTYPE fontconfig SYSTEM "fonts.dtd">' \
        '<fontconfig>' \
        '  <alias binding="same"><family>Century Gothic</family><accept><family>URW Gothic</family></accept></alias>' \
        '</fontconfig>' > /etc/fonts/conf.d/60-century-gothic.conf && \
    fc-cache -f

RUN groupadd -g ${GROUP_ID} ${USER_NAME} && \
    useradd -u ${USER_ID} -g ${GROUP_ID} -m ${USER_NAME}

COPY --from=builder --chown=${USER_ID}:${GROUP_ID} /app/venv /app/venv

ENV PATH="/app/venv/bin:$PATH"
ENV UV_PROJECT_ENVIRONMENT=/app/venv

WORKDIR /app
COPY images/agent-pod-base/THIRD_PARTY_FONT_NOTICES.md /app/THIRD_PARTY_FONT_NOTICES.md
LABEL org.opencontainers.image.documentation="https://github.com/ThalesGroup/fred/blob/weaver/images/agent-pod-base/THIRD_PARTY_FONT_NOTICES.md"

# The base contains the shared Fred libraries, but no capability packages.
COPY --chown=${USER_ID}:${GROUP_ID} images/agent-pod-base/pyproject.toml images/agent-pod-base/uv.lock /workspace/images/agent-pod-base/
COPY --chown=${USER_ID}:${GROUP_ID} libs/fred-pod /workspace/libs/fred-pod
COPY --chown=${USER_ID}:${GROUP_ID} libs/fred-core /workspace/libs/fred-core
COPY --chown=${USER_ID}:${GROUP_ID} libs/fred-runtime /workspace/libs/fred-runtime
COPY --chown=${USER_ID}:${GROUP_ID} libs/fred-sdk /workspace/libs/fred-sdk
RUN --mount=type=secret,id=ca-bundle \
    cd /workspace/images/agent-pod-base && \
    if [ -s /run/secrets/ca-bundle ]; then export SSL_CERT_FILE=/run/secrets/ca-bundle; fi && \
    SSL_CERT_FILE=${SSL_CERT_FILE:-/etc/ssl/certs/ca-certificates.crt} \
    uv sync --locked --no-default-groups --no-cache

# The runtime migration tree resolves beside its project manifest.
COPY --chown=${USER_ID}:${GROUP_ID} alembic.ini /workspace/libs/fred-runtime/alembic.ini
RUN chown -R root:root /workspace/libs/fred-runtime && \
    chmod -R a-w /workspace/libs/fred-runtime

USER ${USER_NAME}

# Project Metadata
PROJECT_NAME        ?= fred-agents
PROJECT_SLUG        ?= fred-agents
VERSION             ?= 5.0.0
PY_PACKAGE          ?= fred_agents

# Docker/Registry
REGISTRY_URL        ?= ghcr.io
REGISTRY_NAMESPACE  ?= thalesgroup/fred-agent
DOCKERFILE_PATH     ?= ./dockerfiles/Dockerfile-prod
DOCKER_CONTEXT      ?= ../..
IMAGE_NAME          ?= fred-agents
IMAGE_TAG           ?= $(VERSION)
IMAGE_FULL          ?= $(REGISTRY_URL)/$(REGISTRY_NAMESPACE)/$(IMAGE_NAME):$(IMAGE_TAG)
BASE_IMAGE_NAME     ?= agent-pod-base
BASE_IMAGE_TAG      ?= $(IMAGE_TAG)
BASE_IMAGE_FULL     ?= $(REGISTRY_URL)/$(REGISTRY_NAMESPACE)/$(BASE_IMAGE_NAME):$(BASE_IMAGE_TAG)
BASE_DOCKERFILE_PATH ?= ../../images/agent-pod-base/Dockerfile

# Runtime
PORT                ?= 8000
ENV_FILE            ?= ./config/.env
LOG_LEVEL           ?= info
PROJECT_ID          ?= 12345  # Optional if using Helm
HELM_ARCHIVE        ?= ./$(PROJECT_SLUG)-$(VERSION).tgz

# Config JSON schema
CONFIG_SCHEMA_MODULE ?= fred_runtime.app.config
CONFIG_SCHEMA_CLASS  ?= AgentPodConfig

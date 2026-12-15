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

from .config_files import ConfigFiles
from .config_loader import (
    get_config,
    load_configuration_with_config_files,
    load_postgres_config,
    parse_yaml_mapping_file,
)
from .env import coerce_bool, read_env_bool
from .fastapi_handlers import register_exception_handlers
from .gcs_client import build_gcs_client
from .lru_cache import ThreadSafeLRUCache
from .resilient_sink import ResilientSinkStore
from .structures import (
    DEFAULT_POD_SQLITE_PATH,
    BaseModelWithId,
    DuckdbStoreConfig,
    KpiLogSinkConfig,
    KpiObservabilityConfig,
    KpiOpenSearchSinkConfig,
    KpiPostgresSinkConfig,
    KpiPrometheusSinkConfig,
    LogStoreConfig,
    ModelConfiguration,
    OpenSearchIndexConfig,
    OpenSearchStoreConfig,
    OwnerFilter,
    PostgresStoreConfig,
    PostgresTableConfig,
    StoreConfig,
    TemporalSchedulerConfig,
    default_postgres_store_config,
)
from .team_id import (
    TeamId,
    is_personal_team_id,
    is_personal_team_ref,
    personal_team_id,
)
from .utils import raise_internal_error

__all__ = [
    "BaseModelWithId",
    "ConfigFiles",
    "DuckdbStoreConfig",
    "KpiLogSinkConfig",
    "KpiObservabilityConfig",
    "KpiOpenSearchSinkConfig",
    "KpiPostgresSinkConfig",
    "KpiPrometheusSinkConfig",
    "LogStoreConfig",
    "ModelConfiguration",
    "OpenSearchIndexConfig",
    "OpenSearchStoreConfig",
    "OwnerFilter",
    "DEFAULT_POD_SQLITE_PATH",
    "PostgresStoreConfig",
    "PostgresTableConfig",
    "StoreConfig",
    "TeamId",
    "is_personal_team_id",
    "is_personal_team_ref",
    "personal_team_id",
    "ResilientSinkStore",
    "TemporalSchedulerConfig",
    "ThreadSafeLRUCache",
    "build_gcs_client",
    "coerce_bool",
    "default_postgres_store_config",
    "load_configuration_with_config_files",
    "load_postgres_config",
    "parse_yaml_mapping_file",
    "raise_internal_error",
    "read_env_bool",
    "register_exception_handlers",
    "get_config",
]

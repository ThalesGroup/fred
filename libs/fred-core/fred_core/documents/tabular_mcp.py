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

"""Public, content-free failure signals for Knowledge Flow tabular tools."""

from typing import Final

TABULAR_DATASET_UNAVAILABLE_CAUSE: Final = "tabular_dataset_unavailable"
TABULAR_DATASET_UNAVAILABLE_MESSAGE: Final = (
    "A requested tabular dataset is not available in this conversation. "
    "Call list_tabular_documents to find accessible files, or ask the user to "
    "attach the file again if it was a chat attachment."
)

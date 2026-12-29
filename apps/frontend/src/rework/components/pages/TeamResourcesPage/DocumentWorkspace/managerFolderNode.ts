// Copyright Thales 2026
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import type { Folder } from "../../../../../slices/controlPlane/controlPlaneOpenApi";

/** A directory tree node. `full` is its CP id, never a path or a legacy tag. */
export type FolderNode = {
  name: string;
  full: string;
  children: Map<string, FolderNode>;
  managerFolder?: Folder;
};

export const folderNode = (folder: Folder): FolderNode => ({
  name: folder.name,
  full: folder.id,
  children: new Map(),
  managerFolder: folder,
});

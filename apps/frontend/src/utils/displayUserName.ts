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

import { KeyCloakService } from "../security/KeycloakService";
import { capitalizeName } from "./capitalizeName";

// The signed-in user's OIDC names as displayed: some identity providers send "DANIEL", shown as "Daniel".

/** First name for greetings, or undefined when the token has none. */
export const displayGivenName = (): string | undefined => {
  const name = KeyCloakService.GetUserGivenName()?.trim();
  return name ? capitalizeName(name) : undefined;
};

/** Full name for the profile menu, avatars and account pages, or null when the token has none. */
export const displayFullName = (): string | null => {
  const name = KeyCloakService.GetUserFullName()?.trim();
  return name ? capitalizeName(name) : null;
};

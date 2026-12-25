// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

export const isPromptPublicationRoute = (pathname: string) =>
  /^\/team\/[^/]+\/prompts\/?$/.test(pathname) || /^\/(?:marketplace\/prompts|home)\/?$/.test(pathname);

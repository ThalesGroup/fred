// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

export const isPromptPublicationRoute = (pathname: string) =>
  /^\/team\/[^/]+\/prompts\/?$/.test(pathname) || /^\/(?:marketplace\/prompts|home)\/?$/.test(pathname);

/** These pages use Weaver admission, never Swift bootstrap/charter gates. */
export const isWeaverContentRoute = (pathname: string) =>
  pathname === "/" ||
  /^\/(?:home(?:\/(?:activity|discovery|trending))?|marketplace\/(?:discovery|trending))\/?$/.test(pathname) ||
  /^\/join\/[^/]+\/?$/.test(pathname) ||
  /^\/team\/[^/]+(?:\/(?:agents|projects|skills|usage|settings(?:\/[^/]+)?|managed-chat\/[^/]+))?\/?$/.test(pathname) ||
  /^\/team\/[^/]+\/apps(?:\/.*)?$/.test(pathname) ||
  isPromptPublicationRoute(pathname);

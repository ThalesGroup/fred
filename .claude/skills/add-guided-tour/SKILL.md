---
name: add-guided-tour
description: Add or update a guided tutorial in Fred's frontend. Use for tours shown in Discover (Découvrir), onboarding steps, or UI changes that affect an existing tour's navigation, actions, or data-tour anchors.
---

# Add or update a guided tour

Follow the [guided tutorial workflow](../../../AGENTS.md#guided-tutorials).
Ask the developer once per branch whether they want a new tour if they have
yet to decide. Create a new tour only when they opt in. Continue feature work
and maintain affected tours while the decision is pending.

Check which tours already cover the user's goal or touch the changed UI, including
shared navigation. Extend the existing tour when the goal stays the same.

Read the current UX guidance and the live `TourDefinition` and `TourStep` types.
Use `CONVERSATION_TRACES_TOUR` as the page-bound, permission-gated example,
`WIKI_TOUR` as the cross-page example, and `ADVANCED_CHAT_TOUR` for composer focus.
[Guided tutorial UX](../../../docs/swift/ux/COMPONENT-UX.md#guided-tutorial-featuresonboarding---functional) and [tours.ts](../../../apps/frontend/src/rework/features/onboarding/tours.ts)

## Register the tour and match its availability to the UI

- Add new catalogue tours to `NEW_DISCOVER_TOURS` with `group: "discover"`, a
  Material `icon`, a unique kebab-case `id` starting with a letter (up to 40
  characters), and `version: 1`. The catalogue and startup announcement both
  use this registry. Keep `STARTER_TOURS` for the first-sign-in sequence.
- Keep a shipped `id` stable. Bump `version` when a meaningful change should make
  users who completed the earlier version see the tour as incomplete. The
  once-per-account announcement history uses the ID.
- For a page-bound tour, set `page` to a visible anchor on its starting screen
  and `whereKey` to a localized instruction for getting there. For guided
  navigation across routes, use `spansPages` and reuse existing navigation steps
  where applicable. `when(onScreen)` filters steps at launch.
- When the feature depends on a capability, setting, or permission, use
  `requiresFeature` with the same eligibility as the UI. Reuse an existing
  feature ID when possible. Add a new ID to `usePersonalSpaceFeatures` using
  the existing capability, setting, or permission check. This gate serves both
  the catalogue and the startup offer.
  [usePersonalSpaceFeatures.ts](../../../apps/frontend/src/rework/features/onboarding/usePersonalSpaceFeatures.ts)

## Wire the steps into the existing UI

- Reuse an entry in `TOUR_ANCHORS` or add a stable value, then attach it as
  `data-tour={TOUR_ANCHORS.someKey}` to the rendered control or region. Use the
  actual button or link for click actions. The runner selects the last matching
  element, so check conditional and responsive variants.
  [tourAnchors.ts](../../../apps/frontend/src/rework/features/onboarding/tourAnchors.ts)
- Keep each step focused on one action or explanation. Use `clickToContinue`
  for a click, `typeToContinue` with `keepFocus` for composer input, and
  `continueWhenShown` when the action opens a menu, tab, or destination. Use
  `continueWhenGone` where closing the target signals completion, and verify
  that Cancel exits without recording completion. Use `waitFor` for the target
  a previous action opens, and `lazy` for an optional target that can be skipped.
- Use `lookOnly` for a region users can scroll while clicks are blocked. Use
  `allowedAnchors` for controls needed alongside the spotlight. Action steps hide
  Next by default. Where a step genuinely needs Next as an alternative to an
  action, follow the existing `continueWhenShown` and `showNext` pattern. Translate
  `<step>.nextUnavailable` when using `showNext: true`.
- Reuse the shared driver.js popover and its theme tokens. Set `side` so the
  popover leaves the next control and its label visible. Check keyboard focus,
  scrolling, and placement when a menu or dialog opens, including on narrow screens.
  [onboardingTour.css](../../../apps/frontend/src/rework/features/onboarding/onboardingTour.css)

## Write the catalogue and step text

- In both locales, add `label` and `summary` under `rework.onboarding.<id>`, then
  `<step>.title` and `<step>.body` for every step. Translate `whereKey` and any
  other new UI string in both bundles. Use the exact labels shown by the UI and
  describe what to do or look at.
  [EN](../../../apps/frontend/src/locales/en/translation.json) and [FR](../../../apps/frontend/src/locales/fr/translation.json)
- Use `{{site}}` and `{{agentsNicknamePlural}}` in step text when referring to the
  configured platform or agent names. Check the interpolation values in
  `useTourTexts` for any other configurable name. Keep catalogue text and location
  hints generic.
- Use `suggestions` for copyable examples with `<step>.suggest.<field>.{label,value}`,
  `helpPage` for a localized Help Center link, or `download` for a sample shipped
  with the frontend. [public/tutorial](../../../apps/frontend/public/tutorial/)

## Verify the affected tours

```bash
cd apps/frontend
npx vitest run src/rework/features/onboarding/tours.test.ts
```

Replay from Profile > Discover > Discover tab (Profil > Découvrir > À découvrir)
in both languages. Check the launch from the target screen and from elsewhere,
availability with and without any required feature, real clicks and keyboard
actions, missing optional targets, and completion and replay after reload.

For new catalogue tours, enable the automatic tutorial offer in the Interface
settings and reload with an eligible existing test account that has already seen
the menu guide. Dismiss any startup patch notes, then follow the profile hint
into Discover. Check that the full catalogue and existing completion marks are
present and that the hint appears only once. With automatic offers disabled,
check that manual launch still works.

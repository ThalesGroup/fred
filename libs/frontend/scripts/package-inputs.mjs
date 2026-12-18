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

// The package exposes one theme, the default, under the plain [data-theme]
// selectors its token contract allows; the app scopes it by data-ui-theme.
export const PACKAGED_THEME = "pebble";

export const TOKEN_SOURCE_PATHS = [
  "apps/frontend/src/styles/color-ramps.css",
  "apps/frontend/src/styles/themes/pebble.css",
  "apps/frontend/src/styles/colors-state-semantic.css",
  "apps/frontend/src/styles/shadow-light.css",
  "apps/frontend/src/styles/shadow-dark.css",
  "apps/frontend/src/styles/spacings.css",
  "apps/frontend/src/styles/radius.css",
  "apps/frontend/src/styles/motion.css",
  "apps/frontend/src/styles/gradients.css",
  "apps/frontend/src/styles/typography.css",
];

export const FONT_STYLESHEET_PATH = "apps/frontend/src/styles/index.css";

export const UI_COMPONENT_SOURCE_PATHS = [
  "apps/frontend/src/rework/components/shared/atoms/TextArea/TextArea.module.scss",
  "apps/frontend/src/rework/components/shared/atoms/TextArea/TextArea.tsx",
  "apps/frontend/src/rework/components/shared/atoms/Switch/Switch.module.scss",
  "apps/frontend/src/rework/components/shared/atoms/Switch/Switch.tsx",
  "apps/frontend/src/rework/components/shared/atoms/ProgressBar/ProgressBar.module.css",
  "apps/frontend/src/rework/components/shared/atoms/ProgressBar/ProgressBar.tsx",
  "apps/frontend/src/rework/components/shared/atoms/IndicatorDot/IndicatorDot.module.css",
  "apps/frontend/src/rework/components/shared/atoms/IndicatorDot/IndicatorDot.tsx",
  "apps/frontend/src/rework/components/shared/atoms/Disclosure/Disclosure.module.css",
  "apps/frontend/src/rework/components/shared/atoms/Disclosure/Disclosure.tsx",
  "apps/frontend/src/rework/components/shared/atoms/StatusBadge/StatusBadge.module.css",
  "apps/frontend/src/rework/components/shared/atoms/StatusBadge/StatusBadge.tsx",
  "apps/frontend/src/rework/components/shared/molecules/Breadcrumb/Breadcrumb.module.css",
  "apps/frontend/src/rework/components/shared/molecules/Breadcrumb/Breadcrumb.tsx",
  "apps/frontend/src/rework/components/shared/molecules/PageHeader/PageHeader.module.css",
  "apps/frontend/src/rework/components/shared/molecules/PageHeader/PageHeader.tsx",
  "apps/frontend/src/rework/components/shared/molecules/SelectableCard/SelectableCard.module.css",
  "apps/frontend/src/rework/components/shared/molecules/SelectableCard/SelectableCard.tsx",
  "apps/frontend/src/rework/components/shared/molecules/FileDropzone/FileDropzone.module.css",
  "apps/frontend/src/rework/components/shared/molecules/FileDropzone/FileDropzone.tsx",
  "apps/frontend/src/rework/components/shared/molecules/ServiceNotice/ServiceNotice.module.scss",
  "apps/frontend/src/rework/components/shared/molecules/ServiceNotice/ServiceNotice.tsx",
  "apps/frontend/src/rework/components/shared/molecules/PageEmptyState/PageEmptyState.module.scss",
  "apps/frontend/src/rework/components/shared/molecules/PageEmptyState/PageEmptyState.tsx",
  "apps/frontend/src/rework/components/shared/molecules/KpiStatCard/KpiStatCard.module.scss",
  "apps/frontend/src/rework/components/shared/molecules/KpiStatCard/KpiStatCard.tsx",
  "apps/frontend/src/rework/components/shared/molecules/DataTable/DataTable.module.scss",
  "apps/frontend/src/rework/components/shared/molecules/DataTable/DataTable.tsx",
  "apps/frontend/src/rework/components/shared/molecules/TablePagination/TablePagination.module.scss",
  "apps/frontend/src/rework/components/shared/molecules/TablePagination/TablePagination.tsx",
  "apps/frontend/src/rework/components/shared/molecules/InlineDrawer/InlineDrawer.module.css",
  "apps/frontend/src/rework/components/shared/molecules/InlineDrawer/InlineDrawer.tsx",
  "apps/frontend/src/rework/components/shared/molecules/Toast/Toast.module.css",
  "apps/frontend/src/rework/components/shared/molecules/Toast/Toast.tsx",
  "apps/frontend/src/rework/components/shared/molecules/Toast/ToastProvider.tsx",
  "apps/frontend/src/rework/core/hooks/usePaneResize.ts",
  "apps/frontend/src/hooks/useLocalStorageState.ts",

  "apps/frontend/src/rework/components/shared/utils/Type.ts",
  "apps/frontend/src/rework/components/shared/atoms/Icon/Icon.tsx",
  "apps/frontend/src/rework/components/shared/atoms/Icon/Icon.module.scss",
  "apps/frontend/src/rework/components/shared/atoms/Spinner/Spinner.tsx",
  "apps/frontend/src/rework/components/shared/atoms/Spinner/Spinner.module.css",
  "apps/frontend/src/rework/components/shared/atoms/Button/Button.tsx",
  "apps/frontend/src/rework/components/shared/atoms/Button/Button.module.scss",
  "apps/frontend/src/rework/components/shared/atoms/IconButton/IconButton.tsx",
  "apps/frontend/src/rework/components/shared/atoms/IconButton/IconButton.module.scss",
  "apps/frontend/src/rework/components/shared/atoms/TextInput/TextInput.tsx",
  "apps/frontend/src/rework/components/shared/atoms/TextInput/TextInput.module.scss",
  "apps/frontend/src/rework/components/shared/atoms/Checkbox/Checkbox.tsx",
  "apps/frontend/src/rework/components/shared/atoms/Checkbox/Checkbox.module.scss",
  "apps/frontend/src/rework/components/shared/atoms/Chip/Chip.tsx",
  "apps/frontend/src/rework/components/shared/atoms/Chip/Chip.module.css",
  "apps/frontend/src/rework/components/shared/atoms/Tooltip/Tooltip.tsx",
  "apps/frontend/src/rework/components/shared/atoms/Tooltip/Tooltip.module.scss",
  "apps/frontend/src/rework/components/shared/atoms/MenuItem/MenuItem.tsx",
  "apps/frontend/src/rework/components/shared/atoms/MenuItem/MenuItem.module.scss",
  "apps/frontend/src/rework/components/shared/molecules/Menu/Menu.tsx",
  "apps/frontend/src/rework/components/shared/molecules/Menu/Menu.module.scss",
  "apps/frontend/src/rework/components/shared/molecules/Select/Select.tsx",
  "apps/frontend/src/rework/components/shared/molecules/Select/Select.module.scss",
  "apps/frontend/src/rework/components/shared/molecules/Dialog/DialogPrimitive.tsx",
  "apps/frontend/src/rework/components/shared/molecules/Dialog/Dialog.module.css",
  "apps/frontend/src/rework/components/shared/utils/Portal.tsx",
  "apps/frontend/src/rework/components/shared/utils/modalKeyboard.ts",
  "apps/frontend/src/rework/components/shared/utils/useFocusHandoff.ts",
  "apps/frontend/src/rework/components/shared/utils/viewport.ts",
];

export const UI_STYLE_SUPPORT_PATHS = [
  "apps/frontend/src/index.scss",
  FONT_STYLESHEET_PATH,
];

export const UI_REACT_BASELINE_PATHS = [
  "apps/frontend/package.json",
  "apps/frontend/package-lock.json",
];

export const IFRAME_SDK_CANONICAL_SOURCE_PATH =
  "apps/frontend/src/rework/features/applications/applicationProtocol.ts";

export const IFRAME_SDK_SOURCE_PATHS = [
  IFRAME_SDK_CANONICAL_SOURCE_PATH,
  "libs/frontend/iframe-sdk/src/index.ts",
];

export const IFRAME_HOST_COMPATIBILITY_PATHS = [
  IFRAME_SDK_CANONICAL_SOURCE_PATH,
  "apps/frontend/src/rework/features/applications/applicationProtocol.test.ts",
  "apps/frontend/src/rework/features/applications/applicationHost.ts",
  "apps/frontend/src/rework/features/applications/applicationHost.test.ts",
  "apps/frontend/src/rework/features/applications/applicationPath.ts",
  "apps/frontend/src/rework/features/applications/applicationPath.test.ts",
  "apps/frontend/src/rework/features/applications/applicationRequest.ts",
  "apps/frontend/src/rework/features/applications/applicationRequest.test.ts",
  "apps/frontend/src/rework/components/pages/TeamApplicationHostPage/TeamApplicationHostPage.tsx",
  "apps/frontend/src/rework/components/pages/TeamApplicationHostPage/TeamApplicationHostPage.test.tsx",
  "apps/frontend/src/rework/components/pages/TeamApplicationHostPage/TeamApplicationHostPage.sdk-integration.test.tsx",
  "apps/frontend/src/app/ApplicationContextStruct.tsx",
  "apps/frontend/src/app/ApplicationContextProvider.tsx",
  "apps/frontend/src/i18n.ts",
];

export const UI_FONT_SOURCE = {
  sourcePath: "apps/frontend/src/assets/fonts/material-symbols-outlined.woff2",
  packedName: "MaterialSymbolsOutlined.woff2",
  sha256: "98817d23c038afb643c659819b194fa4146880c54f2f14d12c1710a5c41760d7",
  size: 3864540,
  upstream: {
    repository: "https://github.com/google/material-design-icons",
    commit: "caeba1e66925218b1fd1464171f93e2656f9a0b9",
    commitDate: "2026-02-20T03:12:50Z",
    path: "variablefont/MaterialSymbolsOutlined[FILL,GRAD,opsz,wght].woff2",
    blobSha: "d1c6a887e4663ac3e9c5feee3d13863f1bb58140",
  },
};

export const UI_LICENSE_INPUT_PATH =
  "libs/frontend/ui/license-inputs/Material-Symbols-Apache-2.0.txt";

export const FONT_SOURCES = [
  {
    style: "normal",
    sourcePath: "apps/frontend/src/assets/fonts/Geist.woff2",
    packedName: "Geist.woff2",
    sha256: "76cfe85ecc60501d14d0309e96875e736be40c80a8e8cd0746f3469bd44fc724",
  },
  {
    style: "italic",
    sourcePath: "apps/frontend/src/assets/fonts/Geist-Italic.woff2",
    packedName: "Geist-Italic.woff2",
    sha256: "bc44b49662a093f12418c30fc526ee7caa07a3fb438f1585f43ac12ef0566516",
  },
];

export const ROOT_LICENSE_PATH = "LICENSE";
export const LICENSE_FILES = [
  {
    packedPath: "LICENSE",
    sha256: "c4f0580f5e58f572f41c1985ac9920c227c166f09d25cba1a01ace86409c6e5c",
  },
  {
    packedPath: "licenses/Geist-OFL-1.1.txt",
    sha256: "942560b236adfa83745b2c64e5fc09ebaf91cb331751b1157eb92187e5d6e930",
  },
];
export const PACKAGE_WORKSPACE_PATTERN = "libs/frontend/**";
export const WORKFLOW_PATH = ".github/workflows/Check-pending-requests.yml";
export const PUBLISH_WORKFLOW_PATH =
  ".github/workflows/Publish-frontend-packages.yml";
export const PUBLISH_WORKFLOW_HELPER_PATH =
  ".github/scripts/frontend-release-workflow.mjs";

export const VALIDATION_ORCHESTRATION_PATHS = [
  "Makefile",
  ".nvmrc",
  "scripts/makefiles/node.mk",
  WORKFLOW_PATH,
  PUBLISH_WORKFLOW_PATH,
  ".github/workflows/Publish-packages.yml",
  ".github/workflows/Release-frontend-package.yml",
  PUBLISH_WORKFLOW_HELPER_PATH,
];

export const RELEASE_TOOLING_INPUTS = [
  "libs/frontend/Makefile",
  "libs/frontend/package.json",
  "libs/frontend/package-lock.json",
  "libs/frontend/release/release-contract.schema.json",
  "libs/frontend/release/package-inventory.json",
  "libs/frontend/release/package-inventory.schema.json",
  "libs/frontend/release/compatibility-baselines.json",
  "libs/frontend/release/compatibility-baselines.schema.json",
  "libs/frontend/release/release-record.schema.json",
  "libs/frontend/design-tokens/CHANGELOG.md",
  "libs/frontend/ui/CHANGELOG.md",
  "libs/frontend/iframe-sdk/CHANGELOG.md",
  "libs/frontend/release/fixture-transfer.schema.json",
  "libs/frontend/release/development-fixture-contract.json",
  "libs/frontend/release/proposed-release-contract.json",
  "libs/frontend/scripts/release-contract.mjs",
  "libs/frontend/scripts/release-inventory.mjs",
  "libs/frontend/scripts/schema-validation.mjs",
  "libs/frontend/scripts/release-changelog.mjs",
  "libs/frontend/scripts/compatibility-baselines.mjs",
  "libs/frontend/scripts/release-selection.mjs",
  "libs/frontend/scripts/release-operation-inputs.mjs",
  "libs/frontend/scripts/release-preflight.mjs",
  "libs/frontend/scripts/release-toolchain.mjs",
  "libs/frontend/scripts/npm-release.mjs",
  "libs/frontend/scripts/provision-compatible-token.mjs",
  "libs/frontend/scripts/provision-react-consumer.mjs",
  "libs/frontend/scripts/provision-iframe-sdk-consumer.mjs",
  "libs/frontend/scripts/release-record.mjs",
  "libs/frontend/scripts/dependency-boundaries.mjs",
  "libs/frontend/scripts/release-evidence.mjs",
  "libs/frontend/scripts/release-candidate.mjs",
  "libs/frontend/scripts/fixture-transfer.mjs",
  "libs/frontend/scripts/fixture-transfer-validation.mjs",
  "libs/frontend/scripts/registry-verifier.mjs",
  "libs/frontend/scripts/registry-metadata.mjs",
  "libs/frontend/scripts/check-release-contract.mjs",
  "libs/frontend/scripts/consumer-contract.mjs",
  "libs/frontend/tests/release-contract.test.mjs",
  "libs/frontend/tests/release-foundations.test.mjs",
  "libs/frontend/tests/release-selection.test.mjs",
  "libs/frontend/tests/npm-release.test.mjs",
  "libs/frontend/tests/provision-compatible-token.test.mjs",
  "libs/frontend/tests/release-candidate.test.mjs",
  "libs/frontend/tests/fixture-transfer.test.mjs",
  "libs/frontend/tests/release-evidence.test.mjs",
  "libs/frontend/tests/dependency-boundaries.test.mjs",
  "libs/frontend/tests/registry-verifier.test.mjs",
  "libs/frontend/tests/registry-metadata.test.mjs",
  "libs/frontend/fixtures/release-fourth-package.json",
  "libs/frontend/RELEASE.md",
];

export const CI_EXACT_INPUTS = [
  ...TOKEN_SOURCE_PATHS,
  ...UI_COMPONENT_SOURCE_PATHS,
  ...UI_STYLE_SUPPORT_PATHS,
  ...FONT_SOURCES.map(({ sourcePath }) => sourcePath),
  UI_FONT_SOURCE.sourcePath,
  ...UI_REACT_BASELINE_PATHS,
  ...IFRAME_HOST_COMPATIBILITY_PATHS,
  ROOT_LICENSE_PATH,
  ...VALIDATION_ORCHESTRATION_PATHS,
  ...RELEASE_TOOLING_INPUTS.filter(
    (sourcePath) => !sourcePath.startsWith("libs/frontend/"),
  ),
];

export const CI_INPUT_PATTERNS = [
  PACKAGE_WORKSPACE_PATTERN,
  ...new Set(CI_EXACT_INPUTS),
];

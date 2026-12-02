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

import Button from "@shared/atoms/Button/Button.tsx";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { platformPath } from "../../../../common/platformAccess";
import { isAutomaticOnboardingEnabled } from "../../../../common/config";
import { useFrontendProperties } from "../../../../hooks/useFrontendProperties.ts";
import {
  useGetUserDetailsControlPlaneV1UserGetQuery,
  useValidateGcuControlPlaneV1GcuPostMutation,
} from "../../../../slices/controlPlane/controlPlaneOpenApi.ts";
import { MarkdownRenderer } from "@shared/molecules/MarkdownRenderer/MarkdownRenderer";
import { useLegalMarkdown } from "@hooks/useLegalMarkdown.ts";
import styles from "./GcuPage.module.css";

export default function GcuPage() {
  const [trigger, { isLoading }] = useValidateGcuControlPlaneV1GcuPostMutation();
  const { data: userDetails, refetch } = useGetUserDetailsControlPlaneV1UserGetQuery();
  const { gcuVersion } = useFrontendProperties();

  return (
    <GcuPageContent
      accepted={!gcuVersion || userDetails?.cguValidated?.toString() === gcuVersion}
      isLoading={isLoading}
      onAccept={async () => {
        await trigger({ body: { onboarding_enabled: isAutomaticOnboardingEnabled() } }).unwrap();
        await refetch().unwrap();
      }}
    />
  );
}

export function GcuPageContent({
  accepted = false,
  isLoading,
  onAccept,
}: {
  accepted?: boolean;
  isLoading: boolean;
  onAccept: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const { gcuVersion } = useFrontendProperties();
  const gcuMarkdown = useLegalMarkdown("gcu");
  const [hasReachedBottom, setHasReachedBottom] = useState(false);
  const bottomRef = useRef(null);

  useEffect(() => {
    setHasReachedBottom(false);
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setHasReachedBottom(true);
          observer.unobserve(entry.target);
        } else {
          setHasReachedBottom(false);
        }
      },
      // Any overlap counts: Firefox's fractional positions keep a full-visibility
      // threshold from ever tripping on a 1px sentinel.
      { threshold: 0 },
    );

    if (bottomRef.current) {
      observer.observe(bottomRef.current);
    }

    return () => observer.disconnect();
  }, [gcuMarkdown]);

  return (
    <div className={styles.gcuContainer}>
      <div className={styles.gcuTitle}>{t("rework.gcu.title")}</div>
      <div className={styles.gcuContent}>
        <MarkdownRenderer text={gcuMarkdown} />
        <div ref={bottomRef} className={styles.gcuEnd} />
      </div>
      <div className={styles.gcuActions}>
        {accepted ? (
          <Button
            color={"primary"}
            variant={"filled"}
            size={"medium"}
            onClick={() => window.location.replace(platformPath("/"))}
          >
            {t("rework.gcu.backToApp")}
          </Button>
        ) : (
          <>
            <span className={styles.gcuLockInformation}>{t("rework.gcu.lockInformation")}</span>
            <Button
              color={"primary"}
              variant={"filled"}
              size={"medium"}
              disabled={!gcuVersion || !gcuMarkdown || !hasReachedBottom || isLoading}
              onClick={onAccept}
            >
              {t("rework.gcu.validate")}
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

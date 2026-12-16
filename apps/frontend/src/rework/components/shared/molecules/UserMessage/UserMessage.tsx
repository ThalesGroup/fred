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

import { Fragment, useEffect, useState } from "react";
import Button from "@shared/atoms/Button/Button";
import IconButton from "@shared/atoms/IconButton/IconButton";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import { ManagerPreviewImage } from "@shared/organisms/DocumentViewer/ManagerPreviewImage";
import { managerActor } from "@rework/features/imports/managerImportRun";
import { useTranslation } from "react-i18next";
import Chip from "@shared/atoms/Chip/Chip";
import Icon from "@shared/atoms/Icon/Icon";
import { fileIconSpec } from "@rework/utils/fileIconSpec";
import type { SessionAttachment } from "@rework/types/attachments";
import {
  findSkillInvocations,
  skillReferenceAt,
  skillInvocationsText,
  usablePromptList,
} from "@rework/utils/skillInvocation";
import { MessageBubble } from "@shared/atoms/MessageBubble/MessageBubble";
import { CommandTurn } from "@shared/molecules/CommandTurn/CommandTurn";
import { SkillBadge } from "@shared/molecules/SkillBadge/SkillBadge";
import { MentionBadge } from "@shared/molecules/MentionBadge/MentionBadge";
import { AGENT_MENTION, placeMentions, type MentionableAgent } from "@rework/utils/agentMentions";
import type { CommandDescriptor, Mention, SkillInvocation } from "../../../../../slices/runtime/runtimeOpenApi";
import type { SkillSummary } from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import styles from "./UserMessage.module.css";

interface UserMessageProps {
  text: string;
  searchMatch?: boolean;
  /** Present when the turn was launched by a prompt command. `text` is still
   *  the full assembled text — it just does not belong in the chat body. */
  command?: CommandDescriptor | null;
  /** What the message mentions; each `@Name` of a known agent shows as a badge. */
  mentions?: Mention[];
  mentionableAgents?: readonly MentionableAgent[];
  skillName?: SkillInvocation["name"] | null;
  skillNames?: SkillInvocation["name"][];
  skillInvocations?: SkillInvocation[];
  builtinSkillIds?: string[];
  skillSummaries?: ReadonlyMap<string, SkillSummary>;
  skillDescription?: string | null;
  onOpenSkill?: (name: string) => void;
  /** `promptIndex` is the entry of the turn's prompt list that was activated;
   *  absent for a turn that has no usable list. */
  onOpenCommand?: (promptIndex?: number) => void;
  /** Files placed on this message, shown read-only above the text. */
  attachments?: SessionAttachment[];
}

export function UserMessage({
  text,
  searchMatch,
  command,
  mentions,
  mentionableAgents,
  skillName,
  skillNames,
  skillInvocations,
  builtinSkillIds,
  skillSummaries,
  skillDescription,
  onOpenSkill,
  onOpenCommand,
  attachments,
}: UserMessageProps) {
  const { t } = useTranslation();
  const images = attachments?.filter((a) => a.mime?.startsWith("image/")) ?? [];
  const files = attachments?.filter((a) => !a.mime?.startsWith("image/")) ?? [];
  const names = skillNames ?? (skillName ? [skillName] : []);
  const displayedText = skillInvocationsText(text, names, command);
  const skillTokens = findSkillInvocations(displayedText, names).map((token) => ({
    ...token,
    reference: skillReferenceAt(skillInvocations, token),
    kind: "skill" as const,
  }));
  const listed = usablePromptList(command, text);
  const singleToken =
    !listed && command && (command.draft_text != null || names.length)
      ? findSkillInvocations(displayedText, [command.command]).find((token) =>
          command.draft_text == null
            ? token.from === 0
            : command.draft_command_offset == null || token.from === command.draft_command_offset,
        )
      : undefined;
  // One badge per listed prompt; a turn without a usable list keeps its single one.
  const promptTokens = listed
    ? listed.map((entry, index) => ({
        kind: "prompt" as const,
        name: entry.command,
        from: entry.draft_offset,
        to: entry.draft_offset + entry.command.length + 1,
        shown: entry,
        index,
      }))
    : singleToken && command
      ? [{ ...singleToken, kind: "prompt" as const, shown: command, index: undefined }]
      : [];
  const mentionTokens = placeMentions(displayedText, mentions, mentionableAgents ?? []).map((token) => ({
    ...token,
    kind: "mention" as const,
  }));
  const tokens = [
    ...skillTokens.filter((token) => !promptTokens.some((prompt) => prompt.from === token.from)),
    ...promptTokens,
    ...mentionTokens,
  ].sort((a, b) => a.from - b.from);
  return (
    <MessageBubble role="user" searchMatch={searchMatch}>
      {images.length > 0 && <AttachmentGallery images={images} />}
      {files.length > 0 && (
        <ul className={styles.attachments} aria-label={t("chatbot.attachmentChip.ariaLabel")}>
          {files.map((attachment) => (
            <li key={attachment.attachmentId}>
              <Chip
                appearance="tonal"
                label={
                  attachment.availability
                    ? `${attachment.name} - ${t(`chatbot.sessionAttachments.${attachment.availability}`)}`
                    : attachment.name
                }
                leading={<Icon category="outlined" type={fileIconSpec(attachment.name, attachment.mime).type} />}
              />
            </li>
          ))}
        </ul>
      )}
      {tokens.length ? (
        <div className={styles.skillTurn} data-skill-message>
          {tokens.map((token, index) => (
            <Fragment key={token.from}>
              {displayedText.slice(index ? tokens[index - 1].to : 0, token.from)}
              {token.kind === "mention" ? (
                <MentionBadge
                  kind={AGENT_MENTION}
                  icon={token.agent.icon}
                  name={token.agent.name}
                  description={token.agent.description}
                  space={token.agent.space}
                />
              ) : token.kind === "prompt" ? (
                <CommandTurn
                  command={token.shown}
                  prefix={displayedText[token.from]}
                  inline
                  onOpen={onOpenCommand && (() => onOpenCommand(token.index))}
                />
              ) : (
                <SkillBadge
                  name={token.name}
                  prefix={displayedText[token.from]}
                  builtin={
                    skillSummaries?.get(token.reference?.skill_id ?? "")?.builtin ??
                    builtinSkillIds?.includes(token.reference?.skill_id ?? "")
                  }
                  description={
                    skillSummaries?.get(token.reference?.skill_id ?? "")?.description ?? skillDescription ?? undefined
                  }
                  spaceName={skillSummaries?.get(token.reference?.skill_id ?? "")?.space_name}
                  onOpen={onOpenSkill && token.reference ? () => onOpenSkill(token.reference!.skill_id) : undefined}
                />
              )}
            </Fragment>
          ))}
          {displayedText.slice(tokens[tokens.length - 1].to)}
        </div>
      ) : command && !command.draft_text ? (
        <CommandTurn command={command} onOpen={onOpenCommand && (() => onOpenCommand())} />
      ) : (
        <p className={styles.text}>{displayedText}</p>
      )}
    </MessageBubble>
  );
}

/** At most three thumbnails and one selected full image; the shared dialog owns focus and Escape. */
function AttachmentGallery({ images }: { images: SessionAttachment[] }) {
  const { t } = useTranslation();
  const scope = JSON.stringify([managerActor(), images[0]?.sessionId, images.map((image) => image.attachmentId)]);
  const [selection, setSelection] = useState<{ scope: string; index: number }>();
  const open = selection?.scope === scope;
  const index = open ? selection.index : 0;
  const selected = images[index];
  useEffect(() => {
    if (!open) return;
    const navigate = (event: KeyboardEvent) => {
      if (
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)
      )
        return;
      event.preventDefault();
      setSelection((current) => ({
        scope,
        index:
          event.key === "Home"
            ? 0
            : event.key === "End"
              ? images.length - 1
              : ((current?.index ?? 0) + (event.key === "ArrowLeft" ? -1 : 1) + images.length) % images.length,
      }));
    };
    window.addEventListener("keydown", navigate);
    return () => window.removeEventListener("keydown", navigate);
  }, [open, scope, images.length]);
  const preview = (image: SessionAttachment) =>
    image.documentUid && !image.availability ? (
      <ManagerPreviewImage
        documentUid={image.documentUid}
        sessionId={image.sessionId}
        generation={image.contentId}
        src={image.previewPath ?? undefined}
        alt={image.name}
      />
    ) : (
      <span>{t(`chatbot.sessionAttachments.${image.availability ?? "unavailable"}`)}</span>
    );
  return (
    <>
      <Button
        color="on-surface"
        variant="text"
        size="medium"
        className={styles.galleryButton}
        aria-label={t("chatbot.sessionAttachments.openImages", { count: images.length })}
        onClick={() => setSelection({ scope, index: 0 })}
      >
        <span className={styles.imageFan} data-count={Math.min(images.length, 3)}>
          {images.slice(0, 3).map((image) => (
            <span className={styles.thumbnail} key={image.attachmentId}>
              {open ? null : preview(image)}
            </span>
          ))}
        </span>
        <span>{t("chatbot.sessionAttachments.imageCount", { count: images.length })}</span>
      </Button>
      <Dialog
        open={open}
        title={selected?.name ?? ""}
        confirmLabel=""
        hideConfirm
        cancelLabel={t("common.close")}
        onConfirm={() => {}}
        onCancel={() => setSelection(undefined)}
        maxWidth={960}
        actionsAddon={
          <span aria-live="polite">
            {index + 1} / {images.length}
          </span>
        }
      >
        {open && selected && (
          <div className={styles.gallery}>
            <div className={styles.imageNavigation}>
              <IconButton
                variant="icon"
                color="on-surface"
                size="medium"
                icon={{ category: "outlined", type: "chevron_left" }}
                aria-label={t("chatbot.sessionAttachments.previousImage")}
                disabled={images.length < 2}
                onClick={() => setSelection({ scope, index: (index + images.length - 1) % images.length })}
              />
              <div className={styles.fullImage}>{preview(selected)}</div>
              <IconButton
                variant="icon"
                color="on-surface"
                size="medium"
                icon={{ category: "outlined", type: "chevron_right" }}
                aria-label={t("chatbot.sessionAttachments.nextImage")}
                disabled={images.length < 2}
                onClick={() => setSelection({ scope, index: (index + 1) % images.length })}
              />
            </div>
            <ul className={styles.imageList} aria-label={t("chatbot.attachmentChip.ariaLabel")}>
              {images.map((image, imageIndex) => (
                <li key={image.attachmentId}>
                  <Button
                    color="on-surface"
                    variant={index === imageIndex ? "tonal" : "text"}
                    size="small"
                    aria-current={index === imageIndex ? "true" : undefined}
                    title={image.name}
                    onClick={() => setSelection({ scope, index: imageIndex })}
                  >
                    {image.name}
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </Dialog>
    </>
  );
}

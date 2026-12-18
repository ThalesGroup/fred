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

import { forwardRef } from "react";
import type { VectorSearchHit } from "../../../../../slices/runtime/runtimeOpenApi";
import type { RawUiPart } from "@rework/types/parts";
import { MessageBubble } from "@shared/atoms/MessageBubble/MessageBubble";
import { ThinkingDots } from "@shared/atoms/ThinkingDots/ThinkingDots";
import { MarkdownRenderer, MarkdownImageLabel } from "../MarkdownRenderer/MarkdownRenderer";
import { useAnswerLinkRenderer } from "../MarkdownRenderer/useAnswerLinkRenderer";

interface AssistantMessageProps {
  text: string;
  searchMatch?: boolean;
  isStreaming: boolean;
  onSourceClick?: (index: number) => void;
  uiParts?: readonly RawUiPart[];
  sources?: readonly VectorSearchHit[];
  localLinksAsText?: boolean;
}

// Forwards to MarkdownRenderer's root so a caller (AssistantTurn's copy
// button) can read the rendered content directly instead of querying the DOM
// for it. Stays null while only ThinkingDots is rendered — same as before.
export const AssistantMessage = forwardRef<HTMLDivElement, AssistantMessageProps>(function AssistantMessage(
  { text, searchMatch, isStreaming, onSourceClick, uiParts, sources, localLinksAsText = false },
  ref,
) {
  const linkRenderer = useAnswerLinkRenderer(uiParts, sources);

  if (!text && !isStreaming) return null;

  return (
    <MessageBubble role="assistant" searchMatch={searchMatch}>
      {text ? (
        <MarkdownRenderer
          ref={ref}
          text={text}
          onSourceClick={onSourceClick}
          streaming={isStreaming}
          linkRenderer={linkRenderer}
          localLinksAsText={localLinksAsText}
          diagramsAsCode={localLinksAsText}
          imageRenderer={localLinksAsText ? MarkdownImageLabel : undefined}
          externalImagesAsLinks
        />
      ) : (
        <ThinkingDots />
      )}
    </MessageBubble>
  );
});

import { useMemo } from "react";
import { renderAssistantMessage } from "../lib/assistant-markdown";
import { stripDirectives } from "@/lib/strip-directives";

/** Renders markdown text that grows token-by-token during streaming. */
export function StreamingText({ content }: { content: string }) {
  const html = useMemo(() => (content ? renderAssistantMessage(stripDirectives(content)) : ""), [content]);
  if (!content) return null;
  return (
    <div
      className="sa-prose"
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

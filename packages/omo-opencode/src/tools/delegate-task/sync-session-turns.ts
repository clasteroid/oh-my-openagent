import type { SessionMessage } from "./executor-types"
import { isTerminalNoReplyUserMessage } from "../../shared"
import { extractErrorMessage } from "../../features/background-agent/error-classifier"

const NON_TERMINAL_FINISH_REASONS = new Set(["tool-calls", "unknown"])
const PENDING_TOOL_PART_TYPES = new Set(["tool", "tool_use", "tool-call"])
const ALL_BACKGROUND_TASKS_COMPLETE_MARKER = "[ALL BACKGROUND TASKS COMPLETE]"

type LastSessionTurns = {
  readonly lastAssistant: SessionMessage | undefined
  readonly lastRelevantUser: SessionMessage | undefined
}

function getTextParts(message: SessionMessage): string {
  return (message.parts ?? [])
    .filter((part) => part.type === "text")
    .map((part) => part.text ?? "")
    .join("\n")
}

function isInternalAllCompleteWake(message: SessionMessage): boolean {
  return isTerminalNoReplyUserMessage(message) && getTextParts(message).includes(ALL_BACKGROUND_TASKS_COMPLETE_MARKER)
}

function getLastSessionTurns(messages: readonly SessionMessage[]): LastSessionTurns {
  let lastRelevantUser: SessionMessage | undefined
  let lastAssistant: SessionMessage | undefined

  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i]
    if (msg === undefined) continue
    if (!lastAssistant && msg.info?.role === "assistant") lastAssistant = msg
    if (!lastRelevantUser && msg.info?.role === "user" && !isInternalAllCompleteWake(msg)) {
      lastRelevantUser = msg
    }
    if (lastRelevantUser && lastAssistant) break
  }

  return { lastAssistant, lastRelevantUser }
}

// A terminal-finish assistant message only represents legitimate progress if it
// contains non-whitespace text/reasoning, or a tool-shaped part. (The caller
// already returns early for any message containing a tool-shaped part — see the
// PENDING_TOOL_PART_TYPES check below — so in practice this second branch is a
// defensive backstop, not the primary path: it only matters if that earlier gate
// is ever narrowed to genuinely-pending tool calls only.) Without this function,
// a genuinely empty model response (e.g. finish: "stop" with zero parts —
// observed as an intermittent local-heavy/qwen-72b inference artifact) is
// indistinguishable from a deliberate final answer.
function hasSubstantiveAssistantContent(message: SessionMessage): boolean {
  const parts = message.parts ?? []
  return parts.some((part) => {
    if (part.type === "text" || part.type === "reasoning") {
      return (part.text ?? "").trim().length > 0
    }
    return part.type !== undefined && PENDING_TOOL_PART_TYPES.has(part.type)
  })
}

export function isSessionComplete(messages: readonly SessionMessage[]): boolean {
  const { lastAssistant, lastRelevantUser } = getLastSessionTurns(messages)

  if (!lastAssistant?.info?.finish) return false
  if (NON_TERMINAL_FINISH_REASONS.has(lastAssistant.info.finish)) return false
  if (lastAssistant.parts?.some((part) => part.type && PENDING_TOOL_PART_TYPES.has(part.type))) return false
  if (!hasSubstantiveAssistantContent(lastAssistant)) return false
  if (!lastRelevantUser?.info?.id || !lastAssistant?.info?.id) return false
  return lastRelevantUser.info.id < lastAssistant.info.id
}

// Mirrors isSessionComplete but detects the complementary degenerate case: a
// terminal finish reason with no pending tool call AND no substantive content
// at all. This is NOT a legitimate completion and must not be reported as one;
// sync-session-poller.ts routes this to a single bounded automatic retry
// instead of treating the delegated task as finished.
export function isEmptyTerminalAssistantTurn(messages: readonly SessionMessage[]): boolean {
  const { lastAssistant, lastRelevantUser } = getLastSessionTurns(messages)

  if (!lastAssistant?.info?.finish) return false
  if (NON_TERMINAL_FINISH_REASONS.has(lastAssistant.info.finish)) return false
  if (lastAssistant.parts?.some((part) => part.type && PENDING_TOOL_PART_TYPES.has(part.type))) return false
  if (hasSubstantiveAssistantContent(lastAssistant)) return false
  if (!lastRelevantUser?.info?.id || !lastAssistant?.info?.id) return false
  return lastRelevantUser.info.id < lastAssistant.info.id
}

export function getTerminalSessionError(messages: readonly SessionMessage[]): string | null {
  const { lastAssistant, lastRelevantUser } = getLastSessionTurns(messages)
  if (lastRelevantUser?.info?.id && lastAssistant?.info?.id && lastAssistant.info.id <= lastRelevantUser.info.id) {
    return null
  }
  if (!lastAssistant?.info || !("error" in lastAssistant.info)) {
    return null
  }

  const errorMessage = extractErrorMessage(lastAssistant.info.error)
  return errorMessage && errorMessage.length > 0 ? errorMessage : "Session error"
}

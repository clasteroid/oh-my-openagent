import { describe, expect, test } from "bun:test"
import { getTerminalSessionError, isEmptyTerminalAssistantTurn, isSessionComplete } from "./sync-session-turns"

function userMsg(id: string) {
  return { info: { id, role: "user" } }
}

describe("isSessionComplete / isEmptyTerminalAssistantTurn", () => {
  test("stop + substantive text: complete, not empty", () => {
    const messages = [
      userMsg("msg_001"),
      { info: { id: "msg_002", role: "assistant", finish: "stop" }, parts: [{ type: "text", text: "Done" }] },
    ]
    expect(isSessionComplete(messages)).toBe(true)
    expect(isEmptyTerminalAssistantTurn(messages)).toBe(false)
  })

  test("tool-calls finish: neither complete nor empty (non-terminal, more turns expected)", () => {
    const messages = [
      userMsg("msg_001"),
      { info: { id: "msg_002", role: "assistant", finish: "tool-calls" }, parts: [] },
    ]
    expect(isSessionComplete(messages)).toBe(false)
    expect(isEmptyTerminalAssistantTurn(messages)).toBe(false)
  })

  test("stop + zero parts: empty, not complete", () => {
    const messages = [
      userMsg("msg_001"),
      { info: { id: "msg_002", role: "assistant", finish: "stop" }, parts: [] },
    ]
    expect(isSessionComplete(messages)).toBe(false)
    expect(isEmptyTerminalAssistantTurn(messages)).toBe(true)
  })

  test("stop + whitespace-only text: treated as empty, not complete", () => {
    const messages = [
      userMsg("msg_001"),
      { info: { id: "msg_002", role: "assistant", finish: "stop" }, parts: [{ type: "text", text: "   \n\t " }] },
    ]
    expect(isSessionComplete(messages)).toBe(false)
    expect(isEmptyTerminalAssistantTurn(messages)).toBe(true)
  })

  // Any tool-shaped part (type "tool"/"tool_use"/"tool-call") short-circuits
  // both predicates to false regardless of its state.status — this is the
  // existing, unchanged gate this fix builds on top of, not new behavior.
  test("stop + a tool-shaped part (completed or pending): neither complete nor empty", () => {
    const completed = [
      userMsg("msg_001"),
      {
        info: { id: "msg_002", role: "assistant", finish: "stop" },
        parts: [{ type: "tool", tool: "edit", state: { status: "completed" } }],
      },
    ]
    const pending = [
      userMsg("msg_001"),
      {
        info: { id: "msg_002", role: "assistant", finish: "stop" },
        parts: [{ type: "tool", tool: "edit", state: { status: "pending" } }],
      },
    ]
    expect(isSessionComplete(completed)).toBe(false)
    expect(isEmptyTerminalAssistantTurn(completed)).toBe(false)
    expect(isSessionComplete(pending)).toBe(false)
    expect(isEmptyTerminalAssistantTurn(pending)).toBe(false)
  })

  test("no finish reason at all: neither complete nor empty (still generating)", () => {
    const messages = [
      userMsg("msg_001"),
      { info: { id: "msg_002", role: "assistant" }, parts: [] },
    ]
    expect(isSessionComplete(messages)).toBe(false)
    expect(isEmptyTerminalAssistantTurn(messages)).toBe(false)
  })

  test("getTerminalSessionError is unaffected by the content check (regression guard)", () => {
    const messages = [
      userMsg("msg_001"),
      { info: { id: "msg_002", role: "assistant", error: { message: "boom" } }, parts: [] },
    ]
    expect(getTerminalSessionError(messages)).toBe("boom")
  })
})

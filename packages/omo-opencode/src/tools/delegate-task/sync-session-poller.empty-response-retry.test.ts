import { afterEach, beforeEach, describe, expect, test } from "bun:test"
declare const require: (name: string) => any
import { __setTimingConfig, __resetTimingConfig } from "./timing"

function createMockCtx() {
  const controller = new AbortController()
  return {
    sessionID: "parent-session",
    messageID: "parent-message",
    agent: "test-agent",
    abort: controller.signal,
  }
}

function userMsg(id: string, created: number) {
  return { info: { id, role: "user", time: { created } } }
}

function assistantTextMsg(id: string, created: number, text: string) {
  return {
    info: { id, role: "assistant", time: { created }, finish: "stop" },
    parts: [{ type: "text", text }],
  }
}

function assistantEmptyMsg(id: string, created: number) {
  return {
    info: { id, role: "assistant", time: { created }, finish: "stop" },
    parts: [],
  }
}

function assistantWhitespaceMsg(id: string, created: number) {
  return {
    info: { id, role: "assistant", time: { created }, finish: "stop" },
    parts: [{ type: "text", text: "   \n  " }],
  }
}

function assistantToolCallMsg(id: string, created: number) {
  return {
    info: { id, role: "assistant", time: { created }, finish: "tool-calls" },
    parts: [{ type: "tool", tool: "read", state: { status: "completed" } }],
  }
}

describe("pollSyncSession - empty terminal response guard", () => {
  beforeEach(() => {
    __setTimingConfig({
      POLL_INTERVAL_MS: 10,
      MIN_STABILITY_TIME_MS: 0,
      STABILITY_POLLS_REQUIRED: 1,
      MAX_POLL_TIME_MS: 5000,
    })
  })

  afterEach(() => {
    __resetTimingConfig()
  })

  test("case 1: stop + substantive final text completes immediately, no retry sent", async () => {
    const { pollSyncSession } = require("./sync-session-poller")

    const mockClient = {
      session: {
        messages: async () => ({
          data: [userMsg("msg_001", 1000), assistantTextMsg("msg_002", 2000, "Done")],
        }),
        status: async () => ({ data: { ses_test: { type: "idle" } } }),
      },
    }

    let retriesSent = 0
    const result = await pollSyncSession(
      createMockCtx(),
      mockClient,
      { sessionID: "ses_test", agentToUse: "test-agent", toastManager: null, taskId: undefined },
      undefined,
      { sendEmptyResponseRetry: async () => { retriesSent++ } }
    )

    expect(result).toBeNull()
    expect(retriesSent).toBe(0)
  })

  test("case 2: tool-calls finish (non-terminal) preserves existing behavior, no retry sent", async () => {
    const { pollSyncSession } = require("./sync-session-poller")

    let callCount = 0
    const mockClient = {
      session: {
        messages: async () => {
          callCount++
          if (callCount <= 1) {
            return { data: [userMsg("msg_001", 1000), assistantToolCallMsg("msg_002", 2000)] }
          }
          return {
            data: [
              userMsg("msg_001", 1000),
              assistantToolCallMsg("msg_002", 2000),
              userMsg("msg_003", 3000),
              assistantTextMsg("msg_004", 4000, "Final answer"),
            ],
          }
        },
        status: async () => ({ data: { ses_test: { type: "idle" } } }),
      },
    }

    let retriesSent = 0
    const result = await pollSyncSession(
      createMockCtx(),
      mockClient,
      { sessionID: "ses_test", agentToUse: "test-agent", toastManager: null, taskId: undefined },
      undefined,
      { sendEmptyResponseRetry: async () => { retriesSent++ } }
    )

    expect(result).toBeNull()
    expect(retriesSent).toBe(0)
  })

  test("case 3: stop + completely empty response is NOT accepted as completion, exactly one retry occurs", async () => {
    const { pollSyncSession } = require("./sync-session-poller")

    let callCount = 0
    const mockClient = {
      session: {
        messages: async () => {
          callCount++
          if (callCount <= 1) {
            return { data: [userMsg("msg_001", 1000), assistantEmptyMsg("msg_002", 2000)] }
          }
          // After the retry nudge is sent, simulate the nudge landing as a new
          // user turn followed by a real completion.
          return {
            data: [
              userMsg("msg_001", 1000),
              assistantEmptyMsg("msg_002", 2000),
              userMsg("msg_003", 3000),
              assistantTextMsg("msg_004", 4000, "Recovered"),
            ],
          }
        },
        status: async () => ({ data: { ses_test: { type: "idle" } } }),
      },
    }

    let retriesSent = 0
    const result = await pollSyncSession(
      createMockCtx(),
      mockClient,
      { sessionID: "ses_test", agentToUse: "test-agent", toastManager: null, taskId: undefined },
      undefined,
      { sendEmptyResponseRetry: async () => { retriesSent++ } }
    )

    expect(result).toBeNull()
    expect(retriesSent).toBe(1)
  })

  test("case 4: stop + whitespace-only text is treated as empty and triggers a retry", async () => {
    const { pollSyncSession } = require("./sync-session-poller")

    let callCount = 0
    const mockClient = {
      session: {
        messages: async () => {
          callCount++
          if (callCount <= 1) {
            return { data: [userMsg("msg_001", 1000), assistantWhitespaceMsg("msg_002", 2000)] }
          }
          return {
            data: [
              userMsg("msg_001", 1000),
              assistantWhitespaceMsg("msg_002", 2000),
              userMsg("msg_003", 3000),
              assistantTextMsg("msg_004", 4000, "Recovered"),
            ],
          }
        },
        status: async () => ({ data: { ses_test: { type: "idle" } } }),
      },
    }

    let retriesSent = 0
    const result = await pollSyncSession(
      createMockCtx(),
      mockClient,
      { sessionID: "ses_test", agentToUse: "test-agent", toastManager: null, taskId: undefined },
      undefined,
      { sendEmptyResponseRetry: async () => { retriesSent++ } }
    )

    expect(result).toBeNull()
    expect(retriesSent).toBe(1)
  })

  test("case 5: empty response followed by a valid tool call continues normally", async () => {
    const { pollSyncSession } = require("./sync-session-poller")

    let callCount = 0
    const mockClient = {
      session: {
        messages: async () => {
          callCount++
          if (callCount <= 1) {
            return { data: [userMsg("msg_001", 1000), assistantEmptyMsg("msg_002", 2000)] }
          }
          if (callCount <= 2) {
            return {
              data: [
                userMsg("msg_001", 1000),
                assistantEmptyMsg("msg_002", 2000),
                userMsg("msg_003", 3000),
                assistantToolCallMsg("msg_004", 4000),
              ],
            }
          }
          return {
            data: [
              userMsg("msg_001", 1000),
              assistantEmptyMsg("msg_002", 2000),
              userMsg("msg_003", 3000),
              assistantToolCallMsg("msg_004", 4000),
              assistantTextMsg("msg_005", 5000, "All done"),
            ],
          }
        },
        status: async () => ({ data: { ses_test: { type: "idle" } } }),
      },
    }

    let retriesSent = 0
    const result = await pollSyncSession(
      createMockCtx(),
      mockClient,
      { sessionID: "ses_test", agentToUse: "test-agent", toastManager: null, taskId: undefined },
      undefined,
      { sendEmptyResponseRetry: async () => { retriesSent++ } }
    )

    expect(result).toBeNull()
    expect(retriesSent).toBe(1)
  })

  test("case 6: empty response followed by valid final text completes normally", async () => {
    const { pollSyncSession } = require("./sync-session-poller")

    let callCount = 0
    const mockClient = {
      session: {
        messages: async () => {
          callCount++
          if (callCount <= 1) {
            return { data: [userMsg("msg_001", 1000), assistantEmptyMsg("msg_002", 2000)] }
          }
          return {
            data: [
              userMsg("msg_001", 1000),
              assistantEmptyMsg("msg_002", 2000),
              userMsg("msg_003", 3000),
              assistantTextMsg("msg_004", 4000, "Final report text"),
            ],
          }
        },
        status: async () => ({ data: { ses_test: { type: "idle" } } }),
      },
    }

    let retriesSent = 0
    const result = await pollSyncSession(
      createMockCtx(),
      mockClient,
      { sessionID: "ses_test", agentToUse: "test-agent", toastManager: null, taskId: undefined },
      undefined,
      { sendEmptyResponseRetry: async () => { retriesSent++ } }
    )

    expect(result).toBeNull()
    expect(retriesSent).toBe(1)
  })

  test("case 7: two consecutive empty terminal responses exhaust the retry budget with a distinct error, no infinite loop", async () => {
    const { pollSyncSession } = require("./sync-session-poller")

    let callCount = 0
    const mockClient = {
      session: {
        messages: async () => {
          callCount++
          if (callCount <= 1) {
            return { data: [userMsg("msg_001", 1000), assistantEmptyMsg("msg_002", 2000)] }
          }
          // The retry nudge lands as a new user turn, but the model returns
          // ANOTHER empty terminal response — retry budget (1) is exhausted.
          return {
            data: [
              userMsg("msg_001", 1000),
              assistantEmptyMsg("msg_002", 2000),
              userMsg("msg_003", 3000),
              assistantEmptyMsg("msg_004", 4000),
            ],
          }
        },
        status: async () => ({ data: { ses_test: { type: "idle" } } }),
        abort: async () => ({}),
      },
    }

    let retriesSent = 0
    const result = await pollSyncSession(
      createMockCtx(),
      mockClient,
      { sessionID: "ses_test", agentToUse: "test-agent", toastManager: null, taskId: undefined },
      undefined,
      { sendEmptyResponseRetry: async () => { retriesSent++ } }
    )

    // Exactly one retry attempt, not an unbounded/infinite loop.
    expect(retriesSent).toBe(1)
    expect(result).not.toBeNull()
    expect(result).toContain("consecutive empty terminal responses")
    expect(result).toContain("ses_test")
    // Must be a distinct, honest error — not the generic missing-report message
    // that a downstream fetchSyncResult() call would otherwise produce.
    expect(result).not.toContain("No assistant text output found")
  })

  test("retry send failure surfaces a distinct error instead of a false completion", async () => {
    const { pollSyncSession } = require("./sync-session-poller")

    const mockClient = {
      session: {
        messages: async () => ({
          data: [userMsg("msg_001", 1000), assistantEmptyMsg("msg_002", 2000)],
        }),
        status: async () => ({ data: { ses_test: { type: "idle" } } }),
      },
    }

    const result = await pollSyncSession(
      createMockCtx(),
      mockClient,
      { sessionID: "ses_test", agentToUse: "test-agent", toastManager: null, taskId: undefined },
      undefined,
      {
        sendEmptyResponseRetry: async () => {
          throw new Error("network unreachable")
        },
      }
    )

    expect(result).not.toBeNull()
    expect(result).toContain("automatic retry could not be sent")
    expect(result).toContain("network unreachable")
  })
})

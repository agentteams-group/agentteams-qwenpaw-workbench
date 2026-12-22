/**
 * Worker activity / session-indicator derivation (heartbeat-first, phase-aware).
 * Locks the same rules as dashboard worker-session-state.ts: heartbeat running
 * has no time ceiling, inactive phases force idle, chat session running and
 * typing are supplements/fallbacks, done decays from lastFinishAt (or the
 * worker's own last message — never a human message).
 */
import { describe, expect, it } from "vitest";

// workerSessionState.ts imports usePoller, whose module top reads the host React
// bridge; shim it before the dynamic import (node test environment).
(globalThis as Record<string, unknown>).window = {
  QwenPaw: { host: { React: {} } },
};
const {
  deriveWorkerSessionState,
  INACTIVE_PHASES,
  workerMxidSetRunning,
  workerSessionState,
} = await import("../src/workerSessionState");

const W1 = "@w1:hs";
const W2 = "@w2:hs";
const HUMAN = "@human:hs";
const NOW = Date.UTC(2026, 11, 22, 12, 0, 0);

describe("worker activity derivation (heartbeat-first)", () => {
  it("heartbeat running is authoritative with no time ceiling", () => {
    expect(
      deriveWorkerSessionState({
        heartbeat: { agentStatus: "running", runningTaskCount: 0 },
        isTyping: false,
        now: NOW,
      }),
    ).toBe("running");
    expect(
      deriveWorkerSessionState({
        heartbeat: { agentStatus: "idle", runningTaskCount: 2 },
        isTyping: false,
        now: NOW,
      }),
    ).toBe("running");
  });

  it("inactive phase forces idle even when heartbeat / typing lag", () => {
    for (const phase of INACTIVE_PHASES) {
      expect(
        deriveWorkerSessionState({
          heartbeat: { agentStatus: "running", runningTaskCount: 3 },
          isTyping: true,
          now: NOW,
          phase,
        }),
      ).toBe("idle");
      expect(
        workerSessionState(W1, [{ typing: [W1], last_sender: W1, last_ts: NOW }], {
          agentStatus: "running",
        }, NOW, false, phase),
      ).toBe("idle");
    }
  });

  it("chat session running and typing are running supplements", () => {
    expect(
      deriveWorkerSessionState({
        heartbeat: { agentStatus: "idle" },
        isTyping: false,
        chatRunning: true,
        now: NOW,
      }),
    ).toBe("running");
    expect(
      deriveWorkerSessionState({
        heartbeat: { agentStatus: "idle" },
        isTyping: true,
        now: NOW,
      }),
    ).toBe("running");
  });

  it("typing remains the fallback when the controller has no heartbeat fields", () => {
    expect(
      deriveWorkerSessionState({ isTyping: true, now: NOW }),
    ).toBe("running");
    expect(
      deriveWorkerSessionState({ isTyping: false, now: NOW }),
    ).toBe("idle");
  });

  it("done comes from lastFinishAt and decays after 10 minutes", () => {
    expect(
      deriveWorkerSessionState({
        heartbeat: {
          agentStatus: "idle",
          lastFinishAt: new Date(NOW - 5 * 60_000).toISOString(),
        },
        isTyping: false,
        now: NOW,
      }),
    ).toBe("done");
    expect(
      deriveWorkerSessionState({
        heartbeat: {
          agentStatus: "idle",
          lastFinishAt: new Date(NOW - 11 * 60_000).toISOString(),
        },
        isTyping: false,
        now: NOW,
      }),
    ).toBe("idle");
  });

  it("done fallback uses the worker's own last message, never a human message", () => {
    const workerSpoke = workerSessionState(
      W1,
      [{ last_sender: W1, last_ts: NOW - 5 * 60_000 }, { last_sender: HUMAN, last_ts: NOW }],
      undefined,
      NOW,
    );
    expect(workerSpoke).toBe("done");

    const humanSpoke = workerSessionState(
      W1,
      [{ last_sender: W1, last_ts: NOW - 20 * 60_000 }, { last_sender: HUMAN, last_ts: NOW }],
      undefined,
      NOW,
    );
    expect(humanSpoke).toBe("idle");
  });

  it("team-room running = any worker derived running (heartbeat or typing fallback)", () => {
    const set = new Set([W1, W2]);
    expect(workerMxidSetRunning(set, { [W1]: "running", [W2]: "idle" }, [])).toBe(true);
    expect(workerMxidSetRunning(set, { [W1]: "idle", [W2]: "idle" }, [])).toBe(false);
    // fallback when no per-worker map is available (legacy typing-only callers)
    expect(workerMxidSetRunning(set, undefined, [W2])).toBe(true);
    expect(workerMxidSetRunning(set, undefined, [HUMAN])).toBe(false);
  });
});

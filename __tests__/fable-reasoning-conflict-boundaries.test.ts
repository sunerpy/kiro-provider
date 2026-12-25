import { describe, expect, test } from "bun:test";
import type { SdkStreamEvent } from "../src/kiro/transform/streaming/sdk-stream-runtime.js";
import {
  CANONICAL_OUTPUT_STREAM_CONTENT_TYPE,
  CANONICAL_OUTPUT_VERSION,
  type CanonicalCompletion,
} from "../src/protocol/output.js";
import {
  anthropicMessageResponse,
  anthropicSseAdapter,
} from "../src/server/anthropic/response-adapter.js";
import { captureAuditEvents } from "./audit-test-helpers.js";
import { FABLE_MODEL, messagesFixture } from "./messages-regression-helpers.js";

const request = {
  messages: [{ role: "user", content: "Boundary fixture." }],
  thinking: { type: "adaptive" },
};
const first: SdkStreamEvent = { reasoningContentEvent: { signature: "fixture-a" } };
const second: SdkStreamEvent = { reasoningContentEvent: { signature: "fixture-b" } };
const text: SdkStreamEvent = { assistantResponseEvent: { content: "BOUNDARY_OK" } };

describe("Fable reasoning prefix boundaries", () => {
  test.each([false, true])(
    "separates input and output conflict omissions in one request (stream=%s)",
    async (stream) => {
      const audit = captureAuditEvents();
      try {
        const fixture = messagesFixture([first, second, text]);
        const response = await fixture.request({
          ...request,
          stream,
          messages: [
            { role: "user", content: "Previous fixture." },
            {
              role: "assistant",
              content: [
                { type: "thinking", thinking: "", signature: "input-opaque-a" },
                { type: "thinking", thinking: "", signature: "input-opaque-b" },
                { type: "text", text: "Previous visible answer." },
              ],
            },
            { role: "user", content: "Continue the fixture." },
          ],
        });
        expect(response.status).toBe(200);
        expect(response.headers.get("x-kiro-reasoning-replay-mode")).toBe("conflict-omitted");
        const body = await response.text();
        expect(body).toContain("BOUNDARY_OK");
        expect(body).not.toContain("thinking");
        expect(JSON.stringify(fixture.inputs)).not.toContain("reasoningContent");
        expect(audit.events("anthropic_reasoning_replay_conflict_omitted")).toHaveLength(1);
        expect(audit.events("anthropic_reasoning_replay_conflict_omitted")[0]).toMatchObject({
          message_count: 1,
          block_count: 2,
        });
        expect(audit.events("anthropic_output_reasoning_conflict_omitted")).toHaveLength(1);
        expect(audit.events("anthropic_output_reasoning_conflict_omitted")[0]).toMatchObject({
          direction: "output",
          reasoning_event_count: 2,
          prefix_event_count: 2,
        });
        for (const signature of ["input-opaque-a", "input-opaque-b", "fixture-a", "fixture-b"]) {
          expect(JSON.stringify(audit.events())).not.toContain(signature);
        }
      } finally {
        audit.restore();
      }
    },
  );

  test.each([false, true])(
    "rejects a completion witness with only a conflicting prefix (stream=%s)",
    async (stream) => {
      const audit = captureAuditEvents();
      try {
        const fixture = messagesFixture([first, second]);
        const response = await fixture.request({ ...request, stream });
        expect(response.status).toBe(502);
        expect(response.headers.get("x-kiro-reasoning-replay-mode")).toBeNull();
        expect(await response.text()).not.toContain("message_start");
        expect(audit.events("anthropic_output_reasoning_conflict_omitted")).toHaveLength(0);
        expect(fixture.inputs).toHaveLength(1);
        expect(fixture.state.aborted).toBe(1);
        expect(fixture.state.iteratorClosed).toBe(1);
      } finally {
        audit.restore();
      }
    },
  );

  test.each([false, true])(
    "counts large duplicate signatures against the cumulative byte budget (stream=%s)",
    async (stream) => {
      const signature = "x".repeat((1 << 19) + 1024);
      const repeated = { reasoningContentEvent: { signature } };
      const fixture = messagesFixture([repeated, repeated, text]);
      const response = await fixture.request({ ...request, stream });
      expect(response.status).toBe(502);
      expect(await response.text()).not.toContain("BOUNDARY_OK");
      expect(fixture.inputs).toHaveLength(1);
      expect(fixture.state.iteratorClosed).toBe(1);
    },
  );

  test("treats SDK optional undefined fields as absent, without accepting empty redacted bytes", async () => {
    const fixture = messagesFixture([
      {
        reasoningContentEvent: {
          signature: "fixture-a",
          text: undefined,
          redactedContent: undefined,
        },
      },
      {
        reasoningContentEvent: {
          signature: "fixture-b",
          text: undefined,
          redactedContent: undefined,
        },
      },
      text,
    ]);
    const response = await fixture.request({ ...request, stream: true });
    expect(response.status).toBe(200);
    expect(response.headers.get("x-kiro-reasoning-replay-mode")).toBe("conflict-omitted");
    expect(await response.text()).toContain("BOUNDARY_OK");
  });
  test("accepts exactly 128 prefix events without changing the boundary text", async () => {
    const metadata = Array.from({ length: 126 }, () => ({
      contextUsageEvent: { contextUsagePercentage: 1 },
    }));
    const fixture = messagesFixture([first, ...metadata, second, text]);
    const response = await fixture.request({ ...request, stream: true });
    expect(response.status).toBe(200);
    expect(response.headers.get("x-kiro-reasoning-replay-mode")).toBe("conflict-omitted");
    const output = await response.text();
    expect(output.split("BOUNDARY_OK")).toHaveLength(2);
  });

  test.each([0, 1])("uses a UTF-8 byte budget at the exact limit plus %s", async (extra) => {
    const envelopeBytes = Buffer.byteLength(
      JSON.stringify(first) + JSON.stringify({ reasoningContentEvent: { signature: "" } }),
    );
    const remaining = (1 << 20) - envelopeBytes;
    const signature = "字".repeat(Math.floor(remaining / 3)) + "x".repeat((remaining % 3) + extra);
    const fixture = messagesFixture([first, { reasoningContentEvent: { signature } }, text]);
    const response = await fixture.request({ ...request, stream: true });
    expect(response.status).toBe(extra === 0 ? 200 : 502);
    const output = await response.text();
    expect(output.includes("BOUNDARY_OK")).toBe(extra === 0);
    expect(output).not.toContain("字");
    expect(fixture.inputs).toHaveLength(1);
  });

  test("isolates omission decisions across simultaneous requests", async () => {
    let index = 0;
    const fixture = messagesFixture([], {
      stream: () => {
        const events = index++ === 0 ? [first, second, text] : [first, text];
        return (async function* () {
          yield* events;
          yield {
            metadataEvent: { tokenUsage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } },
          };
        })();
      },
    });
    const responses = await Promise.all([
      fixture.request({ ...request, stream: true }),
      fixture.request({ ...request, stream: true }),
    ]);
    const outputs = await Promise.all(responses.map((response) => response.text()));
    expect(
      responses.map((response) => response.headers.get("x-kiro-reasoning-replay-mode")),
    ).toEqual(["conflict-omitted", null]);
    expect(outputs[0]).not.toContain("fixture-a");
    expect(outputs[1]).toContain("fixture-a");
  });

  test("keeps normal signed text intact even though it cannot use conflict omission", async () => {
    const fixture = messagesFixture([
      { reasoningContentEvent: { text: "visible fixture", signature: "fixture-native" } },
      text,
    ]);
    const response = await fixture.request({ ...request, stream: false });
    expect(response.status).toBe(200);
    const output = await response.text();
    expect(output).toContain("visible fixture");
    expect(output).toContain("fixture-native");
    expect(response.headers.get("x-kiro-reasoning-replay-mode")).toBeNull();
  });

  test.each([
    { events: [] as SdkStreamEvent[], expectedAttempts: 3 },
    { events: [first, second], expectedAttempts: 1 },
  ])("does not turn an unwitnessed EOF into success: %j", async ({ events, expectedAttempts }) => {
    const fixture = messagesFixture([], {
      config: { rate_limit_retry_delay_ms: 1 },
      stream: () =>
        (async function* () {
          yield* events;
        })(),
    });
    const response = await fixture.request({ ...request, stream: false });
    expect(response.status).toBe(502);
    expect(fixture.inputs).toHaveLength(expectedAttempts);
  });

  test("rejects a mixed boundary event before publication", async () => {
    const fixture = messagesFixture([
      first,
      { ...second, assistantResponseEvent: { content: "MUST_NOT_ESCAPE" } },
    ]);
    const response = await fixture.request({ ...request, stream: true });
    expect(response.status).toBe(502);
    expect(await response.text()).not.toContain("MUST_NOT_ESCAPE");
  });

  test("keeps a valid large Fable 5.2 signature intact beyond strict lookahead", async () => {
    const signature = "x".repeat(1 << 20);
    const fixture = messagesFixture([{ reasoningContentEvent: { signature } }, text]);
    const response = await fixture.request({ ...request, model: "claude-fable-5-2" });
    expect(response.status).toBe(200);
    expect(response.headers.get("x-kiro-reasoning-replay-mode")).toBeNull();
    const { content } = (await response.json()) as { content: Array<Record<string, unknown>> };
    expect(content[0]?.signature === signature).toBe(true);
    expect(content[1]?.text).toBe("BOUNDARY_OK");
    expect(fixture.inputs).toHaveLength(1);
  });

  test("keeps a Fable 5.2 conflict fatal after strict lookahead has committed SSE", async () => {
    const fixture = messagesFixture([
      first,
      ...Array.from({ length: 128 }, () => ({ contextUsageEvent: { contextUsagePercentage: 1 } })),
      second,
      text,
    ]);
    const response = await fixture.request({ ...request, model: "claude-fable-5-2", stream: true });
    expect(response.status).toBe(200);
    expect(response.headers.get("x-kiro-reasoning-replay-mode")).toBeNull();
    const body = await response.text();
    expect(body).toContain("event: error");
    expect(body).not.toContain("event: message_stop");
    expect(body).not.toContain("BOUNDARY_OK");
    expect(fixture.inputs).toHaveLength(1);
  });

  test.each([
    {
      name: "redacted",
      events: [
        first,
        { reasoningContentEvent: { signature: "other", redactedContent: new Uint8Array(0) } },
      ],
    },
    { name: "unsigned", events: [first, { reasoningContentEvent: {} }, second] },
    {
      name: "empty text between signatures",
      events: [first, { reasoningContentEvent: { text: "" } }, second],
    },
    {
      name: "empty text after conflict",
      events: [first, second, { reasoningContentEvent: { text: "" } }],
    },
    { name: "fieldless leading event", events: [{ reasoningContentEvent: {} }, first, second] },
    {
      name: "explicit empty signature",
      events: [{ reasoningContentEvent: { text: "", signature: "" } }, first, second],
    },
    {
      name: "leading zero-byte redaction",
      events: [
        { reasoningContentEvent: { text: "", redactedContent: new Uint8Array(0) } },
        first,
        second,
      ],
    },
    {
      name: "leading whitespace",
      events: [{ reasoningContentEvent: { text: " " } }, first, second],
    },
    {
      name: "leading mixed event",
      events: [{ reasoningContentEvent: { text: "" }, contextUsageEvent: {} }, first, second],
    },
    {
      name: "unrecognized leading material",
      events: [{ reasoningContentEvent: { text: "", extra: "MUST_NOT_ESCAPE" } }, first, second],
    },
    {
      name: "oversized before a visible boundary",
      events: [
        first,
        second,
        { contextUsageEvent: { contextUsagePercentage: 1 } },
        { reasoningContentEvent: { signature: "x".repeat(1 << 20) } },
      ],
    },
    {
      name: "distinct at the byte limit",
      events: [first, { reasoningContentEvent: { signature: "x".repeat(1 << 20) } }],
    },
    {
      name: "mixed with other payload",
      events: [first, { ...second, contextUsageEvent: { contextUsagePercentage: 1 } }],
    },
  ])("rejects a Fable 5.2 $name conflict before SSE", async ({ events }) => {
    const fixture = messagesFixture([...events, text]);
    const response = await fixture.request({ ...request, model: "claude-fable-5-2", stream: true });
    expect(response.status).toBe(502);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(response.headers.get("x-kiro-reasoning-replay-mode")).toBeNull();
    expect(await response.text()).not.toContain("BOUNDARY_OK");
    expect(fixture.inputs).toHaveLength(1);
  });

  test.each([126, 127])(
    "counts %i leading empty text events toward the Opus lookahead limit",
    async (count) => {
      const empty = { reasoningContentEvent: { text: "" } };
      const fixture = messagesFixture([
        ...Array.from({ length: count }, () => empty),
        first,
        second,
        text,
      ]);
      const response = await fixture.request({
        ...request,
        model: "claude-opus-5-5",
        stream: true,
      });
      const withinLimit = count + 2 <= 128;
      expect(response.status).toBe(withinLimit ? 200 : 502);
      expect(response.headers.get("x-kiro-reasoning-replay-mode")).toBe(
        withinLimit ? "conflict-omitted" : null,
      );
      expect((await response.text()).includes("BOUNDARY_OK")).toBe(withinLimit);
      expect(fixture.inputs).toHaveLength(1);
      expect(fixture.state.iteratorClosed).toBe(1);
    },
  );

  test.each([0, 1])(
    "charges the leading empty text frame against the byte limit (extra=%i)",
    async (extra) => {
      const progress = { reasoningContentEvent: { text: "" } };
      const overhead = [progress, first, { reasoningContentEvent: { signature: "" } }].reduce(
        (sum, event) => sum + Buffer.byteLength(JSON.stringify(event)),
        0,
      );
      const last = {
        reasoningContentEvent: { signature: "x".repeat((1 << 20) - overhead + extra) },
      };
      const f = messagesFixture([progress, first, last, text]);
      const response = await f.request({ ...request, model: "claude-opus-5-5", stream: true });
      expect(response.status).toBe(extra === 0 ? 200 : 502);
      expect((await response.text()).includes("BOUNDARY_OK")).toBe(extra === 0);
      expect(f.inputs).toHaveLength(1);
    },
  );
});

describe("trusted omission output contract", () => {
  const completion: CanonicalCompletion = {
    canonicalOutputVersion: CANONICAL_OUTPUT_VERSION,
    conversationId: "fixture",
    model: FABLE_MODEL,
    createdAt: 1_700_000_000,
    text: "fixture",
    toolCalls: [],
    finishReason: "stop",
    usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
    reasoning: { text: "MUST_NOT_ESCAPE", signature: "fixture-signature" },
  };
  test("rejects contradictory non-stream output but allows an input-only marker", async () => {
    const bad = anthropicMessageResponse(completion, FABLE_MODEL, { outputReasoningOmitted: true });
    expect(bad.status).toBe(502);
    expect(await bad.text()).not.toContain("MUST_NOT_ESCAPE");
    const inputOnly = anthropicMessageResponse(completion, FABLE_MODEL, {
      reasoningReplayMode: "conflict-omitted",
    });
    expect(inputOnly.status).toBe(200);
    expect(await inputOnly.text()).toContain("MUST_NOT_ESCAPE");
  });
  test("rejects contradictory streaming output before exposing a reasoning block", async () => {
    const controller = new AbortController();
    let finalized = 0;
    const upstream = new Response(
      `${[
        {
          canonicalOutputVersion: 1,
          type: "started",
          model: FABLE_MODEL,
          conversationId: "fixture",
          createdAt: 1_700_000_000,
        },
        { canonicalOutputVersion: 1, type: "reasoning_delta", text: "MUST_NOT_ESCAPE" },
      ]
        .map((event) => JSON.stringify(event))
        .join("\n")}\n`,
      {
        headers: { "Content-Type": CANONICAL_OUTPUT_STREAM_CONTENT_TYPE },
      },
    );
    const response = anthropicSseAdapter(upstream, {
      model: FABLE_MODEL,
      inputTokens: 1,
      outputReasoningOmitted: true,
      signals: {
        combined: controller.signal,
        client: controller.signal,
        deadline: controller.signal,
      },
      finalize: () => finalized++,
    });
    const output = await response.text();
    expect(output).toContain("event: error");
    expect(output).not.toContain("MUST_NOT_ESCAPE");
    expect(output).not.toContain("event: message_stop");
    expect(finalized).toBe(1);
  });
});

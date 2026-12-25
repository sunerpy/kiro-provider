import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { type Config, ConfigSchema } from "../src/config/schema.js";
import type { SdkStreamEvent } from "../src/kiro/transform/streaming/sdk-stream-runtime.js";
import { ReasoningReplayStore } from "../src/reasoning/replay-store.js";
import { AccountsDatabase } from "../src/storage/accounts-db.js";
import { captureAuditEvents } from "./audit-test-helpers.js";
import {
  MESSAGES_FIXTURE_KEY,
  messagesFixture,
  messagesSseEvents,
} from "./messages-regression-helpers.js";

// Wire ids, effort enum, display controls and max_tokens acceptance come from
// docs/audits/claude-5-5-models-catalog-probe-2026-11-26.zh.md.
const MODELS = [
  { model: "claude-fable-5-2", wire: "claude-fable-5.2" },
  { model: "claude-sonnet-5-5", wire: "claude-sonnet-5.5" },
  { model: "claude-haiku-5-5", wire: "claude-haiku-5.5" },
] as const;
const signature = "fixture-claude-5-5-signature";
const messages = [{ role: "user", content: "Synthetic Claude 5.5 catalog fixture." }];
const databases: AccountsDatabase[] = [];
let audit: ReturnType<typeof captureAuditEvents>;

beforeEach(() => {
  audit = captureAuditEvents();
});
afterEach(() => {
  audit.restore();
  for (const database of databases.splice(0)) database.close();
});

function fixture(events: readonly SdkStreamEvent[], overrides: Partial<Config> = {}) {
  const config = ConfigSchema.parse({
    api_keys: [MESSAGES_FIXTURE_KEY],
    reasoning_replay_keys: [`fixture:${Buffer.alloc(32, 17).toString("base64url")}`],
    reasoning_replay_token_format: "portable-v2",
  });
  const database = new AccountsDatabase(":memory:");
  databases.push(database);
  return messagesFixture(events, {
    config: {
      reasoning_replay_keys: config.reasoning_replay_keys,
      reasoning_replay_token_format: config.reasoning_replay_token_format,
      ...overrides,
    },
    dependencies: {
      reasoningReplayStore: new ReasoningReplayStore(database, config),
      affinityStore: database,
    },
  });
}

describe("Claude Fable 5.2, Sonnet 5.5 and Haiku 5.5 over Messages", () => {
  for (const { model, wire } of MODELS) {
    test(`projects adaptive omitted thinking, effort and max_tokens to ${wire}`, async () => {
      const f = fixture([
        { reasoningContentEvent: { text: "", signature } },
        { assistantResponseEvent: { content: "NEW_MODEL_OK" } },
      ]);
      const response = await f.request({
        model,
        max_tokens: 4096,
        thinking: { type: "adaptive", display: "omitted" },
        output_config: { effort: "xhigh" },
        messages,
      });

      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        content: Array<{ type: string; thinking?: string; signature?: string; text?: string }>;
      };
      expect(f.inputs).toHaveLength(1);
      expect(f.inputs[0]?.conversationState?.currentMessage?.userInputMessage?.modelId).toBe(wire);
      expect(f.inputs[0]?.additionalModelRequestFields).toEqual({
        max_tokens: 4096,
        output_config: { effort: "xhigh" },
        thinking: { type: "adaptive", display: "omitted" },
      });
      expect(body.content[0]).toMatchObject({ type: "thinking", thinking: "" });
      // Omitted display replays through the provider token, never the raw signature.
      expect(body.content[0]?.signature).toBeString();
      expect(body.content[0]?.signature).not.toBe(signature);
      expect(body.content.at(-1)).toMatchObject({ type: "text", text: "NEW_MODEL_OK" });
    });

    test(`forwards an explicit summarized display to ${wire}`, async () => {
      const f = fixture([
        { reasoningContentEvent: { text: "Synthetic summary.", signature } },
        { assistantResponseEvent: { content: "SUMMARY_OK" } },
      ]);
      const response = await f.request({
        model,
        max_tokens: 4096,
        thinking: { type: "adaptive", display: "summarized" },
        output_config: { effort: "high" },
        messages,
      });

      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        content: Array<{ type: string; thinking?: string }>;
      };
      expect(f.inputs[0]?.additionalModelRequestFields).toEqual({
        max_tokens: 4096,
        output_config: { effort: "high" },
        thinking: { type: "adaptive", display: "summarized" },
      });
      expect(body.content[0]).toMatchObject({ type: "thinking", thinking: "Synthetic summary." });
    });

    test(`keeps the operator summarized recovery away from ${wire}`, async () => {
      // anthropic_thinking_display_mode is validated only for Fable 5.1 and Opus 5.5.
      const f = fixture(
        [
          { reasoningContentEvent: { text: "Synthetic summary.", signature } },
          { assistantResponseEvent: { content: "SUMMARY_KEPT" } },
        ],
        { anthropic_thinking_display_mode: "omitted" },
      );
      const response = await f.request({
        model,
        max_tokens: 4096,
        thinking: { type: "adaptive", display: "summarized" },
        output_config: { effort: "max" },
        messages,
      });

      expect(response.status).toBe(200);
      expect(response.headers.get("x-kiro-thinking-display-mode")).toBeNull();
      const body = (await response.json()) as { content: Array<{ thinking?: string }> };
      expect(f.inputs[0]?.additionalModelRequestFields).toMatchObject({
        thinking: { type: "adaptive", display: "summarized" },
      });
      expect(body.content[0]?.thinking).toBe("Synthetic summary.");
      expect(audit.events("anthropic_thinking_display_overridden")).toHaveLength(0);
    });

    test(`rejects an ineligible conflicting prefix for ${wire}`, async () => {
      const f = fixture(
        [
          {
            reasoningContentEvent: {
              text: model === "claude-fable-5-2" ? "private reasoning" : "",
              signature: "fixture-conflict-a",
            },
          },
          { reasoningContentEvent: { signature: "fixture-conflict-b" } },
          { assistantResponseEvent: { content: "MUST_NOT_PUBLISH" } },
        ],
        { anthropic_thinking_display_mode: "omitted" },
      );
      const response = await f.request({
        model,
        max_tokens: 4096,
        thinking: { type: "adaptive", display: "omitted" },
        output_config: { effort: "max" },
        messages,
      });

      expect(response.status).toBe(502);
      const text = await response.text();
      expect(text).toContain("conflicting reasoning");
      expect(text).not.toContain("private reasoning");
      expect(text).not.toContain("MUST_NOT_PUBLISH");
      expect(response.headers.get("x-kiro-reasoning-replay-mode")).toBeNull();
      expect(audit.events("anthropic_output_reasoning_conflict_omitted")).toHaveLength(0);
    });
  }

  test.each(
    [
      ...["low", "medium", "high", "xhigh", "max"].map((effort) => ({
        model: "claude-fable-5-2",
        effort,
        progressFrames: 0,
      })),
      { model: "claude-opus-5-5", effort: "xhigh", progressFrames: 1 },
      { model: "claude-fable-5-2", effort: "xhigh", progressFrames: 3 },
    ].flatMap((row) => [true, false].map((stream) => ({ ...row, stream }))),
  )(
    "continues a signed $model tool history across $progressFrames leading empty text frames and a conflict ($effort, stream=$stream)",
    async ({ model, effort, progressFrames, stream }) => {
      const tool = {
        name: "read_fixture",
        description: "Read the synthetic fixture.",
        input_schema: { type: "object", properties: {} },
      };
      const events: SdkStreamEvent[] = [
        { reasoningContentEvent: { signature } },
        { toolUseEvent: { toolUseId: "fixture-read", name: tool.name, input: "{}", stop: true } },
      ];
      const f = fixture(events, { anthropic_thinking_display_mode: "omitted" });
      const request = {
        model,
        thinking: { type: "adaptive" },
        output_config: { effort },
        tools: [tool],
      };
      const reminders = progressFrames
        ? [{ role: "system", content: "Synthetic tool-turn reminder." }]
        : [];
      const initial = [...messages, ...reminders];
      const previous = await f.request({ ...request, messages: initial });
      expect(previous.status).toBe(200);
      const { content } = (await previous.json()) as { content: Array<Record<string, unknown>> };
      expect(content.at(-1)).toMatchObject({ type: "tool_use", id: "fixture-read" });
      events.splice(
        0,
        events.length,
        ...Array.from({ length: progressFrames }, () => ({ reasoningContentEvent: { text: "" } })),
        { reasoningContentEvent: { signature: "fixture-current-first" } },
        { reasoningContentEvent: { text: "", signature: "fixture-current-second" } },
        { assistantResponseEvent: { content: "CONTINUED" } },
        { toolUseEvent: { toolUseId: "fixture-next", name: tool.name, input: "{}", stop: true } },
      );
      const history = [
        ...initial,
        { role: "assistant", content },
        {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "fixture-read", content: "42" }],
        },
        ...reminders,
      ];
      const response = await f.request({
        ...request,
        stream,
        messages: history,
      });
      const body = await response.text();
      expect(f.inputs).toHaveLength(2);
      expect(f.inputs[1]?.additionalModelRequestFields).toMatchObject({
        thinking: { type: "adaptive", display: "omitted" },
        output_config: { effort },
      });
      expect(
        f.inputs[1]?.conversationState?.currentMessage?.userInputMessage?.userInputMessageContext
          ?.toolResults,
      ).toEqual([{ toolUseId: "fixture-read", content: [{ text: "42" }], status: "success" }]);
      expect(response.status).toBe(200);
      expect(response.headers.get("x-kiro-reasoning-replay-mode")).toBe("conflict-omitted");
      expect(response.headers.get("x-kiro-thinking-display-mode")).toBeNull();
      for (const value of ["fixture-current-first", "fixture-current-second", "kr2_"]) {
        expect(body).not.toContain(value);
        expect(JSON.stringify(audit.events())).not.toContain(value);
      }
      expect(body).not.toContain('"thinking"');
      expect(audit.events("anthropic_output_reasoning_conflict_omitted")).toMatchObject([
        {
          model: request.model,
          direction: "output",
          reasoning_event_count: 2 + progressFrames,
          prefix_event_count: 2 + progressFrames,
          ...(progressFrames ? { leading_empty_text_event_count: progressFrames } : {}),
        },
      ]);
      const nextContent = [
        { type: "text", text: "CONTINUED" },
        { type: "tool_use", id: "fixture-next", name: tool.name, input: {} },
      ];
      if (stream) {
        const sse = messagesSseEvents(body);
        expect(
          sse.filter((e) => e.type === "content_block_start").map((e) => e.content_block),
        ).toEqual([{ type: "text", text: "" }, nextContent[1]]);
        expect(sse.filter((e) => e.type === "content_block_delta").map((e) => e.delta)).toEqual([
          { type: "text_delta", text: "CONTINUED" },
          { type: "input_json_delta", partial_json: "{}" },
        ]);
        expect(sse.at(-1)?.type).toBe("message_stop");
        expect(sse.some((e) => e.type === "error")).toBe(false);
      } else {
        expect(JSON.parse(body)).toMatchObject({ stop_reason: "tool_use", content: nextContent });
      }
      events.splice(0, events.length, { assistantResponseEvent: { content: "RESULT_OK" } });
      const continued = await f.request({
        ...request,
        messages: [
          ...history,
          { role: "assistant", content: nextContent },
          {
            role: "user",
            content: [{ type: "tool_result", tool_use_id: "fixture-next", content: "17" }],
          },
        ],
      });
      expect(continued.status).toBe(200);
      expect(await continued.text()).toContain("RESULT_OK");
      expect(continued.headers.get("x-kiro-reasoning-replay-mode")).toBeNull();
      expect(f.inputs).toHaveLength(3);
      const state = f.inputs[2]?.conversationState;
      expect(state?.history?.at(-1)?.assistantResponseMessage).toMatchObject({
        content: "CONTINUED",
        toolUses: [{ toolUseId: "fixture-next", name: tool.name, input: {} }],
      });
      expect(state?.history?.at(-1)?.assistantResponseMessage?.reasoningContent).toBeUndefined();
      expect(
        state?.history?.some(
          (m) =>
            m.assistantResponseMessage?.reasoningContent?.reasoningText?.signature === signature,
        ),
      ).toBe(true);
      expect(state?.currentMessage?.userInputMessage?.userInputMessageContext?.toolResults).toEqual(
        [{ toolUseId: "fixture-next", content: [{ text: "17" }], status: "success" }],
      );
      expect(f.state.iteratorClosed).toBe(3);
    },
  );

  test.each([true, false].flatMap((stream) => [0, 1].map((progress) => ({ stream, progress }))))(
    "preserves duplicate Fable 5.2 signatures for replay (stream=$stream, progress=$progress)",
    async ({ stream, progress }) => {
      const signed = { reasoningContentEvent: { signature } };
      const f = fixture([
        ...Array.from({ length: progress }, () => ({ reasoningContentEvent: { text: "" } })),
        signed,
        signed,
        { assistantResponseEvent: { content: "DUPLICATE_OK" } },
      ]);
      const response = await f.request({
        model: "claude-fable-5-2",
        thinking: { type: "adaptive", display: "omitted" },
        stream,
        messages,
      });
      expect(response.status).toBe(200);
      expect(response.headers.get("x-kiro-reasoning-replay-mode")).toBeNull();
      const body = await response.text();
      expect(body).toContain("kr2_");
      expect(body).toContain("DUPLICATE_OK");
      expect(f.inputs).toHaveLength(1);
    },
  );

  test.each([true, false])(
    "preserves strict Fable 5.2 summarized conflicts (stream=%s)",
    async (stream) => {
      const f = fixture(
        [
          { reasoningContentEvent: { signature } },
          { reasoningContentEvent: { signature: "fixture-other" } },
          { assistantResponseEvent: { content: "MUST_NOT_PUBLISH" } },
        ],
        { anthropic_thinking_display_mode: "omitted" },
      );
      const response = await f.request({
        model: "claude-fable-5-2",
        thinking: { type: "adaptive", display: "summarized" },
        stream,
        messages,
      });
      const body = await response.text();
      expect(response.status).toBe(stream ? 200 : 502);
      expect(response.headers.get("x-kiro-reasoning-replay-mode")).toBeNull();
      expect(response.headers.get("x-kiro-thinking-display-mode")).toBeNull();
      expect(body).not.toContain("MUST_NOT_PUBLISH");
      if (stream) {
        expect(messagesSseEvents(body).at(-1)).toMatchObject({
          type: "error",
          error: { type: "api_error", message: "Upstream returned invalid reasoning metadata" },
        });
        expect(body).not.toContain("event: message_stop");
      } else {
        expect(JSON.parse(body).error).toMatchObject({
          type: "api_error",
          message: "Kiro emitted conflicting reasoning signatures",
        });
      }
      expect(f.inputs).toHaveLength(1);
    },
  );

  test("projects an explicit thinking disable only to the schema that declares it", async () => {
    for (const [model, thinking] of [
      ["claude-haiku-5-5", { thinking: { type: "disabled" } }],
      ["claude-sonnet-5-5", {}],
      ["claude-fable-5-2", {}],
    ] as const) {
      const f = fixture([{ assistantResponseEvent: { content: "DISABLED_OK" } }]);
      const response = await f.request({
        model,
        max_tokens: 2048,
        thinking: { type: "disabled" },
        output_config: { effort: "high" },
        messages,
      });

      expect(response.status).toBe(200);
      await response.text();
      expect(f.inputs[0]?.additionalModelRequestFields).toEqual({
        max_tokens: 2048,
        output_config: { effort: "high" },
        ...thinking,
      });
    }
  });

  test("rejects unrepresentable displays and limits before dispatch", async () => {
    const f = fixture([]);
    for (const [body, message] of [
      [
        { model: "claude-opus-5", thinking: { type: "adaptive", display: "summarized" } },
        "capability_rejected:thinking.display: summarized",
      ],
      [
        { model: "claude-sonnet-5-5", thinking: { type: "adaptive", display: "updates" } },
        "capability_rejected:thinking.display: updates",
      ],
      [{ model: "claude-haiku-5-5", max_tokens: 1023 }, "output-token limits"],
      [{ model: "claude-fable-5-2", max_tokens: 128_001 }, "output-token limits"],
    ] as const) {
      const response = await f.request({ messages, ...body });
      expect(response.status).toBe(400);
      expect(await response.text()).toContain(message);
    }
    expect(f.inputs).toHaveLength(0);
  });
});

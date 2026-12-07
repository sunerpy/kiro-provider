import { describe, expect, test } from "bun:test";
import { ConfigSchema } from "../src/config/schema.js";
import type { SdkStreamEvent } from "../src/kiro/transform/streaming/sdk-stream-runtime.js";
import { ReasoningReplayStore } from "../src/reasoning/replay-store.js";
import { AccountsDatabase } from "../src/storage/accounts-db.js";
import { captureAuditEvents } from "./audit-test-helpers.js";
import {
  MESSAGES_FIXTURE_KEY,
  messagesFixture,
  messagesSseEvents,
} from "./messages-regression-helpers.js";

// Reproduces the 2026-12-01 Claude Code failures. Gateways up to 3.11.0 rejected
// `defer_loading`, so Claude Code resent every tool in full and told the model
// to call deferred tools directly. After a restart Claude Code deferred them
// again with the eager-mode notice still in a system turn. Claude Code 2.1.333
// also loads tools dynamically: a fresh process, such as a workflow subagent,
// declares only discovered tools plus DeferredToolPlaceholder, yet the model
// can still call an undiscovered tool by name and the client runs it. While a
// request withholds declarations that call reaches the client unvalidated;
// otherwise a name without a current declaration still fails closed.

const SCREENSHOT = "mcp__fixture__take_screenshot";
const NEVER_DECLARED = "mcp__fixture__never_declared";
const FALLBACK_NOTICE =
  "ToolSearch is no longer available. Tools listed earlier as deferred that are still available are declared in full: call them directly.";
const LOAD_FIRST = `<tool_use_error>InputValidationError: fullPage must be a boolean. This tool's schema was not sent to the API — it was not in the discovered-tool set derived from message history. Load the tool first: call ToolSearch with query "select:${SCREENSHOT}", then retry this call.</tool_use_error>`;

const searchTool = {
  name: "ToolSearch",
  description: "Synthetic client tool search",
  input_schema: { type: "object", properties: { query: { type: "string" } } },
};
const bashTool = {
  name: "Bash",
  description: "Synthetic shell",
  input_schema: {
    type: "object",
    properties: { command: { type: "string" } },
    required: ["command"],
    additionalProperties: false,
  },
};
const screenshotTool = {
  name: SCREENSHOT,
  description: "Synthetic deferred screenshot tool",
  input_schema: {
    type: "object",
    properties: { fullPage: { type: "boolean" } },
    additionalProperties: false,
  },
  defer_loading: true,
};
const clickTool = {
  name: "mcp__fixture__click",
  description: "Synthetic deferred click tool",
  input_schema: { type: "object", properties: { uid: { type: "string" } } },
  defer_loading: true,
};

/** History from the earlier process, when every tool was declared in full. */
const resumed = [
  {
    role: "user",
    content: [
      { type: "text", text: `<system-reminder>\n${FALLBACK_NOTICE}\n</system-reminder>` },
      { type: "text", text: "Check the synthetic page." },
    ],
  },
  {
    role: "assistant",
    content: [{ type: "tool_use", id: "call_before", name: SCREENSHOT, input: { fullPage: true } }],
  },
  {
    role: "user",
    content: [
      { type: "tool_result", tool_use_id: "call_before", content: "synthetic screenshot saved" },
      { type: "text", text: "Check it once more." },
    ],
  },
];
const directCall = {
  type: "tool_use",
  id: "call_direct",
  name: SCREENSHOT,
  input: { fullPage: "true" },
};
const afterLoadFirst = [
  ...resumed,
  { role: "assistant", content: [{ type: "text", text: "Taking it again." }, directCall] },
  {
    role: "user",
    content: [
      { type: "tool_result", tool_use_id: "call_direct", is_error: true, content: LOAD_FIRST },
    ],
  },
];
const searchCall = {
  type: "tool_use",
  id: "call_search",
  name: "ToolSearch",
  input: { query: `select:${SCREENSHOT}` },
};
const afterSearch = [
  ...afterLoadFirst,
  { role: "assistant", content: [searchCall] },
  {
    role: "user",
    content: [
      {
        type: "tool_result",
        tool_use_id: "call_search",
        content: [{ type: "tool_reference", tool_name: SCREENSHOT }],
      },
    ],
  },
];
const tools = [searchTool, bashTool, screenshotTool, clickTool];
/** What a fresh Claude Code 2.1.333 process declares before any discovery. */
const placeholderTool = {
  name: "DeferredToolPlaceholder",
  description:
    "Reserved placeholder that keeps deferred tool loading active; never call this tool.",
  input_schema: { type: "object", properties: {} },
  defer_loading: true,
};
const dynamicTools = [searchTool, bashTool, placeholderTool];
const freshTurn = [{ role: "user", content: "Check the synthetic page." }];
const DIRECT_SIGNATURE = "fixture-direct-signature";
// Claude Code 2.1.333 ran such a call with a string where its schema wants a
// boolean, then replayed the input coerced to that type next to the raw
// signature (offline capture, 2026-12-04).
const undeclaredCall = {
  type: "tool_use",
  id: "call_undeclared",
  name: SCREENSHOT,
  input: { fullPage: true },
};
const afterUndeclared = [
  ...freshTurn,
  {
    role: "assistant",
    content: [
      { type: "thinking", thinking: "", signature: DIRECT_SIGNATURE },
      { type: "text", text: "Taking it now." },
      undeclaredCall,
    ],
  },
  {
    role: "user",
    content: [
      {
        type: "tool_result",
        tool_use_id: "call_undeclared",
        content: "synthetic screenshot saved",
      },
    ],
  },
];
const legacySystemText = `Synthetic client instructions.\n\n${FALLBACK_NOTICE}`;
const legacyHistory = [
  resumed[0],
  { role: "system", content: [{ type: "text", text: legacySystemText }] },
  ...resumed.slice(1),
];

function toolUse(name: string, toolUseId: string, input: string): SdkStreamEvent {
  return { toolUseEvent: { name, toolUseId, input, stop: true } };
}

function fixtureFor(events: readonly SdkStreamEvent[]) {
  return messagesFixture([...events], { config: { protocol_projection_mode: "v3-auto" } });
}

function send(f: ReturnType<typeof fixtureFor>, body: Record<string, unknown>): Promise<Response> {
  return f.app(
    new Request("http://fixture/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": MESSAGES_FIXTURE_KEY,
        "anthropic-beta": "advanced-tool-use-2025-11-20",
      },
      body: JSON.stringify({
        model: "claude-opus-5-5",
        max_tokens: 4096,
        thinking: { type: "adaptive" },
        output_config: { effort: "max" },
        tools,
        ...body,
      }),
    }),
  );
}

function wireToolNames(f: ReturnType<typeof fixtureFor>, index: number): unknown {
  return f.inputs[
    index
  ]?.conversationState?.currentMessage?.userInputMessage?.userInputMessageContext?.tools?.map(
    (wire) => wire.toolSpecification?.name,
  );
}

/** The forwarded tool_use block, from either the JSON body or the SSE stream. */
async function forwardedToolUses(
  response: Response,
  stream: boolean,
): Promise<{ readonly calls: unknown[]; readonly stopReason: unknown; readonly raw: string }> {
  const raw = await response.text();
  if (!stream) {
    const body = JSON.parse(raw) as {
      content: Array<{ type: string; id?: string; name?: string; input?: unknown }>;
      stop_reason: unknown;
    };
    return {
      calls: body.content.filter((block) => block.type === "tool_use"),
      stopReason: body.stop_reason,
      raw,
    };
  }
  const events = messagesSseEvents(raw);
  const blocks = new Map<number, { block: Record<string, unknown>; json: string }>();
  for (const event of events) {
    const index = event.index as number;
    const block = event.content_block as { type?: string } | undefined;
    if (event.type === "content_block_start" && block?.type === "tool_use") {
      blocks.set(index, { block, json: "" });
    }
    const delta = event.delta as { type?: string; partial_json?: string } | undefined;
    const open = blocks.get(index);
    if (event.type === "content_block_delta" && delta?.type === "input_json_delta" && open) {
      open.json += delta.partial_json ?? "";
    }
  }
  const stopReason = events.flatMap((event) =>
    event.type === "message_delta"
      ? [(event.delta as { stop_reason?: unknown } | undefined)?.stop_reason]
      : [],
  )[0];
  return {
    calls: [...blocks.values()].map(({ block, json }) => ({
      ...block,
      input: json.length > 0 ? JSON.parse(json) : {},
    })),
    stopReason,
    raw,
  };
}

describe("a direct call to an undiscovered deferred tool", () => {
  test("requires a current schema before accepting a deferred declaration", async () => {
    const f = fixtureFor([toolUse(SCREENSHOT, "call_missing_schema", "{}")]);
    const response = await send(f, {
      messages: resumed,
      tools: [searchTool, { ...screenshotTool, input_schema: undefined }],
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: {
        type: "invalid_request_error",
        message: expect.stringContaining("tools.1.defer_loading"),
      },
    });
    expect(f.inputs).toHaveLength(0);
  });

  test.each([false, true])(
    "requests a fresh full declaration before dispatch for resumed eager-mode history (stream=%s)",
    async (stream) => {
      const audit = captureAuditEvents();
      try {
        const f = fixtureFor([toolUse(SCREENSHOT, "call_after_fallback", '{"fullPage":true}')]);
        // The reopened client knows the tool locally, so its name can recur in
        // history even though this request has no current declaration for it.
        const searchMode = await send(f, {
          messages: legacyHistory,
          tools: [searchTool, bashTool, clickTool],
          stream,
        });
        expect(searchMode.status).toBe(400);
        expect(await searchMode.json()).toMatchObject({
          error: {
            type: "invalid_request_error",
            message: expect.stringContaining("tools.2.defer_loading"),
          },
        });
        expect(f.inputs).toHaveLength(0);
        expect(audit.events("sdk_dispatch_started")).toHaveLength(0);

        // A full resend can still contain a deferred placeholder. ToolSearch
        // is absent and the compatibility error must not recur.
        const full = await send(f, {
          messages: legacyHistory,
          tools: [bashTool, { ...screenshotTool, defer_loading: false }, clickTool],
          stream,
        });
        expect(full.status).toBe(200);
        expect((await forwardedToolUses(full, stream)).calls).toEqual([
          expect.objectContaining({
            id: "call_after_fallback",
            name: SCREENSHOT,
            input: { fullPage: true },
          }),
        ]);
        expect(f.inputs).toHaveLength(1);
        expect(wireToolNames(f, 0)).toEqual(["Bash", SCREENSHOT]);
        expect(
          f.inputs[0]?.conversationState?.history?.some((m) =>
            m.userInputMessage?.content?.includes(legacySystemText),
          ),
        ).toBe(true);
        expect(f.inputs[0]?.additionalModelRequestFields).toMatchObject({
          output_config: { effort: "max" },
        });
        expect(audit.events("sdk_dispatch_started")).toHaveLength(1);
        expect(JSON.stringify(audit.events())).not.toContain(FALLBACK_NOTICE);
      } finally {
        audit.restore();
      }
    },
  );

  test.each([false, true])(
    "forwards schema-valid direct calls and preserves recorded discovery history (stream=%s)",
    async (stream) => {
      const audit = captureAuditEvents();
      try {
        // A current declaration can authorize a schema-valid direct call.
        const direct = fixtureFor([
          { assistantResponseEvent: { content: "Taking it again." } },
          toolUse(SCREENSHOT, "call_direct", '{"fullPage":true}'),
        ]);
        const first = await send(direct, { messages: resumed, stream });
        expect(first.status).toBe(200);
        const forwarded = await forwardedToolUses(first, stream);
        expect(forwarded.raw).not.toContain("event: error");
        expect(forwarded.calls).toEqual([
          expect.objectContaining({
            type: "tool_use",
            id: "call_direct",
            name: SCREENSHOT,
            input: { fullPage: true },
          }),
        ]);
        expect(forwarded.stopReason).toBe("tool_use");
        // The hidden declaration is still withheld from the model.
        expect(wireToolNames(direct, 0)).toEqual(["ToolSearch", "Bash"]);
        expect(audit.events("deferred_tool_call_forwarded")).toHaveLength(1);
        expect(audit.events("sdk_stream_upstream_error")).toHaveLength(0);

        // An earlier client-reported tool error is still valid replay data.
        const load = fixtureFor([
          toolUse("ToolSearch", "call_search", JSON.stringify({ query: `select:${SCREENSHOT}` })),
        ]);
        const second = await send(load, { messages: afterLoadFirst, stream });
        expect(second.status).toBe(200);
        expect((await forwardedToolUses(second, stream)).calls).toEqual([
          expect.objectContaining({ id: "call_search", name: "ToolSearch" }),
        ]);
        expect(wireToolNames(load, 0)).toEqual(["ToolSearch", "Bash"]);
        const replayedError =
          load.inputs[0]?.conversationState?.currentMessage?.userInputMessage
            ?.userInputMessageContext?.toolResults;
        expect(replayedError).toEqual([
          { toolUseId: "call_direct", status: "error", content: [{ text: LOAD_FIRST }] },
        ]);
        const replayedCall = load.inputs[0]?.conversationState?.history?.find(
          (message) => message.assistantResponseMessage?.toolUses?.[0]?.toolUseId === "call_direct",
        )?.assistantResponseMessage?.toolUses?.[0];
        expect(replayedCall).toMatchObject({ name: SCREENSHOT, input: { fullPage: "true" } });

        // 3. The reference loads the declaration; its schema is enforced again.
        const loaded = fixtureFor([toolUse(SCREENSHOT, "call_loaded", '{"fullPage":true}')]);
        const third = await send(loaded, { messages: afterSearch, stream });
        expect(third.status).toBe(200);
        expect((await forwardedToolUses(third, stream)).calls).toEqual([
          expect.objectContaining({
            id: "call_loaded",
            name: SCREENSHOT,
            input: { fullPage: true },
          }),
        ]);
        expect(wireToolNames(loaded, 0)).toEqual(["ToolSearch", "Bash", SCREENSHOT]);
        expect(audit.events("deferred_tool_call_forwarded")).toHaveLength(1);

        const logs = JSON.stringify(audit.events());
        for (const secret of [SCREENSHOT, "fullPage", "call_direct", "Taking it again", "select:"])
          expect(logs).not.toContain(secret);
      } finally {
        audit.restore();
      }
    },
  );

  test.each([false, true])(
    "keeps every other tool check fail-closed (stream=%s)",
    async (stream) => {
      // Nothing is withheld, so a name without a current declaration fails,
      // including one that history recorded.
      for (const [name, id] of [
        [NEVER_DECLARED, "call_unknown"],
        [SCREENSHOT, "call_withdrawn"],
      ] as const) {
        const f = fixtureFor([toolUse(name, id, '{"fullPage":true}')]);
        const response = await send(f, {
          messages: resumed,
          tools: [searchTool, bashTool],
          stream,
        });
        expect(response.status).toBe(stream ? 200 : 502);
        const body = await response.text();
        expect(body).toContain(stream ? "event: error" : "api_error");
        expect(body).toContain("Upstream returned an undeclared tool call");
        expect(body).not.toContain(id);
      }

      // Withheld declarations never open the hosted search name or a name
      // outside the client tool grammar.
      for (const name of ["web_search", "mcp fixture screenshot", "a".repeat(129)]) {
        const f = fixtureFor([toolUse(name, "call_reserved", "{}")]);
        const response = await send(f, { messages: freshTurn, tools: dynamicTools, stream });
        expect(response.status).toBe(stream ? 200 : 502);
        const body = await response.text();
        expect(body).toContain("Upstream returned an undeclared tool call");
        expect(body).not.toContain("call_reserved");
      }

      // A forwarded input still has the protocol's object shape.
      const scalar = fixtureFor([toolUse(NEVER_DECLARED, "call_scalar", "[true]")]);
      const scalarResponse = await send(scalar, {
        messages: freshTurn,
        tools: dynamicTools,
        stream,
      });
      expect(scalarResponse.status).toBe(stream ? 200 : 502);
      const scalarBody = await scalarResponse.text();
      expect(scalarBody).toContain("do not match the declared schema");
      expect(scalarBody).not.toContain("call_scalar");

      // tool_choice none forbids hidden and undeclared names like any other.
      for (const name of [SCREENSHOT, NEVER_DECLARED]) {
        const none = fixtureFor([toolUse(name, "call_none", "{}")]);
        const forbidden = await send(none, {
          messages: [resumed[0]],
          tool_choice: { type: "none" },
          stream,
        });
        expect(forbidden.status).toBe(stream ? 200 : 502);
        const forbiddenBody = await forbidden.text();
        expect(forbiddenBody).toContain("despite tool_choice=none");
        expect(forbiddenBody).not.toContain("call_none");
      }

      // Both undiscovered and loaded declarations enforce the same schema.
      for (const messages of [resumed, afterSearch]) {
        const invalid = fixtureFor([toolUse(SCREENSHOT, "call_invalid", '{"fullPage":"true"}')]);
        const violated = await send(invalid, { messages, stream });
        expect(violated.status).toBe(stream ? 200 : 502);
        const violatedBody = await violated.text();
        expect(violatedBody).toContain("do not match the declared schema");
        expect(violatedBody).not.toContain("call_invalid");
        expect(invalid.inputs).toHaveLength(1);
      }

      // An active declaration still validates when a hidden or undeclared
      // name is called next to it.
      for (const name of [SCREENSHOT, NEVER_DECLARED]) {
        const mixed = fixtureFor([
          toolUse("Bash", "call_bash", '{"command":7}'),
          toolUse(name, "call_hidden", "{}"),
        ]);
        const mixedResponse = await send(mixed, { messages: resumed, stream });
        expect(mixedResponse.status).toBe(stream ? 200 : 502);
        expect(await mixedResponse.text()).toContain("do not match the declared schema");
      }
    },
  );

  test.each([false, true])(
    "forwards a call to a tool a dynamically loading client did not declare (stream=%s)",
    async (stream) => {
      const audit = captureAuditEvents();
      try {
        // 1. The request declares no screenshot tool; the model calls it anyway.
        const direct = fixtureFor([
          { reasoningContentEvent: { text: "", signature: DIRECT_SIGNATURE } },
          { assistantResponseEvent: { content: "Taking it now." } },
          toolUse(SCREENSHOT, "call_undeclared", '{"fullPage":"true"}'),
        ]);
        const first = await send(direct, { messages: freshTurn, tools: dynamicTools, stream });
        expect(first.status).toBe(200);
        const forwarded = await forwardedToolUses(first, stream);
        expect(forwarded.raw).not.toContain("event: error");
        // Unvalidated and unchanged: no current schema exists to apply.
        expect(forwarded.calls).toEqual([
          expect.objectContaining({
            type: "tool_use",
            id: "call_undeclared",
            name: SCREENSHOT,
            input: { fullPage: "true" },
          }),
        ]);
        expect(forwarded.stopReason).toBe("tool_use");
        expect(wireToolNames(direct, 0)).toEqual(["ToolSearch", "Bash"]);
        expect(audit.events("undeclared_tool_call_forwarded")).toHaveLength(1);
        expect(audit.events("deferred_tool_call_forwarded")).toHaveLength(0);
        expect(audit.events("sdk_stream_upstream_error")).toHaveLength(0);

        // 2. The client ran it and replays its own form of the input with the
        // raw signature; the call still authorizes nothing new.
        const next = fixtureFor([{ assistantResponseEvent: { content: "Screenshot checked." } }]);
        const second = await send(next, { messages: afterUndeclared, tools: dynamicTools, stream });
        expect(second.status).toBe(200);
        const text = await second.text();
        expect(text).toContain("Screenshot checked.");
        expect(text).toContain('"stop_reason":"end_turn"');
        expect(wireToolNames(next, 0)).toEqual(["ToolSearch", "Bash"]);
        const replayed = next.inputs[0]?.conversationState?.history?.find(
          (message) =>
            message.assistantResponseMessage?.toolUses?.[0]?.toolUseId === "call_undeclared",
        )?.assistantResponseMessage;
        expect(replayed?.toolUses?.[0]).toMatchObject({
          name: SCREENSHOT,
          input: { fullPage: true },
        });
        expect(replayed?.reasoningContent).toEqual({
          reasoningText: { text: "", signature: DIRECT_SIGNATURE },
        });
        expect(
          next.inputs[0]?.conversationState?.currentMessage?.userInputMessage
            ?.userInputMessageContext?.toolResults,
        ).toEqual([
          {
            toolUseId: "call_undeclared",
            status: "success",
            content: [{ text: "synthetic screenshot saved" }],
          },
        ]);
        expect(audit.events("undeclared_tool_call_forwarded")).toHaveLength(1);

        const logs = JSON.stringify(audit.events());
        for (const secret of [
          SCREENSHOT,
          "fullPage",
          "call_undeclared",
          "Taking it now",
          DIRECT_SIGNATURE,
        ])
          expect(logs).not.toContain(secret);
      } finally {
        audit.restore();
      }
    },
  );

  test.each([false, true])(
    "keeps failing closed when a replay token binds the output (stream=%s)",
    async (stream) => {
      // Claude Code rewrites some inputs before replaying them, e.g. "true"
      // to true for a boolean field. A gateway token binds the exact output,
      // so forwarding here would turn one failed turn into a stuck session.
      const audit = captureAuditEvents();
      const database = new AccountsDatabase(":memory:");
      try {
        const config = ConfigSchema.parse({
          api_keys: [MESSAGES_FIXTURE_KEY],
          protocol_projection_mode: "v3-auto",
          reasoning_replay_keys: [`fixture:${Buffer.alloc(32, 23).toString("base64url")}`],
        });
        const f = messagesFixture(
          [
            { reasoningContentEvent: { text: "", signature: DIRECT_SIGNATURE } },
            toolUse(SCREENSHOT, "call_bound", '{"fullPage":"true"}'),
          ],
          {
            config: { ...config },
            dependencies: {
              reasoningReplayStore: new ReasoningReplayStore(database, config),
              affinityStore: database,
            },
          },
        );
        const response = await send(f, {
          messages: freshTurn,
          tools: dynamicTools,
          thinking: { type: "adaptive", display: "omitted" },
          stream,
        });
        expect(response.status).toBe(stream ? 200 : 502);
        const body = await response.text();
        expect(body).toContain("Upstream returned an undeclared tool call");
        expect(body).not.toContain("call_bound");
        expect(audit.events("undeclared_tool_call_forwarded")).toHaveLength(0);
      } finally {
        audit.restore();
        database.close();
      }
    },
  );

  test.each([false, true])(
    "reports forwarded calls only when every call in the output passes (stream=%s)",
    async (stream) => {
      const audit = captureAuditEvents();
      try {
        const f = fixtureFor([
          toolUse(SCREENSHOT, "call_deferred", '{"fullPage":true}'),
          toolUse(NEVER_DECLARED, "call_other", "{}"),
          toolUse("Bash", "call_bash", '{"command":7}'),
        ]);
        const response = await send(f, { messages: resumed, stream });
        expect(response.status).toBe(stream ? 200 : 502);
        const body = await response.text();
        expect(body).toContain("do not match the declared schema");
        expect(body).not.toContain('"type":"tool_use"');
        expect(audit.events("deferred_tool_call_forwarded")).toHaveLength(0);
        expect(audit.events("undeclared_tool_call_forwarded")).toHaveLength(0);
      } finally {
        audit.restore();
      }
    },
  );

  test.each([false, true])(
    "forwards hidden and undeclared calls next to an active one in the same turn (stream=%s)",
    async (stream) => {
      const audit = captureAuditEvents();
      try {
        const both = fixtureFor([
          toolUse("Bash", "call_bash", '{"command":"true"}'),
          toolUse("mcp__fixture__click", "call_click", '{"uid":"7"}'),
          toolUse(NEVER_DECLARED, "call_other", "{}"),
        ]);
        const response = await send(both, { messages: resumed, stream });
        expect(response.status).toBe(200);
        const forwarded = await forwardedToolUses(response, stream);
        expect(forwarded.calls.map((call) => (call as { name: string }).name)).toEqual([
          "Bash",
          "mcp__fixture__click",
          NEVER_DECLARED,
        ]);
        expect(forwarded.stopReason).toBe("tool_use");
        expect(audit.events("deferred_tool_call_forwarded")).toHaveLength(1);
        expect(audit.events("undeclared_tool_call_forwarded")).toHaveLength(1);
      } finally {
        audit.restore();
      }
    },
  );
});

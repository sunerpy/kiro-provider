import { describe, expect, test } from "bun:test";
import { captureAuditEvents } from "./audit-test-helpers.js";
import { MESSAGES_FIXTURE_KEY, messagesFixture } from "./messages-regression-helpers.js";

const tool = (name: string) => ({
  name,
  description: `Synthetic tool ${name}`,
  input_schema: { type: "object", properties: {}, additionalProperties: false },
});
const search = tool("ToolSearch");
const lookup = { ...tool("fixture_lookup"), defer_loading: true };
const hidden = { ...tool("fixture_hidden"), defer_loading: true };
const first = [
  { role: "system", content: "Private fixture instruction", output_config: { effort: "max" } },
  { role: "user", content: "Look up the fixture." },
];
const searchCall = { type: "tool_use", id: "call_search", name: search.name, input: {} };
const ref = { type: "tool_reference", tool_name: lookup.name };
const result = {
  type: "tool_result",
  tool_use_id: searchCall.id,
  content: [{ type: "text", text: "before" }, ref, { type: "text", text: "after" }],
};
const afterSearch = [
  ...first,
  {
    role: "assistant",
    content: [
      { type: "thinking", thinking: "", signature: "fixture-search-signature" },
      searchCall,
    ],
  },
  { role: "user", content: [result] },
];
const afterCall = [
  ...afterSearch,
  {
    role: "assistant",
    content: [{ type: "tool_use", id: "call_lookup", name: lookup.name, input: {} }],
  },
  {
    role: "user",
    content: [{ type: "tool_result", tool_use_id: "call_lookup", content: "fixture value" }],
  },
];
const base = {
  model: "claude-opus-5-5",
  max_tokens: 4096,
  thinking: { type: "adaptive" },
  output_config: { effort: "max" },
  system: [
    { type: "text", text: "Private top A" },
    { type: "text", text: "Private top B" },
  ],
  tools: [search, lookup, hidden],
};
const config = { protocol_projection_mode: "v3-auto" as const };
function send(
  f: ReturnType<typeof messagesFixture>,
  body: Record<string, unknown>,
  count = false,
  key = MESSAGES_FIXTURE_KEY,
) {
  return f.app(
    new Request(`http://fixture/v1/messages${count ? "/count_tokens" : ""}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": key,
        "anthropic-beta": "per-turn-control-2026-07-01,advanced-tool-use-2025-11-20",
      },
      body: JSON.stringify({ ...base, ...body }),
    }),
  );
}

describe("Messages client-side deferred tool discovery", () => {
  test.each([false, true])(
    "cold, discovered, replayed and compacted catalogs (stream=%s)",
    async (stream) => {
      const audit = captureAuditEvents();
      try {
        const f = messagesFixture(undefined, { config });
        for (const messages of [first, afterSearch, afterCall, first]) {
          const response = await send(f, { messages, stream });
          expect(response.status).toBe(200);
          expect(response.headers.get("x-kiro-tool-search-mode")).toBe("client-references");
          expect(await response.text()).toContain("CONTINUED");
        }
        const names = f.inputs.map((i) =>
          i.conversationState?.currentMessage?.userInputMessage?.userInputMessageContext?.tools?.map(
            (t) => t.toolSpecification?.name,
          ),
        );
        expect(names).toEqual([
          [search.name],
          [search.name, lookup.name],
          [search.name, lookup.name],
          [search.name],
        ]);
        const wireResult = {
          toolUseId: searchCall.id,
          status: "success" as const,
          content: [{ text: "before" }, { json: ref }, { text: "after" }],
        };
        expect(
          f.inputs[1]?.conversationState?.currentMessage?.userInputMessage?.userInputMessageContext
            ?.toolResults,
        ).toEqual([wireResult]);
        const historicalResults = f.inputs[2]?.conversationState?.history?.flatMap(
          (m) => m.userInputMessage?.userInputMessageContext?.toolResults ?? [],
        );
        expect(historicalResults).toContainEqual(wireResult);
        const signedSearch = f.inputs[2]?.conversationState?.history?.find(
          (m) => m.assistantResponseMessage?.toolUses?.[0]?.toolUseId === searchCall.id,
        )?.assistantResponseMessage;
        expect(signedSearch?.reasoningContent).toEqual({
          reasoningText: { text: "", signature: "fixture-search-signature" },
        });
        expect(f.inputs[0]?.additionalModelRequestFields).toMatchObject({
          output_config: { effort: "max" },
        });
        expect(audit.events("sdk_dispatch_started")[0]).toMatchObject({
          instruction_channel: "legacy-user-prefix",
          system_block_count: 3,
          active_tool_count: 1,
        });
        const logs = JSON.stringify(audit.events());
        for (const secret of [
          "Private top A",
          "Private fixture instruction",
          "fixture-search-signature",
          hidden.name,
          lookup.name,
        ])
          expect(logs).not.toContain(secret);
      } finally {
        audit.restore();
      }
    },
  );

  test("counts the active catalog and excludes a large undiscovered schema", async () => {
    const f = messagesFixture(undefined, { config });
    const full = [
      ...base.tools,
      { ...hidden, name: "unused_large", description: "synthetic padding ".repeat(1000) },
    ];
    const count = async (tools: unknown[]) => {
      const res = await send(f, { messages: afterSearch, tools }, true);
      expect(res.status).toBe(200);
      return ((await res.json()) as { input_tokens: number }).input_tokens;
    };
    expect(await count(full)).toBe(await count(base.tools));
    expect(f.inputs).toHaveLength(0);
  });

  test.each([false, true])(
    "a hidden declaration stays withheld but its call reaches the client (stream=%s)",
    async (stream) => {
      // Claude Code answers such a call with its own load-first error, as it
      // does against the Anthropic API; a gateway error would block that.
      const f = messagesFixture(
        [
          {
            toolUseEvent: {
              name: hidden.name,
              toolUseId: "hidden_call",
              input: "{}",
              stop: true,
            },
          },
        ],
        { config },
      );
      const res = await send(f, { messages: afterSearch, stream });
      expect(res.status).toBe(200);
      const body = await res.text();
      expect(body).not.toContain("event: error");
      expect(body).toContain('"id":"hidden_call"');
      expect(body).toContain(`"name":"${hidden.name}"`);
      expect(body).toContain('"stop_reason":"tool_use"');
      expect(
        f.inputs[0]?.conversationState?.currentMessage?.userInputMessage?.userInputMessageContext?.tools?.map(
          (t) => t.toolSpecification?.name,
        ),
      ).toEqual([search.name, lookup.name]);
    },
  );

  test.each([false, true])(
    "a name with no current declaration cannot authorize output once nothing is withheld (stream=%s)",
    async (stream) => {
      const f = messagesFixture(
        [
          {
            toolUseEvent: {
              name: "fixture_withdrawn",
              toolUseId: "forbidden_call",
              input: "{}",
              stop: true,
            },
          },
        ],
        { config },
      );
      // The reference loaded the only deferred declaration.
      const res = await send(f, { messages: afterSearch, tools: [search, lookup], stream });
      expect(res.status).toBe(stream ? 200 : 502);
      const body = await res.text();
      expect(body).not.toContain("forbidden_call");
      expect(body).toContain(stream ? "event: error" : "api_error");
      expect(f.inputs).toHaveLength(1);
      expect(f.state.iteratorClosed).toBe(1);
      expect(f.state.aborted).toBe(1);
    },
  );

  test("rejects references without a current declaration, fabricated history and changed effort before dispatch", async () => {
    const f = messagesFixture(undefined, { config });
    for (const body of [
      { messages: afterSearch, tools: [search, hidden] },
      { messages: [...first, { role: "user", content: [result] }] },
      {
        messages: [
          ...first,
          { role: "assistant", content: [searchCall] },
          { role: "user", content: [{ ...result, is_error: true }] },
        ],
      },
      {
        messages: [
          ...first,
          { role: "assistant", content: [searchCall] },
          { role: "user", content: [{ ...result, content: [{ ...ref, input_schema: {} }] }] },
        ],
      },
      { messages: [{ ...first[0], output_config: { effort: "low" } }, first[1]] },
      {
        messages: [
          { ...first[0], output_config: { effort: "max", task_budget: { type: "tokens" } } },
          first[1],
        ],
      },
      { messages: first, tools: [search, { ...hidden, defer_loading: "true" }] },
      { messages: first, tools: [search, { ...hidden, cache_control: { type: "ephemeral" } }] },
      { messages: first, tools: [lookup, hidden] },
    ]) {
      expect((await send(f, body)).status).toBe(400);
    }
    expect((await send(f, { messages: first }, false, "wrong")).status).toBe(401);
    // The unversioned API and actual per-turn changes retain their explicit rejection.
    expect((await f.request({ ...base, messages: first })).status).toBe(400);
    expect(f.inputs).toHaveLength(0);
  });
});

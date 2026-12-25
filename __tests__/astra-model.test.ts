import { describe, expect, test } from "bun:test";
import {
  buildEffortRequestFields,
  getDefaultEffort,
  getSupportedEffortLevels,
} from "../src/kiro/effort.js";
import { modelCatalogFromAvailableModels } from "../src/kiro/model-catalog.js";
import { resolveModelVariant } from "../src/kiro/models.js";
import {
  resolveOutputTokenLimit,
  supportsAdvisoryOutputTokenLimit,
} from "../src/kiro/output-token-limit.js";
import { handleModels } from "../src/server/routes/models.js";
import { AccountsDatabase } from "../src/storage/accounts-db.js";
import { isVerifiedWebSearchCell } from "../src/web-search/declarations.js";
import {
  FIXTURE_SOURCES,
  searchCallGeneration,
  textGeneration,
  webSearchFixture,
} from "./web-search-test-helpers.js";

const model = "gpt-6.2-astra";
const levels = ["low", "medium", "high", "xhigh", "max"] as const;
const headers = { "x-kiro-output-token-limit-mode": "advisory" };
const user = { role: "user", content: "Which release?" };
const answer = `See [release notes](${FIXTURE_SOURCES[0]?.url}).`;

describe("GPT 6.2 Astra", () => {
  test("maps the complete Kiro effort enum to reasoning and keeps Ultra client-side", () => {
    expect(getDefaultEffort(model)).toBe("medium");
    expect(getSupportedEffortLevels(model)).toEqual(levels);
    for (const effort of levels) {
      expect(resolveModelVariant(`${model}-${effort}`)).toEqual({ wireId: model, effort });
      expect(buildEffortRequestFields(model, effort)).toEqual({ reasoning: { effort } });
    }
    expect(() => resolveModelVariant(`${model}-ultra`)).toThrow();
    expect(resolveOutputTokenLimit(model, 4096).ok).toBe(false);
    expect(supportsAdvisoryOutputTokenLimit(model)).toBe(true);
  });
  test("advertises one Codex picker entry and keeps live limits authoritative", async () => {
    const catalog = (await handleModels().json()) as {
      data: { id: string }[];
      models: { slug: string }[];
    };
    const ids = [model, ...levels.map((e) => `${model}-${e}`)];
    expect(catalog.data.filter((r) => r.id.startsWith(model)).map((r) => r.id)).toEqual(ids);
    expect(catalog.models.filter((r) => r.slug.startsWith(model))).toEqual([
      expect.objectContaining({
        slug: model,
        context_window: 986000,
        output_limit: 64000,
        input_modalities: ["text", "image"],
        default_reasoning_level: "medium",
        supported_reasoning_levels: [...levels, "ultra"].map((effort) =>
          expect.objectContaining({ effort }),
        ),
        multi_agent_version: "v2",
        multi_agent_reasoning_effort: "max",
      }),
    ]);
    const live = modelCatalogFromAvailableModels([
      {
        modelId: model,
        modelName: "GPT 6.2 Astra",
        supportedInputTypes: ["TEXT"],
        tokenLimits: { maxInputTokens: 272000, maxOutputTokens: 128000 },
      },
    ]);
    expect(live.map((r) => r.id)).toEqual(ids);
    for (const row of live)
      expect(row).toMatchObject({
        contextLimit: 272000,
        outputLimit: 128000,
        modalities: { input: ["text"] },
      });
  });
  for (const protocol of ["responses", "anthropic-messages"] as const) {
    for (const stream of [false, true]) {
      test(`${protocol} hosted search with max effort and citations (stream=${stream})`, async () => {
        const f = webSearchFixture([
          searchCallGeneration("fixture release"),
          textGeneration(answer),
        ]);
        const response =
          protocol === "responses"
            ? await f.post("/v1/responses", {
                model,
                stream,
                store: false,
                input: [user],
                reasoning: { effort: "max" },
                tools: [{ type: "web_search", external_web_access: true }],
              })
            : await f.post(
                "/v1/messages",
                {
                  model,
                  stream,
                  max_tokens: 4096,
                  messages: [user],
                  thinking: { type: "adaptive" },
                  output_config: { effort: "max" },
                  tools: [{ type: "web_search_20250305", name: "web_search" }],
                },
                { headers },
              );
        expect(response.status).toBe(200);
        const text = await response.text();
        expect(text).toContain(
          protocol === "responses" ? "web_search_call" : "web_search_tool_result",
        );
        expect(text).toContain(
          protocol === "responses" ? "url_citation" : "web_search_result_location",
        );
        if (stream)
          expect(text).toContain(protocol === "responses" ? "response.completed" : "message_stop");
        expect(f.mcpCalls.filter((c) => c.method === "tools/call")).toHaveLength(1);
        expect(f.inputs).toHaveLength(2);
        for (const input of f.inputs) {
          expect(input.conversationState?.currentMessage?.userInputMessage?.modelId).toBe(model);
          expect(input.additionalModelRequestFields).toEqual({ reasoning: { effort: "max" } });
        }
      });
    }
    test(`${protocol} search stays region-bound`, () => {
      expect(isVerifiedWebSearchCell(protocol, model, "us-east-1")).toBe(true);
      expect(isVerifiedWebSearchCell(protocol, model, "eu-central-1")).toBe(false);
    });
  }
  test("Messages keeps a late Astra signature before the buffered answer", async () => {
    const f = webSearchFixture([
      [
        { reasoningContentEvent: { text: "Synthetic reasoning." } },
        { assistantResponseEvent: { content: "Astra answer." } },
        { reasoningContentEvent: { signature: "fixture-signature" } },
      ],
    ]);
    const res = await f.post(
      "/v1/messages",
      {
        model,
        stream: true,
        max_tokens: 4096,
        messages: [user],
        thinking: { type: "adaptive" },
        output_config: { effort: "max" },
      },
      { headers },
    );
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain("signature_delta");
    expect(text).toContain("Astra answer.");
    expect(text.indexOf("signature_delta")).toBeLessThan(text.indexOf("Astra answer."));
    expect(text).toContain("event: message_stop");
    expect(text).not.toContain("event: error");
  });
  for (const prefix of ["", "Synthetic summary."]) {
    for (const stream of [false, true]) {
      test(`Astra signed ellipsis after a tool, prefix=${!!prefix}, stream=${stream}`, async () => {
        const f = webSearchFixture([
          [
            ...(prefix ? [{ reasoningContentEvent: { text: prefix } }] : []),
            {
              toolUseEvent: {
                toolUseId: "toolu_fixture_1234",
                name: "read_marker",
                input: "{}",
                stop: true,
              },
            },
            { reasoningContentEvent: { text: "...", signature: "fixture-signature" } },
          ],
          textGeneration("Follow-up."),
        ]);
        const request = {
          model,
          stream,
          max_tokens: 4096,
          thinking: { type: "adaptive", display: "omitted" },
          output_config: { effort: "max" },
          tools: [
            {
              name: "read_marker",
              description: "Read a marker.",
              input_schema: { type: "object", properties: {} },
            },
          ],
          messages: [user],
        };
        const res = await f.post("/v1/messages", request, { headers });
        expect(res.status).toBe(200);
        if (stream) {
          const text = await res.text();
          expect(text).toContain("event: message_stop");
          expect(text).not.toContain("event: error");
          expect(text).not.toContain("Synthetic summary.");
          expect(text).toContain("toolu_fixture_1234");
        } else {
          const data = (await res.json()) as { content: unknown[] };
          expect(data.content).toMatchObject([
            { type: "thinking", thinking: "" },
            { type: "tool_use", id: "toolu_fixture_1234" },
          ]);
          const next = await f.post(
            "/v1/messages",
            {
              ...request,
              messages: [
                user,
                { role: "assistant", content: data.content },
                {
                  role: "user",
                  content: [
                    { type: "tool_result", tool_use_id: "toolu_fixture_1234", content: "ok" },
                  ],
                },
              ],
            },
            { headers },
          );
          expect(next.status).toBe(200);
          expect(await next.text()).toContain("Follow-up.");
          const turn = f.inputs[1]?.conversationState?.history?.find(
            (m) => m.assistantResponseMessage,
          )?.assistantResponseMessage;
          expect(turn?.reasoningContent?.reasoningText?.text).toBe(`${prefix}...`);
        }
      });
    }
  }
  test.each(["late summary", "...more", " .. "])(
    "rejects late non-placeholder text %s",
    async (text) => {
      const f = webSearchFixture([
        [
          { reasoningContentEvent: { text: "Earlier summary." } },
          { assistantResponseEvent: { content: "Do not deliver." } },
          { reasoningContentEvent: { text, signature: "fixture-signature" } },
        ],
      ]);
      const res = await f.post(
        "/v1/messages",
        {
          model,
          max_tokens: 4096,
          messages: [user],
          thinking: { type: "adaptive" },
          output_config: { effort: "max" },
        },
        { headers },
      );
      expect(res.status).toBe(502);
      expect(await res.text()).not.toContain("Do not deliver.");
      expect(f.inputs).toHaveLength(1);
    },
  );
  test("disabled search does not generate or search", async () => {
    const f = webSearchFixture([], { config: { web_search_enabled: false } });
    const res = await f.post("/v1/responses", {
      model,
      store: false,
      input: [user],
      tools: [{ type: "web_search" }],
    });
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("web_search_disabled");
    expect(f.inputs).toHaveLength(0);
    expect(f.mcpCalls).toHaveLength(0);
  });
});

describe("Claude Code 2.1.354 Astra WebSearch subrequest", () => {
  const hosted = { type: "web_search_20250305", name: "web_search", max_uses: 5 };
  const forced = {
    model,
    max_tokens: 8192,
    messages: [user],
    tools: [hosted],
    thinking: { type: "disabled" },
    output_config: { effort: "high" },
    tool_choice: { type: "tool", name: "web_search" },
  };
  test.each(["gpt-5.6-sol", "claude-opus-5-5"])(
    "requires the same search on %s",
    async (target) => {
      const f = webSearchFixture([searchCallGeneration("fixture release"), textGeneration(answer)]);
      const res = await f.post("/v1/messages", { ...forced, model: target }, { headers });
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(text).toContain("server_tool_use");
      expect(text).toContain("web_search_result_location");
      expect(f.mcpCalls.filter((c) => c.method === "tools/call")).toHaveLength(1);
    },
  );
  for (const stream of [false, true]) {
    test(`requires the search, then accepts the cited answer (stream=${stream})`, async () => {
      const f = webSearchFixture([
        [
          ...searchCallGeneration("fixture release"),
          { reasoningContentEvent: { text: "...", signature: "tool-sig" } },
        ],
        textGeneration(answer),
      ]);
      const res = await f.post("/v1/messages", { ...forced, stream }, { headers });
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(text).toContain("server_tool_use");
      expect(text).toContain("web_search_tool_result");
      expect(text).toContain("web_search_result_location");
      expect(text).not.toContain('"type":"thinking"');
      expect(text).not.toContain("tool-sig");
      expect(f.inputs).toHaveLength(2);
      expect(f.inputs[0]?.additionalModelRequestFields).toEqual({ reasoning: { effort: "high" } });
      expect(f.mcpCalls.filter((c) => c.method === "tools/call")).toHaveLength(1);
      if (stream) expect(text).toContain("event: message_stop");
    });
    test(`rejects a direct answer without the required search (stream=${stream})`, async () => {
      const f = webSearchFixture([textGeneration("unverified answer")]);
      const res = await f.post("/v1/messages", { ...forced, stream }, { headers });
      const text = await res.text();
      expect(res.status).toBe(stream ? 200 : 502);
      expect(text).not.toContain("unverified answer");
      if (stream) expect(text).toContain("event: error");
      expect(f.inputs).toHaveLength(1);
      expect(f.mcpCalls.filter((c) => c.method === "tools/call")).toHaveLength(0);
    });
  }
  for (const stream of [false, true]) {
    test(`resumes a paused forced search from its executed result (stream=${stream})`, async () => {
      const database = new AccountsDatabase(":memory:");
      // The remaining request time is below one search timeout, so the forced
      // search is recorded as paused and nothing is dispatched.
      const paused = webSearchFixture([searchCallGeneration("fixture release")], {
        database,
        config: { request_timeout_ms: 3_000, web_search_timeout_ms: 10_000 },
      });
      const first = (await (await paused.post("/v1/messages", forced, { headers })).json()) as {
        stop_reason: string;
        content: unknown[];
      };
      expect(first.stop_reason).toBe("pause_turn");
      expect(paused.mcpCalls.filter((c) => c.method === "tools/call")).toHaveLength(0);

      // The continuation runs the paused search before generating, which
      // satisfies the forced choice; the answer built on it must be delivered.
      const resumed = webSearchFixture([textGeneration(answer)], { database });
      const res = await resumed.post(
        "/v1/messages",
        {
          ...forced,
          stream,
          messages: [user, { role: "assistant", content: first.content }],
        },
        { headers },
      );
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(text).not.toContain("event: error");
      expect(text).toContain("web_search_tool_result");
      expect(text).toContain("web_search_result_location");
      expect(text).toContain("end_turn");
      expect(resumed.mcpCalls.filter((c) => c.method === "tools/call")).toHaveLength(1);
      expect(resumed.inputs).toHaveLength(1);
    });
  }
  test("still requires a new search after a completed earlier search turn", async () => {
    const f = webSearchFixture([
      searchCallGeneration("fixture release"),
      textGeneration(answer),
      textGeneration("unverified answer"),
    ]);
    const done = (await (await f.post("/v1/messages", forced, { headers })).json()) as {
      content: unknown[];
    };
    const res = await f.post(
      "/v1/messages",
      {
        ...forced,
        messages: [
          user,
          { role: "assistant", content: done.content },
          { role: "user", content: "And the one after?" },
        ],
      },
      { headers },
    );
    const text = await res.text();
    expect(res.status).toBe(502);
    expect(text).toContain("required web search");
    expect(text).not.toContain("unverified answer");
    expect(f.mcpCalls.filter((c) => c.method === "tools/call")).toHaveLength(1);
    expect(f.inputs).toHaveLength(3);
  });
  test("never upgrades any, a client function, a mixed declaration or enabled thinking", async () => {
    const client = {
      name: "web_search",
      description: "local",
      input_schema: { type: "object", properties: {} },
    };
    for (const overrides of [
      { tools: [client] },
      { tools: [hosted, { ...client, name: "local" }] },
      { tool_choice: { type: "any" } },
      { tool_choice: { type: "tool", name: "other" } },
      { thinking: { type: "adaptive" } },
      { model: "gpt-5.6-terra" },
    ]) {
      const f = webSearchFixture([]);
      const res = await f.post("/v1/messages", { ...forced, ...overrides }, { headers });
      expect(res.status).toBe(400);
      expect(await res.text()).toContain("tool_choice");
      expect(f.inputs).toHaveLength(0);
      expect(f.mcpCalls).toHaveLength(0);
    }
  });
});

describe.each(["gpt-6.2-astra", "gpt-5.6-sol"])("%s portable Messages replay", (model) => {
  for (const stream of [false, true]) {
    test(`replays a late signed ellipsis with no display override across max to low (stream=${stream})`, async () => {
      const f = webSearchFixture([
        [
          { assistantResponseEvent: { content: "Astra first." } },
          { reasoningContentEvent: { text: "...", signature: "signed-placeholder" } },
        ],
        textGeneration("Astra second."),
      ]);
      const request = {
        model,
        stream,
        max_tokens: 64000,
        messages: [user],
        thinking: { type: "adaptive" },
        output_config: { effort: "max" },
      };
      const res = await f.post("/v1/messages", request, { headers });
      expect(res.status).toBe(200);
      const text = await res.text();
      const signature = stream
        ? text.match(/"type":"signature_delta","signature":"([^"]+)"/)?.[1]
        : JSON.parse(text).content[0].signature;
      expect(signature).toBeString();
      expect(text).toContain("Astra first.");
      const follow = {
        ...request,
        stream: false,
        output_config: { effort: "low" },
        messages: [
          user,
          {
            role: "assistant",
            content: [
              { type: "thinking", thinking: "", signature },
              { type: "text", text: "Astra first." },
            ],
          },
          { role: "user", content: "Next?" },
        ],
      };
      const resumed = await f.post("/v1/messages", follow, { headers });
      expect(resumed.status).toBe(200);
      expect(await resumed.text()).toContain("Astra second.");
      const turn = f.inputs[1]?.conversationState?.history?.find(
        (m) => m.assistantResponseMessage,
      )?.assistantResponseMessage;
      expect(turn?.reasoningContent?.reasoningText).toEqual({
        text: "...",
        signature: "signed-placeholder",
      });
      expect(f.inputs[1]?.additionalModelRequestFields).toEqual({ reasoning: { effort: "low" } });
      expect(text).not.toContain("signed-placeholder");
      const tampered = JSON.parse(
        JSON.stringify(follow).replace("Astra first.", "Changed answer."),
      );
      expect((await f.post("/v1/messages", tampered, { headers })).status).toBe(400);
      expect(f.inputs).toHaveLength(2);
    });
  }
});

describe("Codex opt-in search on model switch", () => {
  const search = { type: "web_search", external_web_access: true };
  const google = {
    type: "function",
    name: "mcp__google_search__google_search",
    description: "Search with Google",
    parameters: { type: "object", properties: { query: { type: "string" } } },
  };
  const request = {
    model: "claude-fable-5-2",
    store: false,
    input: [user],
    tools: [search, google],
  };
  const opt = { headers: { "x-kiro-web-search-mode": "supported-models" } };
  test.each([false, true])(
    "preserves the declared Google tool on an unverified model (stream=%s)",
    async (stream) => {
      const f = webSearchFixture([textGeneration("OK")]);
      const res = await f.post("/v1/responses", { ...request, stream }, opt);
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(res.headers.get("x-kiro-web-search-mode")).toBe("client-tools");
      expect(text).toContain(stream ? "response.completed" : "response");
      expect(text).toContain(google.name);
      expect(text).not.toContain('"type":"web_search"');
      expect(f.inputs).toHaveLength(1);
      expect(f.mcpCalls).toHaveLength(0);
    },
  );
  test("keeps strict clients, invalid tools, constrained searches and disabled gateways closed", async () => {
    for (const [body, init, enabled] of [
      [request, {}, true],
      [{ ...request, tools: [{ ...search, external_web_access: false }, google] }, opt, true],
      [
        {
          ...request,
          tools: [{ ...search, filters: { allowed_domains: ["example.com"] } }, google],
        },
        opt,
        true,
      ],
      [request, opt, false],
    ] as const) {
      const f = webSearchFixture([], { config: { web_search_enabled: enabled } });
      const res = await f.post("/v1/responses", body, init);
      expect(res.status).toBe(400);
      expect(f.inputs).toHaveLength(0);
      expect(f.mcpCalls).toHaveLength(0);
    }
  });
  test("still offers native search and Google together for Astra", async () => {
    const f = webSearchFixture([searchCallGeneration("fixture release"), textGeneration(answer)]);
    const res = await f.post("/v1/responses", { ...request, model }, opt);
    expect(res.status).toBe(200);
    expect(res.headers.has("x-kiro-web-search-mode")).toBe(false);
    const text = await res.text();
    expect(text).toContain("web_search_call");
    expect(text).toContain(google.name);
    expect(f.mcpCalls.filter((c) => c.method === "tools/call")).toHaveLength(1);
  });
});

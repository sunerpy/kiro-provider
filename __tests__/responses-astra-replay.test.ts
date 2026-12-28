import { afterEach, describe, expect, test } from "bun:test";
import type { GenerateAssistantResponseCommand } from "@aws/codewhisperer-streaming-client";
import { AccountManager } from "../src/core/account-manager.js";
import { assistantOutputFingerprint } from "../src/protocol/canonical.js";
import { ReasoningReplayStore } from "../src/reasoning/replay-store.js";
import { AccountsDatabase } from "../src/storage/accounts-db.js";
import { ACCOUNT_PROFILE_ARN, sseData, webSearchFixture } from "./web-search-test-helpers.js";

const MODEL = "gpt-6.2-astra";
const CALL = {
  type: "function_call",
  id: "fc_1234567890abcdef1234567890abcdef",
  namespace: "workers",
  name: "start",
  arguments: '{"task":"inspect"}',
  call_id: "call_fixture",
};
const OUTPUT = {
  type: "function_call_output",
  id: "fco_fixture",
  call_id: CALL.call_id,
  output: "aborted",
};
const DEVELOPER = { role: "developer", content: "Child instructions" };
const REPORT = {
  type: "agent_message",
  author: "/root",
  recipient: "/root/worker",
  content: [{ type: "output_text", text: "Child assignment" }],
};
const USER = { role: "user", content: "Check the fixture" };
const TOOLS = [
  {
    type: "namespace",
    name: CALL.namespace,
    description: "Fixture operations",
    tools: [
      {
        type: "function",
        name: CALL.name,
        parameters: { type: "object", properties: { task: { type: "string" } } },
      },
    ],
  },
  { type: "web_search", external_web_access: true },
];
const databases: AccountsDatabase[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

function fixture(
  options: {
    exhausted?: boolean;
    rejectFirst?: boolean;
    rejectAfterOutput?: boolean;
    strict?: boolean;
    targetProfile?: string;
    runtime?: "codewhisperer" | "kiro-runtime";
    legacy?: boolean;
    tenant?: string;
  } = {},
) {
  const database = new AccountsDatabase(":memory:");
  databases.push(database);
  const accounts = ["origin", "target"].map((id) =>
    database.insertAccount({
      id,
      email: `${id}@example.invalid`,
      authMethod: "desktop",
      region: "us-east-1",
      profileArn:
        id === "origin" ? ACCOUNT_PROFILE_ARN : (options.targetProfile ?? ACCOUNT_PROFILE_ARN),
      refreshToken: `${id}-refresh`,
      accessToken: `${id}-access`,
      expiresAt: Date.now() + 3_600_000,
      rateLimitResetTime: 0,
      isHealthy: true,
      failCount: 0,
      usedCount: id === "origin" ? (options.exhausted ? 100 : 60) : 1,
      limitCount: 100,
    }),
  );
  const sends: Array<{
    account?: string;
    runtime?: string;
    request: GenerateAssistantResponseCommand["input"];
  }> = [];
  const f = webSearchFixture([], {
    database,
    config: {
      reasoning_replay_account_failover: options.strict ? "strict" : "verified",
      reasoning_replay_token_format: options.legacy ? "database-v1" : "portable-v2",
      reasoning_replay_legacy_account_failover: "verified-current-cell",
      session_affinity_policy: "session-first",
    },
    dependencies: {
      accountManager: new AccountManager(accounts, "lowest-usage", database),
      affinityStore: database,
      tokenRefresher: {
        refreshIfNeeded: async (account) => account,
        forceRefresh: async (account) => account,
      },
      makeClient: (...args) => ({
        async send(command) {
          sends.push({ account: args[5], runtime: args[7], request: command.input });
          if (options.rejectFirst && sends.length === 1) {
            throw Object.assign(new Error("quota exhausted"), {
              name: "ServiceQuotaExceededException",
              reason: "MONTHLY_REQUEST_COUNT",
              $metadata: { httpStatusCode: 402 },
            });
          }
          return {
            generateAssistantResponseResponse: (async function* () {
              yield { assistantResponseEvent: { content: "Fixture completed" } };
              if (options.rejectAfterOutput) {
                throw Object.assign(new Error("quota exhausted"), {
                  $metadata: { httpStatusCode: 402 },
                });
              }
              yield {
                metadataEvent: { tokenUsage: { inputTokens: 8, outputTokens: 2, totalTokens: 10 } },
              };
            })(),
          };
        },
      }),
    },
  });
  const store = new ReasoningReplayStore(database, f.config, f.keyring);
  const token = store.store(
    { text: "...", signature: "fixture-private-signature" },
    {
      tenantId: options.tenant ?? f.tenantId,
      model: MODEL,
      accountId: "origin",
      conversationId: "origin-conversation",
      protocol: "responses",
      region: "us-east-1",
      profileArn: ACCOUNT_PROFILE_ARN,
      runtimeProtocol: options.runtime ?? "codewhisperer",
      upstreamOperation: "GenerateAssistantResponse",
      outputFingerprint: assistantOutputFingerprint({
        text: "",
        toolCalls: [
          { id: CALL.call_id, name: `${CALL.namespace}.${CALL.name}`, input: CALL.arguments },
        ],
      }),
    },
  );
  if (!token) throw new Error("expected a fixture replay token");
  const reasoning = {
    id: "rs_1234567890abcdef0123456789abcdef",
    type: "reasoning",
    encrypted_content: token,
    summary: [],
  };
  const send = (input: unknown[], stream = false, tools: unknown[] = TOOLS) =>
    f.post("/v1/responses", {
      model: MODEL,
      client_metadata: { thread_id: "fixture-thread" },
      store: false,
      stream,
      reasoning: { effort: "max" },
      include: ["reasoning.encrypted_content"],
      tools,
      input: [USER, ...input],
    });
  const parent = [CALL, reasoning, { ...OUTPUT, output: "child started" }];
  const fork = [CALL, OUTPUT, reasoning, DEVELOPER, REPORT];
  return { send, sends, database, reasoning, parent, fork };
}

describe("Astra stateless Responses with signed Codex history", () => {
  for (const stream of [true, false]) {
    test(`recovers from the owner's upstream 402 before acceptance (stream=${stream})`, async () => {
      const f = fixture({ rejectFirst: true });
      const response = await f.send(f.parent, stream);
      const body = await response.text();
      expect(response.status).toBe(200);
      expect(body).toContain("Fixture completed");
      expect(body).not.toContain("fixture-private-signature");
      if (stream)
        expect(sseData(body).filter((event) => event.type === "response.completed")).toHaveLength(
          1,
        );
      expect(f.sends.map((s) => s.account)).toEqual(["origin", "target"]);
      expect(f.database.getById("origin")?.usedCount).toBe(100);
      const [first, second] = f.sends.map((s) => s.request.conversationState);
      expect(second?.conversationId).not.toEqual(first?.conversationId);
      expect(second?.history).toEqual(first?.history);
      expect(JSON.stringify(second?.history)).toContain("fixture-private-signature");
      expect(JSON.stringify(second?.currentMessage)).toContain("child started");
      expect(f.sends.map((s) => s.runtime)).toEqual(["codewhisperer", "codewhisperer"]);
      const next = await f.send([
        ...f.parent,
        { role: "assistant", content: "Fixture completed" },
        USER,
      ]);
      expect(next.status).toBe(200);
      await next.text();
      expect(f.sends[2]?.account).toBe("target");
      expect(f.sends[2]?.request.conversationState?.conversationId).toBe(second?.conversationId);
    });

    test(`keeps a fork's late signed reasoning on the parent call (stream=${stream})`, async () => {
      const f = fixture({ exhausted: !stream });
      const reasoning = stream
        ? f.reasoning
        : {
            ...f.reasoning,
            summary: [{ type: "summary_text", text: "summary metadata" }],
          };
      const response = await f.send(
        [CALL, OUTPUT, reasoning, DEVELOPER, DEVELOPER, REPORT],
        stream,
        stream ? TOOLS : [],
      );
      const body = await response.text();
      expect(response.status).toBe(200);
      expect(body).toContain("Fixture completed");
      expect(body).not.toContain("fixture-private-signature");
      expect(f.sends.map((s) => s.account)).toEqual([stream ? "origin" : "target"]);
      const state = f.sends[0]?.request.conversationState;
      const turn = state?.history?.find(
        (entry) => entry.assistantResponseMessage?.toolUses?.length,
      )?.assistantResponseMessage;
      expect(turn?.reasoningContent).toEqual({
        reasoningText: { text: "...", signature: "fixture-private-signature" },
      });
      expect(turn?.toolUses?.[0]?.toolUseId).toBe(CALL.call_id);
      const wire = JSON.stringify(state);
      for (const text of ["aborted", "Child instructions", "Child assignment"])
        expect(wire).toContain(text);
      expect(wire).not.toContain("summary metadata");
      expect(wire).not.toContain("kr2_");
    });
  }

  test.each([{ strict: true }, { legacy: true }, { runtime: "kiro-runtime" as const }])(
    "keeps unverified or strict histories owner-bound %j",
    async (options) => {
      const f = fixture({ ...options, exhausted: true });
      const response = await f.send(f.parent);
      expect(response.status).toBe(402);
      expect(await response.json()).toMatchObject({
        error: { code: "reasoning_replay_account_quota_exhausted" },
      });
      expect(f.sends).toHaveLength(0);
    },
  );

  test("never migrates onto a different profile", async () => {
    const f = fixture({ exhausted: true, targetProfile: `${ACCOUNT_PROFILE_ARN}-other` });
    const response = await f.send(f.parent);
    expect(response.ok).toBe(false);
    await response.text();
    expect(f.sends).toHaveLength(0);
  });

  test("does not retry a 402 after an accepted stream has produced output", async () => {
    const f = fixture({ rejectAfterOutput: true });
    const response = await f.send(f.parent, true, []);
    const body = await response.text();
    expect(response.status).toBe(200);
    expect(body).toContain("Fixture completed");
    expect(body).not.toContain("response.completed");
    expect(body).toContain("response.failed");
    expect(f.sends.map((s) => s.account)).toEqual(["origin"]);
  });

  test("authenticates the entire call and tenant even across a synthetic result", async () => {
    for (const tenant of [undefined, "another-tenant"]) {
      const f = fixture({ tenant });
      const call = tenant ? CALL : { ...CALL, arguments: '{"task":"changed"}' };
      const response = await f.send([call, ...f.fork.slice(1)]);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({
        error: { code: "reasoning_replay_context_mismatch" },
      });
      expect(f.sends).toHaveLength(0);
    }
  });

  test("does not bridge ordinary outputs, missing fork boundaries or ambiguous turns", async () => {
    const f = fixture();
    for (const input of [
      [CALL, { ...OUTPUT, output: "ok" }, f.reasoning, DEVELOPER, REPORT],
      [CALL, OUTPUT, f.reasoning, USER],
      [
        CALL,
        OUTPUT,
        { ...f.reasoning, id: "rs_00000000000000001234567890abcdef" },
        DEVELOPER,
        REPORT,
      ],
      [CALL, OUTPUT, { ...f.reasoning, encrypted_content: "kr1_unknown" }, DEVELOPER, REPORT],
      [CALL, OUTPUT, f.reasoning, f.reasoning, DEVELOPER, REPORT],
      [{ role: "assistant", content: "unrelated" }, ...f.fork],
      [CALL, OUTPUT, USER, f.reasoning, DEVELOPER, REPORT],
      // The synthetic result belongs to an earlier call, not to the one the
      // reasoning follows.
      [
        { ...CALL, call_id: "call_earlier", id: "fc_00000000000000000000000000000001" },
        USER,
        CALL,
        { ...OUTPUT, call_id: "call_earlier" },
        f.reasoning,
        DEVELOPER,
        REPORT,
      ],
    ]) {
      const response = await f.send(input);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: { code: "invalid_reasoning_replay" } });
    }
    expect(f.sends).toHaveLength(0);
  });
});

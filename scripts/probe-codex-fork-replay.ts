// Real Codex 0.179.0 → loopback Responses handler → synthetic SDK stream.
// bun scripts/probe-codex-fork-replay.ts --codex-bin "$(mise which codex)"
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { fidelityFixture } from "../__tests__/responses-fidelity-helpers.js";
import { setAuditLogLevel } from "../src/core/audit-log.js";
import type { SdkStreamEvent } from "../src/kiro/transform/streaming/sdk-stream-runtime.js";
import { ReasoningReplayStore } from "../src/reasoning/replay-store.js";
import { handleModels } from "../src/server/routes/models.js";
import { handleResponses } from "../src/server/routes/responses.js";

const model = "gpt-6.2-astra";
const callId = "call_fixture";
const signature = "synthetic-fork-signature";
const args = JSON.stringify({ task_name: "fixture", fork_turns: "all", message: "Fixture task" });
type Item = {
  type: string;
  id?: string;
  role?: string;
  call_id?: string;
  output?: unknown;
  summary?: unknown[];
  encrypted_content?: string;
};
type Body = { input: Item[]; model: string; reasoning?: { effort?: string } };

async function probe(binary: string, home: string, withSummary: boolean) {
  const fixture = fidelityFixture({
    config: {
      dynamic_model_catalog: false,
      request_timeout_ms: 5000,
      stream_idle_timeout_ms: 3000,
      reasoning_replay_keys: [`fixture:${Buffer.alloc(32, 9).toString("base64url")}`],
      stream_max_attempts: 1,
      test_upstream_endpoint: "http://127.0.0.1:1",
    },
  });
  fixture.accounts.splice(1);
  const store = new ReasoningReplayStore(fixture.database, fixture.config);
  let requests = 0;
  let parentOrder = false;
  let abortedForkOrder = false;
  let signedFork = false;
  let parentSigned = false;
  let forkStatus = 0;
  let forkRejected = false;
  let completed = 0;
  let developers = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      if (new URL(req.url).pathname !== "/v1/responses" || req.method !== "POST")
        return new Response(null, { status: 404 });
      const index = ++requests;
      const body = (await req.clone().json()) as Body;
      if (index > 3 || body.model !== model || body.reasoning?.effort !== "max")
        return new Response(null, { status: 400 });
      const at = body.input.findIndex((i) => i.type === "function_call" && i.call_id === callId);
      const output = body.input.find(
        (i) => i.type === "function_call_output" && i.call_id === callId,
      );
      const replay = body.input.find(
        (i) => i.type === "reasoning" && i.encrypted_content?.startsWith("kr2_"),
      );
      const fork = output?.output === "aborted";
      if (at >= 0 && output && replay && replay.summary?.length === Number(withSummary)) {
        const tail = body.input.slice(at + 1);
        if (fork) {
          const instructions = tail.slice(2, -1);
          developers = instructions.length;
          abortedForkOrder =
            !!output.id?.startsWith("fco_") &&
            tail[0] === output &&
            tail[1] === replay &&
            developers > 0 &&
            instructions.every((i) => i.role === "developer") &&
            tail.at(-1)?.type === "agent_message";
        } else {
          parentOrder = tail.length === 2 && tail[0] === replay && tail[1] === output;
          // Let the child finish before the CLI exits on its parent's final result.
          for (let i = 0; i < 100 && !forkStatus; i++) await Bun.sleep(50);
        }
      }
      const response = await handleResponses(req, fixture.config, {
        ...fixture.dependencies,
        runPipeline: undefined,
        reasoningReplayStore: store,
        makeClient: () => ({
          async send(command) {
            const state = command.input.conversationState;
            const events: SdkStreamEvent[] = [];
            if (index === 1) {
              const tools =
                state?.currentMessage?.userInputMessage?.userInputMessageContext?.tools ?? [];
              const name = tools.find((t) =>
                t.toolSpecification?.description?.includes(".spawn_agent"),
              )?.toolSpecification?.name;
              if (!name) throw new Error("missing_alias");
              events.push(
                { toolUseEvent: { name, toolUseId: callId, input: args, stop: true } },
                {
                  reasoningContentEvent: {
                    text: withSummary ? "Synthetic summary" : "...",
                    signature,
                  },
                },
              );
            } else {
              const signed =
                state?.history?.some(
                  ({ assistantResponseMessage: m }) =>
                    m?.reasoningContent?.reasoningText?.signature === signature &&
                    m.toolUses?.some((t) => t.toolUseId === callId),
                ) ?? false;
              if (fork) signedFork = signed;
              else parentSigned = signed;
              events.push({ assistantResponseEvent: { content: "OK" } });
            }
            events.push({
              metadataEvent: { tokenUsage: { inputTokens: 20, outputTokens: 8, totalTokens: 28 } },
            });
            return {
              generateAssistantResponseResponse: (async function* () {
                yield* events;
              })(),
            };
          },
        }),
      });
      const text = await response.text();
      if (response.ok && text.includes("event: response.completed\n")) completed++;
      if (fork) {
        forkStatus = response.status;
        forkRejected = text.includes("invalid_reasoning_replay");
      }
      return new Response(text, { status: response.status, headers: response.headers });
    },
    error: () => new Response(null, { status: 400 }),
  });
  try {
    if (!server.port) throw new Error("fixture_port_required");
    const code = await client(binary, home, server.port);
    const success =
      code === 0 &&
      requests === 3 &&
      completed === 3 &&
      parentOrder &&
      abortedForkOrder &&
      parentSigned &&
      signedFork &&
      !forkRejected &&
      forkStatus === 200;
    console.log(
      JSON.stringify({
        withSummary,
        code,
        requests,
        completed,
        parentOrder,
        abortedForkOrder,
        developers,
        forkStatus,
        forkRejected,
        parentSigned,
        signedFork,
        success,
      }),
    );
    if (!success) process.exitCode = 1;
  } finally {
    await server.stop(true);
    fixture.database.close();
  }
}

async function client(binary: string, home: string, port: number) {
  const catalog = join(home, "catalog.json");
  const models = (await handleModels().json()) as { models: unknown[] };
  await Bun.write(catalog, JSON.stringify({ models: models.models }));
  const work = join(home, "work");
  const state = join(home, "codex");
  await mkdir(work);
  await mkdir(state);
  const origin = `http://127.0.0.1:${port}`;
  await Bun.write(
    join(state, "config.toml"),
    `
model = "${model}"
model_provider = "fixture"
model_catalog_json = ${JSON.stringify(catalog)}
model_reasoning_effort = "ultra"
web_search = "disabled"
check_for_update_on_startup = false
analytics.enabled = false
[model_providers.fixture]
name = "Fixture"
base_url = "${origin}/v1"
wire_api = "responses"
env_key = "FIXTURE_KEY"
supports_websockets = false
`,
  );
  // Codex needs a persisted parent to perform a full-history fork.
  const exec = ["exec", "--skip-git-repo-check", "--subagents", "--sandbox", "read-only"];
  const child = Bun.spawn(
    ["timeout", "-k", "2", "20", binary, ...exec, "--json", "--", "Offline fixture"],
    {
      cwd: work,
      env: {
        HOME: home,
        CODEX_HOME: state,
        TMPDIR: home,
        PATH: "/usr/bin:/bin",
        LANG: "C.UTF-8",
        TERM: "dumb",
        FIXTURE_KEY: "synthetic",
        HTTP_PROXY: origin,
        HTTPS_PROXY: origin,
        NO_PROXY: "127.0.0.1",
      },
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    },
  );
  return child.exited;
}
setAuditLogLevel("error");
const binary = process.argv[3];
if (process.argv[2] !== "--codex-bin" || !binary || !isAbsolute(binary))
  throw new Error("absolute_codex_path_required");
for (const withSummary of [false, true]) {
  const home = await mkdtemp(join(tmpdir(), "codex-fork-replay-"));
  try {
    await probe(binary, home, withSummary);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

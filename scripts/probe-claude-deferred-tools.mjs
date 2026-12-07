// Offline Linux fixture. Run with Bun, an installed Claude Code executable and the candidate binary.
// The gateway, Claude state, Kiro EventStream and MCP catalog all belong to this run.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { EventStreamCodec } from "@smithy/core/event-streams";
import { fromUtf8, toUtf8 } from "@smithy/core/serde";
import { AccountsDatabase } from "../src/storage/accounts-db.ts";

const fixtureSize = 16;
const target = "mcp__fixture__lookup_7";
const resultText = "SYNTHETIC_LOOKUP_OK";
const finalText = "SYNTHETIC_WORK_COMPLETE";
const key = "deferred-fixture-only";
const eagerNotice =
  "ToolSearch is no longer available. Tools listed earlier as deferred that are still available are declared in full: call them directly.";

async function serveMcp() {
  for await (const line of createInterface({ input: process.stdin })) {
    const rpc = JSON.parse(line);
    if (rpc.id === undefined) continue;
    let result = {};
    if (rpc.method === "initialize") {
      result = {
        protocolVersion: rpc.params.protocolVersion,
        serverInfo: { name: "fixture", version: "1" },
        capabilities: { tools: {} },
      };
    } else if (rpc.method === "tools/list") {
      result = {
        tools: Array.from({ length: fixtureSize }, (_, i) => ({
          name: `lookup_${i}`,
          description: `Read synthetic fixture ${i}.`,
          inputSchema: { type: "object", properties: { verbose: { type: "boolean" } } },
        })),
      };
    } else if (rpc.method === "tools/call") {
      assert.equal(rpc.params.name, "lookup_7");
      result = { content: [{ type: "text", text: resultText }] };
    }
    console.log(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result }));
  }
}

const codec = new EventStreamCodec(toUtf8, fromUtf8);
function frame(type, value) {
  return codec.encode({
    headers: {
      ":message-type": { type: "string", value: "event" },
      ":event-type": { type: "string", value: type },
      ":content-type": { type: "string", value: "application/json" },
    },
    body: fromUtf8(JSON.stringify(value)),
  });
}

// One private process group per command includes Claude's MCP subprocess.
function child(command, args, cwd, env, timeoutMs) {
  const proc = spawn(command, args, {
    cwd,
    env,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stopped = false;
  const stop = () => {
    if (stopped || proc.pid === undefined) return;
    stopped = true;
    try {
      process.kill(-proc.pid, "SIGKILL");
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
    }
  };
  const timer = setTimeout(stop, timeoutMs);
  let stdout = "",
    stderr = "";
  proc.stdout.on("data", (b) => {
    stdout += b;
  });
  proc.stderr.on("data", (b) => {
    stderr += b;
  });
  const done = new Promise((yes, no) => {
    proc.once("error", no);
    proc.once("close", (code) => yes({ code, stdout, stderr }));
  }).finally(() => {
    clearTimeout(timer);
    stop();
  });
  return { proc, done, stop };
}

function listenAddress(proc) {
  return new Promise((yes, no) => {
    let prefix = "";
    const timer = setTimeout(() => no(new Error("gateway_start_timeout")), 5000);
    const fail = () => {
      clearTimeout(timer);
      no(new Error("gateway_start_failed"));
    };
    proc.once("exit", fail);
    function read(chunk) {
      prefix += chunk;
      const match = prefix.match(/Listening on (http:\/\/127\.0\.0\.1:\d+)/);
      if (!match) return;
      clearTimeout(timer);
      proc.off("exit", fail);
      proc.stdout.off("data", read);
      yes(match[1]);
    }
    proc.stdout.on("data", read);
  });
}

async function probe(binary, claude, launcher, debugDir) {
  const root = await mkdtemp(join(tmpdir(), "kiro-deferred-tools-"));
  let upstream, provider, legacyIngress;
  const observations = [];
  const legacyRequests = [];
  let mode = "eager",
    wireError;
  let compactRequests = 0;
  let directDisplayStripped = 0;
  try {
    upstream = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        if (req.headers.get("x-amz-target") === "KiroRuntimeService.GetFeatureConfiguration") {
          return Response.json({ configuration: {} });
        }
        try {
          const body = await req.json();
          const conversation = body.conversationState;
          const ctx = conversation.currentMessage.userInputMessage.userInputMessageContext ?? {};
          const names = (ctx.tools ?? []).flatMap((t) =>
            t.toolSpecification ? [t.toolSpecification.name] : [],
          );
          const history = (conversation.history ?? []).flatMap(
            (m) => m.userInputMessage?.userInputMessageContext?.toolResults ?? [],
          );
          const results = ctx.toolResults ?? [];
          const hasRef = (blocks) =>
            blocks.some((r) =>
              r.content?.some(
                (b) => b.json?.type === "tool_reference" && b.json.tool_name === target,
              ),
            );
          const hasValue = results.some((r) => r.content?.some((b) => b.text === resultText));
          const found = hasRef(results);
          const active = names.filter((n) => n.startsWith("mcp__fixture__")).length;
          assert.equal(body.additionalModelRequestFields?.output_config?.effort, "max");
          assert.equal(conversation.currentMessage.userInputMessage.modelId, "claude-opus-5.5");
          if (mode === "compact") {
            assert.ok(++compactRequests <= 5);
            return new Response(
              Buffer.concat([
                frame("assistantResponseEvent", {
                  content: "Synthetic summary of the completed fixture lookup.",
                }),
                frame("meteringEvent", { usage: 0.01, unit: "credit", unitPlural: "credits" }),
              ]),
              { headers: { "Content-Type": "application/vnd.amazon.eventstream" } },
            );
          }
          const step = observations.filter((row) => row.mode === mode).length;
          const deferred = mode === "deferred" || mode === "resumed";
          // A fresh dynamically loading client never declares the target.
          const direct = mode === "direct";
          assert.ok(step < (deferred ? 3 : 2), `extra upstream attempt in ${mode}`);
          const expectedActive = deferred
            ? step === 0
              ? 0
              : 1
            : direct
              ? 0
              : mode === "scoped"
                ? 1
                : fixtureSize;
          assert.equal(active, expectedActive);
          observations.push({
            mode,
            step,
            activeFixtureTools: active,
            hasReference: found,
            priorReference: hasRef(history),
            hasResult: hasValue,
          });
          let output;
          if (deferred && step === 0) {
            assert.ok(names.includes("ToolSearch"));
            output = frame("toolUseEvent", {
              name: "ToolSearch",
              toolUseId: "fixture_search",
              input: JSON.stringify({ query: `select:${target}`, max_results: 1 }),
              stop: true,
            });
          } else if (direct && !hasValue) {
            assert.ok(
              !results.some((r) => r.toolUseId === "fixture_lookup_direct"),
              "client answered the forwarded direct call with an error",
            );
            assert.equal(step, 0, "client retried after the gateway rejected the direct call");
            assert.ok(names.includes("ToolSearch"));
            output = frame("toolUseEvent", {
              name: target,
              toolUseId: "fixture_lookup_direct",
              input: JSON.stringify({ verbose: true }),
              stop: true,
            });
          } else if (!hasValue) {
            assert.ok(names.includes(target));
            if (deferred) assert.ok(found);
            output = frame("toolUseEvent", {
              name: target,
              toolUseId: `fixture_lookup_${mode}`,
              input: "{}",
              stop: true,
            });
          } else {
            if (deferred) assert.ok(hasRef(history));
            output = frame("assistantResponseEvent", { content: finalText });
          }
          return new Response(
            Buffer.concat([
              output,
              frame("meteringEvent", { usage: 0.01, unit: "credit", unitPlural: "credits" }),
            ]),
            { headers: { "Content-Type": "application/vnd.amazon.eventstream" } },
          );
        } catch (error) {
          wireError ??= error;
          return Response.json({ message: "fixture_wire_mismatch" }, { status: 400 });
        }
      },
    });
    const xdg = join(root, "xdg"),
      state = join(xdg, "kiro-provider"),
      config = join(state, "config.json");
    await mkdir(state, { recursive: true, mode: 0o700 });
    const db = new AccountsDatabase(join(state, "accounts.db"));
    try {
      db.insertAccount({
        id: "fixture",
        email: "fixture@example.invalid",
        authMethod: "desktop",
        region: "us-east-1",
        profileArn: "arn:aws:codewhisperer:us-east-1:000000000000:profile/fixture",
        accessToken: "synthetic",
        refreshToken: "synthetic",
        expiresAt: Date.now() + 3_600_000,
        isHealthy: true,
        failCount: 0,
        rateLimitResetTime: 0,
        usedCount: 0,
        limitCount: 1000,
      });
    } finally {
      db.close();
    }
    await writeFile(
      config,
      JSON.stringify({
        host: "127.0.0.1",
        port: 0,
        api_keys: [key],
        auth_source: "local",
        protocol_projection_mode: "v3-auto",
        account_maintenance_enabled: false,
        dynamic_model_catalog: false,
        proxy_url: null,
        test_upstream_endpoint: upstream.url.origin,
        request_timeout_ms: 10000,
        stream_idle_timeout_ms: 5000,
        stream_max_attempts: 1,
        rate_limit_max_retries: 0,
      }),
      { mode: 0o600 },
    );
    const env = {
      PATH: process.env.PATH,
      HOME: root,
      XDG_CONFIG_HOME: xdg,
      LANG: "C.UTF-8",
      NO_PROXY: "127.0.0.1,localhost",
    };
    provider = child(binary, ["serve", "--config", config], root, env, 150_000);
    const base = await listenAddress(provider.proc);
    const sessionId = crypto.randomUUID();
    legacyIngress = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const url = new URL(request.url);
        let body = request.method === "POST" ? await request.arrayBuffer() : undefined;
        let observation;
        if (url.pathname === "/v1/messages" && body && mode === "direct") {
          // Paseo-launched Claude Code 2.1.333 sent no thinking display in all
          // 599 requests recorded by the failing sessions (2026-12-01..04).
          // Print mode sends "omitted", whose replay token keeps undeclared
          // calls fail-closed, so reproduce the recorded shape here.
          const value = JSON.parse(new TextDecoder().decode(body));
          if (value.thinking?.display === "omitted") {
            delete value.thinking.display;
            directDisplayStripped++;
          }
          body = new TextEncoder().encode(JSON.stringify(value));
        } else if (url.pathname === "/v1/messages" && body) {
          const value = JSON.parse(new TextDecoder().decode(body));
          const tools = value.tools ?? [];
          const deferred = tools.findIndex((tool) => tool.defer_loading === true);
          const search = tools.some((tool) => tool.name === "ToolSearch");
          // Use the real client's offer. Supply the captured earlier history
          // shape at the wire boundary, since a short same-version resume can
          // preserve the eager-mode setting and never reach this case.
          value.messages.unshift(
            { role: "user", content: "Read the synthetic fixture." },
            {
              role: "system",
              content: [{ type: "text", text: `Synthetic prior instruction.\n\n${eagerNotice}` }],
            },
            {
              role: "assistant",
              content: [{ type: "tool_use", id: "fixture_prior_call", name: target, input: {} }],
            },
            {
              role: "user",
              content: [
                { type: "tool_result", tool_use_id: "fixture_prior_call", content: resultText },
              ],
            },
          );
          body = new TextEncoder().encode(JSON.stringify(value));
          observation = {
            mode,
            offer: search && deferred >= 0,
            fixtureTools: tools.filter((tool) => tool.name.startsWith("mcp__fixture__")).length,
            status: null,
          };
          legacyRequests.push(observation);
        }
        const headers = new Headers(request.headers);
        headers.delete("host");
        headers.delete("content-length");
        const response = await fetch(base + url.pathname + url.search, {
          method: request.method,
          headers,
          body,
          signal: request.signal,
        });
        if (observation) observation.status = response.status;
        return response;
      },
    });
    const helper = join(root, "fixture-token");
    await writeFile(helper, `#!/bin/sh\nprintf '%s\\n' '${key}'\n`, { mode: 0o700 });
    const agents = JSON.stringify({
      "fixture-reader": {
        description: "Read one synthetic reference.",
        prompt: "Use the selected fixture tool.",
        tools: [target],
        model: "inherit",
        effort: "max",
      },
    });
    for (mode of [
      "eager",
      "scoped",
      "direct",
      "deferred",
      "compact",
      "resumed",
      "legacy-history",
    ]) {
      const searchEnabled = !["eager", "scoped"].includes(mode);
      const legacy = mode === "legacy-history";
      const fresh = !searchEnabled || legacy || mode === "direct";
      const clientBase = legacy || mode === "direct" ? legacyIngress.url.origin : base;
      const settings = join(
        root,
        legacy ? "legacy" : mode === "direct" ? "direct" : searchEnabled ? "deferred" : mode,
      );
      await mkdir(settings, { mode: 0o700, recursive: true });
      const sessionArgs = fresh
        ? ["--no-session-persistence"]
        : mode === "deferred"
          ? ["--session-id", sessionId]
          : ["--resume", sessionId];
      const client = child(
        launcher ?? claude,
        [
          "-p",
          ...sessionArgs,
          ...(mode === "scoped" ? ["--agents", agents, "--agent", "fixture-reader"] : []),
          "--settings",
          JSON.stringify({ env: { ENABLE_TOOL_SEARCH: String(searchEnabled) } }),
          "--setting-sources",
          "",
          "--strict-mcp-config",
          "--mcp-config",
          JSON.stringify({
            mcpServers: {
              fixture: { command: process.execPath, args: [import.meta.filename, "--mcp"] },
            },
          }),
          "--model",
          "claude-opus-5-5[1m]",
          "--effort",
          "max",
          "--permission-mode",
          "bypassPermissions",
          "--system-prompt",
          "Synthetic offline fixture.",
          "--output-format",
          "json",
          ...(debugDir ? ["--debug-file", join(debugDir, `${mode}.log`)] : []),
          mode === "compact" ? "/compact" : "Read the synthetic fixture.",
        ],
        root,
        {
          ...env,
          CLAUDE_CONFIG_DIR: settings,
          ANTHROPIC_BASE_URL: clientBase,
          ANTHROPIC_API_KEY: key,
          ENABLE_TOOL_SEARCH: String(searchEnabled),
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
          DISABLE_AUTOUPDATER: "1",
          KIROCLAUDE_CLAUDE_BIN: claude,
          KIROCLAUDE_BASE_URL: clientBase,
          KIROCLAUDE_CONFIG_DIR: settings,
          KIROCLAUDE_EFFORT: "max",
          KIROCLAUDE_TOKEN_HELPER: helper,
        },
        28_000,
      );
      const result = await client.done;
      if (wireError) throw wireError;
      assert.equal(result.code, 0, `client_${mode}_exit`);
      if (mode !== "compact") assert.equal(JSON.parse(result.stdout).result, finalText);
    }
    assert.equal(observations.length, 14);
    assert.ok(legacyRequests.some((request) => request.offer && request.status === 400));
    assert.ok(
      legacyRequests.some(
        (request) =>
          !request.offer && request.fixtureTools === fixtureSize && request.status === 200,
      ),
    );
    assert.ok(compactRequests > 0);
    let compactBoundaries = 0;
    for (const file of new Bun.Glob(`**/${sessionId}.jsonl`).scanSync({
      cwd: root,
      absolute: true,
      dot: true,
    })) {
      for (const line of (await Bun.file(file).text()).trim().split("\n")) {
        const row = JSON.parse(line);
        if (row.type === "system" && row.subtype === "compact_boundary") compactBoundaries++;
      }
    }
    assert.equal(compactBoundaries, 1);
    provider.stop();
    const { stderr } = await provider.done;
    const rows = stderr.split("\n").flatMap((l) => {
      try {
        return [JSON.parse(l)];
      } catch {
        return [];
      }
    });
    const rejected = rows.filter((r) => r.event === "protocol_projection_rejected");
    assert.ok(rejected.length > 0, "resumed history did not negotiate full declarations");
    for (const rejection of rejected) {
      assert.equal(rejection.code, "unsupported_tool_field");
      assert.match(rejection.param, /^tools\.\d+\.defer_loading$/);
      assert.ok(
        !rows.some(
          (row) => row.request_id === rejection.request_id && row.event === "sdk_dispatch_started",
        ),
      );
    }
    assert.equal(
      rows.filter((r) => r.error_code === "unknown_upstream_tool").length,
      0,
      "gateway rejected the direct call",
    );
    const undeclaredForwarded = rows.filter(
      (r) => r.event === "undeclared_tool_call_forwarded",
    ).length;
    assert.equal(undeclaredForwarded, 1, "undeclared direct call was not forwarded once");
    assert.ok(directDisplayStripped > 0, "direct mode never reached the raw-signature shape");
    console.log(
      JSON.stringify({
        passed: true,
        upstream: "synthetic-loopback",
        compactBoundaries,
        compactRequests,
        undeclaredForwarded,
        directDisplayStripped,
        observations,
        legacyRequests,
      }),
    );
  } catch (error) {
    console.error(JSON.stringify({ mode, legacyRequests, observations }));
    throw error;
  } finally {
    legacyIngress?.stop(true);
    if (provider) {
      provider.stop();
      await provider.done;
    }
    upstream?.stop(true);
    await rm(root, { recursive: true, force: true });
  }
}

if (process.argv[2] === "--mcp") {
  await serveMcp();
} else {
  const { values } = parseArgs({
    options: {
      binary: { type: "string" },
      claude: { type: "string" },
      launcher: { type: "string" },
      "debug-dir": { type: "string" },
    },
  });
  if (!values.binary || !values.claude)
    throw new Error(
      "Usage: bun scripts/probe-claude-deferred-tools.mjs --binary PATH --claude PATH [--launcher PATH] [--debug-dir DIR]",
    );
  await probe(
    resolve(values.binary),
    resolve(values.claude),
    values.launcher && resolve(values.launcher),
    values["debug-dir"] && resolve(values["debug-dir"]),
  );
}

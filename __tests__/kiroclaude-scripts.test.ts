import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const launcher = resolve(import.meta.dir, "../scripts/kiroclaude");
const helper = resolve(import.meta.dir, "../scripts/kiroclaude-token");
const roots: string[] = [];
const expectedHeaders = (directory = process.cwd()): string =>
  [
    "X-Kiro-Output-Token-Limit-Mode: advisory",
    "X-Kiro-Client-Normalization: claude-code-bash-v1",
    `X-Kiro-Working-Directory-Hash: ${createHash("sha256").update("kiro-provider-working-directory-v1\0").update(directory).digest("hex")}`,
  ].join("\n");

afterEach(() => {
  for (const root of roots.splice(0)) {
    Bun.spawnSync(["sh", "-c", 'rm -r -- "$1"', "cleanup", root]);
  }
});

function temporaryRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "kiroclaude-test-"));
  roots.push(root);
  return root;
}

function providerConfig(root: string, mode = 0o600): string {
  const path = join(root, "provider.json");
  writeFileSync(path, JSON.stringify({ api_keys: ["  sk-provider-test  "] }), {
    mode,
  });
  chmodSync(path, mode);
  return path;
}

function fakeClaude(root: string): { executable: string; capture: string } {
  const executable = join(root, "claude-fake");
  const capture = join(root, "capture.json");
  writeFileSync(
    executable,
    `#!/bin/sh
python3 - "$KIROCLAUDE_TEST_CAPTURE" "$@" <<'PY'
import json, os, sys
path, *arguments = sys.argv[1:]
keys = [
  "CLAUDE_CONFIG_DIR", "KIRO_PROVIDER_CONFIG", "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY", "CLAUDE_CODE_USE_MANTLE",
  "CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS", "ENABLE_TOOL_SEARCH",
  "ANTHROPIC_CUSTOM_HEADERS", "CLAUDE_CODE_ENABLE_AWAY_SUMMARY",
  "AWS_PROFILE", "AWS_REGION", "AWS_DEFAULT_REGION", "ANTHROPIC_DEFAULT_FABLE_MODEL",
  "AWS_BEARER_TOKEN_BEDROCK", "BEDROCK_API_KEY", "CLAUDE_AUTOCOMPACT_PCT_OVERRIDE",
]
def merge(base, override):
    if isinstance(base, dict) and isinstance(override, dict):
        merged = dict(base)
        for key, value in override.items():
            merged[key] = merge(merged.get(key), value)
        return merged
    return override
native_settings = {}
config_dir = os.environ.get("CLAUDE_CONFIG_DIR") or os.path.join(os.environ["HOME"], ".claude")
native_path = os.path.join(config_dir, "settings.json")
if os.path.isfile(native_path):
    with open(native_path, encoding="utf-8") as source:
        native_settings = json.load(source)
setting_values = []
index = 0
while index < len(arguments):
    argument = arguments[index]
    if argument == "--settings":
        setting_values.append(arguments[index + 1])
        index += 2
        continue
    if argument.startswith("--settings="):
        setting_values.append(argument[len("--settings="):])
    index += 1
if not setting_values:
    raise SystemExit("missing --settings")
value = setting_values[-1]
settings_mode = None
if value.lstrip().startswith("{"):
    overlay = json.loads(value)
else:
    settings_mode = os.stat(value).st_mode & 0o777
    with open(value, encoding="utf-8") as source:
        overlay = json.load(source)
normalized_arguments = list(arguments)
normalized_arguments[arguments.index("--settings") + 1] = json.dumps(
    overlay, separators=(",", ":")
)
with open(path, "w", encoding="utf-8") as output:
    json.dump({
        "arguments": normalized_arguments,
        "rawArguments": arguments,
        "settingsMode": settings_mode,
        "env": {key: os.environ.get(key) for key in keys},
        "effectiveSettings": merge(native_settings, overlay),
    }, output)
PY
`,
    { mode: 0o755 },
  );
  return { executable, capture };
}

// Claude Code 2.1.280 effort resolution, evidenced against the installed client by
// `bun scripts/probe-client-context.mjs --effort-matrix`: the persisted
// `effortLevel` setting accepts only these values and silently drops any other
// (so `"max"` fell back to medium), the last `--effort` flag sets a session
// level that may be max and turns Ultracode off, and Ultracode alone runs at xhigh.
const persistableEfforts = ["low", "medium", "high", "xhigh"];

function claudeEffectiveEffort(
  argv: readonly string[],
  settings: { readonly effortLevel?: unknown; readonly ultracode?: unknown },
): { effort: string; ultracode: boolean } {
  let session: string | undefined;
  for (const [index, argument] of argv.entries()) {
    if (argument === "--effort") session = argv[index + 1];
    else if (argument.startsWith("--effort=")) session = argument.slice("--effort=".length);
  }
  if (session !== undefined) return { effort: session, ultracode: false };
  if (settings.ultracode === true) return { effort: "xhigh", ultracode: true };
  const persisted =
    typeof settings.effortLevel === "string" && persistableEfforts.includes(settings.effortLevel)
      ? settings.effortLevel
      : "model-default";
  return { effort: persisted, ultracode: false };
}

function environment(root: string, fake: ReturnType<typeof fakeClaude>): Record<string, string> {
  // A test run inside a kiroclaude session inherits the launcher's compaction
  // default; drop it so each case sees only the threshold it sets itself.
  const { CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: _inherited, ...inherited } = process.env;
  return {
    ...inherited,
    HOME: root,
    KIROCLAUDE_BACKEND: "kiro",
    KIROCLAUDE_EFFORT: "ultra",
    KIROCLAUDE_PERMISSION_MODE: "",
    KIROCLAUDE_CLAUDE_BIN: fake.executable,
    KIROCLAUDE_TEST_CAPTURE: fake.capture,
    KIROCLAUDE_PROVIDER_CONFIG: providerConfig(root),
    ANTHROPIC_API_KEY: "must-not-leak",
    ANTHROPIC_AUTH_TOKEN: "must-not-leak",
    ANTHROPIC_BASE_URL: "https://api.anthropic.com",
    CLAUDE_CODE_USE_BEDROCK: "1",
    CLAUDE_CODE_USE_VERTEX: "1",
    CLAUDE_CODE_USE_FOUNDRY: "1",
    CLAUDE_CODE_USE_MANTLE: "1",
    CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: "1",
    ENABLE_TOOL_SEARCH: "true",
    ANTHROPIC_CUSTOM_HEADERS: "X-Unrelated: must-not-leak",
    CLAUDE_CODE_ENABLE_AWAY_SUMMARY: "1",
    AWS_PROFILE: "shell-profile",
    AWS_REGION: "shell-region",
    AWS_DEFAULT_REGION: "shell-default-region",
    ANTHROPIC_DEFAULT_FABLE_MODEL: "must-not-leak",
    AWS_BEARER_TOKEN_BEDROCK: "must-not-leak",
    BEDROCK_API_KEY: "must-not-leak",
  } as Record<string, string>;
}

describe.skipIf(process.platform === "win32")("kiroclaude Linux scripts", () => {
  test("starts Kimi K3 at max through environment and explicit model arguments", () => {
    for (const selection of [
      { model: "kimi-k3", args: [] },
      { model: "kimi-k3[1m]", args: [] },
      { model: "", args: ["--model", "kimi-k3"] },
      { model: "", args: ["--model=kimi-k3[1m]"] },
    ]) {
      const root = temporaryRoot();
      const fake = fakeClaude(root);
      const result = Bun.spawnSync(["sh", launcher, ...selection.args, "--print", "fixture"], {
        env: {
          ...environment(root, fake),
          KIROCLAUDE_MODEL: selection.model,
          KIROCLAUDE_EFFORT: "",
        },
      });
      expect(result.exitCode).toBe(0);
      const capture = JSON.parse(readFileSync(fake.capture, "utf8")) as {
        arguments: string[];
        effectiveSettings: { effortLevel?: unknown; ultracode?: unknown };
      };
      expect(capture.arguments.slice(2, 4)).toEqual(["--effort", "max"]);
      expect(claudeEffectiveEffort(capture.arguments, capture.effectiveSettings)).toEqual({
        effort: "max",
        ultracode: false,
      });
      expect(capture.effectiveSettings.ultracode).toBe(false);
    }
  });

  test("passes only the selected low high or max K3 session effort without remapping", () => {
    for (const effort of ["low", "high", "max"]) {
      for (const selection of [
        { model: "kimi-k3", args: [] },
        { model: "", args: ["--model=kimi-k3[1m]"] },
      ]) {
        const root = temporaryRoot();
        const fake = fakeClaude(root);
        const result = Bun.spawnSync(["sh", launcher, ...selection.args, "--print", "fixture"], {
          env: {
            ...environment(root, fake),
            KIROCLAUDE_MODEL: selection.model,
            KIROCLAUDE_EFFORT: effort,
          },
        });
        expect(result.exitCode).toBe(0);
        const capture = JSON.parse(readFileSync(fake.capture, "utf8")) as {
          arguments: string[];
          effectiveSettings: { effortLevel?: unknown; ultracode?: unknown };
        };
        expect(capture.arguments.slice(2, 4)).toEqual(["--effort", effort]);
        expect(claudeEffectiveEffort(capture.arguments, capture.effectiveSettings)).toEqual({
          effort,
          ultracode: false,
        });
      }
    }
  });

  test("rejects unsupported effective K3 efforts before starting Claude", () => {
    for (const effort of ["medium", "xhigh", "ultra", "ultracode"]) {
      for (const args of [[], ["--effort", effort], [`--effort=${effort}`]]) {
        const root = temporaryRoot();
        const fake = fakeClaude(root);
        const result = Bun.spawnSync(["sh", launcher, ...args, "--print", "fixture"], {
          env: {
            ...environment(root, fake),
            KIROCLAUDE_MODEL: "kimi-k3[1m]",
            KIROCLAUDE_EFFORT: args.length === 0 ? effort : "max",
          },
        });
        expect(result.exitCode).toBe(1);
        expect(result.stderr.toString()).toContain(
          "Kimi K3 supports only low, high, or max effort",
        );
        expect(existsSync(fake.capture)).toBe(false);
      }
    }
  });

  test("honors final explicit model and effort choices without treating prompt text as flags", () => {
    const root = temporaryRoot();
    const fake = fakeClaude(root);
    const result = Bun.spawnSync(
      ["sh", launcher, "--model", "kimi-k3", "--effort=high", "--print", "fixture"],
      {
        env: { ...environment(root, fake), KIROCLAUDE_EFFORT: "ultra" },
      },
    );
    expect(result.exitCode).toBe(0);
    const capture = JSON.parse(readFileSync(fake.capture, "utf8")) as {
      arguments: string[];
      effectiveSettings: { effortLevel?: unknown; ultracode?: unknown };
    };
    expect(capture.effectiveSettings.ultracode).toBe(false);
    expect(claudeEffectiveEffort(capture.arguments, capture.effectiveSettings)).toEqual({
      effort: "high",
      ultracode: false,
    });

    const nonK3 = Bun.spawnSync(
      ["sh", launcher, "--model", "claude-opus-5-5", "--effort=medium", "--print", "fixture"],
      {
        env: {
          ...environment(root, fake),
          KIROCLAUDE_MODEL: "kimi-k3",
          KIROCLAUDE_EFFORT: "ultra",
        },
      },
    );
    expect(nonK3.exitCode).toBe(0);
    const prompt = Bun.spawnSync(["sh", launcher, "--", "--model", "kimi-k3", "--effort=medium"], {
      env: environment(root, fake),
    });
    expect(prompt.exitCode).toBe(0);
    const unchanged = JSON.parse(readFileSync(fake.capture, "utf8")) as typeof capture;
    expect(
      claudeEffectiveEffort(unchanged.arguments.slice(0, 2), unchanged.effectiveSettings),
    ).toEqual({
      effort: "xhigh",
      ultracode: true,
    });
  });

  test("maps every family row to a current Kiro model while preserving custom pins", () => {
    const root = temporaryRoot();
    const fake = fakeClaude(root);
    const env = environment(root, fake);
    const defaults = Bun.spawnSync(["sh", launcher, "--print", "fixture"], { env });
    expect(defaults.exitCode).toBe(0);
    const captured = JSON.parse(readFileSync(fake.capture, "utf8")) as { arguments: string[] };
    const settings = JSON.parse(captured.arguments[1] as string) as {
      model: string;
      env: Record<string, string>;
      modelPicker: { options: Array<{ model: string }> };
      autoCompactWindow: number;
    };
    expect(settings.autoCompactWindow).toBe(1000000);
    expect(settings.env.CLAUDE_CODE_TOASTY_THIMBLE).toBe("0");
    expect(settings.env.CLAUDE_CODE_GENTLE_PARASOL).toBe("0");
    expect(settings.env.ANTHROPIC_CUSTOM_HEADERS).toBe(expectedHeaders());
    // Each built-in family row carries the current Kiro model; the evidence
    // accounts lost Opus 5, Sonnet 5, Haiku 4.5 and Fable 5.1 on 2026-11-26, and
    // Haiku 5.5 accepts the max_tokens that Claude Code's small-fast requests send.
    expect(settings.env.ANTHROPIC_DEFAULT_OPUS_MODEL).toBe("claude-opus-5-5[1m]");
    expect(settings.env.ANTHROPIC_DEFAULT_SONNET_MODEL).toBe("claude-sonnet-5-5[1m]");
    expect(settings.env.ANTHROPIC_DEFAULT_FABLE_MODEL).toBe("claude-fable-5-2[1m]");
    expect(settings.env.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBe("claude-haiku-5-5[1m]");
    // The same IDs are named picker rows as well as built-in targets, so the
    // client displays the exact model instead of a generic family label.
    expect(settings.model).toBe("claude-opus-5-5[1m]");
    expect(settings.modelPicker.options.map((option) => option.model)).toEqual([
      "claude-opus-5-5[1m]",
      "claude-sonnet-5-5[1m]",
      "claude-haiku-5-5[1m]",
      "claude-fable-5-2[1m]",
      "gpt-6.2-astra[1m]",
      "gpt-5.6-sol[1m]",
      "gpt-5.6-terra[1m]",
      "gpt-5.6-luna[1m]",
    ]);
    const custom = Bun.spawnSync(["sh", launcher, "--print", "fixture"], {
      env: {
        ...env,
        KIROCLAUDE_OPUS_MODEL: "custom-opus",
        KIROCLAUDE_SONNET_MODEL: "custom-sonnet",
        KIROCLAUDE_HAIKU_MODEL: "custom-haiku",
        KIROCLAUDE_KIRO_FABLE_MODEL: "custom-fable",
        KIROCLAUDE_ASTRA_MODEL: "custom-astra",
        KIROCLAUDE_SOL_MODEL: "custom-sol",
      },
    });
    expect(custom.exitCode).toBe(0);
    const overridden = JSON.parse(readFileSync(fake.capture, "utf8")) as { arguments: string[] };
    const customSettings = JSON.parse(overridden.arguments[1] as string) as typeof settings;
    expect(customSettings.env.ANTHROPIC_DEFAULT_OPUS_MODEL).toBe("custom-opus");
    // The named Opus 5.5 row follows KIROCLAUDE_OPUS_MODEL, and so does the
    // default session model, so an override cannot leave the two out of sync.
    expect(customSettings.model).toBe("custom-opus");
    expect(customSettings.env.ANTHROPIC_DEFAULT_SONNET_MODEL).toBe("custom-sonnet");
    expect(customSettings.env.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBe("custom-haiku");
    expect(customSettings.env.ANTHROPIC_DEFAULT_FABLE_MODEL).toBe("custom-fable");
    expect(customSettings.modelPicker.options.map((option) => option.model)).toEqual([
      "custom-opus",
      "custom-sonnet",
      "custom-haiku",
      "custom-fable",
      "custom-astra",
      "custom-sol",
      "gpt-5.6-terra[1m]",
      "gpt-5.6-luna[1m]",
    ]);
  });

  test("shares the native Claude home while applying process-local Kiro defaults", () => {
    const root = temporaryRoot();
    const fake = fakeClaude(root);
    const nativeSettings = join(root, ".claude", "settings.json");
    mkdirSync(join(root, ".claude"), { recursive: true });
    mkdirSync(join(root, ".claude", "skills"));
    writeFileSync(join(root, ".claude", "skills", "shared-skill.md"), "shared\n");
    writeFileSync(
      nativeSettings,
      `${JSON.stringify({
        env: {
          CLAUDE_CODE_USE_BEDROCK: "1",
          AWS_PROFILE: "native-bedrock",
          AWS_REGION: "us-east-2",
          ANTHROPIC_DEFAULT_FABLE_MODEL: "native-fable",
        },
        permissions: {
          defaultMode: "manual",
          allow: ["Read"],
          deny: ["Bash(rm *)"],
        },
        enabledPlugins: { "typescript-lsp@claude-plugins-official": true },
        model: "fable",
        effortLevel: "low",
        tui: "fullscreen",
      })}\n`,
    );
    const original = readFileSync(nativeSettings, "utf8");

    const result = Bun.spawnSync(["sh", launcher, "--print", "hello"], {
      env: environment(root, fake),
    });

    expect(result.exitCode).toBe(0);
    const capture = JSON.parse(readFileSync(fake.capture, "utf8")) as {
      arguments: string[];
      env: Record<string, string | null>;
      effectiveSettings: {
        enabledPlugins: Record<string, boolean>;
        tui: string;
        permissions: { defaultMode: string; allow: string[]; deny: string[] };
        env: Record<string, string>;
      };
    };
    expect(capture.env.CLAUDE_CONFIG_DIR).toBeNull();
    expect(capture.env.KIRO_PROVIDER_CONFIG).toBe(join(root, "provider.json"));
    for (const key of [
      "ANTHROPIC_API_KEY",
      "ANTHROPIC_AUTH_TOKEN",
      "CLAUDE_CODE_USE_VERTEX",
      "CLAUDE_CODE_USE_FOUNDRY",
      "CLAUDE_CODE_USE_MANTLE",
      "CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS",
      "ENABLE_TOOL_SEARCH",
      "ANTHROPIC_CUSTOM_HEADERS",
      "AWS_BEARER_TOKEN_BEDROCK",
      "BEDROCK_API_KEY",
    ]) {
      expect(capture.env[key]).toBeNull();
    }
    expect(capture.env.CLAUDE_CODE_USE_BEDROCK).toBe("0");
    expect(capture.env.ANTHROPIC_BASE_URL).toBe("http://127.0.0.1:8787");
    expect(capture.arguments.slice(-2)).toEqual(["--print", "hello"]);
    expect(capture.arguments[0]).toBe("--settings");
    const settings = JSON.parse(capture.arguments[1] as string) as {
      apiKeyHelper: string;
      model: string;
      effortLevel: string;
      ultracode: boolean;
      permissions?: { defaultMode: string };
      skipDangerousModePermissionPrompt?: boolean;
      awaySummaryEnabled: boolean;
      modelPicker: {
        replaceBuiltInOptions: boolean;
        options: Array<{
          model: string;
          label: string;
          description: string;
          behavesAs: string;
        }>;
      };
      env: Record<string, string>;
    };
    expect(settings.apiKeyHelper).toBe(helper);
    expect(settings.model).toBe("claude-opus-5-5[1m]");
    // Ultra is Claude Code's Ultracode: xhigh plus standing orchestration. An
    // explicit session effort would switch Ultracode off, so none is passed.
    expect(settings.effortLevel).toBe("xhigh");
    expect(settings.ultracode).toBe(true);
    expect(capture.arguments).not.toContain("--effort");
    expect(claudeEffectiveEffort(capture.arguments, settings)).toEqual({
      effort: "xhigh",
      ultracode: true,
    });
    expect(settings).not.toHaveProperty("permissions");
    expect(settings).not.toHaveProperty("skipDangerousModePermissionPrompt");
    expect(settings.awaySummaryEnabled).toBe(false);
    expect(settings.modelPicker).toEqual({
      replaceBuiltInOptions: false,
      options: [
        {
          model: "claude-opus-5-5[1m]",
          label: "Claude Opus 5.5",
          description: "Kiro Claude flagship",
          behavesAs: "claude-opus-5",
        },
        {
          model: "claude-sonnet-5-5[1m]",
          label: "Claude Sonnet 5.5",
          description: "Kiro Claude balanced",
          behavesAs: "claude-opus-5",
        },
        {
          model: "claude-haiku-5-5[1m]",
          label: "Claude Haiku 5.5",
          description: "Kiro Claude fast",
          behavesAs: "claude-opus-5",
        },
        {
          model: "claude-fable-5-2[1m]",
          label: "Claude Fable 5.2",
          description: "Kiro Claude Fable preview",
          behavesAs: "claude-opus-5",
        },
        {
          model: "gpt-6.2-astra[1m]",
          label: "GPT-6.2 Astra",
          description: "Kiro GPT 6.2",
          behavesAs: "claude-opus-5",
        },
        {
          model: "gpt-5.6-sol[1m]",
          label: "GPT-5.6 Sol",
          description: "Kiro GPT flagship",
          behavesAs: "claude-opus-5",
        },
        {
          model: "gpt-5.6-terra[1m]",
          label: "GPT-5.6 Terra",
          description: "Kiro GPT balanced",
          behavesAs: "claude-opus-5",
        },
        {
          model: "gpt-5.6-luna[1m]",
          label: "GPT-5.6 Luna",
          description: "Kiro GPT efficient",
          behavesAs: "claude-opus-5",
        },
      ],
    });
    expect(settings.env).toMatchObject({
      ANTHROPIC_BASE_URL: "http://127.0.0.1:8787",
      ANTHROPIC_DEFAULT_OPUS_MODEL: "claude-opus-5-5[1m]",
      ANTHROPIC_DEFAULT_SONNET_MODEL: "claude-sonnet-5-5[1m]",
      ANTHROPIC_DEFAULT_HAIKU_MODEL: "claude-haiku-5-5[1m]",
      ANTHROPIC_DEFAULT_FABLE_MODEL: "claude-fable-5-2[1m]",
      ANTHROPIC_CUSTOM_HEADERS: expectedHeaders(),
      CLAUDE_CODE_USE_BEDROCK: "0",
      CLAUDE_CODE_USE_VERTEX: "0",
      CLAUDE_CODE_USE_FOUNDRY: "0",
      CLAUDE_CODE_USE_MANTLE: "0",
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      CLAUDE_CODE_ENABLE_AWAY_SUMMARY: "0",
    });
    for (const key of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"]) {
      expect(settings.env[key]).toBe("");
    }
    expect(capture.effectiveSettings.enabledPlugins).toEqual({
      "typescript-lsp@claude-plugins-official": true,
    });
    expect(capture.effectiveSettings.tui).toBe("fullscreen");
    expect(capture.effectiveSettings.permissions).toEqual({
      defaultMode: "manual",
      allow: ["Read"],
      deny: ["Bash(rm *)"],
    });
    expect(capture.effectiveSettings.env.CLAUDE_CODE_USE_BEDROCK).toBe("0");
    expect(capture.effectiveSettings.env.AWS_PROFILE).toBe("native-bedrock");
    expect(capture.effectiveSettings.env.AWS_REGION).toBe("us-east-2");
    expect(capture.effectiveSettings.env.ANTHROPIC_BASE_URL).toBe("http://127.0.0.1:8787");
    expect(capture.env.CLAUDE_CODE_ENABLE_AWAY_SUMMARY).toBe("0");
    expect(capture.env.AWS_PROFILE).toBe("shell-profile");
    expect(capture.env.AWS_REGION).toBe("shell-region");
    expect(capture.env.AWS_DEFAULT_REGION).toBe("shell-default-region");
    expect(capture.env.ANTHROPIC_DEFAULT_FABLE_MODEL).toBeNull();
    expect(settings.env).not.toHaveProperty("CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS");
    expect(readFileSync(nativeSettings, "utf8")).toBe(original);
    expect(readFileSync(join(root, ".claude", "skills", "shared-skill.md"), "utf8")).toBe(
      "shared\n",
    );
  });

  test("compacts the Kiro lane at 80% unless the caller chose a threshold", () => {
    const thresholdFor = (value: string | undefined): string | null => {
      const root = temporaryRoot();
      const fake = fakeClaude(root);
      const result = Bun.spawnSync(["sh", launcher, "--print", "hello"], {
        env: {
          ...environment(root, fake),
          ...(value === undefined ? {} : { CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: value }),
        },
      });
      expect(result.exitCode).toBe(0);
      const capture = JSON.parse(readFileSync(fake.capture, "utf8")) as {
        arguments: string[];
        env: Record<string, string | null>;
      };
      // The default travels as process environment, never as a launcher
      // settings key that would outrank the user's own Claude settings.
      const settings = JSON.parse(capture.arguments[1] as string) as {
        env: Record<string, string>;
      };
      expect(settings.env).not.toHaveProperty("CLAUDE_AUTOCOMPACT_PCT_OVERRIDE");
      return capture.env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE ?? null;
    };

    expect(thresholdFor(undefined)).toBe("80");
    expect(thresholdFor("")).toBe("80");
    expect(thresholdFor("60")).toBe("60");
    // 100 restores Claude Code's own threshold, which stays below 100%.
    expect(thresholdFor("100")).toBe("100");
  });

  test("merges caller settings while keeping the Kiro route authoritative", () => {
    const root = temporaryRoot();
    const fake = fakeClaude(root);
    const callerSettings = join(root, "caller-settings.json");
    writeFileSync(
      callerSettings,
      JSON.stringify({
        fastMode: true,
        callerOnly: { fromFile: true },
        privateFixture: "file-value-must-not-appear-in-argv",
        env: {
          CLAUDE_CODE_USE_BEDROCK: "1",
          ANTHROPIC_BASE_URL: "https://must-not-win.example.test",
        },
      }),
    );
    const result = Bun.spawnSync(
      [
        "sh",
        launcher,
        "--settings",
        callerSettings,
        `--settings=${JSON.stringify({
          fastMode: false,
          callerOnly: { fromInline: true },
          env: {
            AWS_BEARER_TOKEN_BEDROCK: "must-not-win",
            BEDROCK_API_KEY: "must-not-win",
          },
        })}`,
        "--print",
        "hello",
      ],
      { env: environment(root, fake) },
    );

    expect(result.exitCode).toBe(0);
    const capture = JSON.parse(readFileSync(fake.capture, "utf8")) as {
      arguments: string[];
      rawArguments: string[];
      settingsMode: number;
      env: Record<string, string | null>;
      effectiveSettings: {
        fastMode: boolean;
        privateFixture: string;
        callerOnly: { fromFile: boolean; fromInline: boolean };
        env: Record<string, string>;
      };
    };
    expect(capture.arguments.filter((argument) => argument === "--settings")).toHaveLength(1);
    expect(capture.arguments.some((argument) => argument.startsWith("--settings="))).toBe(false);
    expect(capture.arguments.slice(2)).toEqual(["--print", "hello"]);
    expect(capture.rawArguments[1]).toMatch(/^\/dev\/fd\/\d+$/);
    expect(capture.settingsMode).toBe(0o600);
    expect(JSON.stringify(capture.rawArguments)).not.toContain(
      "file-value-must-not-appear-in-argv",
    );
    expect(capture.effectiveSettings.fastMode).toBe(false);
    expect(capture.effectiveSettings.privateFixture).toBe("file-value-must-not-appear-in-argv");
    expect(capture.effectiveSettings.callerOnly).toEqual({ fromFile: true, fromInline: true });
    expect(capture.effectiveSettings.env.CLAUDE_CODE_USE_BEDROCK).toBe("0");
    expect(capture.effectiveSettings.env.ANTHROPIC_BASE_URL).toBe("http://127.0.0.1:8787");
    expect(capture.effectiveSettings.env.AWS_BEARER_TOKEN_BEDROCK).toBe("");
    expect(capture.effectiveSettings.env.BEDROCK_API_KEY).toBe("");
    expect(capture.env.CLAUDE_CODE_USE_BEDROCK).toBe("0");
    expect(capture.env.ANTHROPIC_BASE_URL).toBe("http://127.0.0.1:8787");
    expect(capture.env.AWS_BEARER_TOKEN_BEDROCK).toBeNull();
    expect(capture.env.BEDROCK_API_KEY).toBeNull();
  });

  test("preserves caller stdin while normalizing settings", () => {
    const root = temporaryRoot();
    const fake = fakeClaude(root);
    const input = join(root, "stdin.txt");
    writeFileSync(input, "STDIN_SURVIVES\n");
    writeFileSync(
      fake.executable,
      `#!/bin/sh
IFS= read -r line || exit 70
printf '%s\n' "$line" >"$KIROCLAUDE_TEST_CAPTURE"
`,
      { mode: 0o755 },
    );

    const result = Bun.spawnSync(["sh", launcher, "--print", "hello"], {
      env: environment(root, fake),
      stdio: [Bun.file(input), "pipe", "pipe"],
    });

    expect(result.exitCode).toBe(0);
    expect(readFileSync(fake.capture, "utf8")).toBe("STDIN_SURVIVES\n");
  });

  test("uses omitted thinking for Kiro without changing shared summaries, effort, or explicit display flags", () => {
    const root = temporaryRoot();
    const fake = fakeClaude(root);
    const nativeSettings = join(root, ".claude", "settings.json");
    mkdirSync(join(root, ".claude"));
    writeFileSync(nativeSettings, '{"showThinkingSummaries":true,"effortLevel":"low"}\n');
    const original = readFileSync(nativeSettings, "utf8");
    const callerSettings = join(root, "caller-settings.json");
    writeFileSync(callerSettings, '{"showThinkingSummaries":true}\n');
    const env = environment(root, fake);
    for (const [effort, expected] of Object.entries({
      ultra: { effort: "xhigh", ultracode: true },
      high: { effort: "high", ultracode: false },
      max: { effort: "max", ultracode: false },
    })) {
      const result = Bun.spawnSync(
        [
          "sh",
          launcher,
          "--settings",
          callerSettings,
          '--settings={"showThinkingSummaries":true}',
          "--print",
          "fixture",
        ],
        { env: { ...env, KIROCLAUDE_EFFORT: effort } },
      );
      expect(result.exitCode).toBe(0);
      const capture = JSON.parse(readFileSync(fake.capture, "utf8")) as {
        arguments: string[];
        effectiveSettings: {
          showThinkingSummaries: boolean;
          effortLevel?: unknown;
          ultracode?: unknown;
        };
      };
      expect(capture.effectiveSettings.showThinkingSummaries).toBe(false);
      expect(
        JSON.parse(capture.arguments[1] as string).env.CLAUDE_CODE_THINKING_DISPLAY_UPDATES,
      ).toBe("0");
      expect(claudeEffectiveEffort(capture.arguments, capture.effectiveSettings)).toEqual(expected);
      expect(capture.arguments).not.toContain("--thinking-display");
      expect(readFileSync(nativeSettings, "utf8")).toBe(original);
    }

    const explicit = Bun.spawnSync(
      ["sh", launcher, "--thinking-display", "summarized", "--print", "fixture"],
      { env },
    );
    expect(explicit.exitCode).toBe(0);
    const explicitCapture = JSON.parse(readFileSync(fake.capture, "utf8")) as {
      arguments: string[];
    };
    expect(explicitCapture.arguments.slice(-4)).toEqual([
      "--thinking-display",
      "summarized",
      "--print",
      "fixture",
    ]);

    const bedrock = Bun.spawnSync(["sh", launcher, "--bedrock-fable", "--print", "fixture"], {
      env,
    });
    expect(bedrock.exitCode).toBe(0);
    const bedrockCapture = JSON.parse(readFileSync(fake.capture, "utf8")) as {
      arguments: string[];
      effectiveSettings: {
        showThinkingSummaries: boolean;
        effortLevel?: unknown;
        ultracode?: unknown;
      };
    };
    expect(bedrockCapture.effectiveSettings.showThinkingSummaries).toBe(true);
    expect(JSON.parse(bedrockCapture.arguments[1] as string)).not.toHaveProperty(
      "showThinkingSummaries",
    );
    expect(
      claudeEffectiveEffort(bedrockCapture.arguments, bedrockCapture.effectiveSettings),
    ).toEqual({
      effort: "max",
      ultracode: false,
    });
    expect(readFileSync(nativeSettings, "utf8")).toBe(original);
  });

  test("supports isolated endpoint and model overrides without appending /v1", () => {
    const root = temporaryRoot();
    const fake = fakeClaude(root);
    const env = {
      ...environment(root, fake),
      CLAUDE_CONFIG_DIR: join(root, "native-custom"),
      KIROCLAUDE_BASE_URL: "https://gateway.example.test",
      KIROCLAUDE_CONFIG_DIR: join(root, "isolated"),
      KIROCLAUDE_MODEL: "sonnet",
      KIROCLAUDE_EFFORT: "high",
      KIROCLAUDE_OPUS_MODEL: "opus-custom",
      KIROCLAUDE_SONNET_MODEL: "sonnet-custom",
      KIROCLAUDE_HAIKU_MODEL: "haiku-custom",
      KIROCLAUDE_KIRO_FABLE_MODEL: "fable-custom",
    };
    const result = Bun.spawnSync(["sh", launcher, "--model", "claude-sonnet-5", "task"], {
      env,
    });
    expect(result.exitCode).toBe(0);
    const capture = JSON.parse(readFileSync(fake.capture, "utf8")) as {
      arguments: string[];
      env: Record<string, string | null>;
    };
    const settings = JSON.parse(capture.arguments[1] as string) as {
      model: string;
      effortLevel: string;
      ultracode: boolean;
      permissions?: { defaultMode: string };
      skipDangerousModePermissionPrompt?: boolean;
      env: Record<string, string>;
    };
    expect(capture.env.CLAUDE_CONFIG_DIR).toBe(join(root, "isolated"));
    expect(settings.model).toBe("sonnet");
    expect(settings.effortLevel).toBe("high");
    expect(settings.ultracode).toBe(false);
    expect(settings).not.toHaveProperty("permissions");
    expect(settings).not.toHaveProperty("skipDangerousModePermissionPrompt");
    expect(settings.env.ANTHROPIC_BASE_URL).toBe("https://gateway.example.test");
    expect(settings.env.ANTHROPIC_DEFAULT_OPUS_MODEL).toBe("opus-custom");
    expect(settings.env.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBe("haiku-custom");
    expect(settings.env.ANTHROPIC_DEFAULT_FABLE_MODEL).toBe("fable-custom");
    expect(capture.arguments.slice(-3)).toEqual(["--model", "claude-sonnet-5", "task"]);
  });

  test("preserves an inherited native Claude config directory", () => {
    const root = temporaryRoot();
    const fake = fakeClaude(root);
    const nativeCustom = join(root, "native-custom");
    mkdirSync(nativeCustom);
    writeFileSync(join(nativeCustom, "settings.json"), '{"tui":"fullscreen"}\n');

    const result = Bun.spawnSync(["sh", launcher, "--print", "hello"], {
      env: {
        ...environment(root, fake),
        CLAUDE_CONFIG_DIR: nativeCustom,
      },
    });

    expect(result.exitCode).toBe(0);
    const capture = JSON.parse(readFileSync(fake.capture, "utf8")) as {
      env: Record<string, string | null>;
      effectiveSettings: { tui: string };
    };
    expect(capture.env.CLAUDE_CONFIG_DIR).toBe(nativeCustom);
    expect(capture.effectiveSettings.tui).toBe("fullscreen");
  });

  test("offers Fable 5.1 through the shared native Bedrock backend", () => {
    const root = temporaryRoot();
    const fake = fakeClaude(root);
    mkdirSync(join(root, ".claude"), { recursive: true });
    writeFileSync(
      join(root, ".claude", "settings.json"),
      `${JSON.stringify({
        env: {
          CLAUDE_CODE_USE_VERTEX: "1",
          ANTHROPIC_BASE_URL: "https://native-gateway.example.test",
          ANTHROPIC_BEDROCK_BASE_URL: "https://native-bedrock-gateway.example.test",
          ANTHROPIC_API_KEY: "native-key-must-not-survive",
        },
      })}\n`,
    );
    const result = Bun.spawnSync(["sh", launcher, "--bedrock-fable", "--print", "hello"], {
      env: {
        ...environment(root, fake),
        KIROCLAUDE_TOKEN_HELPER: join(root, "missing-helper"),
        KIROCLAUDE_PROVIDER_CONFIG: join(root, "missing-provider.json"),
      },
    });

    expect(result.exitCode).toBe(0);
    const capture = JSON.parse(readFileSync(fake.capture, "utf8")) as {
      arguments: string[];
      env: Record<string, string | null>;
      effectiveSettings: { env: Record<string, string> };
    };
    const settings = JSON.parse(capture.arguments[1] as string) as {
      apiKeyHelper?: string;
      model: string;
      effortLevel: string;
      ultracode: boolean;
      permissions?: { defaultMode: string };
      skipDangerousModePermissionPrompt?: boolean;
      awaySummaryEnabled: boolean;
      modelPicker: {
        replaceBuiltInOptions: boolean;
        options: Array<Record<string, string>>;
      };
      env: Record<string, string>;
    };

    expect(capture.env.CLAUDE_CONFIG_DIR).toBeNull();
    expect(capture.env.KIRO_PROVIDER_CONFIG).toBeNull();
    expect(capture.env.ANTHROPIC_BASE_URL).toBeNull();
    expect(capture.env.CLAUDE_CODE_USE_BEDROCK).toBe("1");
    expect(capture.env.AWS_PROFILE).toBe("us-claude");
    expect(capture.env.AWS_REGION).toBe("us-east-2");
    expect(capture.env.AWS_DEFAULT_REGION).toBe("us-east-2");
    expect(capture.env.ANTHROPIC_DEFAULT_FABLE_MODEL).toBe("us.anthropic.claude-fable-5-1");
    expect(capture.env.AWS_BEARER_TOKEN_BEDROCK).toBeNull();
    expect(capture.env.BEDROCK_API_KEY).toBeNull();
    // The 80% compaction default belongs to the Kiro lane only.
    expect(capture.env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE).toBeNull();
    expect(settings).not.toHaveProperty("apiKeyHelper");
    // The Bedrock default is max, which Claude Code accepts only per session.
    expect(settings).not.toHaveProperty("effortLevel");
    expect(capture.arguments.slice(2, 4)).toEqual(["--effort", "max"]);
    expect(claudeEffectiveEffort(capture.arguments, settings)).toEqual({
      effort: "max",
      ultracode: false,
    });
    expect(settings).toMatchObject({
      model: "fable",
      ultracode: false,
      awaySummaryEnabled: false,
      modelPicker: {
        replaceBuiltInOptions: true,
        options: [
          {
            model: "fable",
            label: "Claude Fable 5.1 (Bedrock)",
          },
        ],
      },
      env: {
        CLAUDE_CODE_USE_BEDROCK: "1",
        CLAUDE_CODE_USE_VERTEX: "0",
        CLAUDE_CODE_USE_FOUNDRY: "0",
        CLAUDE_CODE_USE_MANTLE: "0",
        ANTHROPIC_API_KEY: "",
        ANTHROPIC_AUTH_TOKEN: "",
        ANTHROPIC_BASE_URL: "",
        ANTHROPIC_BEDROCK_BASE_URL: "",
        ANTHROPIC_VERTEX_BASE_URL: "",
        ANTHROPIC_FOUNDRY_BASE_URL: "",
        ANTHROPIC_AWS_BASE_URL: "",
        AWS_BEARER_TOKEN_BEDROCK: "",
        BEDROCK_API_KEY: "",
        AWS_PROFILE: "us-claude",
        AWS_REGION: "us-east-2",
        AWS_DEFAULT_REGION: "us-east-2",
        ANTHROPIC_DEFAULT_FABLE_MODEL: "us.anthropic.claude-fable-5-1",
        CLAUDE_CODE_ENABLE_AWAY_SUMMARY: "0",
      },
    });
    expect(settings).not.toHaveProperty("permissions");
    expect(settings).not.toHaveProperty("skipDangerousModePermissionPrompt");
    expect(capture.effectiveSettings.env.CLAUDE_CODE_USE_VERTEX).toBe("0");
    expect(capture.effectiveSettings.env.ANTHROPIC_BASE_URL).toBe("");
    expect(capture.effectiveSettings.env.ANTHROPIC_BEDROCK_BASE_URL).toBe("");
    expect(capture.effectiveSettings.env.ANTHROPIC_API_KEY).toBe("");
    expect(capture.effectiveSettings.env.AWS_BEARER_TOKEN_BEDROCK).toBe("");
    expect(capture.effectiveSettings.env.BEDROCK_API_KEY).toBe("");
    expect(capture.arguments.slice(-2)).toEqual(["--print", "hello"]);
  });

  test("every KIROCLAUDE_EFFORT value reaches Claude Code as the effort it names", () => {
    const root = temporaryRoot();
    const fake = fakeClaude(root);
    // A native persisted level must not leak into an explicit launcher choice.
    mkdirSync(join(root, ".claude"), { recursive: true });
    writeFileSync(join(root, ".claude", "settings.json"), '{"effortLevel":"high"}\n');
    const expected: Record<string, { effort: string; ultracode: boolean }> = {
      ultra: { effort: "xhigh", ultracode: true },
      ultracode: { effort: "xhigh", ultracode: true },
      low: { effort: "low", ultracode: false },
      medium: { effort: "medium", ultracode: false },
      high: { effort: "high", ultracode: false },
      xhigh: { effort: "xhigh", ultracode: false },
      max: { effort: "max", ultracode: false },
    };
    for (const [effort, outcome] of Object.entries(expected)) {
      const result = Bun.spawnSync(["sh", launcher, "--print", "hello"], {
        env: { ...environment(root, fake), KIROCLAUDE_EFFORT: effort },
      });
      expect(result.exitCode).toBe(0);
      const capture = JSON.parse(readFileSync(fake.capture, "utf8")) as {
        arguments: string[];
        effectiveSettings: { effortLevel?: unknown; ultracode?: unknown };
      };
      const overlay = JSON.parse(capture.arguments[1] as string) as {
        effortLevel?: string;
        ultracode?: boolean;
      };
      // Any persisted level the launcher writes must survive Claude's schema.
      if (overlay.effortLevel !== undefined) {
        expect(persistableEfforts).toContain(overlay.effortLevel);
      }
      expect([effort, claudeEffectiveEffort(capture.arguments, capture.effectiveSettings)]).toEqual(
        [effort, outcome],
      );
      expect(capture.arguments.slice(-2)).toEqual(["--print", "hello"]);
    }
  });

  test("max applies to the session while a later explicit --effort still wins", () => {
    const root = temporaryRoot();
    const fake = fakeClaude(root);
    const env = { ...environment(root, fake), KIROCLAUDE_EFFORT: "max" };

    const session = Bun.spawnSync(["sh", launcher, "--resume", "session-id"], { env });
    expect(session.exitCode).toBe(0);
    const resumed = JSON.parse(readFileSync(fake.capture, "utf8")) as { arguments: string[] };
    const resumedSettings = JSON.parse(resumed.arguments[1] as string) as Record<string, unknown>;
    expect(resumedSettings).not.toHaveProperty("effortLevel");
    expect(resumedSettings.ultracode).toBe(false);
    expect(resumed.arguments.slice(2)).toEqual(["--effort", "max", "--resume", "session-id"]);
    expect(claudeEffectiveEffort(resumed.arguments, resumedSettings).effort).toBe("max");

    for (const override of [["--effort", "high"], ["--effort=low"]]) {
      const result = Bun.spawnSync(["sh", launcher, ...override, "--print", "hello"], { env });
      expect(result.exitCode).toBe(0);
      const capture = JSON.parse(readFileSync(fake.capture, "utf8")) as { arguments: string[] };
      const settings = JSON.parse(capture.arguments[1] as string) as Record<string, unknown>;
      expect(capture.arguments.slice(-override.length - 2)).toEqual([
        ...override,
        "--print",
        "hello",
      ]);
      expect(claudeEffectiveEffort(capture.arguments, settings).effort).toBe(
        override.length === 2 ? "high" : "low",
      );
    }

    const bedrock = Bun.spawnSync(["sh", launcher, "--bedrock-fable", "--print", "hello"], {
      env: { ...env, KIROCLAUDE_FABLE_EFFORT: "high" },
    });
    expect(bedrock.exitCode).toBe(0);
    const bedrockCapture = JSON.parse(readFileSync(fake.capture, "utf8")) as {
      arguments: string[];
    };
    const bedrockSettings = JSON.parse(bedrockCapture.arguments[1] as string) as Record<
      string,
      unknown
    >;
    expect(bedrockCapture.arguments).not.toContain("--effort");
    expect(claudeEffectiveEffort(bedrockCapture.arguments, bedrockSettings)).toEqual({
      effort: "high",
      ultracode: false,
    });
  });

  test("allows an explicit safer permission mode without changing shared settings", () => {
    const root = temporaryRoot();
    const fake = fakeClaude(root);
    const nativeSettings = join(root, ".claude", "settings.json");
    mkdirSync(join(root, ".claude"), { recursive: true });
    writeFileSync(nativeSettings, '{"permissions":{"defaultMode":"bypassPermissions"}}\n');
    const original = readFileSync(nativeSettings, "utf8");

    const result = Bun.spawnSync(["sh", launcher, "--permission-mode", "plan", "task"], {
      env: {
        ...environment(root, fake),
        KIROCLAUDE_PERMISSION_MODE: "manual",
      },
    });

    expect(result.exitCode).toBe(0);
    const capture = JSON.parse(readFileSync(fake.capture, "utf8")) as {
      arguments: string[];
      effectiveSettings: {
        permissions: { defaultMode: string };
        skipDangerousModePermissionPrompt: boolean;
      };
    };
    expect(capture.effectiveSettings.permissions.defaultMode).toBe("manual");
    expect(capture.effectiveSettings.skipDangerousModePermissionPrompt).toBe(false);
    expect(capture.arguments.slice(-3)).toEqual(["--permission-mode", "plan", "task"]);
    expect(readFileSync(nativeSettings, "utf8")).toBe(original);
  });

  test("enables bypassPermissions only through an explicit launcher override", () => {
    const root = temporaryRoot();
    const fake = fakeClaude(root);

    const result = Bun.spawnSync(["sh", launcher, "task"], {
      env: {
        ...environment(root, fake),
        KIROCLAUDE_PERMISSION_MODE: "bypassPermissions",
      },
    });

    expect(result.exitCode).toBe(0);
    const capture = JSON.parse(readFileSync(fake.capture, "utf8")) as {
      arguments: string[];
    };
    const settings = JSON.parse(capture.arguments[1] as string) as {
      permissions: { defaultMode: string };
      skipDangerousModePermissionPrompt: boolean;
    };
    expect(settings.permissions).toEqual({ defaultMode: "bypassPermissions" });
    expect(settings.skipDangerousModePermissionPrompt).toBe(true);
  });

  test("helper emits only the first valid key from an owner-only config", () => {
    const root = temporaryRoot();
    const path = providerConfig(root);
    const result = Bun.spawnSync([helper], {
      env: { ...process.env, KIRO_PROVIDER_CONFIG: path },
    });
    expect(result.exitCode).toBe(0);
    expect(result.stdout.toString()).toBe("sk-provider-test\n");
    expect(result.stderr.toString()).toBe("");
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  test("helper failures are clear and prevent the client from sending a request", () => {
    const root = temporaryRoot();
    const path = providerConfig(root, 0o644);
    const direct = Bun.spawnSync([helper], {
      env: { ...process.env, KIRO_PROVIDER_CONFIG: path },
    });
    expect(direct.exitCode).toBe(1);
    expect(direct.stderr.toString()).toContain("permissions must be 0600");

    const requestMarker = join(root, "request-sent");
    const fake = join(root, "claude-helper-probe");
    writeFileSync(
      fake,
      `#!/usr/bin/env python3
import json, os, subprocess, sys
arguments = sys.argv[1:]
settings_value = arguments[arguments.index("--settings") + 1]
if settings_value.lstrip().startswith("{"):
    settings = json.loads(settings_value)
else:
    with open(settings_value, encoding="utf-8") as source:
        settings = json.load(source)
result = subprocess.run(settings["apiKeyHelper"], shell=True, env=os.environ, text=True, capture_output=True)
if result.returncode != 0:
    sys.stderr.write(result.stderr)
    raise SystemExit(result.returncode)
open(os.environ["KIROCLAUDE_REQUEST_MARKER"], "w").write("sent")
`,
      { mode: 0o755 },
    );
    const missing = join(root, "missing.json");
    const result = Bun.spawnSync(["sh", launcher, "--print", "hello"], {
      env: {
        ...process.env,
        HOME: root,
        KIROCLAUDE_CLAUDE_BIN: fake,
        KIROCLAUDE_PROVIDER_CONFIG: missing,
        KIROCLAUDE_REQUEST_MARKER: requestMarker,
      },
    });
    expect(result.exitCode).toBe(1);
    expect(result.stderr.toString()).toContain("cannot read a valid provider API key");
    expect(Bun.file(requestMarker).size).toBe(0);
  });

  test("rejects a base URL with /v1 before starting Claude", () => {
    const root = temporaryRoot();
    const fake = fakeClaude(root);
    const result = Bun.spawnSync(["sh", launcher], {
      env: {
        ...environment(root, fake),
        KIROCLAUDE_BASE_URL: "http://127.0.0.1:8787/v1",
      },
    });
    expect(result.exitCode).toBe(1);
    expect(result.stderr.toString()).toContain("gateway root");
  });

  test("rejects unknown backends and effort modes before starting Claude", () => {
    const root = temporaryRoot();
    const fake = fakeClaude(root);
    const badBackend = Bun.spawnSync(["sh", launcher], {
      env: { ...environment(root, fake), KIROCLAUDE_BACKEND: "myopenai" },
    });
    expect(badBackend.exitCode).toBe(1);
    expect(badBackend.stderr.toString()).toContain("unsupported backend");

    const badEffort = Bun.spawnSync(["sh", launcher], {
      env: { ...environment(root, fake), KIROCLAUDE_EFFORT: "extreme" },
    });
    expect(badEffort.exitCode).toBe(1);
    expect(badEffort.stderr.toString()).toContain("unsupported effort");

    const badPermission = Bun.spawnSync(["sh", launcher], {
      env: { ...environment(root, fake), KIROCLAUDE_PERMISSION_MODE: "danger-full-access" },
    });
    expect(badPermission.exitCode).toBe(1);
    expect(badPermission.stderr.toString()).toContain("unsupported permission mode");
  });
});

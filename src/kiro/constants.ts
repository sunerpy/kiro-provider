import { RegionSchema } from "./regions.js";
import type { KiroRegion } from "./types.js";

const VALID_REGIONS: readonly KiroRegion[] = RegionSchema.options;

export function isValidRegion(region: string): region is KiroRegion {
  return VALID_REGIONS.includes(region as KiroRegion);
}

export function normalizeRegion(region: string | undefined): KiroRegion {
  if (!region || !isValidRegion(region)) {
    return "us-east-1";
  }
  return region;
}

export function buildUrl(template: string, region: KiroRegion): string {
  const url = template.replace("{{region}}", region);

  try {
    new URL(url);
    return url;
  } catch {
    throw new Error(`Invalid URL generated: ${url}`);
  }
}

export function extractRegionFromArn(arn: string | undefined): KiroRegion | undefined {
  if (!arn) return undefined;
  const parts = arn.split(":");
  if (parts.length < 6) return undefined;
  if (parts[0] !== "arn") return undefined;
  const region = parts[3];
  if (typeof region !== "string" || !region) return undefined;
  return isValidRegion(region) ? (region as KiroRegion) : undefined;
}

export const KIRO_CONSTANTS = {
  REFRESH_URL: "https://prod.{{region}}.auth.desktop.kiro.dev/refreshToken",
  REFRESH_IDC_URL: "https://oidc.{{region}}.amazonaws.com/token",
  RUNTIME_ENDPOINT: "https://runtime.{{region}}.kiro.dev",
  USAGE_LIMITS_URL: "https://q.{{region}}.amazonaws.com/getUsageLimits",
  DEFAULT_REGION: "us-east-1" as KiroRegion,
  USER_AGENT: "KiroIDE",
  SDK_VERSION: "3.738.0",
  CHAT_TRIGGER_TYPE_MANUAL: "MANUAL",
  ORIGIN_AI_EDITOR: "AI_EDITOR",
};

export const MODEL_MAPPING: Record<string, string> = {
  // Claude Fable
  "claude-fable-5-1": "claude-fable-5.1",
  // 2026-11-26: the live management catalogs advertise the dotted wire ids
  // `claude-fable-5.2`, `claude-haiku-5.5` and `claude-sonnet-5.5`, and
  // GenerateAssistantResponse accepts those exact spellings
  // (docs/audits/claude-5-5-models-catalog-probe-2026-11-26.zh.md).
  "claude-fable-5-2": "claude-fable-5.2",
  // Claude Haiku
  "claude-haiku-4-5": "claude-haiku-4.5",
  "claude-haiku-4-5-thinking": "claude-haiku-4.5",
  "claude-haiku-5-5": "claude-haiku-5.5",
  "claude-haiku-5-5-thinking": "claude-haiku-5.5",
  // Claude Sonnet
  "claude-sonnet-4": "claude-sonnet-4",
  "claude-sonnet-4-5": "claude-sonnet-4.5",
  "claude-sonnet-4-5-thinking": "claude-sonnet-4.5",
  "claude-sonnet-4-5-1m": "claude-sonnet-4.5-1m",
  "claude-sonnet-4-5-1m-thinking": "claude-sonnet-4.5-1m",
  "claude-sonnet-4-6": "claude-sonnet-4.6",
  "claude-sonnet-4-6-thinking": "claude-sonnet-4.6",
  "claude-sonnet-4-6-1m": "claude-sonnet-4.6-1m",
  "claude-sonnet-4-6-1m-thinking": "claude-sonnet-4.6-1m",
  // Wire id has no dot suffix and no .0/-1m variants (probe-confirmed; those 400).
  "claude-sonnet-5": "claude-sonnet-5",
  "claude-sonnet-5-thinking": "claude-sonnet-5",
  // Sonnet 5.5 keeps the dotted minor version even though plain Sonnet 5 does not.
  "claude-sonnet-5-5": "claude-sonnet-5.5",
  "claude-sonnet-5-5-thinking": "claude-sonnet-5.5",
  // Claude Opus
  "claude-opus-4-5": "claude-opus-4.5",
  "claude-opus-4-5-thinking": "claude-opus-4.5",
  "claude-opus-4-6": "claude-opus-4.6",
  "claude-opus-4-6-thinking": "claude-opus-4.6",
  "claude-opus-4-6-1m": "claude-opus-4.6-1m",
  "claude-opus-4-6-1m-thinking": "claude-opus-4.6-1m",
  "claude-opus-4-7": "claude-opus-4.7",
  "claude-opus-4-7-thinking": "claude-opus-4.7",
  "claude-opus-4-8": "claude-opus-4.8",
  "claude-opus-4-8-thinking": "claude-opus-4.8",
  // Wire id has no dot suffix (probe-confirmed against the live API).
  "claude-opus-5": "claude-opus-5",
  "claude-opus-5-thinking": "claude-opus-5",
  // Opus 5.5 keeps the dotted minor version even though plain Opus 5 does not
  // (2026-09-26: the live management catalog advertises `claude-opus-5.5`, and
  // GenerateAssistantResponse accepts that exact spelling).
  "claude-opus-5-5": "claude-opus-5.5",
  "claude-opus-5-5-thinking": "claude-opus-5.5",
  // Auto
  auto: "auto",
  // Open weight models
  "deepseek-3.2": "deepseek-3.2",
  "glm-5": "glm-5",
  "kimi-k3": "kimi-k3",
  "minimax-m2.5": "minimax-m2.5",
  "minimax-m2.1": "minimax-m2.1",
  "qwen3-coder-next": "qwen3-coder-next",
  "gpt-6.2-astra": "gpt-6.2-astra",
  // OpenAI GPT 5.6 — probe-confirmed (200, us-east-1); other naming guesses 400.
  // Effort variants (-low..-max) are parsed by resolveModelVariant, not mapped here.
  "gpt-5.6-sol": "gpt-5.6-sol",
  "gpt-5.6-terra": "gpt-5.6-terra",
  "gpt-5.6-luna": "gpt-5.6-luna",
  // Legacy / internal mappings kept for backwards compatibility
  "claude-3-7-sonnet": "CLAUDE_3_7_SONNET_20250219_V1_0",
  "nova-swe": "AGI_NOVA_SWE_V1_5",
  "gpt-oss-120b": "OPENAI_GPT_OSS_120B_1_0",
  "minimax-m2": "MINIMAX_MINIMAX_M2",
  "kimi-k2-thinking": "MOONSHOT_KIMI_K2_THINKING",
};

export const SUPPORTED_MODELS = Object.keys(MODEL_MAPPING);

// SSOT for static context limits, keyed by BASE model id (effort/thinking suffix
// stripped). MODEL_CATALOG in model-catalog.ts advertises these through
// getModelContextLimit, and models.ts uses the same lookup for request-side
// accounting, so the two cannot drift. A live per-account catalog snapshot
// overrides both when dynamic_model_catalog is enabled.
export const DEFAULT_MODEL_CONTEXT_LIMIT = 200000;

// Live KiroRuntime probes on 2026-09-06 established a 1,000,000-token total
// window for GPT 5.6 Sol: at most 872,000 prompt tokens plus 128,000 output
// tokens. Terra and Luna intentionally share the same family limits by product
// policy. The management catalog still reports its older 272,000 input limit.
export const GPT_56_PROMPT_TOKEN_LIMIT = 872000;
export const GPT_56_OUTPUT_TOKEN_LIMIT = 128000;
export const GPT_56_TOTAL_CONTEXT_LIMIT = GPT_56_PROMPT_TOKEN_LIMIT + GPT_56_OUTPUT_TOKEN_LIMIT;

export const MODEL_CONTEXT_LIMITS: Record<string, number> = {
  auto: 200000,
  "claude-fable-5-1": 1000000,
  "claude-fable-5-2": 1000000,
  "claude-haiku-4-5": 200000,
  "claude-haiku-5-5": 1000000,
  "claude-sonnet-4": 200000,
  "claude-sonnet-4-5": 200000,
  "claude-sonnet-4-5-1m": 1000000,
  "claude-sonnet-4-6": 1000000,
  "claude-sonnet-4-6-1m": 1000000,
  "claude-sonnet-5": 1000000,
  "claude-sonnet-5-5": 1000000,
  "claude-opus-4-5": 200000,
  "claude-opus-4-6": 1000000,
  "claude-opus-4-6-1m": 1000000,
  "claude-opus-4-7": 1000000,
  "claude-opus-4-8": 1000000,
  "claude-opus-5": 1000000,
  "claude-opus-5-5": 1000000,
  "deepseek-3.2": 164000,
  "glm-5": 200000,
  "kimi-k3": 1000000,
  "minimax-m2.5": 196000,
  "minimax-m2.1": 196000,
  "qwen3-coder-next": 256000,
  "gpt-6.2-astra": 986000,
  "gpt-5.6-sol": GPT_56_PROMPT_TOKEN_LIMIT,
  "gpt-5.6-terra": GPT_56_PROMPT_TOKEN_LIMIT,
  "gpt-5.6-luna": GPT_56_PROMPT_TOKEN_LIMIT,
};

export function getModelContextLimit(baseModel: string): number {
  return MODEL_CONTEXT_LIMITS[baseModel] ?? DEFAULT_MODEL_CONTEXT_LIMIT;
}

export const KIRO_AUTH_SERVICE = {
  SSO_OIDC_ENDPOINT: "https://oidc.{{region}}.amazonaws.com",
  BUILDER_ID_START_URL: "https://view.awsapps.com/start",
  // Builder ID identities do not own a discoverable profile. Kiro CLI 2.27.1
  // and its 2.21.1 agent bundle were inspected on 2026-10-31: both use this
  // request-scoped service profile instead of ListAvailableProfiles, which
  // explicitly rejects Builder ID tokens.
  BUILDER_ID_PROFILE_ARN: "arn:aws:codewhisperer:us-east-1:638616132270:profile/AAAACCCCXXXX",
  SCOPES: [
    "codewhisperer:completions",
    "codewhisperer:analysis",
    "codewhisperer:conversations",
    "codewhisperer:transformations",
    "codewhisperer:taskassist",
  ],
};

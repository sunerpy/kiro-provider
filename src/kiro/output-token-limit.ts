import { resolveModelVariant } from "./models.js";

export const KIRO_OUTPUT_TOKEN_LIMIT_MIN = 1_024;
export const KIRO_OUTPUT_TOKEN_LIMIT_MAX = 128_000;

const PROBE_CONFIRMED_MAX_TOKENS_MODELS = new Set([
  "claude-fable-5.1",
  "claude-fable-5.2",
  "claude-sonnet-5",
  "claude-sonnet-5.5",
  "claude-haiku-5.5",
  "claude-opus-5",
  "claude-opus-5.5",
]);
const ADVISORY_ONLY_MAX_TOKENS_MODELS = new Set([
  "gpt-6.2-astra",
  "gpt-5.6-sol",
  "gpt-5.6-terra",
  "gpt-5.6-luna",
  // Its catalog forbids max_tokens; an isolated max-effort request without
  // that field completed successfully. Only the explicit advisory opt-in may
  // omit the requested limit; native output control stays fail-closed.
  "kimi-k3",
]);

export type OutputTokenLimitResult =
  | {
      readonly ok: true;
      readonly wireModel: string;
      readonly additionalModelRequestFields: Readonly<{ max_tokens: number }>;
    }
  | {
      readonly ok: false;
      readonly code: "unsupported_output_token_limit" | "invalid_output_token_limit";
      readonly message: string;
    };

/**
 * Whether a model is known to have no Kiro-native output-token field but can
 * still generate without one. Callers must explicitly opt into advisory mode;
 * this predicate never changes resolveOutputTokenLimit's fail-closed result.
 */
export function supportsAdvisoryOutputTokenLimit(model: string): boolean {
  try {
    return ADVISORY_ONLY_MAX_TOKENS_MODELS.has(resolveModelVariant(model).wireId);
  } catch {
    return false;
  }
}

/**
 * Return the exact Kiro-native projection proven by live probes.
 * Claude Sonnet 5 (2026-08-26), Claude Opus 5 (2026-08-27), Claude
 * Fable 5.1 (2026-09-16), and Claude Opus 5.5 (2026-09-26) accept max_tokens
 * from 1,024 through 128,000. Both Opus 5.5 bounds returned 200 and 128,001
 * was rejected with `must have a maximum value of 128000.0`, matching the
 * range its own additionalModelRequestFieldsSchema declared then
 * (docs/audits/opus-5-5-catalog-probe-2026-09-26.zh.md).
 * On 2026-11-26 the catalogs for Opus 5.5, Fable 5.2, Sonnet 5.5 and Haiku 5.5
 * declared 1,024 through 64,000, yet live requests with 1,024, 64,000, 64,001,
 * 128,000 and 128,001 all returned 200: Kiro no longer enforces the maximum.
 * The shared 128,000 bound is kept so existing clients are not newly rejected
 * (docs/audits/claude-5-5-models-catalog-probe-2026-11-26.zh.md).
 * GPT 5.6 rejected every tested standard spelling, so it remains fail-closed,
 * and `max_output_tokens` is rejected with REQUEST_BODY_INVALID on Opus 5 and
 * Opus 5.5 alike.
 */
export function resolveOutputTokenLimit(model: string, limit: number): OutputTokenLimitResult {
  let wireModel: string;
  try {
    wireModel = resolveModelVariant(model).wireId;
  } catch {
    return {
      ok: false,
      code: "unsupported_output_token_limit",
      message: `Output-token limiting is not available for unsupported model ${model}`,
    };
  }
  if (!PROBE_CONFIRMED_MAX_TOKENS_MODELS.has(wireModel)) {
    return {
      ok: false,
      code: "unsupported_output_token_limit",
      message: `Kiro has no probe-confirmed native output-token control for model ${model}`,
    };
  }
  if (
    !Number.isInteger(limit) ||
    limit < KIRO_OUTPUT_TOKEN_LIMIT_MIN ||
    limit > KIRO_OUTPUT_TOKEN_LIMIT_MAX
  ) {
    return {
      ok: false,
      code: "invalid_output_token_limit",
      message: `Kiro requires output-token limits for ${model} to be an integer from ${KIRO_OUTPUT_TOKEN_LIMIT_MIN} through ${KIRO_OUTPUT_TOKEN_LIMIT_MAX}`,
    };
  }
  return {
    ok: true,
    wireModel,
    additionalModelRequestFields: { max_tokens: limit },
  };
}

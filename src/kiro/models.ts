import { getModelContextLimit, MODEL_MAPPING, SUPPORTED_MODELS } from "./constants.js";
import type { Effort } from "./types.js";

const dynamicModelMapping = new Map<string, string>();
const GPT_56_MODEL = /^gpt-5\.6-(?:sol|terra|luna)(?:-|$)/;

function modelMapping(model: string): string | undefined {
  return MODEL_MAPPING[model] ?? dynamicModelMapping.get(model);
}

export function registerDynamicWireModels(modelIds: Iterable<string>): void {
  for (const modelId of modelIds) {
    const normalized = modelId.trim();
    if (normalized.length === 0) continue;
    dynamicModelMapping.set(normalized, normalized);
  }
}

export function clearDynamicModelRegistry(): void {
  dynamicModelMapping.clear();
}

export function isGpt56Model(model: string): boolean {
  return GPT_56_MODEL.test(model);
}

export function isAstraModel(model: string): boolean {
  return model.startsWith("gpt-6.2-astra") && stripModelSuffix(model) === "gpt-6.2-astra";
}

/** These Kiro models return signed ellipses and can sign after a tool call. */
export function usesGptReasoning(model: string): boolean {
  return isGpt56Model(model) || isAstraModel(model);
}

export function isKimiK3Model(model: string): boolean {
  try {
    return resolveModelVariant(model).wireId === "kimi-k3";
  } catch {
    return false;
  }
}

export function isGptReasoningPlaceholder(model: string, text: string): boolean {
  if (!usesGptReasoning(model)) return false;
  const normalized = text.trim();
  return normalized === "..." || normalized === "…";
}

export function couldStillBeGptReasoningPlaceholder(model: string, text: string): boolean {
  if (!usesGptReasoning(model)) return false;
  const normalized = text.trim();
  return (
    normalized === "" ||
    normalized === "." ||
    normalized === ".." ||
    normalized === "..." ||
    normalized === "…"
  );
}

export function isFable51Model(model: string): boolean {
  try {
    return resolveModelVariant(model).wireId === "claude-fable-5.1";
  } catch {
    return false;
  }
}

export function isFable52Model(model: string): boolean {
  try {
    return resolveModelVariant(model).wireId === "claude-fable-5.2";
  } catch {
    return false;
  }
}

export type ReasoningPrefixModel = "claude-fable-5-1" | "claude-fable-5-2" | "claude-opus-5-5";

/** Public audit label for models with bounded omitted-thinking Messages recovery. */
export function reasoningPrefixModel(model: string): ReasoningPrefixModel | undefined {
  try {
    switch (resolveModelVariant(model).wireId) {
      case "claude-fable-5.1":
        return "claude-fable-5-1";
      case "claude-fable-5.2":
        return "claude-fable-5-2";
      case "claude-opus-5.5":
        return "claude-opus-5-5";
    }
  } catch {
    // Unknown models have no validated prefix policy.
  }
  return undefined;
}

export function supportsReasoningPrefixOmission(model: string): boolean {
  return reasoningPrefixModel(model) !== undefined;
}

export function isKnownModel(model: string): boolean {
  try {
    resolveModelVariant(model);
    return true;
  } catch {
    return false;
  }
}

export function resolveKiroModel(model: string): string {
  const resolved = modelMapping(model);
  if (!resolved) {
    const supported = [...SUPPORTED_MODELS, ...dynamicModelMapping.keys()];
    throw new Error(`Unsupported model: ${model}. Supported models: ${supported.join(", ")}`);
  }
  return resolved;
}

export const VARIANT_BASE_ALLOWLIST = new Set<string>([
  "claude-fable-5-1",
  "claude-fable-5-2",
  "claude-opus-5-5",
  "claude-opus-5",
  "claude-opus-4-8",
  "claude-opus-4-7",
  "claude-sonnet-5",
  "claude-sonnet-5-5",
  "claude-sonnet-4-6",
  "claude-haiku-5-5",
  "gpt-6.2-astra",
  "gpt-5.6-sol",
  "gpt-5.6-terra",
  "gpt-5.6-luna",
]);

const EFFORT_SUFFIXES: readonly Effort[] = ["low", "medium", "high", "xhigh", "max"] as const;

export interface ResolvedModelVariant {
  wireId: string;
  effort?: Effort;
}

/**
 * Resolve a (possibly effort-variant) model id into its Kiro wire id plus an
 * optional parsed effort level.
 *
 * Parse rule (unambiguous, single source of truth):
 * An id is an effort variant ONLY IF it ends with `-<suffix>` for some suffix
 * in EFFORT_SUFFIXES AND the id with that `-<suffix>` removed is in
 * VARIANT_BASE_ALLOWLIST. In that case the wire id is derived SOLELY from the
 * base via MODEL_MAPPING and the effort SOLELY from the parsed suffix.
 *
 * This guarantees ids like `claude-opus-5-thinking`, `claude-sonnet-4-5-1m`,
 * and the plain bases (`claude-opus-5`) are NEVER parsed as effort variants.
 * Non-variant ids fall through to `resolveKiroModel` (existing behavior/throw)
 * with `effort` left undefined.
 */
export function resolveModelVariant(model: string): ResolvedModelVariant {
  for (const suffix of EFFORT_SUFFIXES) {
    const marker = `-${suffix}`;
    if (model.endsWith(marker)) {
      const base = model.slice(0, -marker.length);
      if (VARIANT_BASE_ALLOWLIST.has(base)) {
        return { wireId: resolveKiroModel(base), effort: suffix };
      }
    }
  }
  return { wireId: resolveKiroModel(model), effort: undefined };
}

export function stripModelSuffix(model: string): string {
  for (const suffix of EFFORT_SUFFIXES) {
    const marker = `-${suffix}`;
    if (model.endsWith(marker)) {
      const base = model.slice(0, -marker.length);
      if (VARIANT_BASE_ALLOWLIST.has(base)) {
        return base;
      }
    }
  }
  if (model.endsWith("-thinking")) {
    const base = model.slice(0, -"-thinking".length);
    if (modelMapping(base)) {
      return base;
    }
  }
  return model;
}

export function getContextWindowSize(model: string): number {
  return getModelContextLimit(stripModelSuffix(model));
}

/**
 * `GET /v1/models` handler.
 *
 * Returns both the standard OpenAI models-list envelope and the provider-owned
 * Codex model catalog envelope. Live per-account Kiro management data is used
 * when available; the checked-in catalog is the bounded last-resort fallback.
 * A listing never waits on upstream work: it answers from the catalog in hand
 * and revalidates that catalog in the background.
 */
import { auditLog } from "../../core/audit-log.js";
import type {
  PipelineAccountManager,
  PipelineModelCapabilities,
  PipelineQuotaRechecker,
  PipelineTokenRefresher,
} from "../../core/pipeline.js";
import { getDefaultEffort, getSupportedEffortLevels, supportsEffort } from "../../kiro/effort.js";
import { isQuotaExhausted } from "../../kiro/health.js";
import { MODEL_CATALOG, type ModelCatalogEntry } from "../../kiro/model-catalog.js";
import { stripModelSuffix } from "../../kiro/models.js";

const CATALOG_CREATED_AT = 1_700_000_000;
const REASONING_SUFFIX = /-(low|medium|high|xhigh|max)$/;

type CodexReasoningLevel = "low" | "medium" | "high" | "xhigh" | "max" | "ultra";

// Match Codex's Fable/Astra/Sol/Terra orchestration presets. Ultra is resolved by
// Codex to max for inference and proactive multi-agent mode, not sent to Kiro.
// Fable 5.2 succeeds Fable 5.1, which the 2026-11-26 catalogs no longer list.
const CODEX_ULTRA_WIRE_MODELS = new Set([
  "claude-fable-5.1",
  "claude-fable-5.2",
  "gpt-6.2-astra",
  "gpt-5.6-sol",
  "gpt-5.6-terra",
]);

function codexSupportsUltra(wireId: string): boolean {
  return CODEX_ULTRA_WIRE_MODELS.has(wireId);
}

function codexReasoningLevels(wireId: string): Array<{
  readonly effort: CodexReasoningLevel;
  readonly description: string;
}> {
  if (!supportsEffort(wireId)) return [];
  const efforts: readonly CodexReasoningLevel[] = getSupportedEffortLevels(wireId);
  const levels = efforts.map((effort) => ({
    effort,
    description: `${effort} reasoning effort`,
  }));
  if (codexSupportsUltra(wireId)) {
    levels.push({
      effort: "ultra",
      description: "Maximum reasoning with automatic task delegation",
    });
  }
  return levels;
}

function codexDefaultReasoningLevel(entry: ModelCatalogEntry): CodexReasoningLevel | null {
  if (!supportsEffort(entry.wireId)) return null;
  const suffix = REASONING_SUFFIX.exec(entry.id)?.[1];
  if (
    suffix === "low" ||
    suffix === "medium" ||
    suffix === "high" ||
    suffix === "xhigh" ||
    suffix === "max"
  ) {
    return suffix;
  }
  return getDefaultEffort(entry.wireId) ?? null;
}

function codexInputModalities(entry: ModelCatalogEntry): Array<"text" | "image"> {
  return entry.modalities.input.includes("image") ? ["text", "image"] : ["text"];
}

function codexModel(
  entry: ModelCatalogEntry,
  index: number,
  catalogSize: number,
): Readonly<Record<string, unknown>> {
  return {
    slug: entry.id,
    display_name: entry.name,
    description: entry.description ?? null,
    default_reasoning_level: codexDefaultReasoningLevel(entry),
    supported_reasoning_levels: codexReasoningLevels(entry.wireId),
    ...(codexSupportsUltra(entry.wireId)
      ? { multi_agent_version: "v2", multi_agent_reasoning_effort: "max" }
      : {}),
    shell_type: "unified_exec",
    visibility: "list",
    supported_in_api: true,
    priority: catalogSize - index,
    upgrade: null,
    // The provider never injects or owns a hidden client prompt.
    base_instructions: "",
    include_skills_usage_instructions: false,
    include_plugin_usage_instructions: false,
    include_apps_usage_instructions: false,
    supports_reasoning_summary_parameter: false,
    support_verbosity: false,
    default_verbosity: null,
    apply_patch_tool_type: null,
    // Current Codex requires a format enum here even when search is disabled.
    // supports_search_tool below remains the capability flag.
    web_search_tool_type: "text",
    truncation_policy: { mode: "tokens", limit: entry.contextLimit },
    supports_image_detail_original: false,
    context_window: entry.contextLimit,
    output_limit: entry.outputLimit,
    max_context_window: entry.contextLimit,
    auto_compact_token_limit: Math.floor(entry.contextLimit * 0.9),
    effective_context_window_percent: 95,
    experimental_supported_tools: [],
    input_modalities: codexInputModalities(entry),
    supports_search_tool: false,
    use_responses_lite: false,
    node_repl_auto_review_required: false,
    node_repl_disabled: false,
  };
}

export interface ModelsRouteDependencies {
  readonly modelCapabilities?: PipelineModelCapabilities;
  readonly accountManager?: PipelineAccountManager;
  readonly tokenRefresher?: PipelineTokenRefresher;
  readonly quotaRechecker?: PipelineQuotaRechecker;
}

/** One revalidation per capability service; concurrent listings join it. */
const revalidations = new WeakMap<PipelineModelCapabilities, Promise<void>>();

async function refreshListedAccounts(
  modelCapabilities: PipelineModelCapabilities,
  accountManager: PipelineAccountManager,
  tokenRefresher: PipelineTokenRefresher,
  quotaRechecker: PipelineQuotaRechecker | undefined,
): Promise<void> {
  // Detached from the listing that started it: the quota batch, each token
  // refresh and each catalog request are bounded by their own timeouts.
  const signal = new AbortController().signal;
  let accounts = accountManager.reconcileFromDb();
  if (quotaRechecker) {
    await quotaRechecker.recheckDueAccounts(accounts, signal);
    accounts = accountManager.reconcileFromDb();
  }
  accounts = accounts.filter((account) => !isQuotaExhausted(account));
  const refreshed = await Promise.allSettled(
    accounts.map(async (account) => {
      const current = await tokenRefresher.refreshIfNeeded(
        account,
        accountManager.toAuthDetails(account),
        signal,
      );
      return current;
    }),
  );
  const available = refreshed.flatMap((result) =>
    result.status === "fulfilled" ? [result.value] : [],
  );
  await modelCapabilities.refreshAccounts(
    available,
    (account) => accountManager.toAuthDetails(account),
    signal,
  );
}

/**
 * Starts, or joins, the background revalidation behind `GET /v1/models`:
 * due quota rechecks first, then token refreshes and catalog refreshes for
 * the accounts that still have quota. A failure is audited by type only and
 * never reaches a listing; the returned promise always resolves.
 */
export function revalidateModelCatalog(dependencies: ModelsRouteDependencies): Promise<void> {
  const { modelCapabilities, accountManager, tokenRefresher, quotaRechecker } = dependencies;
  if (!modelCapabilities || !accountManager || !tokenRefresher) return Promise.resolve();
  const running = revalidations.get(modelCapabilities);
  if (running) return running;
  const revalidation = refreshListedAccounts(
    modelCapabilities,
    accountManager,
    tokenRefresher,
    quotaRechecker,
  )
    .catch((error: unknown) => {
      auditLog("warn", "model_catalog_revalidation_failed", {
        error_type: error instanceof Error ? error.name : typeof error,
      });
    })
    .finally(() => {
      if (revalidations.get(modelCapabilities) === revalidation) {
        revalidations.delete(modelCapabilities);
      }
    });
  revalidations.set(modelCapabilities, revalidation);
  return revalidation;
}

export function handleModels(dependencies: ModelsRouteDependencies = {}): Response {
  // Fresh or stale account catalogs, else the checked-in one. Clients such as
  // Codex give up on a listing after a few seconds, and a single slow usage,
  // OIDC or management call can take longer than that.
  const catalog = dependencies.modelCapabilities?.catalog() ?? MODEL_CATALOG;
  void revalidateModelCatalog(dependencies);
  const data = catalog.map((entry) => ({
    id: entry.id,
    object: "model" as const,
    created: CATALOG_CREATED_AT,
    owned_by: "kiro",
    name: entry.name,
    context_limit: entry.contextLimit,
    output_limit: entry.outputLimit,
    modalities: entry.modalities,
    ...(entry.description !== undefined ? { description: entry.description } : {}),
    ...(entry.rateMultiplier !== undefined ? { rate_multiplier: entry.rateMultiplier } : {}),
  }));
  const codexCatalog = catalog.filter((entry) => stripModelSuffix(entry.id) === entry.id);
  const models = codexCatalog.map((entry, index) => codexModel(entry, index, codexCatalog.length));

  return new Response(JSON.stringify({ object: "list", data, models }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

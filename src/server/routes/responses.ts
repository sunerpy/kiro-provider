import { randomUUID } from "node:crypto";
import type { Config } from "../../config/schema.js";
import { auditHash, auditLog } from "../../core/audit-log.js";
import { runChatCompletion } from "../../core/pipeline.js";
import { boundedCleanup } from "../../core/stream-cleanup.js";
import {
  isFable51Model,
  isFable52Model,
  isKimiK3Model,
  isKnownModel,
  resolveModelVariant,
} from "../../kiro/models.js";
import type { CanonicalMessage } from "../../protocol/canonical.js";
import {
  CANONICAL_OUTPUT_JSON_MEDIA_TYPE,
  CANONICAL_OUTPUT_STREAM_MEDIA_TYPE,
  type CanonicalCompletion,
  parseCanonicalCompletion,
} from "../../protocol/output.js";
import { parseCanonicalCompletionV2 } from "../../protocol/output-v2.js";
import { isVerifiedWebSearchModel } from "../../web-search/declarations.js";
import { WebSearchError, webSearchErrorType } from "../../web-search/errors.js";
import { type HostedRequestPreparation, prepareHostedRequest } from "../../web-search/request.js";
import { openAiError } from "../errors.js";
import {
  buildPipelineOptions,
  createIngress,
  openAiIngressErrors,
  type RouteDependencies,
  readJsonBody,
  withRetryAfter,
} from "../ingress.js";
import type { ResponsesRequest } from "../request-schema.js";
import { parseResponsesRequest, type ResponsesInputItem } from "../request-schema.js";
import {
  publicResponseState,
  ResponseContextError,
  type ResponseContinuationContext,
} from "../responses/continuation.js";
import type {
  MessageOutputItem,
  OutputTextContent,
  ReasoningOutputItem,
  ResponseOutputItem,
  ResponseToolCallItem,
} from "../responses/events.js";
import {
  HostedResponsesOutputError,
  hostedCompletedResponse,
  hostedResponsesSseAdapter,
} from "../responses/hosted-output.js";
import { prepareNativeAdaptation } from "../responses/native-adaptation.js";
import { proxyNativeResponses } from "../responses/native-transport.js";
import { isGptReasoningPlaceholder } from "../responses/reasoning.js";
import {
  adaptResponsesRequest,
  isHostedWebSearchTool,
  type ResponsesPreviousContext,
  WEB_SEARCH_SOURCES_INCLUDE,
} from "../responses/request-adapter.js";
import {
  fidelityRejection,
  hasCallableTools,
  hasNativeReasoning,
  hasProviderReasoning,
  normalizeResponsesRequest,
  type ResponsesExecutionPlan,
  responseDiagnostics,
  responsesCompatibility,
} from "../responses/request-policy.js";
import { responsesSseAdapter } from "../responses/sse-adapter.js";
import {
  type ResponseHostedSearchTool,
  type ResponseRequestConfiguration,
  type ResponseStateObject,
  responseConfigurationFromCanonical,
  responseState,
  responseUsage,
} from "../responses/state.js";
import {
  canonicalCompletionFromResponse,
  RESPONSE_STORE_TTL_MS,
  responseInputItems,
  responseStoreTenant,
  type StoredResponse,
} from "../responses/store.js";
import {
  enforceLocalStructuredOutput,
  LOCAL_STRUCTURED_OUTPUT_MAX_BUFFER_BYTES,
  type LocalStructuredOutputFailure,
  type LocalStructuredOutputProfile,
} from "../responses/structured-output.js";
import { type ResponsesToolBridge, reportToolRestoreFailure } from "../responses/tool-bridge.js";
import { validateServiceTierHeader } from "../service-tier.js";
import { canonicalSessionLineage, responsesSessionAffinity } from "../session-affinity.js";

export type ResponsesDependencies = RouteDependencies;
export type StoredResponseAction = "retrieve" | "delete" | "input_items" | "cancel";

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

type StatelessV3Reason =
  | "local_structured_output"
  | "store_false"
  | "max_effort"
  | "parallel_tool_calls_false"
  | "custom_or_namespace_tool"
  | "encrypted_reasoning"
  | "collaboration_input"
  | "native_instruction_role_unsupported"
  | "native_model_unsupported"
  | "hosted_web_search";

type StatelessV3Requirement = {
  readonly reason: StatelessV3Reason;
  readonly param: string;
};

type V3RouteDecision =
  | {
      readonly transport: "native";
      readonly reason: "native_default" | "previous_native";
    }
  | {
      readonly transport: "stateless";
      readonly reason: StatelessV3Reason | "previous_stateless";
    }
  | {
      readonly transport: "reject";
      readonly reason: "native_previous_transport_conflict";
      readonly requirement: StatelessV3Requirement;
    };

function nativeInstructionRolesSupported(model: unknown): boolean | undefined {
  if (typeof model !== "string") return undefined;
  try {
    return resolveModelVariant(model).wireId.startsWith("gpt-");
  } catch {
    return undefined;
  }
}

function unsupportedNativeModel(model: unknown): StatelessV3Requirement | undefined {
  // Kiro CreateResponse rejects Fable 5.1; Fable 5.2 has no native evidence.
  if (
    typeof model !== "string" ||
    (!isFable51Model(model) && !isFable52Model(model) && !isKimiK3Model(model))
  )
    return undefined;
  return { reason: "native_model_unsupported", param: "model" };
}

function unsupportedNativeInstructionRole(
  body: Readonly<Record<string, unknown>>,
): StatelessV3Requirement | undefined {
  if (!Array.isArray(body.input) || nativeInstructionRolesSupported(body.model) !== false) {
    return undefined;
  }
  for (const [index, item] of body.input.entries()) {
    if (
      isRecord(item) &&
      (item.role === "system" || item.role === "developer") &&
      (item.type === undefined || item.type === "message")
    ) {
      return {
        reason: "native_instruction_role_unsupported",
        param: `input.${index}.role`,
      };
    }
  }
  return undefined;
}

/**
 * Provider-executed search runs only on the stateless lane: native KiroRuntime
 * Responses cannot execute or replay it.
 */
function hostedWebSearchRequirement(
  body: Readonly<Record<string, unknown>>,
): StatelessV3Requirement | undefined {
  if (Array.isArray(body.tools)) {
    const index = body.tools.findIndex(
      (tool) =>
        isRecord(tool) && typeof tool.type === "string" && tool.type.startsWith("web_search"),
    );
    if (index >= 0) return { reason: "hosted_web_search", param: `tools.${index}` };
  }
  if (Array.isArray(body.input)) {
    const index = body.input.findIndex((item) => isRecord(item) && item.type === "web_search_call");
    if (index >= 0) return { reason: "hosted_web_search", param: `input.${index}` };
  }
  return undefined;
}

function requiresStatelessV3(
  body: Readonly<Record<string, unknown>>,
): StatelessV3Requirement | undefined {
  const hosted = hostedWebSearchRequirement(body);
  if (hosted !== undefined) return hosted;
  if (body.store === false) return { reason: "store_false", param: "store" };
  const modelRequirement = unsupportedNativeModel(body.model);
  if (modelRequirement !== undefined) return modelRequirement;
  const reasoning = body.reasoning;
  if (isRecord(reasoning) && reasoning.effort === "max") {
    return { reason: "max_effort", param: "reasoning.effort" };
  }
  if (body.parallel_tool_calls === false && hasCallableTools(body as ResponsesRequest)) {
    return { reason: "parallel_tool_calls_false", param: "parallel_tool_calls" };
  }
  if (
    Array.isArray(body.tools) &&
    body.tools.some(
      (tool) => isRecord(tool) && (tool.type === "custom" || tool.type === "namespace"),
    )
  ) {
    return { reason: "custom_or_namespace_tool", param: "tools" };
  }
  if (hasProviderReasoning(body as ResponsesRequest))
    return { reason: "encrypted_reasoning", param: "input" };
  if (
    Array.isArray(body.include) &&
    body.include.some((value) => value === "reasoning.encrypted_content")
  ) {
    return { reason: "encrypted_reasoning", param: "include" };
  }
  if (Array.isArray(body.input)) {
    const collaborationIndex = body.input.findIndex(
      (item) =>
        isRecord(item) &&
        (item.type === "additional_tools" ||
          item.type === "agent_message" ||
          item.type === "custom_tool_call" ||
          item.type === "custom_tool_call_output" ||
          (item.type === "function_call" && typeof item.namespace === "string")),
    );
    if (collaborationIndex >= 0) {
      return {
        reason: "collaboration_input",
        param: `input.${collaborationIndex}`,
      };
    }
  }
  return unsupportedNativeInstructionRole(body);
}

function selectV3Route(body: unknown, dependencies: ResponsesDependencies): V3RouteDecision {
  if (!isRecord(body)) return { transport: "native", reason: "native_default" };
  const requirement = requiresStatelessV3(body);
  const previousResponseId = body.previous_response_id;
  if (typeof previousResponseId === "string") {
    const stored = dependencies.responseStore?.get(
      responseStoreTenant(dependencies.tenantId),
      previousResponseId,
    );
    if (
      stored?.transport === "stateless" ||
      (stored?.request !== undefined && stored.completion !== undefined)
    ) {
      return { transport: "stateless", reason: "previous_stateless" };
    }
    if (stored !== undefined && requirement !== undefined) {
      return {
        transport: "reject",
        reason: "native_previous_transport_conflict",
        requirement,
      };
    }
    return { transport: "native", reason: "previous_native" };
  }
  return requirement === undefined
    ? { transport: "native", reason: "native_default" }
    : { transport: "stateless", reason: requirement.reason };
}

function structuredOutputCompatibility(
  request: ResponsesRequest,
  transport: import("../responses/request-policy.js").ResponsesTransport,
  profile: LocalStructuredOutputProfile | undefined,
  storeDefaulted: boolean,
): readonly import("../responses/request-policy.js").CompatibilityLoss[] {
  const compatibility = [...responsesCompatibility(request, transport)];
  if (profile === undefined) return compatibility;
  compatibility.unshift({
    code: "structured_output_locally_enforced",
    param: "text.format",
  });
  if (
    (request.tools?.length ?? 0) > 0 ||
    (Array.isArray(request.input) &&
      request.input.some(
        (item) =>
          item.type === "additional_tools" && Array.isArray(item.tools) && item.tools.length > 0,
      ))
  ) {
    compatibility.push({ code: "structured_output_tool_calls_rejected", param: "tools" });
  }
  if (request.stream) {
    compatibility.push({
      code: "structured_output_stream_buffered",
      param: "text.format",
    });
  }
  if (storeDefaulted) {
    compatibility.push({
      code: "structured_output_store_defaulted_false",
      param: "store",
    });
  }
  return compatibility;
}

function structuredOutputFailureResponse(failure: LocalStructuredOutputFailure): Response {
  return openAiError(502, failure.message, "upstream_error", failure.code, failure.param);
}

function requestedEffort(body: unknown): string | undefined {
  if (!isRecord(body) || !isRecord(body.reasoning)) return undefined;
  return typeof body.reasoning.effort === "string" ? body.reasoning.effort : undefined;
}

function requestedModel(body: unknown): string | undefined {
  return isRecord(body) && typeof body.model === "string" ? body.model : undefined;
}

function previousResponsePresent(body: unknown): boolean {
  return (
    isRecord(body) &&
    typeof body.previous_response_id === "string" &&
    body.previous_response_id.length > 0
  );
}

export const responsesUsage = responseUsage;

/** A completed `output_text` part with the always-present empty `logprobs`. */
export function outputTextContent(
  text: string,
): OutputTextContent & { readonly logprobs: readonly [] } {
  return { type: "output_text", text, annotations: [], logprobs: [] };
}

/** Restored tool-call items are terminal in a non-stream response. */
export function completedToolCallItems(
  items: readonly ResponseToolCallItem[],
): readonly ResponseToolCallItem[] {
  return items.map((item) => ({ ...item, status: "completed" as const }));
}

type CompletedResponseProjection =
  | { readonly ok: true; readonly state: ResponseStateObject }
  | { readonly ok: false; readonly response: Response };

function completedResponse(
  payload: CanonicalCompletion,
  model: string,
  bridge: ResponsesToolBridge,
  configuration: ResponseRequestConfiguration,
  responseId: string,
  createdAt: number,
  usageMode: "compatible" | "strict",
  localStructuredOutputProfile?: LocalStructuredOutputProfile,
  omitReasoningSummary = false,
): CompletedResponseProjection {
  let visibleText = payload.text;
  if (localStructuredOutputProfile !== undefined) {
    if (payload.toolCalls.length > 0 || payload.finishReason === "tool_calls") {
      return {
        ok: false,
        response: openAiError(
          502,
          "Upstream returned a tool call for a local structured output request",
          "upstream_error",
          "structured_output_unexpected_tool_call",
          "text.format",
        ),
      };
    }
    if ((payload.codeReferences?.length ?? 0) > 0) {
      return {
        ok: false,
        response: structuredOutputFailureResponse({
          ok: false,
          code: "structured_output_validation_failed",
          message: "Upstream output could not satisfy the local structured output profile",
          param: "text.format",
        }),
      };
    }
    const enforced = enforceLocalStructuredOutput(localStructuredOutputProfile, payload.text);
    if (!enforced.ok) return { ok: false, response: structuredOutputFailureResponse(enforced) };
    visibleText = enforced.text;
  }
  const restored = bridge.restoreCalls(
    payload.toolCalls.map((call) => ({
      itemId: `fc_${randomUUID()}`,
      id: call.id,
      name: call.name,
      arguments: call.input,
    })),
  );
  if (!restored.ok) {
    const failure = reportToolRestoreFailure(restored);
    return {
      ok: false,
      response: openAiError(502, failure.message, "upstream_error", failure.code),
    };
  }
  const output: ResponseOutputItem[] = [];
  const reasoningText = payload.reasoning?.text;
  const reasoningSummary =
    !omitReasoningSummary &&
    reasoningText !== undefined &&
    !isGptReasoningPlaceholder(model, reasoningText)
      ? [{ type: "summary_text" as const, text: reasoningText }]
      : [];
  if (reasoningSummary.length > 0 || payload.reasoning?.encryptedContent) {
    const reasoning: ReasoningOutputItem = {
      id: `rs_${randomUUID()}`,
      type: "reasoning",
      summary: reasoningSummary,
      ...(payload.reasoning?.encryptedContent
        ? { encrypted_content: payload.reasoning.encryptedContent }
        : {}),
    };
    output.push(reasoning);
  }
  if (visibleText.length > 0) {
    const message: MessageOutputItem = {
      id: `msg_${randomUUID()}`,
      type: "message",
      role: "assistant",
      status: "completed",
      content: [outputTextContent(visibleText)],
    };
    output.push(message);
  }
  output.push(...completedToolCallItems(restored.items));
  return {
    ok: true,
    state: responseState({
      id: responseId,
      status: "completed",
      model,
      output,
      usage: responsesUsage(payload.usage, usageMode),
      codeReferences: localStructuredOutputProfile ? undefined : payload.codeReferences,
      configuration,
      createdAt,
    }),
  };
}

function previousContext(stored: StoredResponse): ResponsesPreviousContext {
  const legacyRequest = stored.continuation?.legacyRequest ?? stored.request;
  if (legacyRequest?.reasoningReplays.length) {
    throw new ResponseContextError(
      "Legacy reasoning history is missing the logical item sequence required for replay",
    );
  }
  const messages: CanonicalMessage[] = (legacyRequest?.messages ?? [])
    .filter((message) => message.path !== "instructions")
    .map((message) => ({
      ...message,
      content: message.content.map((part) =>
        part.type === "tool_result"
          ? { ...part, content: part.content.map((content) => ({ ...content })) }
          : { ...part },
      ),
      toolCalls: message.toolCalls.map((call) => ({ ...call })),
    }));
  if (stored.continuation?.transport === "stateless") {
    const priorInput = stored.continuation.request.input;
    return {
      messages,
      toolBindings: stored.continuation.tools,
      ...(legacyRequest ? { legacyRequest } : {}),
      input: [
        ...(typeof priorInput === "string"
          ? [{ role: "user" as const, content: priorInput }]
          : priorInput),
        ...((stored.continuation.output ?? stored.response.output) as ResponsesInputItem[]),
      ],
    };
  }
  if (!stored.request || !stored.completion) {
    throw new TypeError("Stored native response cannot be expanded through the legacy adapter");
  }
  return { messages, legacyRequest, input: stored.response.output as ResponsesInputItem[] };
}

function persistResponse(
  dependencies: ResponsesDependencies,
  tenantId: string,
  state: ResponseStateObject,
  inputItems: readonly unknown[],
  request: Parameters<NonNullable<ResponsesDependencies["responseStore"]>["put"]>[3],
  continuation?: ResponseContinuationContext,
): void {
  if (!state.store || !dependencies.responseStore) return;
  try {
    dependencies.responseStore.put(
      tenantId,
      state,
      inputItems,
      request,
      canonicalCompletionFromResponse(state),
      continuation,
    );
  } catch (error) {
    auditLog("error", "response_state_store_failed", {
      response_hash: auditHash(state.id),
      tenant_hash: auditHash(tenantId),
      error_type: error instanceof Error ? error.name : typeof error,
    });
    throw new ResponseContextError("Response continuation could not be stored");
  }
}

function storedResponseNotFound(responseId: string): Response {
  return openAiError(
    404,
    `Response ${responseId} was not found`,
    "invalid_request_error",
    "response_not_found",
    "response_id",
  );
}

function inputItemId(item: unknown): string | null {
  return typeof item === "object" && item !== null && "id" in item && typeof item.id === "string"
    ? item.id
    : null;
}

export function handleStoredResponse(
  request: Request,
  dependencies: ResponsesDependencies,
  responseId: string,
  action: StoredResponseAction,
): Response {
  const tenantId = responseStoreTenant(dependencies.tenantId);
  const store = dependencies.responseStore;
  if (!store) {
    return openAiError(
      503,
      "Responses state storage is unavailable",
      "service_unavailable",
      "response_store_unavailable",
    );
  }
  const stored = store.get(tenantId, responseId);
  if (!stored) return storedResponseNotFound(responseId);

  switch (action) {
    case "retrieve":
      return Response.json(stored.response);
    case "delete":
      store.delete(tenantId, responseId);
      return Response.json({
        id: responseId,
        object: "response.deleted",
        deleted: true,
      });
    case "cancel":
      return openAiError(
        400,
        `Response ${responseId} is already ${stored.response.status}`,
        "invalid_request_error",
        "response_not_cancellable",
        "response_id",
      );
    case "input_items": {
      const url = new URL(request.url);
      const requestedLimit = Number(url.searchParams.get("limit") ?? "20");
      if (!Number.isInteger(requestedLimit) || requestedLimit < 1 || requestedLimit > 100) {
        return openAiError(
          400,
          "limit must be an integer between 1 and 100",
          "invalid_request_error",
          "invalid_parameter",
          "limit",
        );
      }
      const order = url.searchParams.get("order") ?? "desc";
      if (order !== "asc" && order !== "desc") {
        return openAiError(
          400,
          "order must be asc or desc",
          "invalid_request_error",
          "invalid_parameter",
          "order",
        );
      }
      const ordered = order === "asc" ? [...stored.inputItems] : [...stored.inputItems].reverse();
      const after = url.searchParams.get("after");
      const afterIndex =
        after === null ? undefined : ordered.findIndex((item) => inputItemId(item) === after);
      if (after !== null && afterIndex === -1) {
        return openAiError(
          400,
          `Input item cursor ${after} was not found`,
          "invalid_request_error",
          "invalid_cursor",
          "after",
        );
      }
      const start = afterIndex === undefined ? 0 : afterIndex + 1;
      const data = ordered.slice(start, start + requestedLimit);
      return Response.json({
        object: "list",
        data,
        first_id: data.length > 0 ? inputItemId(data[0]) : null,
        last_id: data.length > 0 ? inputItemId(data[data.length - 1]) : null,
        has_more: start + data.length < ordered.length,
      });
    }
  }
}

// allow: SIZE_OK — mirrors the established ingress boundary and owns one response conversion.
export async function handleResponses(
  request: Request,
  config: Config,
  dependencies: ResponsesDependencies,
): Promise<Response> {
  const ingress = createIngress(
    request,
    config,
    dependencies.createRequestIdleTimeoutLease,
    dependencies.diagnostics,
    dependencies.requestAdmission,
  );
  let plan: ResponsesExecutionPlan | undefined;
  let thinkingDisplayForced = false;
  let clientSearchOnly = false;
  try {
    const response = await handleResponsesCore(
      request,
      config,
      dependencies,
      ingress,
      (value) => {
        plan = value;
      },
      () => {
        thinkingDisplayForced = true;
      },
      () => {
        clientSearchOnly = true;
      },
    );
    const annotated = plan ? responseDiagnostics(response, plan) : response;
    if (thinkingDisplayForced)
      annotated.headers.set("x-kiro-thinking-display-mode", "forced-omitted");
    if (clientSearchOnly) annotated.headers.set("x-kiro-web-search-mode", "client-tools");
    return annotated;
  } catch (error) {
    ingress.finalize();
    if (error instanceof ResponseContextError) {
      return openAiError(
        409,
        error.message,
        "invalid_request_error",
        error.code,
        "previous_response_id",
      );
    }
    throw error;
  }
}

async function handleResponsesCore(
  request: Request,
  config: Config,
  dependencies: ResponsesDependencies,
  ingress: ReturnType<typeof createIngress>,
  setPlan: (plan: ResponsesExecutionPlan) => void,
  markThinkingDisplayForced: () => void,
  markClientSearchOnly: () => void,
): Promise<Response> {
  const bodyResult = await readJsonBody(request, config, ingress.signals, openAiIngressErrors);
  if (!bodyResult.ok) {
    ingress.finalize();
    return bodyResult.response;
  }
  const normalized = normalizeResponsesRequest(bodyResult.value, config);
  if (normalized instanceof Response) {
    ingress.finalize();
    return normalized;
  }
  const normalizedBody = normalized.request;
  const tierError = validateServiceTierHeader(request, normalizedBody.service_tier);
  if (tierError) {
    ingress.finalize();
    return tierError;
  }
  const localStructuredOutputProfile = normalized.localStructuredOutputProfile;
  const localStructuredOutputStoreDefaulted =
    normalized.localStructuredOutputStoreDefaulted === true;
  const storedPrevious = normalizedBody.previous_response_id
    ? dependencies.responseStore?.get(
        responseStoreTenant(dependencies.tenantId),
        normalizedBody.previous_response_id,
      )
    : undefined;
  const adaptation =
    localStructuredOutputProfile === undefined &&
    config.protocol_projection_mode === "v3-auto" &&
    storedPrevious?.transport !== "stateless" &&
    hostedWebSearchRequirement(normalizedBody as Readonly<Record<string, unknown>>) === undefined
      ? prepareNativeAdaptation(
          normalizedBody,
          config,
          storedPrevious?.continuation
            ? {
                ...storedPrevious.continuation,
                output:
                  storedPrevious.continuation.output ??
                  (storedPrevious.response.output as ResponsesInputItem[]),
              }
            : undefined,
          dependencies.accountManager.reconcileFromDb(),
        )
      : undefined;
  if (adaptation instanceof Response) {
    ingress.finalize();
    return adaptation;
  }
  const routingBody = adaptation?.wireRequest ?? normalizedBody;
  const v3Route: V3RouteDecision | undefined =
    localStructuredOutputProfile !== undefined
      ? { transport: "stateless", reason: "local_structured_output" }
      : config.protocol_projection_mode === "v3-auto"
        ? selectV3Route(routingBody, dependencies)
        : undefined;
  if (v3Route?.transport !== "reject") {
    const transport =
      adaptation && v3Route?.transport === "native"
        ? "native-adapted"
        : (v3Route?.transport ?? "stateless");
    const compatibility = structuredOutputCompatibility(
      normalizedBody,
      transport,
      localStructuredOutputProfile,
      localStructuredOutputStoreDefaulted,
    );
    setPlan({ transport, reason: v3Route?.reason ?? "legacy_mode", compatibility });
    const rejected = fidelityRejection(
      compatibility.filter((loss) => loss.code !== "instruction_role_projection"),
      config,
    );
    if (rejected) {
      ingress.finalize();
      return rejected;
    }
  }
  if (v3Route !== undefined) {
    auditLog(v3Route.transport === "reject" ? "warn" : "info", "responses_route_selected", {
      request_id: ingress.requestId,
      transport:
        adaptation && v3Route.transport === "native" ? "native-adapted" : v3Route.transport,
      reason: v3Route.reason,
      model: requestedModel(bodyResult.value),
      requested_effort: requestedEffort(bodyResult.value),
      previous_response_present: previousResponsePresent(bodyResult.value),
      ...(localStructuredOutputProfile !== undefined
        ? {
            local_profile: localStructuredOutputProfile.kind,
            schema_hash: auditHash(JSON.stringify(localStructuredOutputProfile.schema)),
            property_hash: auditHash(localStructuredOutputProfile.propertyName),
          }
        : {}),
      ...(v3Route.transport === "reject"
        ? {
            required_transport: "stateless",
            requirement: v3Route.requirement.reason,
            param: v3Route.requirement.param,
          }
        : {}),
    });
  }
  if (v3Route?.transport === "reject") {
    ingress.finalize();
    return openAiError(
      400,
      `Response continuation cannot switch from native to stateless transport for ${v3Route.requirement.param}`,
      "invalid_request_error",
      "native_response_transport_conflict",
      v3Route.requirement.param,
    );
  }
  if (v3Route?.transport === "native") {
    let nativeStreamOwnsResources = false;
    let nativeCompatibility: readonly import("../responses/request-policy.js").CompatibilityLoss[] =
      [];
    try {
      ingress.disableIdleTimeout();
      const proxied = await proxyNativeResponses({
        requestId: ingress.requestId,
        rawBody: normalizedBody,
        normalized: { ...normalized, request: routingBody },
        adaptation,
        onCompatibility: (losses) => {
          nativeCompatibility = losses;
          const transport = adaptation ? "native-adapted" : "native";
          setPlan({
            transport,
            reason: v3Route.reason,
            compatibility: [...responsesCompatibility(normalizedBody, transport), ...losses],
          });
        },
        request,
        config,
        dependencies,
        signals: ingress.signals,
        finalize: ingress.finalize,
      });
      nativeStreamOwnsResources = proxied.streamOwnsResources;
      if (proxied.transport)
        setPlan({
          transport: proxied.transport,
          reason: v3Route.reason,
          compatibility: [
            ...responsesCompatibility(normalizedBody, proxied.transport),
            ...nativeCompatibility,
          ],
        });
      return proxied.response;
    } finally {
      if (!nativeStreamOwnsResources) ingress.finalize();
    }
  }

  const parsed = parseResponsesRequest(normalizedBody);
  if (hasNativeReasoning(normalizedBody)) {
    ingress.finalize();
    return openAiError(
      400,
      "Native reasoning cannot be decoded by the stateless transport",
      "invalid_request_error",
      "native_response_transport_conflict",
      "input",
    );
  }
  if (!parsed.ok) {
    ingress.finalize();
    return parsed.response;
  }
  if (parsed.value.safety_identifier !== undefined || parsed.value.user !== undefined) {
    auditLog("debug", "responses_client_identity", {
      request_id: ingress.requestId,
      safety_identifier_hash:
        parsed.value.safety_identifier === undefined
          ? undefined
          : auditHash(parsed.value.safety_identifier),
      deprecated_user_hash:
        parsed.value.user === undefined ? undefined : auditHash(parsed.value.user),
    });
  }
  const tenantId = responseStoreTenant(dependencies.tenantId);
  let previous: ResponsesPreviousContext | undefined;
  if (parsed.value.previous_response_id !== undefined) {
    const stored = dependencies.responseStore?.get(tenantId, parsed.value.previous_response_id);
    if (!stored) {
      ingress.finalize();
      return openAiError(
        404,
        `Response ${parsed.value.previous_response_id} was not found`,
        "invalid_request_error",
        "response_not_found",
        "previous_response_id",
      );
    }
    previous = previousContext(stored);
  }
  const affinity = responsesSessionAffinity(
    parsed.value,
    dependencies.tenantId,
    config.session_affinity_mode,
  );
  const currentInput =
    typeof parsed.value.input === "string"
      ? [{ role: "user" as const, content: parsed.value.input }]
      : parsed.value.input;
  const logicalInput = [...(previous?.input ?? []), ...currentInput];
  let compatibility = [
    ...structuredOutputCompatibility(
      { ...parsed.value, input: logicalInput },
      "stateless",
      localStructuredOutputProfile,
      localStructuredOutputStoreDefaulted,
    ),
  ];
  for (const message of previous?.messages ?? []) {
    if (message.role === "system" || message.role === "developer")
      compatibility.push({ code: "instruction_role_projection", param: "previous_response_id" });
    if (message.sourceMetadata?.phase)
      compatibility.push({ code: "assistant_phase_unavailable", param: "previous_response_id" });
  }
  const strictInstructions =
    config.responses_fidelity_mode === "strict" &&
    compatibility.some((loss) => loss.code === "instruction_role_projection");
  const strictRejection = fidelityRejection(
    compatibility.filter((loss) => loss.code !== "instruction_role_projection"),
    config,
  );
  setPlan({ transport: "stateless", reason: v3Route?.reason ?? "legacy_mode", compatibility });
  if (strictRejection) {
    ingress.finalize();
    return strictRejection;
  }
  const projectionMode =
    strictInstructions && config.protocol_projection_mode !== "safe"
      ? "native-context-safe"
      : config.protocol_projection_mode === "v3-auto"
        ? "legacy-user-prefix"
        : config.protocol_projection_mode;
  const adapted = adaptResponsesRequest(parsed.value, projectionMode, previous, {
    allowSummaryOnlyReplay: config.responses_fidelity_mode === "compatible",
  });
  if (!adapted.ok) {
    auditLog("warn", "protocol_projection_rejected", {
      request_id: ingress.requestId,
      protocol: "responses",
      projection_mode: projectionMode,
      code: adapted.code,
      param: adapted.param,
    });
    ingress.finalize();
    return openAiError(
      400,
      adapted.message ?? "input produced no messages",
      "invalid_request_error",
      adapted.code,
      adapted.param,
    );
  }
  if (adapted.omittedReasoningSummaryCount > 0) {
    compatibility.push({ code: "reasoning_summary_replay_omitted", param: "input" });
    setPlan({ transport: "stateless", reason: v3Route?.reason ?? "legacy_mode", compatibility });
    auditLog("warn", "responses_reasoning_summary_omitted", {
      protocol: "responses",
      reasoning_item_count: adapted.omittedReasoningSummaryCount,
    });
  }
  const includeSources = (parsed.value.include ?? []).includes(WEB_SEARCH_SOURCES_INCLUDE);
  // Codex advertises live search even after /model selects a model outside
  // the verified cells. Only an explicit, unconstrained optional declaration
  // may fall back to the existing client tools. Never synthesize or run one.
  const clientSearchOnly =
    request.headers.get("x-kiro-web-search-mode") === "supported-models" &&
    config.web_search_enabled &&
    adapted.hostedWebSearch !== undefined &&
    adapted.hostedWebSearch.filter === undefined &&
    adapted.hostedWebSearch.contextSize === "medium" &&
    adapted.body.toolChoice === "auto" &&
    isKnownModel(adapted.body.model) &&
    !isVerifiedWebSearchModel("responses", resolveModelVariant(adapted.body.model).wireId);
  if (clientSearchOnly) {
    markClientSearchOnly();
    auditLog("info", "web_search_client_tools_only", {
      protocol: "responses",
      reason: "unsupported_model",
    });
  }
  let hosted: HostedRequestPreparation;
  try {
    const admission = dependencies.requestAdmission;
    const deadlineAt = ingress.signals.deadlineAt ?? Date.now() + config.request_timeout_ms;
    hosted = prepareHostedRequest({
      protocol: "responses",
      body: adapted.body,
      ...(!clientSearchOnly && adapted.hostedWebSearch
        ? { declaration: adapted.hostedWebSearch }
        : {}),
      history: adapted.hostedHistory,
      config,
      ...(dependencies.webSearch ? { webSearch: dependencies.webSearch } : {}),
      ...(dependencies.tenantId !== undefined ? { tenantId: dependencies.tenantId } : {}),
      ...(admission ? { reserveBytes: (bytes: number) => admission.reserveBytes(bytes) } : {}),
      deadlineAt,
      includeSources,
      // A stored response must never outlive the search history it replays.
      ...(adapted.body.store !== false && dependencies.responseStore
        ? { minimumExpiresAt: deadlineAt + RESPONSE_STORE_TTL_MS }
        : {}),
    });
  } catch (error) {
    ingress.finalize();
    if (!(error instanceof WebSearchError)) throw error;
    auditLog("warn", "web_search_rejected", {
      request_id: ingress.requestId,
      protocol: "responses",
      code: error.code,
      status: error.status,
      ...(error.param !== undefined ? { param: error.param } : {}),
    });
    return openAiError(
      error.status,
      error.message,
      webSearchErrorType(error.status),
      error.code,
      error.param,
    );
  }
  const hostedTools = clientSearchOnly
    ? []
    : (parsed.value.tools ?? []).filter(isHostedWebSearchTool);
  const canonicalConfiguration = responseConfigurationFromCanonical(adapted.body);
  const responseConfiguration: ResponseRequestConfiguration = {
    ...canonicalConfiguration,
    ...(hostedTools.length > 0
      ? { tools: [...canonicalConfiguration.tools, ...(hostedTools as ResponseHostedSearchTool[])] }
      : {}),
    ...(localStructuredOutputProfile !== undefined
      ? {
          textFormat: localStructuredOutputProfile.requestedFormat,
        }
      : {}),
  };
  const continuation = (state: ResponseStateObject): ResponseContinuationContext => ({
    transport: "stateless",
    request: { ...parsed.value, input: logicalInput },
    output: state.output as ResponsesInputItem[],
    tools: [...adapted.bridge.bindings],
    ...(previous?.legacyRequest ? { legacyRequest: previous.legacyRequest } : {}),
  });
  const lineage = canonicalSessionLineage(adapted.body, dependencies.tenantId);
  const responseId = `resp_${randomUUID()}`;
  const createdAt = Math.floor(Date.now() / 1000);
  const inputItems = responseInputItems(parsed.value.input);

  const stream = parsed.value.stream;
  let streamOwnsRouteResources = false;
  try {
    ingress.disableIdleTimeout();

    const pipelineResponse = await (dependencies.runPipeline ?? runChatCompletion)({
      ...buildPipelineOptions({
        requestId: ingress.requestId,
        diagnostics: ingress.diagnostics,
        body: hosted.body,
        model: adapted.body.model,
        stream,
        config,
        dependencies,
        affinity,
        lineage,
        deadlineSignal: ingress.signals.combined,
      }),
      ...(hosted.session ? { hostedSearch: hosted.session } : {}),
      ...(hosted.ownerLock ? { ownerLock: hosted.ownerLock } : {}),
      ...(localStructuredOutputProfile !== undefined
        ? {
            maxUpstreamDispatches: 1,
            collectedTextLimit: {
              maxBytes: LOCAL_STRUCTURED_OUTPUT_MAX_BUFFER_BYTES,
              code: "structured_output_buffer_exceeded",
              message: "Upstream output exceeded the local structured output buffer limit",
            },
            unexpectedToolCallFailure: {
              code: "structured_output_unexpected_tool_call",
              message: "Upstream returned a tool call for a local structured output request",
            },
          }
        : {}),
      onProjection: ({ projection }) => {
        if (projection.instructionChannel === "kiro-runtime-system-prompt") {
          compatibility = compatibility.filter(
            (loss) => loss.code !== "instruction_role_projection",
          );
          setPlan({
            transport: "stateless",
            reason: v3Route?.reason ?? "legacy_mode",
            compatibility,
          });
        }
      },
    });
    // Re-read the live request signal: a client that left while the pipeline
    // ran must not receive a body that would keep the account lease busy.
    if (request.signal.aborted && !ingress.signals.deadline.aborted) {
      void boundedCleanup(() => pipelineResponse.body?.cancel());
      return openAiIngressErrors.clientClosed();
    }

    const contentType = pipelineResponse.headers.get("Content-Type") ?? "";
    const migrationReplayOmitted =
      pipelineResponse.headers.get("x-kiro-reasoning-replay-mode") === "migration-rejected-omitted";
    const omitReasoningSummary =
      pipelineResponse.headers.get("x-kiro-thinking-display-mode") === "forced-omitted";
    if (omitReasoningSummary) markThinkingDisplayForced();
    if (!pipelineResponse.ok) {
      if (localStructuredOutputProfile !== undefined) {
        try {
          const body: unknown = await pipelineResponse.clone().json();
          const error = isRecord(body) && isRecord(body.error) ? body.error : undefined;
          if (error?.code === "structured_output_unexpected_tool_call") {
            return openAiError(
              502,
              "Upstream returned a tool call for a local structured output request",
              "upstream_error",
              "structured_output_unexpected_tool_call",
              "text.format",
            );
          }
          if (error?.code === "structured_output_buffer_exceeded") {
            return structuredOutputFailureResponse({
              ok: false,
              code: "structured_output_buffer_exceeded",
              message: "Upstream output exceeded the local structured output buffer limit",
              param: "text.format",
            });
          }
        } catch {
          // Preserve the original bounded upstream error when it is not JSON.
        }
      }
      return await withRetryAfter(pipelineResponse);
    }
    if (hosted.session !== undefined) {
      const modelOmitted =
        pipelineResponse.headers.get("x-kiro-reasoning-model-replay-mode") ===
        "incompatible-omitted";
      const hostedOptions = {
        omitReasoningSummary,
        model: adapted.body.model,
        bridge: adapted.bridge,
        includeEncryptedReasoning: adapted.body.includeEncryptedReasoning,
        captureEncryptedReasoning: adapted.body.store !== false,
        includeSources,
      };
      const identity = {
        responseId,
        createdAt,
        configuration: responseConfiguration,
        usageMode: config.responses_fidelity_mode,
      };
      if (stream) {
        if (!contentType.includes(CANONICAL_OUTPUT_STREAM_MEDIA_TYPE)) {
          void boundedCleanup(() => pipelineResponse.body?.cancel());
          return openAiError(
            500,
            "Pipeline returned an unsupported streaming response",
            "internal_error",
            "invalid_pipeline_response",
          );
        }
        const streaming = hostedResponsesSseAdapter(pipelineResponse, {
          ...hostedOptions,
          ...identity,
          signals: ingress.signals,
          finalize: ingress.finalize,
          onCompleted: (state) =>
            persistResponse(
              dependencies,
              tenantId,
              publicResponseState(state, adapted.body.includeEncryptedReasoning),
              inputItems,
              adapted.body,
              continuation(state),
            ),
        });
        streamOwnsRouteResources = true;
        if (modelOmitted)
          streaming.headers.set("x-kiro-reasoning-model-replay-mode", "incompatible-omitted");
        if (migrationReplayOmitted)
          streaming.headers.set("x-kiro-reasoning-replay-mode", "migration-rejected-omitted");
        return streaming;
      }
      const completion = contentType.includes(CANONICAL_OUTPUT_JSON_MEDIA_TYPE)
        ? parseCanonicalCompletionV2(await pipelineResponse.json())
        : undefined;
      if (completion === undefined) {
        void boundedCleanup(() => pipelineResponse.body?.cancel());
        return openAiError(
          500,
          "Pipeline returned an invalid non-streaming response",
          "internal_error",
          "invalid_pipeline_response",
        );
      }
      let state: ResponseStateObject;
      try {
        state = hostedCompletedResponse(completion, hostedOptions, identity);
      } catch (error) {
        if (!(error instanceof HostedResponsesOutputError)) throw error;
        return openAiError(502, error.message, "upstream_error", error.code);
      }
      const publicState = publicResponseState(state, adapted.body.includeEncryptedReasoning);
      try {
        persistResponse(
          dependencies,
          tenantId,
          publicState,
          inputItems,
          adapted.body,
          continuation(state),
        );
      } catch {
        return openAiError(
          502,
          "Response continuation could not be stored",
          "upstream_error",
          "response_state_store_failed",
        );
      }
      return Response.json(publicState, {
        headers: {
          ...(modelOmitted ? { "x-kiro-reasoning-model-replay-mode": "incompatible-omitted" } : {}),
          ...(migrationReplayOmitted
            ? { "x-kiro-reasoning-replay-mode": "migration-rejected-omitted" }
            : {}),
          "X-Kiro-Usage-Policy":
            config.responses_fidelity_mode === "strict" ? "measured-only" : "compatible-estimates",
          "X-Reasoning-Included": "true",
        },
      });
    }
    if (stream) {
      if (!contentType.includes(CANONICAL_OUTPUT_STREAM_MEDIA_TYPE)) {
        void boundedCleanup(() => pipelineResponse.body?.cancel());
        return openAiError(
          500,
          "Pipeline returned an unsupported streaming response",
          "internal_error",
          "invalid_pipeline_response",
        );
      }
      const streaming = responsesSseAdapter(pipelineResponse, {
        omitReasoningSummary,
        usageMode: config.responses_fidelity_mode,
        responseId,
        createdAt,
        model: adapted.body.model,
        signals: ingress.signals,
        finalize: ingress.finalize,
        bridge: adapted.bridge,
        configuration: responseConfiguration,
        includeEncryptedReasoning: adapted.body.includeEncryptedReasoning,
        captureEncryptedReasoning: adapted.body.store !== false,
        localStructuredOutputProfile,
        onCompleted: (state) =>
          persistResponse(
            dependencies,
            tenantId,
            publicResponseState(state, adapted.body.includeEncryptedReasoning),
            inputItems,
            adapted.body,
            continuation(state),
          ),
      });
      streamOwnsRouteResources = true;
      if (
        pipelineResponse.headers.get("x-kiro-reasoning-model-replay-mode") ===
        "incompatible-omitted"
      )
        streaming.headers.set("x-kiro-reasoning-model-replay-mode", "incompatible-omitted");
      if (migrationReplayOmitted)
        streaming.headers.set("x-kiro-reasoning-replay-mode", "migration-rejected-omitted");
      return streaming;
    }
    if (contentType.includes(CANONICAL_OUTPUT_JSON_MEDIA_TYPE)) {
      const payload = parseCanonicalCompletion(await pipelineResponse.json());
      if (payload && payload.model === adapted.body.model) {
        const projected = completedResponse(
          payload,
          adapted.body.model,
          adapted.bridge,
          responseConfiguration,
          responseId,
          createdAt,
          config.responses_fidelity_mode,
          localStructuredOutputProfile,
          omitReasoningSummary,
        );
        if (!projected.ok) return projected.response;
        const publicState = publicResponseState(
          projected.state,
          adapted.body.includeEncryptedReasoning,
        );
        try {
          persistResponse(
            dependencies,
            tenantId,
            publicState,
            inputItems,
            adapted.body,
            continuation(projected.state),
          );
        } catch {
          return openAiError(
            502,
            "Response continuation could not be stored",
            "upstream_error",
            "response_state_store_failed",
          );
        }
        return Response.json(publicState, {
          headers: {
            ...(pipelineResponse.headers.get("x-kiro-reasoning-model-replay-mode") ===
            "incompatible-omitted"
              ? { "x-kiro-reasoning-model-replay-mode": "incompatible-omitted" }
              : {}),
            ...(migrationReplayOmitted
              ? { "x-kiro-reasoning-replay-mode": "migration-rejected-omitted" }
              : {}),
            "X-Kiro-Usage-Policy":
              config.responses_fidelity_mode === "strict"
                ? "measured-only"
                : "compatible-estimates",
            "X-Reasoning-Included": "true",
          },
        });
      }
      return openAiError(
        500,
        "Pipeline returned an invalid non-streaming response",
        "internal_error",
        "invalid_pipeline_response",
      );
    }
    void boundedCleanup(() => pipelineResponse.body?.cancel());
    return openAiError(
      500,
      "Pipeline returned an unsupported response",
      "internal_error",
      "invalid_pipeline_response",
    );
  } finally {
    if (!streamOwnsRouteResources) ingress.finalize();
  }
}

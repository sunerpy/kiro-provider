import { openAiError } from "./errors.js";

/** OpenAI's optional speed header must agree with an explicit body tier. */
export function validateServiceTierHeader(
  request: Request,
  bodyTier: unknown,
): Response | undefined {
  const tier = request.headers.get("OpenAI-Service-Tier");
  if (tier === null) return undefined;
  if ((tier === "fast" || tier === "ultrafast") && tier === bodyTier) return undefined;
  return openAiError(
    400,
    "OpenAI-Service-Tier must be fast or ultrafast and match the request body service_tier",
    "invalid_request_error",
    "invalid_request",
    "service_tier",
  );
}

/** Only concrete, public upstream tiers describe how an inference was served. */
export function reportedServiceTier(tier: unknown) {
  switch (tier) {
    case "default":
    case "flex":
    case "scale":
    case "priority":
    case "fast":
    case "ultrafast":
      return tier;
    default:
      return null;
  }
}

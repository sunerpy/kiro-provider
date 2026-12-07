import { afterEach, describe, expect, test } from "bun:test";
import type { ResponseStateObject } from "../src/server/responses/state.js";
import { handleResponses, handleStoredResponse } from "../src/server/routes/responses.js";
import { MESSAGES_FIXTURE_KEY, messagesFixture } from "./messages-regression-helpers.js";
import { fidelityFixture, nativeResponse, sse, textEvents } from "./responses-fidelity-helpers.js";

const fixtures: ReturnType<typeof fidelityFixture>[] = [];
function fixture(options?: Parameters<typeof fidelityFixture>[0]) {
  const f = fidelityFixture(options);
  fixtures.push(f);
  return f;
}

afterEach(() => {
  for (const f of fixtures.splice(0)) f.database.close();
});

describe("Responses requested and served service tiers", () => {
  for (const stream of [false, true]) {
    test.each([
      { served: "default", expected: "default" },
      { served: "priority", expected: "priority" },
      { served: null, expected: null },
      { served: undefined, expected: null },
      { served: { private: "fixture-private-tier" }, expected: null },
    ])(
      `returns and stores only a reported public tier ($expected), stream=${stream}`,
      async ({ served, expected }) => {
        const id = "resp_served_tier";
        const f = fixture({
          native: () => {
            const response = { ...nativeResponse(id), service_tier: served };
            if (!stream) return Response.json(response);
            return new Response(
              textEvents(id)
                .map((event) =>
                  sse(
                    event.response
                      ? {
                          ...event,
                          response: { ...(event.response as object), service_tier: served },
                        }
                      : event,
                  ),
                )
                .join(""),
              { headers: { "Content-Type": "text/event-stream" } },
            );
          },
        });
        const result = await f.send({
          model: "gpt-5.6-sol",
          input: "Synthetic task",
          service_tier: "auto",
          stream,
        });
        expect(result.status).toBe(200);
        if (stream) {
          const events = (await result.text())
            .split("\n")
            .filter((line) => line.startsWith("data: {"))
            .map((line) => JSON.parse(line.slice(6)));
          const states = events.filter((event) => event.response);
          expect(states.map((event) => event.type)).toEqual([
            "response.created",
            "response.completed",
          ]);
          for (const event of states) expect(event.response.service_tier).toBe(expected);
        } else expect(await result.json()).toMatchObject({ service_tier: expected });
        const stored = handleStoredResponse(
          new Request(`http://gateway/v1/responses/${id}`),
          f.dependencies,
          id,
          "retrieve",
        );
        expect(await stored.json()).toMatchObject({ service_tier: expected });
        expect(f.requests).toHaveLength(1);
      },
    );
  }

  test.each(["auto", "default"])(
    "stateless generation has no served-tier evidence for requested %s",
    async (tier) => {
      const f = fixture();
      const response = await f.send({
        model: "gpt-5.6-sol",
        input: "Synthetic task",
        store: true,
        reasoning: { effort: "max" },
        service_tier: tier,
      });
      const body = (await response.json()) as ResponseStateObject;
      expect(response.status).toBe(200);
      expect(f.canonical).toHaveLength(1);
      expect(body.service_tier).toBeNull();
      expect(f.responseStore.get("fidelity-test", body.id)?.response.service_tier).toBeNull();
    },
  );

  test("old mirrored rows do not promote an echoed default to a confirmed served tier", () => {
    const f = fixture();
    const now = Date.now();
    for (const tier of ["default", "auto", "priority"]) {
      const id = `resp_legacy_${tier}`;
      f.database.putStoredResponse(
        {
          id,
          tenantId: "fidelity-test",
          model: "gpt-5.6-sol",
          inputItemsJson: "[]",
          responseJson: JSON.stringify({ ...nativeResponse(id), service_tier: tier }),
          canonicalJson: JSON.stringify({ version: 2, transport: "kiro-native-responses" }),
          createdAt: now,
          lastSeen: now,
          expiresAt: now + 60_000,
        },
        10,
        now,
      );
      const record = f.responseStore.get("fidelity-test", id);
      expect(record?.transport).toBe("native");
      expect(record?.response.service_tier).toBe(tier === "priority" ? "priority" : null);
    }
  });

  test("stateless SSE emits an unknown served tier through completion and HTTP retrieval", async () => {
    const f = fixture();
    const { app } = messagesFixture(undefined, {
      config: { protocol_projection_mode: "v3-auto" },
      dependencies: { responseStore: f.responseStore },
    });
    const headers = {
      Authorization: `Bearer ${MESSAGES_FIXTURE_KEY}`,
      "Content-Type": "application/json",
    };
    const response = await app(
      new Request("http://fixture/v1/responses", {
        method: "POST",
        headers,
        body: JSON.stringify({
          model: "gpt-5.6-sol",
          reasoning: { effort: "max" },
          service_tier: "default",
          input: "Synthetic streaming task",
          stream: true,
          store: true,
        }),
      }),
    );
    expect(response.status).toBe(200);
    const states = (await response.text())
      .split("\n")
      .filter((line) => line.startsWith("data: {"))
      .map((line) => JSON.parse(line.slice(6)))
      .filter((e) => e.response);
    expect(states[0]?.type).toBe("response.created");
    expect(states.at(-1)?.type).toBe("response.completed");
    for (const item of states) expect(item.response.service_tier).toBeNull();
    const retrieved = await app(
      new Request(`http://fixture/v1/responses/${states.at(-1).response.id}`, { headers }),
    );
    expect(retrieved.status).toBe(200);
    expect(await retrieved.json()).toMatchObject({ service_tier: null });
  });

  test("legacy Chat Completions also rejects a header-only premium tier", async () => {
    const f = messagesFixture(undefined, { config: { enable_legacy_chat_completions: true } });
    const response = await f.app(
      new Request("http://fixture/v1/chat/completions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${MESSAGES_FIXTURE_KEY}`,
          "Content-Type": "application/json",
          "OpenAI-Service-Tier": "fast",
        },
        body: JSON.stringify({
          model: "gpt-5.6-sol",
          messages: [{ role: "user", content: "Synthetic request" }],
        }),
      }),
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { param: "service_tier" } });
    expect(f.inputs).toHaveLength(0);
  });

  for (const stateless of [false, true]) {
    test.each([
      { header: "fast", tier: undefined },
      { header: "fast", tier: "default" },
      { header: "ultrafast", tier: "auto" },
      { header: "unrecognized-private-tier", tier: "unrecognized-private-tier" },
      { header: "fast", tier: "fast" },
    ])(
      `rejects an unserviceable tier header before dispatch ($tier, stateless=${stateless})`,
      async ({ header, tier }) => {
        const f = fixture();
        const response = await handleResponses(
          new Request("http://gateway/v1/responses", {
            method: "POST",
            headers: { "Content-Type": "application/json", "OpenAI-Service-Tier": header },
            body: JSON.stringify({
              model: "gpt-5.6-sol",
              input: "Synthetic task",
              service_tier: tier,
              ...(stateless ? { reasoning: { effort: "max" } } : {}),
            }),
          }),
          f.config,
          f.dependencies,
        );
        expect(response.status).toBe(400);
        expect(await response.json()).toMatchObject({
          error: { type: "invalid_request_error", param: "service_tier" },
        });
        expect(f.requests).toHaveLength(0);
        expect(f.canonical).toHaveLength(0);
      },
    );
  }
});

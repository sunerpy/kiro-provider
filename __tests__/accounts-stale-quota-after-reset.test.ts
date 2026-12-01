import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type CliDependencies, main } from "../src/cli/main.ts";
import { AccountManager } from "../src/core/account-manager.ts";
import { QuotaRechecker } from "../src/core/quota-rechecker.ts";
import { TokenRefresher } from "../src/core/token-refresher.ts";
import { isPermanentError } from "../src/kiro/health.ts";
import type { ManagedAccount } from "../src/kiro/types.ts";
import { AccountsDatabase } from "../src/storage/accounts-db.ts";
import { captureAuditEvents } from "./audit-test-helpers.ts";

// Reproduces the 2026-12-01 report: after the monthly quota reset most
// exhausted accounts recovered, but legacy IdC rows whose 90-day OIDC
// authorization had lapsed weeks earlier kept showing
// `healthy  quota-exhausted  10000/10000`. Their refresh fails with the
// evidenced generic `400 InvalidRequestException` (`invalid_request`,
// "Invalid request"), so usage can never be re-read and the stored quota is a
// stale pre-expiry snapshot. Every credential below is a synthetic fixture.

const DAY_MS = 24 * 60 * 60 * 1000;
const LIMIT = 10_000;
const OIDC_TOKEN_URL = "https://oidc.us-east-1.amazonaws.com/token";
const USAGE_URL_PREFIX = "https://q.us-east-1.amazonaws.com/getUsageLimits";
const PROFILE_ARN = "arn:aws:codewhisperer:us-east-1:000000000000:profile/synthetic";
const LAPSED_SECRETS = [
  "synthetic-lapsed-client",
  "synthetic-lapsed-client-secret",
  "synthetic-lapsed-refresh",
  "synthetic-lapsed-access",
] as const;

const originalFetch = globalThis.fetch;
const databases: AccountsDatabase[] = [];
const directories: string[] = [];
let audit: ReturnType<typeof captureAuditEvents>;

beforeEach(() => {
  audit = captureAuditEvents();
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const database of databases.splice(0)) database.close();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
  audit.restore();
});

/**
 * Two legacy IdC rows exhausted before the reset, both with expired access
 * tokens and a quota recheck that the reset has just made due. Neither row has
 * registration metadata, exactly like accounts imported or logged in before
 * that metadata was persisted.
 */
function seedPool(now: number) {
  const directory = mkdtempSync(join(tmpdir(), "kiro-stale-quota-"));
  directories.push(directory);
  const path = join(directory, "accounts.db");
  const database = new AccountsDatabase(path);
  databases.push(database);
  const exhaustedAt = now - 19 * DAY_MS;
  const legacy = {
    authMethod: "idc",
    region: "us-east-1",
    oidcRegion: "us-east-1",
    profileArn: PROFILE_ARN,
    startUrl: "https://synthetic.awsapps.com/start",
    expiresAt: exhaustedAt + 60 * 60 * 1000,
    rateLimitResetTime: now - 1_000,
    isHealthy: true,
    failCount: 0,
    usedCount: LIMIT,
    limitCount: LIMIT,
    overageCount: 0,
    lastSync: exhaustedAt,
    lastRefreshAt: exhaustedAt - 1_000,
  } satisfies Partial<ManagedAccount>;
  database.insertAccount({
    ...legacy,
    id: "recovering-account",
    email: "recovering@example.invalid",
    clientId: "synthetic-valid-client",
    clientSecret: "synthetic-valid-client-secret",
    refreshToken: "synthetic-valid-refresh",
    accessToken: "synthetic-valid-access-expired",
  } as ManagedAccount);
  database.insertAccount({
    ...legacy,
    id: "lapsed-account",
    email: "lapsed@example.invalid",
    clientId: LAPSED_SECRETS[0],
    clientSecret: LAPSED_SECRETS[1],
    refreshToken: LAPSED_SECRETS[2],
    accessToken: LAPSED_SECRETS[3],
    // The weeks of failed probes that preceded the reset.
    refreshFailureCount: 1_683,
    refreshFailureCode: "invalid_request",
    refreshFailedAt: now - 15 * 60 * 1000,
    refreshRetryAt: now - 1_000,
  } as ManagedAccount);
  return { path, database, exhaustedAt };
}

/** Routes the real token and usage clients to the evidenced upstream answers. */
function upstream(now: number) {
  const usageAuthorizations: string[] = [];
  let tokenRequests = 0;
  globalThis.fetch = Object.assign(
    async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url === OIDC_TOKEN_URL) {
        tokenRequests += 1;
        const body = JSON.parse(String(init?.body)) as { clientId?: string };
        if (body.clientId === LAPSED_SECRETS[0]) {
          return Response.json(
            { error: "invalid_request", error_description: "Invalid request", reason: null },
            {
              status: 400,
              headers: { "x-amzn-errortype": "InvalidRequestException" },
            },
          );
        }
        return Response.json({
          accessToken: "synthetic-valid-access-renewed",
          refreshToken: "synthetic-valid-refresh-rotated",
          expiresIn: 3600,
        });
      }
      if (url.startsWith(USAGE_URL_PREFIX)) {
        usageAuthorizations.push(new Headers(init?.headers).get("authorization") ?? "");
        return Response.json({
          nextDateReset: Math.floor((now + 30 * DAY_MS) / 1000),
          usageBreakdownList: [{ currentUsage: 0, usageLimit: LIMIT, currentOverages: 0 }],
        });
      }
      throw new Error("unexpected upstream request in stale-quota fixture");
    },
    { preconnect: originalFetch.preconnect },
  );
  return { usageAuthorizations, tokenRequests: () => tokenRequests };
}

/** Runs the real CLI `accounts list` entry against the fixture database. */
async function accountsList(path: string, argv: readonly string[]): Promise<string[]> {
  const stdout: string[] = [];
  const unused = () => {
    throw new Error("accounts list must not reach this dependency");
  };
  const dependencies: CliDependencies = {
    loadConfig: unused,
    startServer: unused,
    runLogin: unused,
    runAccountRefresh: unused,
    runImportAccounts: unused,
    checkForUpdate: unused,
    runSelfUpdate: unused,
    openDb: () => new AccountsDatabase(path),
    confirm: async () => false,
    stdout: (line) => stdout.push(line),
    stderr: () => undefined,
  };
  expect(await main(["accounts", "list", ...argv], dependencies)).toBe(0);
  return stdout;
}

function tableRow(lines: readonly string[], email: string): string[] {
  const row = lines.find((line) => line.startsWith(email));
  if (!row) throw new Error("fixture account missing from accounts list output");
  return row.trim().split(/\s{2,}/);
}

describe("quota display after the monthly reset", () => {
  test("a lapsed legacy authorization is reported as refresh-failed, not as an unreset quota", async () => {
    const now = Date.now();
    const pool = seedPool(now);
    const calls = upstream(now);
    const manager = new AccountManager(pool.database.getAccounts(), "sticky", pool.database);
    const rechecker = new QuotaRechecker({
      accountManager: manager,
      tokenRefresher: new TokenRefresher(manager, 300_000),
      intervalMs: 900_000,
      usageRefreshIntervalMs: 900_000,
      timeoutMs: 10_000,
      concurrency: 4,
    });

    // The maintenance pass that runs once the reset makes both rechecks due.
    await rechecker.recheckDueAccounts(manager.reconcileFromDb(), new AbortController().signal);

    const recovered = pool.database.getById("recovering-account");
    const lapsed = pool.database.getById("lapsed-account");
    expect(recovered?.usedCount).toBe(0);
    expect(recovered?.refreshFailureCount).toBeUndefined();
    // Usage cannot be re-read without a refreshed token: the snapshot stays stale.
    expect(lapsed?.usedCount).toBe(LIMIT);
    expect(lapsed?.lastSync).toBe(pool.exhaustedAt);
    expect(lapsed?.refreshFailureCount).toBe(1_684);
    expect(lapsed?.refreshFailureCode).toBe("invalid_request");
    // The #141 contract stands: a generic invalid_request never parks an account.
    expect(lapsed?.isHealthy).toBe(true);
    expect(isPermanentError(lapsed?.unhealthyReason)).toBe(false);
    expect(calls.tokenRequests()).toBe(2);
    expect(calls.usageAuthorizations).toEqual(["Bearer synthetic-valid-access-renewed"]);
    expect(
      audit
        .events("quota_recheck_failed")
        .map(({ error_name, error_code }) => ({ error_name, error_code })),
    ).toEqual([{ error_name: "KiroTokenRefreshError", error_code: "invalid_request" }]);

    const table = await accountsList(pool.path, []);
    expect(tableRow(table, "recovering@example.invalid")).toEqual([
      "recovering@example.invalid",
      "us-east-1",
      "healthy",
      "available",
      "0/10000",
    ]);
    expect(tableRow(table, "lapsed@example.invalid")).toEqual([
      "lapsed@example.invalid",
      "us-east-1",
      "healthy",
      "refresh-failed",
      "10000/10000",
    ]);

    const details = await accountsList(pool.path, ["--details"]);
    const lapsedDetails = tableRow(details, "lapsed-account");
    expect(lapsedDetails[5]).toBe("refresh-failed");
    expect(lapsedDetails[8]).toBe(new Date(pool.exhaustedAt).toISOString());
    expect(lapsedDetails[11]).toBe("invalid_request");

    const json = JSON.parse((await accountsList(pool.path, ["--json"])).join("\n")) as Array<
      Record<string, unknown>
    >;
    expect(json.find(({ id }) => id === "lapsed-account")).toMatchObject({
      health: "healthy",
      availability: "refresh-failed",
      used_count: LIMIT,
      limit_count: LIMIT,
      last_sync: new Date(pool.exhaustedAt).toISOString(),
      refresh_failure_code: "invalid_request",
      refresh_failure_count: 1_684,
    });

    const sorted = await accountsList(pool.path, ["--sort", "availability", "--json"]);
    expect(
      (JSON.parse(sorted.join("\n")) as Array<{ availability: string }>).map(
        ({ availability }) => availability,
      ),
    ).toEqual(["available", "refresh-failed"]);

    const printed = [...table, ...details, ...sorted].join("\n");
    for (const secret of LAPSED_SECRETS) expect(printed).not.toContain(secret);
  });
});

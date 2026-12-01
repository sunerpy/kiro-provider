import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatAccountRefreshSummary } from "../src/cli/account-output.ts";
import { runAccountRefresh } from "../src/cli/refresh-accounts.ts";
import { ConfigSchema } from "../src/config/schema.ts";
import type { ManagedAccount } from "../src/kiro/types.ts";
import { AccountsDatabase } from "../src/storage/accounts-db.ts";
import { captureAuditEvents } from "./audit-test-helpers.ts";

// `accounts refresh` on an exhausted row inside its persisted authentication
// backoff makes no network call. It used to print only the generic
// REFRESH_BACKOFF reason, hiding the failure behind the backoff, and to push the
// row's next automatic quota recheck a whole recheck interval further out.
// Every credential below is a synthetic fixture.

const DAY_MS = 24 * 60 * 60 * 1000;
const SECRETS = [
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

// The exhausted row is next probed once both its backoff and its scheduled
// recheck have passed, whichever of the two comes later.
test.each([
  ["earlier", 120_000],
  ["later", 1_200_000],
] as const)(
  "manual refresh inside an auth backoff reports the real failure and keeps a %s scheduled recheck",
  async (_order, recheckOffset) => {
    const now = Date.now();
    const retryAt = now + 600_000;
    const recheckAt = now + recheckOffset;
    const directory = mkdtempSync(join(tmpdir(), "kiro-refresh-backoff-"));
    directories.push(directory);
    const path = join(directory, "accounts.db");
    const database = new AccountsDatabase(path);
    databases.push(database);
    database.insertAccount({
      id: "lapsed-account",
      email: "lapsed@example.invalid",
      authMethod: "idc",
      region: "us-east-1",
      oidcRegion: "us-east-1",
      clientId: SECRETS[0],
      clientSecret: SECRETS[1],
      refreshToken: SECRETS[2],
      accessToken: SECRETS[3],
      expiresAt: now - 19 * DAY_MS,
      rateLimitResetTime: recheckAt,
      isHealthy: true,
      failCount: 0,
      usedCount: 10_000,
      limitCount: 10_000,
      lastSync: now - 19 * DAY_MS,
      refreshFailureCount: 7,
      refreshFailureCode: "invalid_request",
      refreshFailedAt: now - 60_000,
      refreshRetryAt: retryAt,
    } as ManagedAccount);
    let networkCalls = 0;
    globalThis.fetch = Object.assign(
      async () => {
        networkCalls += 1;
        throw new Error("a backed-off probe must not reach the network");
      },
      { preconnect: originalFetch.preconnect },
    ) as typeof fetch;

    const summary = await runAccountRefresh(
      ConfigSchema.parse({ api_keys: ["synthetic-local-key"] }),
      { identifier: "lapsed@example.invalid" },
      { openDb: () => new AccountsDatabase(path) },
    );

    expect(networkCalls).toBe(0);
    expect(summary.failed).toBe(1);
    expect(summary.accounts).toHaveLength(1);
    const [result] = summary.accounts;
    expect(result).toMatchObject({
      tokenStatus: "failed",
      usageStatus: "skipped",
      quotaStatus: "exhausted",
      error: `REFRESH_BACKOFF: Credential refresh is temporarily backed off until ${new Date(retryAt).toISOString()} (last failure: invalid_request, 7 consecutive)`,
    });
    const row = database.getById("lapsed-account");
    // The persisted backoff already gates the next probe: nothing is pushed out.
    expect(row?.rateLimitResetTime).toBe(recheckAt);
    expect(row?.refreshRetryAt).toBe(retryAt);
    // Meeting a backoff is not another authentication failure.
    expect(row?.refreshFailureCount).toBe(7);
    expect(row?.usedCount).toBe(10_000);
    expect(
      audit
        .events("quota_recheck_failed")
        .map(({ error_code, next_recheck_at }) => ({ error_code, next_recheck_at })),
    ).toEqual([{ error_code: "REFRESH_BACKOFF", next_recheck_at: Math.max(retryAt, recheckAt) }]);

    const printed = formatAccountRefreshSummary(summary, false).join("\n");
    expect(printed).toContain("last failure: invalid_request, 7 consecutive");
    const printedJson = formatAccountRefreshSummary(summary, true).join("\n");
    for (const secret of SECRETS) {
      expect(printed).not.toContain(secret);
      expect(printedJson).not.toContain(secret);
      expect(JSON.stringify(audit.events())).not.toContain(secret);
    }
  },
);

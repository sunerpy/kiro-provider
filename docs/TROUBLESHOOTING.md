# Troubleshooting

[简体中文](readme/TROUBLESHOOTING.zh-CN.md) · English

A symptom-first runbook for operators. Every entry names the signal to look at
(an audit event, an `accounts list --details` availability value, or an HTTP
status and `error.code`), the cause, and the remedy. The field reference for
every knob mentioned here is [CONFIGURATION.md](CONFIGURATION.md); the
in-stream error codes are specified in
[STREAM_ERROR_CONTRACT.md](STREAM_ERROR_CONTRACT.md).

## Where the signals live

- **Audit log.** One JSON object per line on stderr. `log_level` (default
  `info`) is the minimum level emitted; `debug` enables the opt-in
  `request_shape` diagnostic. Fields hold counts, booleans, enumerated labels,
  and 16-hex-character `auditHash` values (`account_hash`, `conversation_hash`,
  `detail_hash`); the log never carries prompt text, tool arguments, tokens,
  or signatures.
- **`kiro-provider accounts list --details`** (or `--json`). The
  `AVAILABILITY` column is the selection view of each account:

  | Value             | Meaning                                                                                                                 |
  | ----------------- | ----------------------------------------------------------------------------------------------------------------------- |
  | `available`       | Healthy, not rate-limited, quota not exhausted.                                                                         |
  | `rate-limited`    | A `429`/backoff window is active until `RECHECK_AT`.                                                                    |
  | `refresh-failed`  | Authentication refresh failed; inspect `AUTH_ERROR` and `AUTH_RETRY_AT`. An elapsed retry time does not prove recovery. |
  | `unhealthy`       | Marked unhealthy for a transient reason (`HEALTH` is `unhealthy`).                                                      |
  | `overage-blocked` | Healthy and within quota, but `stop_on_overage` excludes it because its paid overage count exceeds `overage_threshold`. |
  | `quota-exhausted` | Kiro reported the quota as used up; a due probe re-admits it.                                                           |
  | `needs-relogin`   | The refresh token or OIDC client is permanently dead; only `accounts relogin` recovers it.                              |

  Once a refresh failure leaves no unexpired access token, the column reports
  `refresh-failed` instead of either quota state, because `USAGE` is then a
  snapshot that can no longer be re-read. Routing never selects such a row;
  when every quota-blocked row is like this, requests get the authentication
  error instead of a quota error.
  With many accounts, `--sort availability` puts the rows in that same order,
  worst last, and `--sort usage --order desc` brings the accounts closest to
  their quota to the top.

- **HTTP status and `error.code`.** OpenAI-shaped routes return
  `{ "error": { "type", "code", "message" } }`; `/v1/messages` returns the
  Anthropic envelope, where quota `402` becomes `429 rate_limit_error` and the
  provider code is preserved in the message text.

### `journalctl` recipes for the systemd user service

The audit log is the service's stderr, so the journal is the log. `-o cat`
prints only the message, which keeps every line a parsable JSON object.

```bash
# Last 200 lines, human-readable
journalctl --user -u kiro-provider.service -n 200 --no-pager

# Warnings and errors in the last hour
journalctl --user -u kiro-provider.service --since -1h -o cat --no-pager \
  | grep -E '"level":"(warn|error)"'

# Follow one event type live
journalctl --user -u kiro-provider.service -f -o cat \
  | grep --line-buffered -F '"event":"sdk_stream_terminal"'

# Token-refresh failures per account hash (needs jq)
journalctl --user -u kiro-provider.service --since -1d -o cat --no-pager \
  | grep -F '"event":"account_token_refresh_failed"' \
  | jq -r '[.timestamp, .account_hash, .error_code, .refresh_token_dead] | @tsv'

# Count terminal provenance values for the day
journalctl --user -u kiro-provider.service --since today -o cat --no-pager \
  | grep -F '"event":"sdk_stream_terminal"' \
  | jq -r '.terminal_provenance' | sort | uniq -c

# Everything about one account (hash from `accounts list --json` is not the
# audit hash; copy `account_hash` from any event that names the account)
journalctl --user -u kiro-provider.service --since -1d -o cat --no-pager \
  | grep -F '"account_hash":"0123456789abcdef"'
```

Without systemd, redirect stderr to a file when starting `kiro-provider serve`
and apply the same `grep`/`jq` filters to it.

## Accounts and quota

### An account shows `needs-relogin`; the log has `account_token_refresh_failed`

- **Look at:** `accounts list --details` → `AVAILABILITY` `needs-relogin`;
  audit `account_token_refresh_failed` (`warn`) with `refresh_token_dead:
true` and an `error_code` such as `invalid_grant`, `InvalidGrantException`,
  `ExpiredTokenException`, or `InvalidTokenException`; the background
  maintenance pass logs the same condition as
  `account_maintenance_token_refresh_failed`.
- **Cause:** Kiro's token service rejected the refresh token or the OIDC client
  registration itself. Access-token errors (`bearer token ... is invalid`) are
  _not_ permanent and are handled by a forced refresh; only the refresh-dead
  markers park the account.
- **Remedy:** `kiro-provider accounts relogin <id|email>`. The account keeps
  its internal ID and session-affinity rows. A transient `error_code` such as
  `NETWORK_ERROR` or a bare `HTTP_<status>` (proxy or WAF HTML, empty body)
  never marks the account dead; it records a separate authentication backoff,
  then the pipeline switches to an available account and maintenance retries
  when that backoff expires. `refresh_token_dead: false` means the failure is not proven permanent;
  it can also be an OIDC `invalid_request`, not just a network or proxy failure.

### Authentication refresh fails although quota remains

The background maintenance loop runs every minute by default and refreshes
access tokens five minutes before expiry. A successful generation immediately
after login does not establish that the next refresh will succeed.
Token candidates rotate fairly across passes. The token phase uses at most
half the existing maintenance deadline, leaving the remainder for quota and
usage; cancelling that waiter does not cancel a shared refresh or classify it
as an authentication failure.

- Refresh failures have separate, persistent authentication state. The first
  retry is delayed by 30 seconds; repeated failures back off exponentially to
  15 minutes. `accounts list --details` exposes `AUTH_ERROR`, `AUTH_RETRY_AT`,
  `CLIENT_EXPIRES`, and `LAST_REFRESH`; `--json` exposes the corresponding
  lifecycle timestamps, bounded failure count, and classification enum, never
  credentials. The account remains `refresh-failed` until a successful refresh
  or a new login clears that state. Reaching the retry time permits a probe; it
  does not mark the credentials healthy automatically.
- When every otherwise usable account fails authentication refresh, the result
  is `503 upstream_token_refresh_failed`, including in a mixed pool containing
  unrelated quota-exhausted rows. Messages projects this as `overloaded_error`,
  not a quota `429 rate_limit_error`. A genuine upstream quota rejection keeps
  its existing quota contract.
- `invalid_request` alone is not enough to mark an account permanently dead.
  Known revoked/expired grant codes, OAuth `expired_token`, and a known-expired
  OIDC client registration require re-login. New direct logins retain the
  registration issue/expiry times returned by Kiro; legacy rows with no such
  metadata remain unknown, not guessed expired.
- Refresh success, failure, and cooldown updates are bound to the credential
  tuple that started the operation. A late result cannot overwrite or disable
  a newer login; ordinary usage updates do not invalidate that protection.
- Imported OpenCode credentials are a one-time snapshot, not a live credential
  database. Do not reintroduce shared database access or repeatedly overwrite a
  newer local login from an older import. Refreshing an access token cannot
  revive a revoked grant or extend an expired client registration indefinitely.

Use `kiro-provider accounts relogin <id|email>` for confirmed permanent expiry.
For `invalid_request`, inspect the safe error classification and issuer region;
if the authorization is no longer usable, re-login rather than repeatedly
clearing a rate-limit timer. Never print refresh tokens or client secrets while
diagnosing this condition.

### Builder ID approval succeeds, then profile discovery returns HTTP 403

- **Cause:** `v3.5.2` through `v3.8.6` sent every new device login through Kiro
  `List-Available-Profiles`. AWS Builder ID authentication succeeds, but Kiro
  deliberately rejects that organization-profile operation for personal
  accounts, so the provider discarded the valid token before opening its local
  account database. Changing the OIDC region or supplying `--profile-arn` does
  not make that operation valid.
- **Remedy:** Upgrade to a build containing the Builder ID profile fix and run
  `kiro-provider login` again. Fixed builds skip the unsupported catalog only
  when the login is provably Builder ID and use the same fixed request-level
  service profile as the shipped Kiro CLI. IAM Identity Center logins still use
  strict profile discovery and never receive this fallback. If direct login is
  temporarily unavailable, import an already authenticated
  `opencode-kiro-auth` database, or use
  `accounts import --format kiro-client --from <file|->` with a supported legacy
  BuilderId export on a fixed build. Do not copy tokens or edit `accounts.db` by
  hand.

### `profileArn is required for this request` after an IAM Identity Center login

- **Cause:** The account row has no `profile_arn`. Older direct-login builds could
  store the OIDC token and start URL without discovering the Kiro profile, so
  runtime requests reached Kiro without the required profile binding.
- **Remedy:** Run `kiro-provider accounts relogin <id|email>`. Current builds call
  Kiro `List-Available-Profiles` directly and persist the selected ARN before
  usage or inference. No Kiro CLI installation is involved. If the identity has
  multiple profiles, pass `--profile-arn <arn>`; an unavailable ARN or ambiguous
  profile list fails before credentials are written. The provider keeps the
  token's OIDC region separate from the runtime region encoded by that ARN.

### A row shows the placeholder email `builder-id@aws.amazon.com`

- **Look at:** `accounts list` → `EMAIL` column; the `login` command printed
  `Warning: Kiro usage did not include an account email; storing the
placeholder ...`.
- **Cause:** The IAM Identity Center / Builder ID device-code flow does not
  return an email; the provider fills it from Kiro's `getUsageLimits`
  response. If that lookup failed or the response carried no `email`, the
  placeholder is stored.
- **Remedy:** `kiro-provider accounts refresh <id>` once the usage endpoint is
  reachable; the email is updated on the next successful usage sync. The
  placeholder is functional (selection uses the account ID), but
  `accounts relogin` against a placeholder row accepts any Kiro identity, so
  verify the row is the account you meant before re-authenticating. Two
  placeholder rows cannot be told apart by email; use the `ID` column.

### Usage still shows the old quota after the monthly reset

- **Look at:** `accounts list --details` → `AVAILABILITY` `refresh-failed`,
  `AUTH_ERROR` `invalid_request`, `LAST_SYNC` and `LAST_REFRESH` from before
  the reset, `TOKEN_EXPIRES` in the past, and often `CLIENT_EXPIRES` `-`;
  audit `quota_recheck_failed` (`warn`, `error_name` `KiroTokenRefreshError`,
  `error_code` `invalid_request`) about every 15 minutes by default (the
  longer of `quota_recheck_interval_ms` and the refresh backoff, which caps at
  15 minutes), while the rows that did recover log
  `quota_exhausted_account_recovered`. `quota_exhausted_accounts_excluded`
  still counts these rows and reports them as `credential_blocked_count`.
  On the stateless pipeline (Messages, Chat, and Responses requests routed
  there), when no verifiable exhausted row remains, requests get
  `503 upstream_token_refresh_failed` (`overloaded_error` on `/v1/messages`)
  with `Retry-After` at the earliest next quota probe, and exhausted rows that
  need re-login give `503 no_healthy_accounts`. A replay-bound request whose
  owner is such a row gets `503 reasoning_replay_account_refresh_failed`, or
  `403 reasoning_replay_account_reauthentication_required` for an owner that
  needs re-login, regardless of the rest of the pool. Builds before this note
  answered all of these with a quota error (`402 quota_exhausted`,
  `402 reasoning_replay_account_quota_exhausted`). The native Responses lane
  never returned 402 here; it answers the same pool with
  `503 no_healthy_accounts` or `response_account_unavailable`.
- **Cause:** Reading usage needs a valid access token. When the underlying
  authorization has lapsed, every refresh fails, so the provider never sees
  the new quota window and `USAGE` keeps the snapshot taken before the first
  failure. The 2026-12-01 report traced to legacy IAM Identity Center rows
  whose authorization had lapsed 90 days after their original login, weeks
  before the reset; 90 days is also the lifetime new logins record in
  `CLIENT_EXPIRES`. The evidence does not tell a client-registration expiry
  from the end of an extended session. The IAM Identity Center OIDC token
  endpoint (`oidc.<region>.amazonaws.com`) answered each refresh with the
  generic `400 InvalidRequestException` (`invalid_request`, "Invalid
  request"). Those rows predate persisted registration metadata, so the
  provider cannot prove the expiry and keeps retrying instead of reporting
  `needs-relogin`. Builds before this note checked `quota-exhausted` before
  `refresh-failed`, so such a row read `healthy quota-exhausted` at its limit
  and looked like a quota that never reset.
- **Remedy:** `kiro-provider accounts relogin <id|email>` for each such row;
  it keeps the internal account ID. Do not wait for another reset. When
  `LAST_REFRESH` is days old (or `-`) and every recheck fails with
  `invalid_request`, the authorization is no longer usable. A new login
  records `CLIENT_EXPIRES`; once that time passes the row is reported as
  `needs-relogin` without further refresh attempts. An authorization that
  ends earlier, for example under a shorter extended-session limit, still
  shows `refresh-failed` as described above. IAM Identity Center rows
  (`AUTH` `idc`) whose `CLIENT_EXPIRES` is `-` have no recorded login or
  expiry time; re-login them proactively (90 days was the lifetime observed
  here).

### `quota-exhausted` vs `overage-blocked`, and `402 quota_exhausted` vs `402 paid_overage_blocked`

- **Look at:** `accounts list --details` → `AVAILABILITY`, `USAGE`, and
  `OVERAGE` columns; audit `quota_exhausted_account_persisted` (`warn`,
  `account_hash`, `recheck_after`), `quota_exhausted_accounts_excluded`
  (`info`, `account_count`, `credential_blocked_count`), and
  `quota_exhausted_account_recovered`
  (`info`); HTTP `402` with `error.code` `quota_exhausted` or
  `paid_overage_blocked` (on `/v1/messages`: `429 rate_limit_error` with the
  code in the message).
- **Cause:**
  - `quota-exhausted`: Kiro reported the account's quota as used up (an
    upstream `402`, or a usage snapshot at the limit). The account stays
    healthy and is re-admitted only after a due authoritative usage probe
    confirms a new quota window (`quota_recheck_interval_ms`, or the reset
    time Kiro reports).
  - `overage-blocked`: the account still has quota or is in paid overage, but
    `stop_on_overage` (default `true`) excludes any account whose overage
    count exceeds `overage_threshold` (default `0`). This is a selection gate,
    not a health signal; the next usage sync re-evaluates it.
  - `402 quota_exhausted`: every otherwise eligible account is exhausted, and
    at least one exhausted row can still verify its quota. Exhausted rows
    whose credentials cannot re-read their usage (refresh failing with an
    expired access token, or needs-relogin) do not count; when only such rows
    are left, the answer is the authentication error described in
    [Usage still shows the old quota after the monthly reset](#usage-still-shows-the-old-quota-after-the-monthly-reset).
  - `402 paid_overage_blocked`: every otherwise eligible account is blocked
    only by the overage gate.
- **Remedy:** For quota exhaustion, wait for the reset (the `Retry-After`
  header and `rate_limit_wait_for_reset` show the wait) or add accounts. For
  overage blocking, decide explicitly: set `stop_on_overage: false` to
  knowingly spend paid overage, or raise `overage_threshold`. Do not mark the
  account unhealthy; it is not.

### `503 no_healthy_accounts` or `503 upstream_token_refresh_failed`

- **Look at:** HTTP `503` with `error.code` `no_healthy_accounts` ("All
  accounts are unhealthy or rate-limited") or `upstream_token_refresh_failed`
  ("Token refresh failed for every usable Kiro account"); audit
  `account_token_refresh_failed` / `account_token_refresh_retry`,
  `rate_limit_wait_for_reset` (`wait_ms`, `remaining_ms`), and
  `accounts list --details` for the per-account reason.
- **Cause:** `no_healthy_accounts` means no account passed selection within
  `request_timeout_ms`: all are `rate-limited`, `unhealthy`, `needs-relogin`,
  `quota-exhausted`, or `overage-blocked`, or the model is unavailable to the
  remaining ones (`account_model_unavailable`). When the earliest
  rate-limit reset fits inside the request deadline the pipeline waits for it
  instead of failing. `upstream_token_refresh_failed` means every candidate
  failed its access-token refresh during this request or is still inside the
  backoff of an earlier failure; a network or proxy outage that affects all
  accounts at once produces exactly this. It also answers a pool whose only
  quota-blocked rows are stale snapshots behind a failing refresh.
- **Remedy:** Read the availability column first. `needs-relogin` →
  `accounts relogin`; `rate-limited` → wait for `RECHECK_AT`;
  `overage-blocked` → see the previous entry; `refresh-failed` with
  `AUTH_ERROR` `invalid_request` and a `LAST_REFRESH` days old (or `-`) →
  `accounts relogin`, as in
  [Usage still shows the old quota after the monthly reset](#usage-still-shows-the-old-quota-after-the-monthly-reset).
  For other `upstream_token_refresh_failed` causes, check `proxy_url` and
  outbound connectivity, then `kiro-provider accounts refresh --all` to
  confirm the token endpoint is reachable again. A row still inside its
  refresh backoff only reports `REFRESH_BACKOFF until <time>`; run the check
  again after that time. `GET /ready` returning
  `no_active_accounts` is the same condition seen from the readiness probe.

## Streams

### `502 upstream_stream_incomplete` / `upstream_stream_error`, and accepted streams

- **Look at:** Non-stream requests return HTTP `502` with `error.type`
  `upstream_error` and the code; streams end with the same code in the
  terminal frame (`response.failed` for Responses, an `error` frame for Chat,
  `overloaded_error` for Anthropic). In the audit log the incident itself is
  `sdk_stream_upstream_error` (`warn`, with `error_code`,
  `error_disposition`, `error_type`, hashed messages, `raw_event_count`,
  `last_event_type`, `event_type_counts`) or `sdk_stream_idle_timeout`
  (`warn`, `idle_timeout_ms`). Around it, the stream-resilience layer emits:

  | Event                                         | Level  | Fields                                                                  | Meaning                                                                                                                                                                         |
  | --------------------------------------------- | ------ | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `sdk_stream_attempt_retry`                    | `warn` | `attempt`, `max_attempts`, `error_code`, `same_account`, `account_hash` | A recoverable attempt failed before publication; this includes an omitted-thinking stream that received zero raw frames, so a bounded replacement is allowed.                   |
  | `sdk_stream_attempts_exhausted`               | `warn` | `attempt`, `max_attempts`, `error_code`, `account_hash`                 | Pre-publication recovery exhausted its attempt budget; the last failure becomes HTTP `502`.                                                                                     |
  | `sdk_stream_empty_completion_retry`           | `warn` | `attempt`, `max_attempts`, `account_hash`                               | Non-stream collection obtained an empty witnessed completion; one same-account replacement is allowed within the budget.                                                        |
  | `sdk_stream_transport_error_after_completion` | `warn` | `error_code`, `account_hash`, `completion_witnessed`                    | The transport failed _after_ an authoritative completion witness (token usage or a valid metering event). The completed turn is delivered; the error is recorded, not surfaced. |

- **Cause:** `upstream_stream_error` is a reader, decoder, transport, or
  embedded upstream failure; `upstream_stream_incomplete` is a clean EOF
  without a completion witness. Check `X-Request-ID`, `attempt_id`, phase and
  the first/last failure evidence. Since v3.1.1 an accepted stream is not
  replayed, even if it produced only lifecycle or partial argument events. For
  omitted-thinking prefix inspection, a transport failure with
  `raw_event_count: 0` has no upstream acceptance evidence and may use the
  bounded in-request retry; any raw frame keeps the no-replay boundary.
  Absence of a retry event does not establish which upstream component failed.
- **Remedy:** Downstream retries as a replacement attempt with the same
  session key (see the contract), within its existing total budget and with
  no replay of side effects. Correlate actual upstream status/request IDs
  before attributing an account, region or network outage. Raw activity
  refreshes idle but never the total deadline. Raising `stream_max_attempts`
  does not change the accepted-stream boundary.

### Reading `sdk_stream_terminal`: "the assistant announced a next step and stopped"

Every stream ends with exactly one `sdk_stream_terminal` event (`info`).
Fields: `terminal_provenance`, `completion_witnessed`, `witness_kind`,
`reasoning_chars`, `visible_chars`, `tool_count`, `tool_intent_open`,
`finish_reason_synthesized`, plus `account_hash` and `conversation_hash`.

| `terminal_provenance` | What happened                                                                                   | Who to blame                                 |
| --------------------- | ----------------------------------------------------------------------------------------------- | -------------------------------------------- |
| `normal_complete`     | Kiro sent a completion witness and the stream closed cleanly.                                   | Nobody: this is Kiro ending the turn.        |
| `idle_timeout`        | No upstream event for `stream_idle_timeout_ms`.                                                 | Transport / upstream stall.                  |
| `upstream_error`      | The SDK reader or Kiro reported an error mid-stream.                                            | Transport / upstream.                        |
| `consumer_cancel`     | The client closed the response before the stream ended.                                         | The client (its own timeout or user cancel). |
| `external_abort`      | The provider aborted the upstream: `request_timeout_ms` deadline, shutdown, or lock compromise. | Provider configuration or lifecycle.         |

When a user reports "the model said _Next, I'll run the tests_ and then
stopped":

1. Find the turn's `sdk_stream_terminal`.
2. `terminal_provenance: normal_complete`, `completion_witnessed: true`, and
   `tool_count: 0` means Kiro ended the turn without emitting a tool call.
   The provider delivered everything it received; the "stop" is model
   behaviour, not a truncated stream. `tool_intent_open: true` records that
   the visible text ended on an announced action with no tool call behind
   it, which is the pattern to count when comparing prompts or projection
   modes. `finish_reason_synthesized: true` is normal here: Kiro exposes no
   stop reason, so the provider derives `end_turn` / `tool_use` from
   `tool_count`.
3. `upstream_error` or `idle_timeout` is a transport incident: the client
   received the typed in-stream error and should retry per the contract; look
   for the matching `sdk_stream_upstream_error` / `sdk_stream_idle_timeout`
   and any retry events.
4. `consumer_cancel` means the client left first. Check the client's
   read/idle timeout before suspecting the gateway; the provider then aborted
   the upstream request so the account lease was released.
5. Compare `visible_chars` and `reasoning_chars` with what the client shows.
   A large `reasoning_chars` with small `visible_chars` on a `normal_complete`
   is a model that thought and answered briefly, not a lost stream.

### `502 Upstream returned an undeclared tool call` (`unknown_upstream_tool`)

The model called a tool that the current request does not declare. Claude Code
retries a 502 several times with the same history, so the same call can fail
on every retry. The log has `sdk_stream_upstream_error` with
`error_code: unknown_upstream_tool` and no tool name.

A Messages request that withholds declarations (`defer_loading`, which Claude
Code sends whenever tool search is on) forwards such a call to the client
instead, with an `undeclared_tool_call_forwarded` event. The 502 therefore
remains only when the request withholds nothing, its thinking signature is a
gateway replay token (effective display `omitted`), or the name is `web_search`
or outside `[A-Za-z0-9_-]{1,128}`. Under `tool_choice: none` the code is
`upstream_tool_choice_violation` instead. Run `/compact` or start a new session
when one conversation keeps repeating the call. See
[Claude Code compatibility](CLAUDE_CODE.md#compatibility-boundary).

## Reasoning replay

### `400 unsupported_reasoning_display`

- **Look at:** Claude Code reports `capability_rejected:thinking.display:
summarized cannot be represented by Kiro`; the provider audit identifies
  `unsupported_reasoning_display` with `param: thinking.display`.
- **Cause:** A shared `showThinkingSummaries: true` setting or explicit
  `--thinking-display summarized` flag asks for summaries on a model whose
  summary display the gateway cannot represent.
- **Action:** Upgrade the provider: Fable 5.1 and 5.2, Opus 5.5, Sonnet 5.5,
  and Haiku 5.5 preserve an explicit `summarized` request, including its effort
  and signed tool history. Other models still reject summaries.
  Use the updated repository `kiroclaude` launcher, which sets
  `showThinkingSummaries: false` in its Kiro overlay. For an explicit display
  override, launch with `--thinking-display omitted`:

  ```bash
  PATH="$PWD/scripts:$PATH" kiroclaude --thinking-display omitted
  ```

  This changes display only; Ultra/xhigh or max effort and opaque signed
  reasoning replay remain enabled. It does not edit shared Claude settings.
  Other API clients must request a supported display explicitly; unsupported
  summaries on other models still receive the typed rejection.

### `400 invalid_reasoning_signature`

- **Look at:** HTTP `400`, `error.code` `invalid_reasoning_signature`
  (Anthropic envelope: `invalid_request_error` with the same message). The
  upstream message names the offending block, e.g. `messages.1.content.0:
Invalid signature in thinking block`.
- **Cause:** Kiro validates replayed `thinking` signatures server-side. The
  client echoed a `thinking` block whose `signature` was altered, truncated,
  re-encoded, or produced by a different model/provider. Changing the signed
  system/tool/history prefix can also invalidate it on the same account.
  Cross-account portability is limited to the verified model/region/runtime/
  profile cells; it does not authorize arbitrary prefix changes.
- **Remedy:** Replay the original signed context exactly. If it cannot be
  reconstructed, preserve the old transcript and transfer visible task state
  into a fresh conversation, explicitly acknowledging the loss of hidden
  reasoning. Outside a migrated portable replay, the provider does not retry,
  switch accounts, or degrade silently on this error, and does not mark the
  account unhealthy. When this `400` lands on an attempt that
  `reasoning_replay_account_failover: "verified"` had just migrated to another
  account, it is handled as a rejected migration instead (see
  `400 reasoning_replay_migration_rejected` below): one bounded fallback runs
  on the origin account and conversation, and if the
  origin is unavailable the client receives `reasoning_replay_migration_rejected`
  rather than this code.

### `400 ... is not a valid single assistant reasoning block` (Claude Code)

- **Look at:** HTTP `400` from `/v1/messages`, audit code
  `invalid_reasoning_replay`, and a path such as `messages.11.content.1`.
- **Cause:** Some earlier gateway responses could leave two different
  signature-only `thinking` blocks in one Claude Code assistant tool turn. Kiro
  history has only one reasoning slot, so replaying either signature would be a
  guess and replaying both is impossible.
- **Remedy:** Current builds preserve the visible assistant/tool history, omit
  all conflicting empty direct-reasoning envelopes, emit the response header
  `x-kiro-reasoning-replay-mode: conflict-omitted`, and write the sanitized warn
  event `anthropic_reasoning_replay_conflict_omitted` with message/block counts.
  This repair is deliberately narrow: non-empty reasoning, provider `kr1_` /
  `kr2_` tokens, redacted blocks, or mixed conflict types still fail closed.

### Fable conflicting upstream reasoning signatures

Enabled Fable 5.1, Fable 5.2 or Opus 5.5 thinking with effective `display: omitted` can
safely omit the entire conflicting signature-only prefix before any output is
published. The
prefix is bounded to 128 events and 1 MiB and must contain no reasoning text or
redacted payload. The provider continues the same upstream request, emits
`x-kiro-reasoning-replay-mode: conflict-omitted` and a count-only
`anthropic_output_reasoning_conflict_omitted` audit, and does not capture, store
or mint a token for that reasoning. Non-empty, mixed, late or oversized
conflicts remain fatal. After HTTP headers are committed, failure is an SSE
error rather than a replacement HTTP 502.

On Opus 5.5 and Fable 5.2, older builds can return `502 Kiro emitted conflicting reasoning outside the empty-signature prefix` when Kiro sends a standalone `{"text":""}` reasoning event before the first signature. The gateway now recognizes that leading frame and counts it against the same bounds. An empty redacted field or an unsigned event among the signatures still fails the integrity check. The recovery audit records `leading_empty_text_event_count` when present. [Incident and regression evidence](audits/evidence/leading-empty-reasoning-2026-12-10.json).

A Fable 5.2 session can continue with its existing tool history and effort, including `xhigh` and `max`. A large Fable 5.2 prefix with no conflict observed at the lookahead limit returns to ordinary strict signature validation. A prepublication `invalid_upstream_reasoning` 502 carries `x-should-retry: false` to avoid repeating an accepted generation. See the [Fable 5.2 recovery evidence](audits/evidence/fable-5-2-prefix-2026-12-10.json).

### Claude upgrade withdraws `TaskOutput`

Older Claude histories can contain completed `TaskOutput` calls even when a
newer client no longer declares that tool. Messages now validates those
call/result pairs independently from current tool declarations. New output
must still match the current tools and schemas. Repeated `continue` requests
cannot repair an older provider's `missing_tool_declaration` rejection.

This local fix does not rewrite signed history. If a changed tool prefix
causes `invalid_reasoning_signature`, use the signed-context guidance above;
do not synthesize a current declaration for an unavailable tool.

### Memory-pressure background stops and ConnectionRefused

Check the provider listener, `systemctl --user status kiro-provider.service`
and its journal before assuming a firewall failure. An OOM-killed provider
cannot accept loopback connections. Claude's background-command pressure
reaper can independently stop an idle command; that notice alone does not
identify which process exhausted memory.

The provider's global request/body admission budgets reject excess work with
503 and `Retry-After: 1` before upstream dispatch. They complement per-account
concurrency; they do not guarantee a heap ceiling or cure unrelated host
memory pressure. Inspect parent cgroups and the user manager when automatic
restart is delayed. Do not disable pressure protection, restart stopped heavy
gates automatically, or delete replay data as an OOM workaround.

### `400 unsupported_reasoning_plaintext_replay` (Responses)

- **Look at:** HTTP `400`, `error.code`
  `unsupported_reasoning_plaintext_replay`, `param` pointing at the
  `input[i]` reasoning item; `invalid_reasoning_replay` is the sibling code
  for a malformed or non-provider (`kr1_` / `kr2_`) `encrypted_content`.
- **Cause:** The client replayed a `reasoning` item that carries only
  plaintext `summary`/`content` and no `encrypted_content` anywhere in that
  turn. The provider never converts plaintext reasoning into a prompt, so it
  cannot be projected.
- **Recovery:** With `responses_fidelity_mode: "compatible"`, stateless requests
  may omit a valid summary-only item whose assistant output group has no replay
  token. The response reports `X-Kiro-Compatibility: reasoning_summary_replay_omitted`
  and a count-only `responses_reasoning_summary_omitted` audit. Visible assistant
  messages and tool history remain intact; lost opaque reasoning is not recovered
  or converted into model input. Strict mode, non-empty `content`, orphan items,
  unknown fields, and any present but invalid token still fail closed.
- **Prevention:** Request `include: ["reasoning.encrypted_content"]` and echo the
  returned `encrypted_content` (`kr2_...` by default; legacy `kr1_...` remains accepted) on the reasoning item when
  replaying the turn. Exactly one reasoning item per turn carries the token;
  other reasoning items in the same turn may keep plaintext summaries. A
  client that cannot store the token should omit reasoning items from
  history instead of sending summaries alone.

### `400 reasoning_replay_expired`

- **Cause:** A current `kr2_` token reached its authenticated absolute expiry, a
  database-backed `kr1_` row reached its idle expiry, or a pre-release `kr2_`
  envelope reached the persisted compatibility cutoff. Restarting the provider
  does not extend any of these deadlines.
- **Remedy:** Continue from a newer assistant turn that carries a fresh token, or
  start/fork from history that omits the expired reasoning item. Do not keep an
  old replay key solely to bypass expiry; key retention cannot override the
  authenticated token lifetime.

### `reasoning_replay_locked: false` in `upstream_affinity_selected`

- **Look at:** The `info` event `upstream_affinity_selected` (per attempt)
  with `affinity_kind`, `affinity_bound`, `account_hash`,
  `conversation_hash`, and `reasoning_replay_locked`.
- **Meaning:** `reasoning_replay_locked: true` means the request replays
  encrypted reasoning that remains bound to the account that minted it, so
  account failover is disabled for this request (a failure returns
  `reasoning_replay_*` rather than switching). `false` means either no replay is
  present, the replay kind carries no local binding (a native Anthropic
  `thinking` signature), or an authenticated provider token matched an exact
  verified migration cell. An actual migration additionally emits
  `reasoning_replay_account_migrated` with hashes only. `false` is normal and is
  not an error.

### `400 reasoning_replay_migration_rejected`

- **Look at:** HTTP `400`, `error.code` `reasoning_replay_migration_rejected`
  ("Kiro rejected the request after its signed reasoning history was migrated
  to another account, and the original account is unavailable"), and the audit
  sequence for that `request_id`:
  - `reasoning_replay_account_migrated` (`info`): a verified portable replay is
    being dispatched away from the cell it is bound to. Emitted once per
    migration the request makes; a later attempt that extends an already
    committed cell (an empty-completion replacement, the fallback of a rejected
    second hop) is not a migration and emits nothing. Fields: `request_id`,
    `protocol`, `model`, `from_account_hash`, `to_account_hash`, `replay_count`,
    `legacy_replay_count`, `binding`. `binding: "deferred"` means an explicit
    session-affinity binding will be committed only after Kiro accepts the
    attempt; `binding: "none"` means the request has no explicit session
    affinity store, so there is no stored binding to commit.
  - `reasoning_replay_migration_committed` (`info`): Kiro accepted the migrated
    attempt (first streamed event, or a completed non-streaming collection) and
    the stored binding, when there is one, now names the new account and
    conversation. Fields: `request_id`, `protocol`, `model`,
    `from_account_hash`, `to_account_hash`, `conversation_hash`, `replay_count`;
    `replay_mode: "omitted"` identifies a binding committed after the explicit
    visible-only recovery.
  - `reasoning_replay_migration_commit_failed` (`warn`): Kiro accepted the
    migrated attempt but writing the new binding to the accounts database
    failed (disk full, I/O error). The accepted answer is still served, the
    stored binding keeps naming the origin, and the next request re-resolves it.
    Fields: the `committed` fields plus `error_type` (the error class name) and
    `error_code` (the driver code, for example `SQLITE_FULL`, when present).
  - `reasoning_replay_migration_rejected` (`warn`): Kiro rejected the migrated
    attempt before any output. Fields: `request_id`, `protocol`, `model`,
    `from_account_hash`, `to_account_hash`, `replay_count`, `upstream_status`
    (the HTTP status), `upstream_code` (the upstream reason enum,
    `REQUEST_BODY_INVALID` or `THINKING_SIGNATURE_INVALID`; omitted when the
    signature rejection arrived as a message-only `400` without a reason),
    `fallback`, and `fallback_blocked_reason`. `fallback: "origin"` means one
    fallback attempt ran on the origin account and conversation;
    `fallback: "reasoning-omitted"` means the origin could not serve and one
    same-target, fresh-conversation retry omitted the authenticated opaque
    reasoning; `fallback: "none"` means every recovery was blocked.
    `fallback_blocked_reason` records why the origin could not serve:
    `fallback_spent`, `origin_missing`, `origin_ineligible`,
    `origin_quarantined`, `origin_unselectable`, or `dispatch_budget`.
  - `reasoning_replay_migration_omitted` (`warn`): the bounded same-target
    recovery is being dispatched without opaque reasoning. It contains only
    the migration hashes and `replay_count`; visible/tool history remains on
    the request.
  - `reasoning_replay_migration_omission_failed` (`warn`): the visible-only
    retry was also rejected before output. The original typed
    `reasoning_replay_migration_rejected` response is returned and the binding
    stays on the origin.

  These events carry only hashes, counts, enums, and error class names or
  driver codes; never message text, prompts, signatures, or account
  identifiers.

- **Cause:** The request replayed verified portable signed reasoning but could
  not stay on its origin account (quota exhausted, rate limited, unhealthy,
  model-ineligible, quarantined, or at `account_inference_concurrency`), so
  `reasoning_replay_account_failover: "verified"` migrated it to another
  account with a fresh Kiro conversation. Kiro validated the migrated body
  server-side and rejected it with `400 ValidationException` /
  `REQUEST_BODY_INVALID` (`Improperly formed request.`) or an invalid reasoning
  signature before producing output. The provider never rewrites the stored
  binding before Kiro accepts a migrated attempt, so the session still points at
  the origin. When the origin is selectable the provider retries exactly once
  there, in the original conversation. Otherwise, with dispatch budget left,
  it retries exactly once on the same target and a fresh conversation after
  removing only authenticated opaque reasoning. The `400` surfaces only when
  neither bounded recovery succeeds or no dispatch budget remains.
- **Remedy:** A successful recovery carries
  `x-kiro-reasoning-replay-mode: migration-rejected-omitted`; accept that the
  hidden reasoning was lost while visible assistant/tool history was preserved.
  If `400` still surfaces, wait for the origin account to recover (quota reset,
  health recovery, or `kiro-provider login` re-login), or fork a fresh
  conversation without the signed reasoning. To disable migration and this
  fallback entirely, set `reasoning_replay_account_failover: "strict"`; owner
  failures then return the replay-bound codes below. Do not loop client retries
  or edit tool history: the provider already bounded both recovery paths.

### Replay-bound account error codes

When owner-bound signed reasoning cannot proceed, the provider keeps the cause
without switching accounts: `reasoning_replay_account_quota_exhausted` (402),
`reasoning_replay_account_rate_limited` (429),
`reasoning_replay_account_reauthentication_required` (403),
`reasoning_replay_account_refresh_failed` (503),
`reasoning_replay_model_unavailable` (503), or an owner
unavailable/unhealthy 503. A failed forced refresh after upstream 401/invalid
bearer returns the re-authentication code for dead credentials and the refresh
code for transport/temporary refresh failures; it no longer degrades to generic
`reasoning_replay_account_unavailable`. An owner whose exhausted snapshot sits
behind broken credentials (refresh failing with an expired access token, or
needs-relogin) returns that refresh 503 or re-authentication 403 instead of the
quota 402. Re-login for the 403, and for a refresh 503 whose owner shows
`refresh-failed` with `AUTH_ERROR` `invalid_request` and an old `LAST_REFRESH`.
For other refresh 503s, check proxy/egress and retry without changing the
replay token or account.

## Process and configuration

### Startup fails with `service_instance_already_running`; `single_instance_lock_busy` or `single_instance_lock_compromised` in the log

- **Look at:** Startup error `Another kiro-provider instance already holds
the service lock at <path> (gave up after N attempt(s) ...; a lock left
behind by a dead process becomes stale after 15000 ms)` with code
  `service_instance_already_running`; audit `single_instance_lock_busy`
  (`warn`, first retry: `retry_attempts`, `retry_delay_ms`, `stale_ms`),
  `single_instance_lock_acquired` (`info`, `attempts`), and
  `single_instance_lock_compromised` (`error`, `error_code`, `stale_ms`,
  `update_ms`, `handler_count`).
- **Cause:** `enforce_single_instance: true` (default) takes a lock file
  under the platform config root (`instance_lock_path` overrides). The lock
  is refreshed every 5 s and becomes stale 15 s after the owner stops
  refreshing it; acquisition retries 20 × 1 s so a restart after `SIGKILL`
  succeeds once the stale window passes. `single_instance_lock_compromised`
  means the lock was lost while running (lock directory deleted, or the
  mtime refresh missed the stale window because the process was frozen). The
  provider fails closed: it stops accepting requests, drains for up to 10 s,
  and exits `1` so the service manager restarts it.
- **Remedy:** For `already_running`, confirm with `systemctl --user
is-active kiro-provider.service` that only one service is defined and no
  foreground `serve` is running as the same user; a second copy for another
  OS user selects a different config root and lock. For a lock compromise,
  keep the config directory intact and investigate host suspend/resume or
  I/O stalls longer than 15 s. Disabling the lock
  (`enforce_single_instance: false`, logged as
  `single_instance_protection_disabled`) is not a fix: two processes rotating
  the same refresh tokens invalidate each other.

### `config_file_permissions_loose`

- **Look at:** Audit `config_file_permissions_loose` (`warn`) with `path`,
  `mode` (e.g. `0644`), `recommended_mode: "0600"`, and a `hint`.
- **Cause:** On POSIX the config file is group- or world-readable and it
  contains `api_keys`.
- **Remedy:** `chmod 600 <path>`. The systemd unit in the README sets
  `UMask=0077` so files the service creates are private; the config file
  itself is created by you.

### Startup fails with `unknown key "..." (did you mean "...")`

- **Look at:** The `ConfigLoadError` printed before the port is bound; no
  audit event because the process never reaches `serve`.
- **Cause:** The config file is validated strictly. Typos and keys from other
  versions are rejected with a nearest-match suggestion; environment
  variables use the `KIRO_PROVIDER_*` names listed in CONFIGURATION.md and
  are reported as `(from KIRO_PROVIDER_...)`.
- **Remedy:** Rename or delete the key. Legacy `opencode_auth_db_path` is
  still accepted but ignored and logs `config_opencode_auth_db_path_deprecated`.

### Startup fails with `auth_source "opencode-shared" was removed in kiro-provider 0.7.0`

- **Look at:** The startup message itself: `Copy the OpenCode accounts once
with "kiro-provider accounts import [--from <path>]", then set auth_source
to "local" or delete the key`.
- **Cause:** The live-reader compatibility mode was removed in 0.7.0 because
  it reintroduced cross-process credential ownership and could block the
  event loop on the shared SQLite lock.
- **Remedy:** Run the one-time import as the same OS user that runs the
  service, then set `auth_source` to `"local"` (or remove it; `local` is the
  default). The OpenCode database is not read afterwards.

### Claude Code sessions are titled with the first prompt (e.g. `/model`)

- **Look at:** The session list shows the literal first input (`/model`, a
  slash command, or the opening prompt) instead of an AI-generated title, and
  the transcript has no `ai-title` record. On providers older than this version
  the log shows `protocol_projection_rejected` with `code`
  `unsupported_parameter` and `param` `output_config.format` on
  `/v1/messages`, usually followed by a second rejection with
  `unsupported_message_field` and `param` `messages.1.output_config` as Claude
  Code retries once with the field moved onto a message. On current builds, a
  remaining `unsupported_structured_output` rejection with `param`
  `output_config.format` means the supplied schema is outside the recognized
  title and Goal/prompt-hook profiles. Check the request shape rather than
  assuming the rejection came from title generation.
- **Cause:** Claude Code 2.1.280 generates titles with a side request that
  carries `output_config.format` (a `json_schema` whose root object has exactly
  one required string property `title`). Older providers accepted only
  `output_config.effort`, so the title request failed and the client fell back
  to the first prompt.
- **Remedy:** Upgrade the provider. Current builds accept that shape as the
  bounded local `single-string-object-v1` profile, buffer the upstream text,
  validate it locally, and answer with one text block containing
  `{"title":"..."}` plus `x-kiro-structured-output: single-string-object-v1`.
  Each recognized request writes the info event
  `anthropic_structured_output_enforced` (request id, model, stream flag,
  profile name, and hashes of the schema and property name only); a failed
  publication writes the warn event `anthropic_structured_output_failed` with
  the code (`structured_output_validation_failed`,
  `structured_output_buffer_exceeded`, `structured_output_unexpected_tool_call`,
  `structured_output_unexpected_reasoning`) and never the text. Two cases remain client-side and no provider can fix
  them: a session whose only inputs are slash commands, and one whose prompts
  are all under 10 characters, because Claude Code never requests a title for
  either. Existing transcripts are not rewritten; use `/rename` for those.

### Claude Goal stays active but the agent stops after promising more work

- **Look at:** The main request ends with `sdk_stream_terminal` reporting
  `normal_complete` and zero tools. The Claude transcript then records a
  `Hook evaluator API error` and no continuation. Older providers reject the
  evaluator with `unsupported_structured_output`, `param: output_config.format`.
- **Cause:** The Goal Stop evaluator needs a JSON decision with `ok`, `reason`,
  and optional `impossible`; the old title-only profile rejected its schema.
  A model completing its turn does not prove that the Goal is complete.
- **Remedy:** Use a build supporting `hook-evaluation-v1`, described in
  [the Claude Code guide](CLAUDE_CODE.md#goal-and-prompt-hook-evaluation).
  Its accepted requests emit `anthropic_structured_output_enforced` with that
  profile; JSON and SSE responses carry the corresponding header. The client
  continues on `ok: false` and may end on `ok: true` or
  `ok: false, impossible: true`. Evaluate actual follow-up tool execution as
  well as HTTP status. An invalid evaluator output remains a typed
  `structured_output_validation_failed` error, not a fabricated completion
  decision. Claude Code owns how it handles evaluator failures; API
  compatibility does not guarantee every model judgment.

### Request body too large vs context length exceeded

- **Look at:** HTTP `413`. `error.code` `request_too_large` (message
  `Request body exceeds the N byte limit`) is the ingress body limit. A `413`
  with `error.type` `upstream_error` and `error.code` `context_length_exceeded`
  on Responses is Kiro rejecting the prompt as exceeding the model context (structured
  reasons `CONTENT_LENGTH_EXCEEDS_THRESHOLD` / `PROMPT_TOO_LONG`, or the
  `input is too long` message on older responses); the provider remaps that
  upstream `400` to its shared pipeline `413` contract. Messages translates that
  exact `context_length_exceeded` classification to HTTP `400`
  `invalid_request_error`, with a stable `Prompt is too long` message and the
  provider code in the message. This lets Claude Code recognize context overflow
  and attempt compaction, instead of showing its generic 32 MB image/attachment
  error for HTTP 413. Sanitized upstream failure details remain available in
  `error.details`. A true request-body overflow remains HTTP 413.
- **Cause:** The first is a body larger than `max_request_body_bytes`
  (default 32 MiB; Bun answers even larger bodies with a plain `413` before
  the JSON envelope). The second is conversation history, tool results, or
  attached documents exceeding the model's context window.
- **Remedy:** For the body limit, raise `max_request_body_bytes` only if the
  payload is legitimate (large inline documents). For context overflow, the
  client must compact history; the provider does not truncate, summarize, or
  drop messages on the model's behalf. The `request_shape` diagnostic
  (`input_text_chars`, `document_count`, `tool_result_count`) shows which
  part of the request grew.
- **Already streaming:** Once a Messages SSE response has committed HTTP 200,
  an upstream failure terminates with an SSE error rather than a new HTTP status.
  The accepted generation is not replayed. The HTTP 400 translation above applies
  to errors received before the response is committed.

### Proxy problems (`proxy_url`)

- **Look at:** Startup `ConfigLoadError` `proxy_url must be a valid URL` /
  `proxy_url must be http(s)`; at runtime `account_token_refresh_retry` then
  `account_token_refresh_failed` with `error_code: NETWORK_ERROR` or a bare
  `HTTP_<status>`, `sdk_stream_upstream_error` with transport codes
  (`ECONNREFUSED`, `ECONNRESET`, `ETIMEDOUT`, `ENOTFOUND`, `EAI_AGAIN`),
  `model_catalog_refresh_failed`, and finally `503
upstream_token_refresh_failed` or `503 no_healthy_accounts`.
  `sdk_connection_pool_selected` (`info`) shows `http_keep_alive` and pool
  hits per account but does not include the proxy address.
- **Cause:** `proxy_url` routes _all_ egress (model calls, token refresh,
  usage probes, device-code login) through one HTTP(S) proxy. SOCKS is not
  supported. A proxy that returns an HTML block page yields `HTTP_<status>`
  refresh errors that are deliberately treated as transient, so accounts stay
  `rate-limited` rather than `needs-relogin`.
- **Remedy:** Verify the proxy from the service user's shell (`curl -x
"$PROXY" https://oidc.us-east-1.amazonaws.com/`); set `proxy_url` in the
  config file or `KIRO_PROVIDER_PROXY_URL` (the `serve --proxy` flag wins over
  both); restart the service. `kiro-provider accounts refresh --all` is the
  quickest end-to-end check because it exercises the token endpoint (for
  tokens due for renewal) and the usage endpoint through the same proxy
  resolution; rows inside a refresh backoff report `REFRESH_BACKOFF` without a
  network call.

## Request-shape diagnostics (`request_shape`, `debug`)

Set `log_level: "debug"` (or `KIRO_PROVIDER_LOG_LEVEL=debug`) and every
Responses, Messages, and Chat request emits one `request_shape` event after
its canonical request is built and before account selection. It contains only
counts, booleans, one hash, and two labels:

| Field                                                                                              | Meaning                                                                                                           |
| -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `request_id`                                                                                       | Random per-public-request correlation id shared with projection, dispatch, and terminal events.                   |
| `protocol`                                                                                         | `responses`, `anthropic-messages`, or `chat-completions`.                                                         |
| `projection_mode`                                                                                  | `v3-auto`, `safe`, `native-context-safe`, or `legacy-user-prefix`.                                                |
| `model`                                                                                            | The requested public model name.                                                                                  |
| `message_count`                                                                                    | Canonical messages after adaptation.                                                                              |
| `user_message_count`, `assistant_message_count`, `tool_message_count`, `instruction_message_count` | Role counts (`instruction_message_count` is `system` plus `developer`).                                           |
| `tool_declaration_count`                                                                           | Declared tools.                                                                                                   |
| `tool_call_count`                                                                                  | Tool calls in history (assistant `toolCalls` plus `tool_use` parts, unique by id per message).                    |
| `tool_result_count`                                                                                | Tool results in history.                                                                                          |
| `orphan_tool_result_count`                                                                         | Results whose call id matches no call in an earlier message.                                                      |
| `image_count`, `document_count`                                                                    | Inline attachments.                                                                                               |
| `has_reasoning_replay`, `reasoning_replay_count`                                                   | Whether and how many encrypted reasoning replays the request carries.                                             |
| `system_instruction_present`                                                                       | Top-level `instructions`/`system` or a system/developer message exists.                                           |
| `input_text_chars`                                                                                 | Sum of text lengths over messages, tool-result text, and instructions. A size, never the content.                 |
| `tool_set_hash`                                                                                    | `auditHash` of the sorted tool names, so identical tool sets correlate across requests without logging the names. |

Use it to answer "did the client send the whole history?", "is a tool result
arriving without its call?", or "how big is this conversation?" without ever
enabling request-body logging, which the provider does not offer.

At `debug`, the same `request_id` also appears on
`request_projection_completed` and `request_history_built`. At `info`, each
real SDK send emits `sdk_dispatch_started` with a one-based `attempt`; the same
pair is copied to completion-witness and `sdk_stream_terminal` events.
`request_transform_rejected` records only the stage, code, and source path.
These events contain counts, enum labels, lengths, and hashes only.

## Conflicting summarized reasoning signatures after upgrading

If an existing Claude session reports HTTP 502 with conflicting Kiro reasoning
signatures, inspect its effective thinking display. Paseo can pass an explicit
`--thinking-display summarized`, which overrides the launcher's preference.
An operator may set `anthropic_thinking_display_mode: "omitted"` in the gateway
configuration and restart it, or use
`KIRO_PROVIDER_ANTHROPIC_THINKING_DISPLAY_MODE=omitted`. Existing requests then
use omitted current output without lowering effort or editing signed history.
Converted responses report `x-kiro-thinking-display-mode: forced-omitted`.

This is an explicit recovery policy. Summarized support remains strict when the
policy is `preserve`, and nonempty or malformed conflicts still fail closed in
recovery mode. `sdk_reasoning_signature_observed` records signature positions,
lengths, relation enums and reasoning character counts; it never logs signature
values, hashes or thinking text. These metrics distinguish real failures from
short-request successes, but cannot alone prove that distinct signatures are
fragments of one replayable value. Do not concatenate them without executable
upstream replay evidence.

## Replay context 400 after omitted-thinking recovery

A replay-context 400 is local binding validation, before inference. It is
separate from Kiro's upstream signature-conflict 502. If a Claude conversation
contains Edit default insertion or Bash directory-prefix removal, the bounded
authenticated tool-input recovery handles those evidenced shapes without
changing the model or effort. A rejected token still requires the complete
original output, tenant, model and normalization scope. Do not disable binding
validation or delete nonempty thinking merely to bypass the error.

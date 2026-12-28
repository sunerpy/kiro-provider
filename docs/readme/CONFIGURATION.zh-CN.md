# 配置字段完整参考

简体中文 · [English](../CONFIGURATION.md)

kiro-provider 的配置由 JSON 文件、环境变量以及（仅 `serve`）CLI 参数三层叠加而成。本文是完整字段参考；快速概览见 [中文 README](README.zh-CN.md#配置)。

## 优先级

每个字段的最终取值按以下顺序取第一个命中的来源：

1. **CLI 参数** —— `serve` 仅支持 `--config`、`--host`、`--port`、`--proxy`；`login` 支持 `--config`（仅用于选择文件，不会覆盖字段）和 `--help`。
2. **环境变量** —— `KIRO_PROVIDER_*`，见下表。
3. **配置文件** —— 解析出的配置路径下的 JSON 文件。
4. **Schema 默认值** —— `src/config/schema.ts` 中 zod schema 的默认值。

配置文件默认路径为平台配置根目录下的 `kiro-provider/config.json`（见[文件位置](#文件位置)）：Linux/macOS 为 `$XDG_CONFIG_HOME/kiro-provider/config.json` 或 `~/.config/kiro-provider/config.json`，Windows 为 `%APPDATA%\kiro-provider\config.json`。`accounts list|remove` 和默认 SQLite `accounts import` 直接操作 provider 自有本地认证库，不加载网关配置；JSON 导入 `--format kiro-client` 会加载网络设置并支持 `--config`；`accounts refresh|relogin` 会从所选配置读取刷新、超时、区域、代理以及 `quota_recheck_concurrency` 设置，并要求 `auth_source: "local"`。`--version` 与 `self-update` 既不加载配置也不打开账号库，代理依次取自 `--proxy`、`KIRO_PROVIDER_PROXY_URL`、`HTTPS_PROXY`/`HTTP_PROXY`，因此配置文件有问题也不会阻塞升级；与 `serve` 一致，显式传入空值 `--proxy ""` 表示不选择任何代理，而不是继续回退到上述变量。注意 Bun 的 `fetch` 自身也会读取 `HTTPS_PROXY`/`HTTP_PROXY`，若需要完全直连，请取消这两个变量（`env -u HTTPS_PROXY -u HTTP_PROXY kiro-provider self-update`）；单独使用 `--proxy ""` 仍可屏蔽 `KIRO_PROVIDER_PROXY_URL`。

## 校验规则

配置在启动时一次性校验；任何违规都会抛出 `ConfigLoadError`，指明出错字段（环境变量来源时同时指明变量名），进程在绑定端口前退出。

- **空环境变量视为未设置。** 值为空或仅含空白的 `KIRO_PROVIDER_*` 变量会被忽略，因此 `KIRO_PROVIDER_PORT=""` 会沿用配置文件值或默认值，而不会变成 `0`。该规则适用于所有变量，包括 `KIRO_PROVIDER_PROXY_URL`；若要通过环境关闭配置文件中的代理，请在文件中把 `proxy_url` 设为 `null`，或使用 `serve --proxy ""`。
- **整数变量必须是十进制整数。** 允许首尾空白和显式正负号；`0x1f90`、`8787.5`、`1e3`、`NaN` 会被拒绝，并给出类似 `Invalid environment variable KIRO_PROVIDER_PORT: expected a decimal integer, got "0x1f90"` 的错误。超出范围的值报错形如 `port: Number must be less than or equal to 65535 (from KIRO_PROVIDER_PORT)`。
- **配置文件中的未知键会被拒绝。** 例如拼错的 `enable_legacy_chat_completion` 会报 `unknown key "enable_legacy_chat_completion" (did you mean "enable_legacy_chat_completions"?)`，而不是被静默丢弃。
- **文件权限过宽会告警。** POSIX 下若配置文件对同组或其他用户可读/可写（`mode & 0o077 != 0`），启动时输出 `config_file_permissions_loose` 结构化警告（含路径与当前权限），因为该文件通常包含 `api_keys`。加载仍会成功；对文件执行 `chmod 600` 即可消除警告。Windows 上跳过此检查。
- **所有数值字段都是有界整数。** 取值范围见下表；小数、`NaN`、无穷大以及超出范围的值都会被拒绝。毫秒字段上限为 `2147483647`（见[超时字段的取值范围](#超时字段的取值范围)）。

### 切换模型与推理等级

新 `kr2_` 使用认证过的 v4 envelope，绑定实际 Kiro wire model，而不是公开
model slug。同一 wire model 的 base、effort、thinking 别名共享 replay identity；
仅修改 `reasoning.effort` 不会令 token 失效。v3 token 保留原来的 AAD：服务器
只从有界已知别名表中选择原 slug，再认证密文、租户、assistant 输出、mint
来源和 TTL。未知历史模型拼写继续 fail closed。

`reasoning_replay_model_switch: "compatible"` 会先认证不同已知模型的旧 token，
再仅省略不兼容的 opaque reasoning。可见 assistant、历史工具名称/ID/参数、
tool result 和认证过的指令投影仍保留。被省略的 reasoning 不会授予账号或
conversation 绑定；当前工具声明仍独立决定新调用的授权。Responses 与 Messages
返回 `x-kiro-reasoning-model-replay-mode: incompatible-omitted`，可与新输出的
`x-kiro-reasoning-replay-mode: conflict-omitted` 同时存在。
`reasoning_replay_model_omitted` 仅记录 `replay_count` 和通用审计元数据。
`strict` 或严格 Responses 保真模式在派发前返回
`reasoning_replay_context_mismatch`。

该兼容仅用于服务器已认证的 replay，不适用于任意原生 signature 或原生存储
续接。没有宣称不同 wire model 之间可以复用 reasoning；即使同一家族，也须有
独立上游证据后才允许复用 opaque reasoning。

## 字段参考

| 字段                                        | 类型 / 默认值                                                                            | 环境变量                                                  | 说明                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------------- | ---------------------------------------------------------------------------------------- | --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `host`                                      | `string`（非空），默认 `"127.0.0.1"`                                                     | `KIRO_PROVIDER_HOST`                                      | HTTP 绑定地址。首尾空白会被去除；空值会被拒绝。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `port`                                      | 整数 `0`-`65535`，默认 `8787`                                                            | `KIRO_PROVIDER_PORT`                                      | HTTP 监听端口。`0` 表示由操作系统分配临时端口（启动时会打印实际地址）；`serve --port 0` 会被拒绝。小数和超出范围的值会被拒绝，空的 `KIRO_PROVIDER_PORT` 也不再变成 `0`。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `api_keys`                                  | `string[]`，**必填，去空格后不能为空**                                                   | `KIRO_PROVIDER_API_KEYS`                                  | 接受的 Bearer Key 列表。环境变量以逗号分隔。空列表或仅含空白会被拒绝，服务不会启动（默认拒绝启动）。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `enable_legacy_chat_completions`            | `boolean`，默认 `false`                                                                  | `KIRO_PROVIDER_ENABLE_LEGACY_CHAT_COMPLETIONS`            | 是否开放 `POST /v1/chat/completions`。除非客户端不能使用 Responses 或 Anthropic Messages，否则应保持关闭。环境变量接受 `true`、`false`、`1`、`0`。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `protocol_projection_mode`                  | `"v3-auto" \| "safe" \| "native-context-safe" \| "legacy-user-prefix"`，默认 `"v3-auto"` | `KIRO_PROVIDER_PROTOCOL_PROJECTION_MODE`                  | `v3-auto` 在请求可保真时使用 KiroRuntime 原生 Responses，并对 `store:false`、max effort、加密 reasoning、custom/namespace 工具与 Codex 协作 item 自动 fallback；其余值保留显式旧投影控制。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `responses_fidelity_mode`                   | `"compatible"` (default) / `"strict"`                                                    | `KIRO_PROVIDER_RESPONSES_FIDELITY_MODE`                   | 兼容模式通过 X-Kiro-Compatibility 报告已登记降级，并只在本地执行有界 `single-string-object-v1` 元数据 profile；严格模式会在派发前拒绝该近似和其他无法保真的语义。该键只作用于 `/v1/responses`；Anthropic Messages 的 `output_config.format` profile 不受其控制。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `responses_thinking_display_mode`           | `"preserve" \| "omitted"`，默认 `"preserve"`                                             | `KIRO_PROVIDER_RESPONSES_THINKING_DISPLAY_MODE`           | Responses 显式恢复策略：仅在 stateless Fable 5.1/Opus 5.5 验证通过后请求 adaptive omitted，隐藏当前 JSON/SSE 推理文本，保留 effort、不透明回放 token 和历史。原生 Responses、其他模型及 effort none 不变；返回 x-kiro-thinking-display-mode: forced-omitted。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `anthropic_thinking_display_mode`           | `"preserve" \| "omitted"`, default `"preserve"`                                          | `KIRO_PROVIDER_ANTHROPIC_THINKING_DISPLAY_MODE`           | Messages 恢复开关：仅在 Fable 5.1 和 Opus 5.5 上，将已通过验证的 summarized 当前输出改为 omitted，保留 effort 和历史签名，并返回 x-kiro-thinking-display-mode: forced-omitted。默认保留客户端请求。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `responses_instruction_lift`                | `"auto"` (default) / `"off"` / `"experimental"`                                          | `KIRO_PROVIDER_RESPONSES_INSTRUCTION_LIFT`                | 原生指令提升门禁；auto 要求完整续接证据，experimental 不绕过存储和账号约束。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `responses_native_tool_bridge`              | `"auto"` (default) / `"off"` / `"experimental"`                                          | `KIRO_PROVIDER_RESPONSES_NATIVE_TOOL_BRIDGE`              | 原生 namespace / 自由文本工具桥接门禁；关闭后仍能读取已有会话映射。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `session_affinity_mode`                     | `"explicit-only" \| "legacy-initial-input"`，默认 `"explicit-only"`                      | `KIRO_PROVIDER_SESSION_AFFINITY_MODE`                     | `explicit-only` 绝不从提示词推导逻辑会话；`legacy-initial-input` 临时恢复旧版初始输入指纹，但不会改变模型可见内容。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `session_affinity_policy`                   | `"balanced" \| "session-first"`，默认 `"balanced"`                                       | `KIRO_PROVIDER_SESSION_AFFINITY_POLICY`                   | `balanced` 优先分散并发；`session-first` 在原会话账号仍有容量且可用时优先保留它。满载、额度耗尽、限流或故障时仍可安全切换；不改变续接或 reasoning owner 约束。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `kiro_prompt_cache_mode`                    | `"server-auto" \| "explicit-checkpoints" \| "off"`，默认 `"server-auto"`                 | `KIRO_PROVIDER_PROMPT_CACHE_MODE`                         | 默认保留 Kiro 上游自动 prompt cache。`explicit-checkpoints` 只投射 catalog 明确支持且已验证的消息/工具缓存点；`off` 用于诊断对照。三种模式都不改变 `store`、推理等级或模型可见历史。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `auth_source`                               | `"local"`，默认 `"local"`                                                                | `KIRO_PROVIDER_AUTH_SOURCE`                               | 认证事实源。仅支持 provider 自有本地库。原有的 `"opencode-shared"` 取值自 0.7.0 起会在启动时被拒绝并给出迁移提示：先用 `kiro-provider accounts import` 导入一次，再改用 `"local"`。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `opencode_auth_db_path`                     | `string \| null`，默认 `null`                                                            | `KIRO_PROVIDER_OPENCODE_AUTH_DB_PATH`                     | 0.7.0 起弃用并忽略（记录一条告警），后续版本移除。需要非默认 OpenCode 数据库时改用 `kiro-provider accounts import --from <path>`。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `proxy_url`                                 | `string \| null`，默认 `null`                                                            | `KIRO_PROVIDER_PROXY_URL`                                 | 可选的全局 HTTP(S) 代理，覆盖**所有**上游出网流量（模型请求、令牌刷新、额度探测、设备码登录）。必须是合法的 `http://` 或 `https://` URL，其他协议（如 SOCKS）会被拒绝。`null` 或空字符串表示直连。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `default_region`                            | AWS 区域枚举（`RegionSchema`），默认 `"us-east-1"`                                       | `KIRO_PROVIDER_DEFAULT_REGION`                            | `login` 使用的 OIDC 区域，也是旧版无 profile ARN 账号的运行区域兜底值；新发现的 profile 会独立从 ARN 推导运行区域。必须是 `src/kiro/regions.ts` 中列出的区域之一（如 `us-east-1`、`eu-west-1`、`ap-northeast-1`）；未知区域在启动时被拒绝。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `sdk_http_keep_alive`                       | `boolean`，默认 `false`                                                                  | `KIRO_PROVIDER_SDK_HTTP_KEEP_ALIVE`                       | 只控制 Kiro 模型调用 socket。两种模式都会缓存 transport 对象；SDK 客户端只在 access token 未变化时复用，token 轮换后立即重建。`false` 使用新的直连/代理 SDK socket，`true` 在部署验证后启用池化。令牌刷新与设备登录保持各自独立的传输策略。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `enforce_single_instance`                   | `boolean`，默认 `true`                                                                   | `KIRO_PROVIDER_ENFORCE_SINGLE_INSTANCE`                   | 绑定 HTTP 监听前取得服务进程锁，使账号/会话队列与 SDK 池只有一个所有者。只有各进程使用独立凭证/状态，或已有外部串行器时才应关闭。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `instance_lock_path`                        | `string \| null`，默认 `null`                                                            | `KIRO_PROVIDER_INSTANCE_LOCK_PATH`                        | 可选服务锁目标。`null` 使用平台配置目录下的 `kiro-provider/service.instance`；POSIX 权限为 `0600`。不同路径会有意创建相互独立的进程域。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `runtime_endpoint_mode`                     | `"kiro-runtime" \| "legacy-q"`，默认 `"kiro-runtime"`                                    | `KIRO_PROVIDER_RUNTIME_ENDPOINT_MODE`                     | 默认使用实测确认的 Kiro runtime 端点。当前 runtime 的成功流以 token usage metadata，或合法 metering 后的 clean EOF 作为权威完成证据；`legacy-q` 仅保留用于诊断/迁移，且可能两者都不提供。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `dynamic_model_catalog`                     | `boolean`，默认 `true`                                                                   | `KIRO_PROVIDER_DYNAMIC_MODEL_CATALOG`                     | 按可用账号分别调用 Kiro 管理面发现模型，只把请求路由到公开对应 wire model 的账号；管理面不可用时使用仓库内受限静态目录兜底。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `model_catalog_ttl_ms`                      | 整数 `1`-`2147483647`，默认 `900000`（15 分钟）                                          | `KIRO_PROVIDER_MODEL_CATALOG_TTL_MS`                      | 每账号模型目录成功响应的新鲜期。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `model_catalog_stale_ttl_ms`                | 整数 `1`-`2147483647`，默认 `86400000`（24 小时）                                        | `KIRO_PROVIDER_MODEL_CATALOG_STALE_TTL_MS`                | 刷新失败后允许继续使用最后一次成功目录的最长时间。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `model_catalog_request_timeout_ms`          | 整数 `1`-`2147483647`，默认 `10000`                                                      | `KIRO_PROVIDER_MODEL_CATALOG_REQUEST_TIMEOUT_MS`          | 单次 Kiro 管理模型列表请求的超时。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `account_selection_strategy`                | `"sticky" \| "round-robin" \| "lowest-usage"`，默认 `"lowest-usage"`                     | `KIRO_PROVIDER_ACCOUNT_SELECTION_STRATEGY`                | 每次请求如何选择账号：`sticky` 倾向复用同一账号，`round-robin` 轮询，`lowest-usage` 优先选剩余额度最多的账号。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `account_inference_concurrency`             | 整数 `1`-`10`，默认 `10`                                                                 | `KIRO_PROVIDER_ACCOUNT_INFERENCE_CONCURRENCY`             | 同一进程内每账号同时执行的推理请求上限，由 Messages 与两条 Responses 通道共享；独立分支可共享账号，同一有状态分支仍保序。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `rate_limit_max_retries`                    | 整数 `0`-`100`，默认 `3`                                                                 | `KIRO_PROVIDER_RATE_LIMIT_MAX_RETRIES`                    | 上游接纳前 HTTP/传输失败及既有非流式后段恢复共用的最大重试次数；`0` 禁止这些重试。已接纳流不重放。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `rate_limit_retry_delay_ms`                 | 整数 `1`-`2147483647`，默认 `5000`                                                       | `KIRO_PROVIDER_RATE_LIMIT_RETRY_DELAY_MS`                 | 限流重试的基础延迟（毫秒）。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `quota_recheck_interval_ms`                 | 整数 `1`-`2147483647`，默认 `900000`（15 分钟）                                          | `KIRO_PROVIDER_QUOTA_RECHECK_INTERVAL_MS`                 | 已耗尽账号再次被探测前的最短等待时间。若 Kiro 返回配额重置时间，则等到该时间再探测，上限为本间隔与 24 小时中的较大者。HTTP 402、仍耗尽的快照或探测失败只会推进该时间，不会形成模型请求重试。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `stop_on_overage`                           | `boolean`，默认 `true`                                                                   | `KIRO_PROVIDER_STOP_ON_OVERAGE`                           | 付费超额次数超过 `overage_threshold` 的账户在选择时视为额度耗尽（账户仍健康，下一次权威用量同步后重新可用）。设为 `false` 表示明确愿意继续使用付费超额。当所有可用账户都仅因超额被挡时，请求返回 `402 paid_overage_blocked`。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `overage_threshold`                         | 整数，`0`-`1000000`，默认 `0`                                                            | `KIRO_PROVIDER_OVERAGE_THRESHOLD`                         | `stop_on_overage` 排除账户之前允许的每账户超额请求数。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `quota_recheck_timeout_ms`                  | 整数 `1`-`2147483647`，默认 `10000`                                                      | `KIRO_PROVIDER_QUOTA_RECHECK_TIMEOUT_MS`                  | 同时限制请求前置额度探测批次与每个已启动账号探测。超时后账号继续排除，并安排下一次探测。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `quota_recheck_concurrency`                 | 整数 `1`-`32`，默认 `4`                                                                  | `KIRO_PROVIDER_QUOTA_RECHECK_CONCURRENCY`                 | 同时探测的到期耗尽账号上限；并发请求会加入同一个账号的在途探测。`accounts refresh` 与服务端共用同一探测器，因此也受此值约束。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `account_maintenance_enabled`               | `boolean`，默认 `true`                                                                   | `KIRO_PROVIDER_ACCOUNT_MAINTENANCE_ENABLED`               | 启用 provider 自有的后台令牌与用量维护。只有明确由外部运维系统接管该生命周期时才应关闭。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `account_maintenance_interval_ms`           | 整数 `1000`-`2147483647`，默认 `60000`                                                   | `KIRO_PROVIDER_ACCOUNT_MAINTENANCE_INTERVAL_MS`           | 后台维护批次间隔；服务启动后会很快安排首个批次。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `account_maintenance_timeout_ms`            | 整数 `1000`-`2147483647`，默认 `120000`                                                  | `KIRO_PROVIDER_ACCOUNT_MAINTENANCE_TIMEOUT_MS`            | 单个全账号维护批次的绝对截止时间。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `account_maintenance_concurrency`           | 整数 `1`-`32`，默认 `4`                                                                  | `KIRO_PROVIDER_ACCOUNT_MAINTENANCE_CONCURRENCY`           | 主动刷新 access token 的最大并发数。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `usage_refresh_interval_ms`                 | 整数 `1000`-`2147483647`，默认 `900000`（15 分钟）                                       | `KIRO_PROVIDER_USAGE_REFRESH_INTERVAL_MS`                 | 普通账号用量快照允许的最大陈旧时间；超过后后台调用 Kiro `getUsageLimits`。已耗尽账号继续使用独立的额度复查周期。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `max_request_iterations`                    | 整数 `1`-`1000`，默认 `20`                                                               | `KIRO_PROVIDER_MAX_REQUEST_ITERATIONS`                    | 单次请求内账号切换与重试循环的总迭代次数上限。`0` 会让所有请求失败，因此被拒绝。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `request_timeout_ms`                        | 整数，`1`-`2147483647`，默认 `120000`                                                    | `KIRO_PROVIDER_REQUEST_TIMEOUT_MS`                        | 单次请求的绝对超时时间（毫秒）。取值范围与已知限制见[超时字段的取值范围](#超时字段的取值范围)。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `stream_idle_timeout_ms`                    | 整数，`1`-`2147483647`，默认 `60000`                                                     | `KIRO_PROVIDER_STREAM_IDLE_TIMEOUT_MS`                    | 流式响应中两次上游事件之间允许的最大空闲间隔（毫秒），超过则中止流。取值范围见[超时字段的取值范围](#超时字段的取值范围)。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `stream_max_attempts`                       | 整数，`1`-`10`，默认 `3`                                                                 | `KIRO_PROVIDER_STREAM_MAX_ATTEMPTS`                       | 发布前恢复允许的上游流尝试总数，包含空完成替代。流式请求在生成已接纳后不再替换；检查 omitted-thinking 前缀时，只有尚未收到任何上游 raw frame 的失败才可消费一次替代尝试。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `retry_empty_completion`                    | `boolean`，默认 `true`                                                                   | `KIRO_PROVIDER_RETRY_EMPTY_COMPLETION`                    | 仅非流式请求：有完成凭证但没有文本、推理或工具输出时，允许同账户替代一次，计入 `stream_max_attempts`。已接纳的空流按原结果返回。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `max_request_body_bytes`                    | 整数 `1`-`2147483647`，默认 `33554432`（32 MiB）                                         | `KIRO_PROVIDER_MAX_REQUEST_BODY_BYTES`                    | 请求体大小上限，超出返回 HTTP 413；同时限制上游工具参数和身份信息累计字节数，超出以 `upstream_tool_arguments_too_large` 失败，不交付完整调用。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `max_inflight_requests`                     | 整数 `1`-`10000`，默认 `16`                                                              | `KIRO_PROVIDER_MAX_INFLIGHT_REQUESTS`                     | 全部租户共享的请求名额，覆盖上传、解析、排队、生成、响应消费和清理。超限在 dispatch 前返回 503。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `max_inflight_request_body_bytes`           | 整数 `1`-`2147483647`，默认 `134217728`（128 MiB）                                       | `KIRO_PROVIDER_MAX_INFLIGHT_REQUEST_BODY_BYTES`           | 总请求体预留预算，必须不小于 `max_request_body_bytes`。读入前按单请求上限预留，读完缩减为实际字节，直到请求完全清理才释放。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `token_expiry_buffer_ms`                    | 整数 `1`-`2147483647`，默认 `300000`（5 分钟）                                           | `KIRO_PROVIDER_TOKEN_EXPIRY_BUFFER_MS`                    | 提前刷新窗口上限；有成功刷新时间时，取此值与该 token 实际生命周期一半的较小值。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `session_affinity_ttl_ms`                   | 整数，`1`-`2147483647`，默认 `86400000`（24 小时）                                       | `KIRO_PROVIDER_SESSION_AFFINITY_TTL_MS`                   | 持久化逻辑会话绑定的滑动有效期；每次命中都会续期。过期后按正常账号策略重新建立绑定。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `session_affinity_max_entries`              | 整数，`1`-`1000000`，默认 `10000`                                                        | `KIRO_PROVIDER_SESSION_AFFINITY_MAX_ENTRIES`              | 最多保留的会话绑定数；超限时优先清理最久未使用的记录。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `session_affinity_stall_failover_threshold` | 整数，`0`-`100`，默认 `2`                                                                | `KIRO_PROVIDER_SESSION_AFFINITY_STALL_FAILOVER_THRESHOLD` | 同一绑定键连续出现多少次已发布流异常终止后，下一次独立请求不再沿用已存绑定，改为重新选择账号并新建会话。计入的终止包括空闲超时、上游错误，以及 `request_timeout_ms` 在"对该流的一次读取已挂起、期间没有任何新帧到达、且挂起时长至少 1 秒并超过该流实际产出帧的时长"时触发——最后一种在请求截止时间短于 `stream_idle_timeout_ms` 时才有意义，因为那种配置下空闲超时永远不会触发。客户端主动取消不计入；帧仍在持续到达时触发的截止不计入（那属于长流而非停滞）；两次读取之间触发的截止同样不计入：已发布流由消费者拉取，消费者不再拉取时上游根本没有被询问；而且一个上游帧可能携带多个输出事件，因此一次读取可能只是从转换器缓冲中取值，完全没有触及上游。由 Provider 自身导致的终止不算停滞，而是算作健康证据：加密 reasoning 或 output-lineage 记录写入失败时，上游其实已经交付了带完成见证且校验通过的完整应答，客户端仍会收到可重试的流错误，但计数会像正常完成那样被清空——换到别的账号无法修复本地 keyring 或数据库故障，若保留已武装的计数，后续每一次请求都会因此重新绑定。绑定键在客户端提供会话标识时取显式 session affinity key，否则取 history-lineage key，因此没有会话头的续接同样可以切换。切换时排除的是计数实际记录到的那些账号，而不是当前存储绑定所指向的账号，仅当没有其他可用账号时才回退，既保证单账号部署依然可服务，也避免上一次切换在改写绑定后失败时把下一次请求送回真正停滞的账号。决定切换本身不会清空计数：若本次请求最终没有可用的替换账号，计数保持生效，下一次请求会继续尝试切换。`0` 表示关闭该失败切换，绑定会一直粘住。reasoning replay 的归属锁始终优先，且永不重放已提交的流。 |
| `session_affinity_stall_window_ms`          | 整数，`1`-`2147483647`，默认 `600000`                                                    | `KIRO_PROVIDER_SESSION_AFFINITY_STALL_WINDOW_MS`          | 上述连续失败必须落在多长的时间窗口内才计入阈值（毫秒）。间隔超过窗口会重新开始计数；该键上出现任何一次正常应答也会清零——包括正常结束的流式响应，以及成功返回给客户端的非流式补全——但前提是这次应答确实证明了已存记录是健康的。显式会话亲和键总是满足该前提，因为绑定会被改写成实际服务的账号；history-lineage 键只有在应答恰好来自该记录指向的那个账号与会话时才算证明：该记录对应上一轮历史且不会被改写，所以只要请求被别处服务——无论是发生了切换，还是绑定账号这次只是不可选——计数都会保持到窗口结束，客户端重发同一段历史时会继续切换。该状态仅存在于当前进程，条目数受 `session_affinity_max_entries` 限制，重启即清空。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `reasoning_replay_key_path`                 | `string \| null`，默认 `null`                                                            | `KIRO_PROVIDER_REASONING_REPLAY_KEY_PATH`                 | reasoning 密钥文件覆盖路径。`null` 使用平台配置目录；未配置环境密钥环时会原子生成 `reasoning-replay-keys.json`，POSIX 权限强制为 `0600`。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `reasoning_replay_keys`                     | `string[]`，默认 `[]`                                                                    | `KIRO_PROVIDER_REASONING_REPLAY_KEYS`                     | AES-256-GCM 密钥环。环境变量使用逗号分隔的 `key-id:base64url-32-byte-key`，key ID 可省略。首个密钥用于新记录加密，其余只解密旧记录。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `reasoning_replay_token_format`             | `"portable-v2" \| "database-v1"`，默认 `"portable-v2"`                                   | `KIRO_PROVIDER_REASONING_REPLAY_TOKEN_FORMAT`             | `portable-v2` 生成带认证绝对有效期与 mint 来源证据的自包含 AEAD token，不依赖 SQLite payload 保留周期；`database-v1` 仅用于回滚/诊断。两种格式都可读取。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `reasoning_replay_model_switch`             | `"compatible" \| "strict"`, 默认 `"compatible"`                                          | `KIRO_PROVIDER_REASONING_REPLAY_MODEL_SWITCH`             | 先认证历史 token，再仅省略不同 wire model 的 opaque reasoning。同一模型的 base/effort/thinking 别名共享身份。`strict` 拒绝跨模型回放；严格 Responses 保真模式也会拒绝。完整保留可见 assistant/tool 历史。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `reasoning_replay_account_failover`         | `"verified" \| "strict"`，默认 `"verified"`                                              | `KIRO_PROVIDER_REASONING_REPLAY_ACCOUNT_FAILOVER`         | 只有 token 认证的 mint 协议、模型、有效区域、profile 是否存在、runtime operation 与 replay 类型全部命中内置实测单元时才允许迁移；旧格式或来源证据不完整时仍绑定原 owner。`strict` 禁止所有迁移。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `reasoning_replay_legacy_account_failover`  | `"strict" \| "verified-current-cell"`，默认 `"strict"`                                   | `KIRO_PROVIDER_REASONING_REPLAY_LEGACY_ACCOUNT_FAILOVER`  | 对已认证的数据库 `kr1_` 与有界预发布 `kr2_` 提供由运维确认的切换。须命中已验证的协议/模型/当前区域/profile/runtime/replay 类型，且全局模式为 `verified`。redacted reasoning、Chat 哈希回放、其他模型/区域和 `safe` 投影继续 owner-bound。仅在确认缺失的 mint 维度后，用于恢复同一部署的历史。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `reasoning_replay_ttl_ms`                   | 整数，`1`-`2147483647`，默认 `86400000`（24 小时）                                       | `KIRO_PROVIDER_REASONING_REPLAY_TTL_MS`                   | 数据库 `kr1_` 使用该值作为滑动空闲有效期；新铸造的自包含 `kr2_` 使用该值作为认证绝对有效期。缺少认证过期时间的预发布 `kr2_` 仅在一个持久化的同长度过渡窗口内可读；旧格式迁移开关不会延长该窗口。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `reasoning_replay_max_entries`              | 整数，`1`-`1000000`，默认 `10000`                                                        | `KIRO_PROVIDER_REASONING_REPLAY_MAX_ENTRIES`              | 旧版 `kr1_` 与预发布 `kr2_` 过渡记录上限；当前自包含 `kr2_` payload 不占用 replay 表。清理过期记录后按 LRU 淘汰。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `web_search_enabled`                        | 布尔值，默认 `false`                                                                     | `KIRO_PROVIDER_WEB_SEARCH_ENABLED`                        | 允许 provider 为 Responses `web_search` 与 Messages `web_search_20250305` 托管工具执行新的搜索。为 `false` 时，声明托管搜索工具的请求在任何生成之前以 `web_search_disabled` 拒绝；会话中已认证的搜索历史仍可读取。见[联网搜索](#联网搜索)。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `web_search_max_calls`                      | 整数，`1`-`100`，默认 `20`                                                               | `KIRO_PROVIDER_WEB_SEARCH_MAX_CALLS`                      | 一个公共请求内（跨全部生成轮次）provider 实际派发的搜索次数上限。超出的调用以 `max_uses_exceeded` 工具错误回答，不再发起搜索。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `web_search_timeout_ms`                     | 整数，`1`-`2147483647`，默认 `15000`                                                     | `KIRO_PROVIDER_WEB_SEARCH_TIMEOUT_MS`                     | 单次 InvokeMCP 搜索调用的超时（毫秒），同时受公共请求剩余截止时间约束，取两者较小值。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `web_search_max_result_bytes`               | 整数，`1024`-`16777216`，默认 `262144`                                                   | `KIRO_PROVIDER_WEB_SEARCH_MAX_RESULT_BYTES`               | provider 读取的单次 InvokeMCP 搜索响应字节上限。超出时该次调用以 `unavailable` 失败，绝不截断。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `web_search_max_history_bytes`              | 整数，`1024`-`67108864`，默认 `1048576`                                                  | `KIRO_PROVIDER_WEB_SEARCH_MAX_HISTORY_BYTES`              | 单个请求从历史中解密还原的搜索快照总字节上限。超出时以 `web_search_history_too_large` 拒绝。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `web_search_replay_ttl_ms`                  | 整数，`1`-`2147483647`，默认 `86400000`（24 小时）                                       | `KIRO_PROVIDER_WEB_SEARCH_REPLAY_TTL_MS`                  | 加密搜索快照的有效期。被已存储 Responses 资源引用的快照，有效期不短于该资源。引用已过期快照的历史以 `web_search_replay_expired` 拒绝。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `web_search_max_cache_bytes`                | 整数，`1048576`-`1099511627776`，默认 `268435456`                                        | `KIRO_PROVIDER_WEB_SEARCH_MAX_CACHE_BYTES`                | 未过期加密搜索快照的容量上限。新快照放不下时，在派发搜索之前以 `web_search_cache_full` 拒绝；不会为腾出空间而驱逐未过期快照。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `effort`                                    | `"low" \| "medium" \| "high" \| "xhigh" \| "max" \| null`，默认 `null`                   | `KIRO_PROVIDER_EFFORT`                                    | 可选的全局推理强度覆盖，应用于每个请求。`null` 表示不强制覆盖，除非请求自身指定。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `auto_effort_mapping`                       | `boolean`，默认 `true`                                                                   | `KIRO_PROVIDER_AUTO_EFFORT_MAPPING`                       | 启用后，网关会自动映射模型变体后缀与请求的 effort。环境变量值接受 `true`、`false`、`1`、`0`。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `log_level`                                 | `"debug" \| "info" \| "warn" \| "error"`，默认 `"info"`                                  | `KIRO_PROVIDER_LOG_LEVEL`                                 | 结构化审计日志（stderr 上每行一个 JSON 对象）的最低输出级别。级别顺序为 `debug < info < warn < error`，低于阈值的事件被丢弃；`warn` 会屏蔽 `upstream_affinity_selected` 等逐请求 `info` 事件。所有加载配置的命令（`serve`、`login`、`accounts refresh                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | relogin`）都会应用该值。 |
| `test_upstream_endpoint`                    | `string`（合法 URL），可选，默认不设置                                                   | `KIRO_PROVIDER_TEST_UPSTREAM`                             | **仅用于测试。** 覆盖 AWS CodeWhisperer SDK 用于上游调用的端点，供 `scripts/security-check.sh` 和隔离测试指向非生产端点使用。设置后 `serve` 启动时会在 stderr 打印警告。正常生产环境不要设置此项。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

## 认证事实源

`auth_source: "local"` 是生产默认值，以
`~/.config/kiro-provider/accounts.db` 作为唯一认证事实源。可直接设备码登录，
也可从已有 OpenCode + `opencode-kiro-auth` 数据库一次性导入：

```bash
kiro-provider login
# IAM Identity Center：
kiro-provider login --start-url https://example.awsapps.com/start --region us-east-1
# 身份存在多个 profile 时显式选择：
kiro-provider login --start-url https://example.awsapps.com/start --region us-east-1 \
  --profile-arn arn:aws:codewhisperer:us-east-1:123456789012:profile/PROFILE_ID
# 或：
kiro-provider accounts import
# 非默认源：
kiro-provider accounts import --from /path/to/kiro.db
# 即使本地记录更新也强制覆盖：
kiro-provider accounts import --from /path/to/kiro.db --force
# Windows kiro-client 导出的 JSON；--from - 表示从 stdin 读取：
kiro-provider accounts import --format kiro-client --from /path/to/kiro-provider-accounts.json
# 从非默认配置读取代理和网络超时：
kiro-provider accounts import --format kiro-client --from /path/to/accounts.json --config /path/to/config.json
```

`login` 完成设备码流程后，会先解析运行时 profile 绑定，再调用用量接口，并在推导
账号 ID 前获取真实邮箱。整个流程由 Provider 自己完成，不依赖 Kiro CLI 的安装或
状态。默认 AWS Builder ID 登录无权调用 `List-Available-Profiles`；Provider 会改用
Kiro CLI 使用的固定 Builder ID service profile，并把运行请求发往 `us-east-1`。
该 profile 只是请求绑定，不是个人账号拥有的组织 profile。`oidcRegion` 仍保存 token
签发区域，因此可与运行时 `region` 不同。

传入 `--start-url` 的 IAM Identity Center 登录会使用新 access token 调用
`List-Available-Profiles`。唯一 profile（包括 start URL 的唯一匹配）会自动选择；
仍有多个候选时使用 `--profile-arn <arn>`。Provider 会查询 Kiro 当前的商业 profile
control plane `us-east-1` 与 `eu-central-1`；`oidcRegion` 保存 token 签发区域，
`region` 从选中 profile ARN 推导。发现失败或显式 ARN 无效时，会在打开数据库前
fail closed，且绝不会降级使用 Builder ID service profile。
以裸 portal URL（`https://ssoins-….<region>.portal.amazonaws.com`、
`https://ssoins-….portal.<region>.app.aws`）或 `identitycenter.amazonaws.com`
URL 寻址的实例不使用 `/start` 后缀——这些形式会原样传入设备授权流程，
误加的尾部 `/start` 会被去除。

若后续用量请求失败（例如离线），记录会以占位邮箱
`builder-id@aws.amazon.com` 保存并打印警告，之后执行 `accounts refresh --all`
或 `accounts relogin` 即可补全真实身份。身份已确认时，同一个人（邮箱、start
URL、profile 相同）再次登录会原地更新已有记录并清理旧的重复记录，而不是再插
入一条账号。每个 SSO OIDC 请求（客户端注册、设备授权、令牌轮询）都有 30 秒
超时；令牌轮询期间的瞬时网络错误会持续重试，直到设备码过期。

导入会复制活跃账号凭证与用量，不会保留实时链接、共享锁或 OpenCode 运行期
依赖。若本地记录的 access token 过期时间或用量同步时间比源记录更新（说明
kiro-provider 在上次导入后已刷新过它），该行会被跳过；传入 `--force` 可强制
覆盖。这种默认 SQLite 导入不读取网关配置，且拒绝 `--config`。

`accounts import --format kiro-client --from <file|->` 支持版本 1 的
`kiro-provider-accounts` JSON 或旧版 kiro-client BuilderId 数组，输入上限为
5 MiB、250 条。每项先使用匹配的 OAuth 客户端凭据刷新令牌，再解析运行时 profile
绑定，核对权威邮箱与导出邮箱一致后才入库。标记为 `provider: "BuilderId"` 的版本化
条目和旧版 BuilderId 条目，使用与直接 Builder ID 登录相同的固定 service profile，
不调用会拒绝此类 token 的 profile catalog。标记为
`provider: "IamIdentityCenter"` 的版本化条目，以及为了兼容而未带 provider 的条目，
严格执行组织 profile 发现。OIDC 签发区域独立保存，运行区域由 profile ARN 推导；
凭据失效、身份无法确认、组织 profile 缺失或不唯一时拒绝该项。此 JSON 格式会加载正常网关配置用于代理与网络超时，只有此格式支持
`--config <path>`；配置仍需通过正常校验。不检查付费订阅。

JSON 导入仅新增账号：已有 IdC 邮箱身份和重复凭据组在网络刷新前跳过，并发插入
也不会覆盖已有账号。同一数据库的 JSON 导入在整个批次持有独立 lease；另一个
导入进程在刷新前返回 `import_in_progress`。lease 丢失会取消网络请求并阻止写入；
此锁不负责服务刷新或其他机器。拒绝 `--force`，更新已有身份请使用 `accounts relogin`。
批次部分失败时保留已接受的账号，整体命令返回非零。输出只有条目序号、计数和
原因码，不输出凭据。Windows 可用 SCP 传到私有目录，也可经 SSH stdin 执行
`kiro-provider accounts import --format kiro-client --from -`。请使用与远程服务
相同的用户和配置根；不需要增加 HTTP 端点，也不会自动重启服务。中间凭据文件
应妥善保管，验收后自行删除。

验证过程可能轮换 refresh token。导入前应停止来源客户端继续使用同一 OAuth
凭据组；两个客户端同时刷新会让彼此保存的 token 失效。需要再次迁移时应重新导出，
不要重复复制旧凭据。

导入完成后，
kiro-provider 会独立完成：

- 主动刷新临近过期的 access token，并先持久化再使用；
- token 变化时重建绑定凭据的 SDK client，同时保留账号 transport；
- 后台刷新普通账号的陈旧用量；
- 在 token 刷新和 SDK 构建前排除已耗尽账号；
- 只在持久化复查时间到期时探测耗尽账号，并仅在权威快照确认额度恢复后回池；
- 将永久失效的 refresh credential 标记为不健康，不让其进入模型重试循环；
- 去重同账号探测，并限制后台维护并发。

本地账号库可完全脱离 OpenCode 进行运维：

```bash
kiro-provider accounts list
kiro-provider accounts list --details
kiro-provider accounts list --json
kiro-provider accounts list --sort availability
kiro-provider accounts list --sort usage --order desc
kiro-provider accounts refresh --all
kiro-provider accounts refresh <id|email> --json
kiro-provider accounts relogin <id|email>
kiro-provider accounts remove <id|email>
```

默认列表为对齐后的摘要；`--details` 与 `--json` 会显示用于消歧重复邮箱的稳定
内部 ID，但绝不包含 access token、refresh token 或 client secret。邮箱匹配不区分
大小写，且只有唯一匹配时才允许继续。

未指定 `--sort <field>` 时按邮箱升序排列，`--order asc|desc` 控制方向。支持的字段为
`email`（默认）、`id`、`auth`、`region`、`health`、`availability`、`usage`、
`overage`、`last-sync`、`last-used`、`token-expires`、`generation`，并接受
`LAST_USED`、`last_used` 这类等价写法。`availability` 从最可用排到最不可用；
`usage` 比较已用/上限的比例而非原始计数，使不同额度的账号仍可比较。所选列没有取值的
账号（额度未知、从未同步）在两个方向上都排在最后，键相同时依次回退到邮箱和内部 ID，
因此顺序稳定。三种输出模式都遵循该排序。

手工 refresh 会为每个选中的账号调用 Kiro 权威用量接口，包括刚刷新过或当前已
耗尽的账号，处于刷新退避期的账号除外；
仅在 access token 临近到期，或收到一次 invalid-bearer 响应后才刷新 token。
仍处于此前刷新失败退避期的账号不会发出请求：结果报告 `REFRESH_BACKOFF`，附带
重试时间以及最近一次失败的错误码和次数，也不会推迟该账号的下一次自动探测。
只要任一账号失败、超时或需要重新登录，命令就返回非零退出码，并给出逐账号
结果；`--json` 可用于监控。后台维护仍会自动完成临期 token 刷新、普通账号
用量刷新以及耗尽账号的周期性额度恢复探测。

`token_expiry_buffer_ms` 是提前刷新窗口的上限。Provider 有持久化的成功刷新
时间时，有效提前量取配置值与该 token 实际签发生命周期一半的较小值。因此上游
刚签发、仅剩几十秒的 token 不会立即再次触发刷新。缺少可信刷新时间的旧记录
仍使用配置值。这不会延长上游有效期，也不会绕过刷新退避、强制鉴权刷新或
永久凭据错误。

`healthy` 与 `refresh-failed` 描述不同状态。暂时刷新失败会保留诊断次数和
错误码，直到成功刷新或重新登录；重试时间到期本身不代表已经恢复。
OIDC 的通用 `invalid_request` 错误不足以证明 refresh token 或客户端注册
永久失效。刷新失败后显示的额度可能是旧快照，应同时查看最后同步时间。
刷新失败且已没有未过期的 access token 时，`accounts list` 显示为
`refresh-failed`，而不是 `quota-exhausted` 或 `overage-blocked`，因为这份
用量已经无法重新读取。

自动轮换 token 不能延长已经到期的底层授权会话。AWS 区分
[应用会话与用户会话](https://docs.aws.amazon.com/singlesignon/latest/userguide/authconcept.html)，
并提供由管理员控制的
[Kiro 扩展会话设置](https://docs.aws.amazon.com/singlesignon/latest/userguide/90-day-extended-session-duration.html)。
实际有效期仍受这些期限与组织策略限制。授权已到期时，使用
`accounts relogin <id|email>` 为该账号重新授权；不要反复导入旧 token，
或为旧 grant 更换客户端注册。

`accounts relogin` 会先解析目标，再打开设备授权；旧记录缺少 profile 时会自行
发现，显式传入 `--profile-arn` 时会验证该 profile，最后在写入凭证前通过 Kiro
usage 邮箱校验实际登录身份。它保留所选内部账号 ID，因此已有会话亲和仍可继续引用
同一账号。已经绑定 profile 的账号 ID 不允许在 relogin 时换到另一 profile；应使用
新的 `login` 添加该 profile。`accounts remove` 默认要求确认；非交互删除必须使用
`--yes`，且会
一并删除该账号的持久化亲和、输出 lineage 与 reasoning replay 记录。

一个会轮换的 refresh token 只应由一个认证所有者维护。导入后继续让独立运行
的 OpenCode 插件使用同一账号可能产生 token 轮换竞争；再次导入应是明确的
运维动作，而不是运行期同步方式。

原有的 `auth_source: "opencode-shared"` 模式（实时读取 OpenCode 数据库并共享
其刷新锁）已在 0.7.0 移除。仍选择该值的配置会在启动时报错并给出迁移提示：
先执行一次 `kiro-provider accounts import [--from <path>]`，再把 `auth_source`
改为 `"local"` 或删除该键。`opencode_auth_db_path` 会被忽略，只记录一条弃用
告警，直至后续版本移除。

## 代理

`proxy_url` 是唯一的开关，一旦设置，会把**所有**上游流量都改走同一个 HTTP(S) 代理：

- 模型请求（chat completions）。
- 访问令牌刷新。
- 权威额度复查与周期用量刷新（`getUsageLimits`）。
- 登录到 provider 自有本地认证库的设备码流程（`login`）。

某些网络环境下，一部分模型系列可以直连，另一部分不能 —— 例如 GPT 请求直连成功，而 Claude 请求需要走审批过的代理出网，否则会返回 HTTP 401/403。

对 `serve` 而言，设置方式按以下优先级生效：

1. `--proxy <url>`（CLI 参数，仅 `serve` 支持）。
2. `KIRO_PROVIDER_PROXY_URL`（环境变量）。
3. 配置文件中的 `proxy_url`。

`login` 没有 `--proxy` 参数，因此设备码登录只会读取环境变量或配置文件中的
值。一次性导入只是本地 SQLite 操作，不访问网络。

```bash
KIRO_PROVIDER_PROXY_URL=http://proxy.example.com:8080 \
  ./dist/kiro-provider serve

./dist/kiro-provider serve --proxy https://proxy.example.com:8443
```

只接受 `http://` 和 `https://` 协议；非法或非 HTTP(S) 的 URL 会在启动时的配置校验阶段失败。

## 协议暴露面

- `POST /v1/responses` 始终为 OpenAI Responses 客户端启用；具体 Codex 版本
  只有在其标准请求落入文档列出的已验证子集时才算支持。
- `POST /v1/messages` 与 `POST /v1/messages/count_tokens` 始终启用，供
  Anthropic Messages 客户端使用；具体 Claude Code 版本同样必须落入该子集。
- `POST /v1/chat/completions` 默认返回
  `legacy_chat_completions_disabled`；只有显式设置
  `enable_legacy_chat_completions: true` 后才开放。
- 需鉴权的 `GET /ready` 只有在认证事实源可读、至少存在一个活跃账号、Provider
  数据库可写、reasoning 密钥环可用，并且所有未过期回放记录引用的 key ID 都已
  覆盖时才返回 HTTP 200。其 `model_catalog` 对象还会说明当前模型信息来自
  实时、陈旧缓存、静态兜底或已禁用的动态发现。

`protocol_projection_mode: "v3-auto"` 是生产默认值。普通 Responses 请求使用
KiroRuntime CreateResponse，包括原生 `instructions` 字段。需要
`store:false`、max effort、加密 reasoning、custom/namespace 工具、串行工具
兼容或 Codex 协作 item 的请求使用 stateless canonical pipeline。compatible 模式还会把
有界 `single-string-object-v1` 文本元数据输出 profile 路由到该通道，在本地验证并
缓冲投射 JSON；strict 模式在派发前拒绝。Anthropic Messages 的 `output_config.format`
变体不受 `responses_fidelity_mode` 影响。该行为不开放任意 Structured Outputs。

对于 stateless 历史，compatible 模式还会省略所在 assistant 输出组整组无回放
token 的合法 summary-only reasoning 条目，并通过
`X-Kiro-Compatibility: reasoning_summary_replay_omitted` 和计数审计报告损失。
可见 assistant/tool 历史保持完整；丢失的 opaque reasoning 无法恢复，摘要也不会
转成模型输入。strict 模式仍拒绝这类历史。非空 reasoning `content`、孤立
reasoning 条目、未知字段和已提供但无效的 token 都不会被降级接受。

显式 `safe` 仍作用于旧 GenerateAssistantResponse 路径。GPT 与 Claude 真实
探针证明，Kiro 虽接受合法非空标签的 `additionalContext`，但不会保留指令
内容或指令高于 user 的优先级，因此 `safe` 对指令角色返回
`unsupported_instruction_projection`。更严格的 `native-context-safe` 只有在
Kiro 公开私有 feature 后才使用 `systemPrompt`；当前测试账号没有启用。

在 stateless 路径中，`v3-auto` 仅在账号能力和指令形状均支持时使用已验证的
原生 `systemPrompt`。其他情况采用与 `legacy-user-prefix` 相同的按位置文本
投影：开头或中途指令加在紧随其后的 user/tool 回合，后面是 assistant 时则
保留为该位置的独立 user 回合。尾部指令留在当前 user/tool 输入，不移动工具
结果或附件；历史以 assistant 结束时，使用原始尾部指令作为当前输入。
只使用原始指令文字和 `\n\n` 分隔，不补合成 assistant 确认或通用追问。
这种回退保留生效时序，但不能保证原生角色优先级；`safe` 和
`native-context-safe` 的严格拒绝边界保持不变。

显式 `legacy-user-prefix` 在启动时输出不含正文的结构化警告；该模式不会恢复消息合并、重复内容折叠、尾部字符删除、合成
工具说明或其他改写。该模式仍处于弃用状态，但不再绑定固定删除版本；只有 Kiro
具备协议保真的原生指令通道，或受影响客户端完成迁移后才会移除。

完整接受/拒绝范围见
[`PROTOCOL_COMPATIBILITY.zh-CN.md`](PROTOCOL_COMPATIBILITY.zh-CN.md)。

Kiro 没有提供独立 tokenizer，因此 Anthropic
`POST /v1/messages/count_tokens` 使用 Provider 回退估算器，成功响应携带
`x-kiro-token-count-mode: estimate`。OpenAI
`POST /v1/responses/input_tokens` 是独立路径，会返回带类型的 HTTP 501
`unsupported_endpoint`。

## Kiro runtime 与模型目录

生产请求默认使用 `runtime_endpoint_mode: "kiro-runtime"`。实时 A/B 抓包表明，
`runtime.<region>.kiro.dev` 会给出区分“完整响应”和“干净但被截断流”所需的
权威完成证据：token usage metadata 可立即完成，合法 metering 只有随后为
clean EOF 时才完成。旧 SDK `q` 端点可能两者都不提供。因此 `legacy-q`
只是显式诊断/迁移选项，不会作为自动回退。

启用 `dynamic_model_catalog` 后，Provider 使用所选账号的当前令牌和真实
`AI_EDITOR` origin 调用 Kiro 管理面的 `ListAvailableModels`。响应按账号缓存，
并发刷新会合并；刷新失败时可在 `model_catalog_stale_ttl_ms` 内使用最后一次
成功结果。请求只会发送给实时/缓存目录中包含精确 wire ID 的账号。若管理面
暂不可达且没有缓存，则使用仓库内目录做受限兜底；未知模型仍会在调用 SDK
前被拒绝。

`GET /v1/models` 不等待上游：它直接用已缓存的账号目录作答，过期的也可以；
还没有任何账号缓存目录时，使用仓库内目录。随后在后台先做到期的额度复查，
再为仍有额度的账号刷新令牌和目录。并发的列表请求共用同一次刷新，结果在下一
次列出模型时生效。这样，用量、OIDC 或管理端点变慢，也不会让列表请求超过
客户端的超时。后台刷新失败时只记录 `model_catalog_revalidation_failed`
和错误类型，并继续提供已缓存的目录。

## 会话亲和与连接复用

生产默认值 `session_affinity_mode: "explicit-only"` 不会对 input、messages、
工具参数或其他模型可见内容做哈希，来猜测两个请求是否属于同一会话。它只
接受以下显式来源：

- Responses 按优先级依次使用标准
  `metadata.zuno_session_id`、标准
  `metadata.kiro_provider_session_id`、兼容字段
  `client_metadata.thread_id|session_id|conversation_id`，最后是
  `prompt_cache_key`。
- Chat Completions 只使用 `prompt_cache_key`。
- Anthropic Messages 使用 `x-claude-code-session-id`；同时提供
  `x-claude-code-agent-id` 时，将子 Agent 执行分支与主会话、兄弟分支分开。
  agent ID 始终包含在认证租户和 session 家族的作用域内，不作为 reasoning
  replay 的授权依据。身份 header 去除首尾空白后最多接受 256 个字符；没有有效
  agent header 的客户端保留 session 级绑定。

存在显式键时，Provider SQLite 只保存按租户隔离的键哈希、选中的账号 ID、
Kiro `conversationId` 和时间戳，不保存原始会话值或提示词。同一执行分支在
单进程内串行；独立分支可跨账号并行，也可使用同一账号的多个容量槽。transport
对象按账号缓存；SDK 客户端只在该账号 access token 未变化时缓存。token 刷新
后会用新的不可变凭据重建 SDK 客户端，同时保留 transport。

`session_affinity_policy` 控制同一会话与并发分散的优先级，与上面的会话标识
来源 `session_affinity_mode` 相互独立：

- `balanced`（默认）：先选占用最少的合格账号，再用软会话亲和与
  `account_selection_strategy` 打破平局。原账号较忙时，即使尚未达到并发上限，
  普通软绑定也可能迁到其他账号。
- `session-first`：同一会话原账号仍合格且未达到 `account_inference_concurrency`
  时优先保留它。没有绑定的新会话仍按占用和账号策略分配；原账号满载、额度耗尽、
  限流、鉴权失败、模型不支持或被本请求隔离时，才按原调度规则选择其他合格账号。

多会话 kiroclaude / kirocodex 建议使用：

```json
{
  "session_affinity_mode": "explicit-only",
  "session_affinity_policy": "session-first",
  "account_selection_strategy": "lowest-usage"
}
```

也可设置 `KIRO_PROVIDER_SESSION_AFFINITY_POLICY=session-first`。配置在 Provider
启动时读取，修改文件或环境变量后需重启 Provider。每个租户、会话及子 agent
分支独立绑定，未过期的绑定会跨 Provider 重启保留；闲置 TTL 由
`session_affinity_ttl_ms` 控制，每次命中续期。客户端仍需携带上文列出的稳定
会话标识；没有显式键时可使用后文的历史 lineage 安全续轮。

离线客户端检查命令为 `timeout 240s bun scripts/probe-session-affinity.mjs`。
它让本机客户端使用合成账号连接私有 loopback 网关，在数据库重开后恢复两个
独立会话，检查原账号轻载时是否保持绑定。可用 `--family kiroclaude` 或
`--family kirocodex` 单独检查一个客户端。Claude 的 managed endpoint 若与模拟
地址冲突，探针会在启动客户端前报告环境限制，另一个客户端仍可独立检查。
探针状态保存在私有临时目录并在退出时删除，报告只含脱敏结果，不含提示词或
会话 ID。

选择和容量预留在同一个同步段完成。所有合格账号都满载时，请求等待任一
可用容量槽；只能使用固定 owner 的请求不会阻塞其他账号的请求。Messages、
无状态 Responses 和 native Responses 共享容量池。native 存储续接和绑定 owner
的 reasoning 始终遵守原 account/region/profile 约束；软会话亲和不授权构造
上游 continuation。该策略只改变选取顺序，不新增重试或改变当前通道的切换
规则；两个模式都不迁移或重放已经开始输出的流。

`account_inference_concurrency` 默认 **10**，可配置为 **1–10** 的整数，
进程内三个推理通道共用这一上限。`balanced` 优先选择占用最少的合格账号，
`session-first` 优先保留仍有容量的会话账号；达到上限后等待合格容量槽释放。设为 `1` 可恢复
原来的单账号容量。native Responses 与 stateless Responses 使用相同的显式
分支锁；没有显式键的持久续接按租户隔离的 previous response／reasoning origin
保序。身份绑定和历史工具授权校验不由容量值决定。

10 是本次验证的配置上界，不是 Kiro 公布的服务额度；实际账号／模型的上游
限流仍然生效。整个池繁忙时仍需排队，不能迁移或重放已经开始输出的流。

`request_queue_wait` 分别记录 `queue: "session" | "capacity" | "account"`、
`duration_ms` 及 acquired／unavailable／aborted 状态。capacity 耗时包含等待合格
空闲账号及选择器开销，`account_selection_completed` 单独记录账号选择耗时；
`upstream_attempt_started.preparation_ms` 只记录每次账号租约首次 dispatch 前的
准备耗时。`upstream_headers_received.wait_ms` 和
`upstream_first_frame.wait_ms` 从该次 dispatch 起算；流时长结合对应终态计算。
这些指标均不能直接称为纯模型推理时间。

`overage_count > 0`，或已知正数上限且 `used_count >= limit_count` 的账号，会在
刷新 token 和创建 SDK 前直接排除。上游 HTTP 402 会把账号标记为额度耗尽，并
从当前请求排除，不会重试同一账号。HTTP 401 或 invalid-bearer 403 对每个账号
最多强制刷新一次；刷新后仍失败时，该账号在本请求剩余阶段保持排除，最终响应
保留 HTTP 401/403，不再变成 `max_request_iterations` HTTP 500。遇到限流、额度
耗尽、认证失败或不健康账号时，会话会重绑到替代账号并更换 Kiro
`conversationId`。

无法发送稳定 metadata 的标准客户端，在重传完整历史时仍有安全续轮路径。
一次完整 assistant/tool 输出结束后，Provider 只保存该精确输出 lineage 的
租户隔离指纹、账号与 Kiro conversation；后续请求最新 assistant 输出命中时，
复用同一账号和 conversation。首轮、没有 assistant 历史或未命中的历史会创建
新 conversation。Provider 不会对 user 文本、工具参数或初始 prompt 做指纹来
猜测会话。

既没有显式键也没有历史 lineage 时，账号选择与账号级 SDK/transport 对象
复用仍然生效。Kiro SDK 的直连/代理 agent 默认使用新 socket；只有部署环境
已经验证池化 socket 行为时，才显式设置 `sdk_http_keep_alive: true`。

`legacy-initial-input` 仅用于迁移，会恢复旧版 Responses 初始输入、Chat
`user`/首回合，以及 Anthropic `metadata.user_id`/首回合推导。启动时输出
不含正文的结构化警告。该模式只影响路由亲和，不会前置、合并、删除或以其他
方式修改模型可见内容。

这里复用的是逻辑会话与 SDK 对象，不把会话绑定到固定物理 TCP socket。即使
开启 keep-alive，Node/Smithy Agent、代理、远端服务、空闲超时与网络仍可能
创建新 socket。因此生产默认 `enforce_single_instance: true`：第二个使用
同一服务锁的 Provider 会在绑定端口前失败，避免账号/会话队列与 socket 池被
静默拆到多个进程。若关闭该保护或使用不同锁路径，队列只在各自进程内串行；
只有凭证/状态彼此独立，或已有外部跨进程串行器时才安全。

网关会把已存储 OpenAI Response 镜像到 Provider 自有 SQLite，保留 30 天，
上限 10,000 条。同一租户的 `previous_response_id`、retrieve、delete、cancel
与 input-items 分页均使用该镜像。已删除、过期、未知或跨租户 ID 返回
`response_not_found`；Responses `conversation` 对象仍不支持。删除本地镜像
会阻止网关续轮，但不能证明 Kiro 上游状态已物理删除。

## 加密 reasoning 回放

Kiro 返回签名文本（包括空文本配非空签名）或 redacted reasoning 时，默认
`portable-v2` 写端会在 Responses `reasoning.encrypted_content` 返回自包含
`kr2_...` AEAD token。密文认证 envelope 同时绑定租户、模型、完整 assistant
输出指纹、来源账号/conversation、mint 协议、有效区域、来源 profile、runtime
protocol、上游 operation、签发/绝对过期时间与 key ID。该 token 不依赖 SQLite
payload 保留，按 1 KiB 桶随机填充，并以 4 MiB 为 fail-closed wire 上限。无签名
文本、冲突签名或 text/redacted 混合事件仍不会生成 token。

`database-v1` 仍可用于回滚，历史 `kr1_...` 继续可读。其数据库只保存 token/
指纹哈希与 AES-256-GCM 密文；命中会批量读取、轮换到活动 key 并续期 idle TTL。
历史 `kr1_` 没有认证 mint 协议/区域/profile/operation，因此默认绑定原 owner。
缺少这些字段的预发布 `kr2_` 同样默认 owner-bound，且只在
本版本首次打开数据库时建立的一个持久化过渡截止时间之前可读。

`reasoning_replay_account_failover: "verified"` 只允许带完整认证来源证据的 signed
`reasoning_text` 在下列实测单元中迁移。所有单元均要求 `GenerateAssistantResponse`、
profile 和有效区域 `us-east-1`：

| 公开协议           | 模型              | 上游 runtime                     |
| ------------------ | ----------------- | -------------------------------- |
| Responses          | GPT-5.6 Sol       | KiroRuntime                      |
| Responses          | GPT-5.6 Sol       | CodeWhisperer                    |
| Responses          | GPT-6.2 Astra     | CodeWhisperer，限相同 profile    |
| Anthropic Messages | Claude Sonnet 5   | KiroRuntime                      |
| Anthropic Messages | Claude Opus 5     | KiroRuntime                      |
| Anthropic Messages | Claude Opus 5.5   | KiroRuntime                      |
| Anthropic Messages | Claude Fable 5.1  | KiroRuntime；限相同 mint profile |
| Anthropic Messages | Claude Fable 5.2  | KiroRuntime；限相同 mint profile |
| Anthropic Messages | Claude Sonnet 5.5 | KiroRuntime；限相同 mint profile |
| Anthropic Messages | Claude Haiku 5.5  | KiroRuntime；限相同 mint profile |

每个 cell 都有活体 A→B 实测依据：一个账号产生签名推理和工具调用，另一个账号在
新会话中带上工具结果回放。Claude Opus 5.5 最初按与 Opus 5 的家族一致性准入
（2026-09-26），它自己的探测在 2026-11-26 以 `max` 3/3 通过。同一天 Fable 5.2、
Sonnet 5.5 和 Haiku 5.5 也都 3/3 通过。这些探测与 Fable 5.1 的探测一样，使用的账号
共用同一个 profile，因此这几个 cell 还要求相同的 mint profile。需要同区域两个未
限流账号复现：

```sh
bun run scripts/probe-replay-portability.ts --confirm \
  --model claude-sonnet-5.5 --effort max --reasoning-challenge
```

2026-12-28，`gpt-6.2-astra` 在共用同一 profile 的两个账号间[连续通过三次 A→B 回放探测](../audits/evidence/astra-responses-replay-2026-12-28.json)，参数为 `--runtime-protocol codewhisperer --effort max --reasoning-challenge`。
如果原账号在 Kiro 接受请求前耗尽额度，网关可以切到使用相同 profile 的其他
可用账号，完整回放签名历史。仅声明 `web_search` 仍允许切换。若请求恢复了
托管搜索快照，则仍绑定原账号和原会话。

`--reasoning-challenge` 让会直接调用工具、不先推理的模型先产生签名推理块。如果
迁移后的签名被上游拒绝，失败会以该次回放报错的形式出现；可将
`reasoning_replay_account_failover` 设为 `"strict"`，回到 owner-bound 回放。
组织管理员可以停用 `claude-opus-5`（2026-11-26 取证账号即是如此），固定该模型
不是可靠的替代做法。

当前请求协议和投影 runtime operation 仍须与 mint envelope 一致，目标账号也须
解析到同一有效区域并带 profile。CodeWhisperer 单元覆盖无状态 Responses 路径：
`v3-auto` 对加密 reasoning 历史实际选择 `legacy-user-prefix` 投影。redacted reasoning、
未启用下述恢复开关的旧 token、Terra、Luna、其他区域及所有未列组合仍绑定
原 owner；`strict` 禁用所有迁移。

限相同 profile 的单元（Astra、Fable 5.1 与 5.2、Sonnet 5.5、Haiku 5.5）要求
目标账号的 profile ARN 与 `portable-v2` token 认证的签发 profile ARN 完全一致。
Fable 的签名还要求历史 system／tools／messages 前缀不变。迁移时必须保留原前缀和
签名推理，不能假定多个账号共享缓存。

新回放记录会认证指令投影版本。修复前的 Fable `kr2_` 记录证明来源为
Messages／KiroRuntime 时，网关可保留旧 Provider 版本实际使用的历史强制前缀；
只保留已签名的历史部分，后续 system／developer 输入仍在原回合生效。
之后生成的记录会携带冻结前缀边界，即使客户端移除最早的 thinking 块也能保留。
`reasoning_replay_projection_compatibility` 只记录模型、协议和前缀消息数；
新会话不会增加合成确认。portable 和 database 写端均可在重启后保留投影信息；
缺少 mint provenance 的旧数据库 token 不用于猜测来源。

显式声明的 Claude Bash 归一上下文也可以绑定在加密记录中。
`x-kiro-client-normalization: claude-code-bash-v1` 必须同时提供 64 字符的
`x-kiro-working-directory-hash`：对 `kiro-provider-working-directory-v1\0`
与目录 UTF-8 字节拼接后计算 SHA-256。只识别开头指向该精确目录的字面量 `cd`
及随后的 `&&`；命令后缀、其他参数和工具身份仍绑定。portable 与 database
记录回放时都要求相同上下文；旧记录保留原严格指纹规则。携带这组完整归一化
上下文的 Anthropic Messages 请求中，直接 `text`／`image` 块前可以有一组连续的
纯文本 `tool_result`，其后必须从文字段开始。用户消息可以拆成最多 16 个连续段
（包含一个工具结果前缀段），并按顺序投影为多条 Kiro 用户消息。工具 ID、结果
状态、文本字节与直接图片顺序均保留；带图片的工具结果不适用这项新增拆分。
这样可保留 Claude Code 在直接图片后注入的客户端文本，不会拼接或重排块。
其他混合内容以及没有归一化上下文的请求继续严格返回
`unsupported_content_block_projection`。该元数据不改变账号资格或当前工具授权。

`reasoning_replay_legacy_account_failover: "verified-current-cell"` 是同一部署
生成的数据库 `kr1_` 与预发布 `kr2_` 的显式恢复开关。两者仍须通过租户、模型、
完整输出、owner、内容、key 和有效期校验：`kr1_` 使用数据库 idle TTL，预发布
`kr2_` 使用持久化过渡截止时间。它们不认证 mint 协议/区域/profile/operation；
启用即表示运维确认这些缺失维度与当前 owner 行和请求一致，网关无法重建原始
mint provenance。此开关须配合 `reasoning_replay_account_failover: "verified"`
使用。旧 token 无法证明签发时的 profile ARN，因此此开关不适用于任何限相同
profile 的单元。redacted reasoning、Chat 哈希回放、`safe` 投影与未列单元继续
绑定原账号。默认值为 `strict`。全局 `strict`
也会禁用此恢复开关。符合条件的历史在 owner 不可用时可切换到健康账号，并保留
签名 reasoning 与完整输出。携带已验证 portable 回放的请求优先使用其绑定的原账号：
只要原账号可选且并发低于 `account_inference_concurrency`，即使其他账号队列更短
也不迁移；只有原账号不可用（额度耗尽、限流、不健康、模型不符或被隔离）或已达
并发上限时才迁移。迁移后的 session affinity 绑定只在 Kiro 接受迁移请求之后提交
（流式为首个事件，非流式为完整收集完成），因此被拒绝的迁移不会改动原绑定。
若 Kiro 在产生任何输出前以 `400 REQUEST_BODY_INVALID` 或无效 reasoning 签名
拒绝迁移请求，Provider 在原账号仍可选时只回退一次到原账号和原 conversation。
若原账号缺失、不可选、模型不符或被隔离，且上游派发预算仍有余量，则限定在同一
目标账号和一个新的 conversation 再尝试一次，仅省略已经认证的 opaque reasoning；
可见 assistant 文本、工具调用/结果以及当前工具授权保持不变。降级成功会返回
`x-kiro-reasoning-replay-mode: migration-rejected-omitted`，并仍只在 Kiro 接受后
提交新绑定。该有界尝试仍失败或预算不足时才返回
`400 reasoning_replay_migration_rejected`。已被上游接受的流不会换号重试。

恢复旧会话不会重写历史 `kr1_` token。默认 `portable-v2` 写端会为后续输出生成
`kr2_`，因此恢复后的历史可以同时包含两种格式，以及多个已验证 owner 账号。

严格绑定失败会分别返回额度、限流、重新登录、刷新、健康或模型错误；
`reasoning_replay_account_reauthentication_required` 与可重试的
`reasoning_replay_account_refresh_failed` 不再混为通用 503。

密钥配置优先级：

1. 非空的 `KIRO_PROVIDER_REASONING_REPLAY_KEYS` / `reasoning_replay_keys`；
2. `reasoning_replay_key_path`；
3. 平台默认配置路径。

环境密钥环示例（必须使用密码学安全随机源生成，不要复制占位值）：

```bash
export KIRO_PROVIDER_REASONING_REPLAY_KEYS='2026-08:<base64url-32-byte-key>,2026-07:<old-key>'
```

首项为活动加密密钥。旧 key 至少要保留到它最后铸造 token 后的完整 replay TTL，
并等待持久化的预发布兼容截止时间过去；提前删除会显式撤销对应 token。若未过期
`kr1_` 或过渡记录引用了缺失 key，服务构造会失败，不会悄悄破坏活动会话。日志不会
包含密钥、原始回放令牌、签名、reasoning 文本、redacted bytes 或请求提示词。

## 联网搜索

`web_search_enabled: true` 时，provider 通过 KiroRuntime `InvokeMCP` `web_search`
自行执行托管搜索：使用所选账户自己的凭据与 profile，User-Agent 如实为
`kiro-provider/<version>`，不启动、不读取、也不借用 Kiro CLI。只提供实时搜索。

| 协议      | 接受的声明                                                                                                                                                    | 在任何生成或搜索之前拒绝                                                                                                                                                                     |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Responses | `web_search` 或 `web_search_2025_08_26`；`external_web_access` 省略或为 `true`；`search_context_size`；`filters.allowed_domains` 或 `filters.blocked_domains` | `external_web_access: false`（缓存搜索）、`web_search_preview`、`user_location`、`search_content_types`、`return_token_budget`、`include: ["web_search_call.results"]`、两种过滤列表同时出现 |
| Messages  | 名为 `web_search` 的 `web_search_20250305`；`max_uses`；`allowed_domains` 或 `blocked_domains`（可带路径）；`allowed_callers` 省略或为 `["direct"]`           | 更新的工具版本（动态过滤、`response_inclusion`）、`user_location`、代码执行 caller、两种域名列表同时出现                                                                                     |

只有已验证的能力单元会执行搜索：`responses` 与 `anthropic-messages` 协议、
`gpt-6.2-astra`、`gpt-5.6-sol` 或 `claude-opus-5.5` 模型、profile 区域为 `us-east-1` 的账户。
模型别名与 effort 后缀共享所属模型的单元。其他模型返回
`unsupported_web_search_model`；没有任何可用账户位于已验证区域时同样如此。
`tool_choice` 可用 `auto` 和 `none`，后者不会发起搜索。
上述模型还接受 Claude Code 2.1.354 的独立 Messages 搜索子请求。它须指定
`thinking.type: "disabled"`，只声明 `web_search_20250305`，并使用
`tool_choice: {"type":"tool","name":"web_search"}`。网关要求模型先发起搜索。
直接回答会返回 HTTP 502，已建立的流会返回 SSE 错误。其他强制选择仍不支持。
Fast 模式继续 typed rejection（`auto`/`default` 以外的
`service_tier`）。

Codex 可发送 `x-kiro-web-search-mode: supported-models`，仅适用于自动选择、
没有域名过滤且上下文大小为默认值的实时搜索声明。切到未验证的模型时，
网关保留已声明的客户端工具，移除托管搜索声明，返回
`x-kiro-web-search-mode: client-tools`，并记录 `web_search_client_tools_only`。
网关不会自行把查询发给其他服务。未指定该请求头时仍返回原有类型化错误。
该请求头不能开启网关搜索，也不能授权待执行的搜索。

一个公共请求的所有生成轮共用一个账户 lease 与一个 Kiro conversation。发给 Kiro
的工具声明逐字取自后端 `tools/list`；每次搜索只执行一次，超时为
`min(web_search_timeout_ms, 请求剩余时间)`，不会自动重试。单个请求最多派发
`web_search_max_calls` 次搜索（Messages `max_uses` 可进一步收紧），最多
`web_search_max_calls + 1` 轮生成；超出搜索预算的调用以 `max_uses_exceeded`
错误交给模型。

- **Responses** 固定走 stateless lane。每次实际执行的搜索是一个 `search` action 的
  `web_search_call` item；交给模型的来源 URL（`sources`）只在
  `include: ["web_search_call.action.sources"]` 时公布。回答中指向已检索来源的
  markdown 链接生成 `url_citation` annotation，offset 按 Unicode code point 计。
  混合工具组先完成搜索，再把 function call 交给客户端；下一请求必须先回答其中
  每个 function call，之后才能出现其他输入 item（否则为 `invalid_tool_history`）。
  回放时按 Kiro 实际生成的一轮重建该组：文本、搜索与 function call 按 Kiro 的
  顺序放在同一轮，随后是它们的全部结果。达到生成轮数上限时以
  `web_search_iteration_limit` 结束。`search_context_size: "low"` 只保留过滤后的
  前 3 条来源，`medium` 与 `high` 保留全部（Kiro 每次最多返回 10 条）。名为
  `web_search` 的客户端函数保留原名，以私有别名发给 Kiro。
- **Messages** 返回 `server_tool_use`、`web_search_tool_result`，以及在引用链接处
  拆分、带 `web_search_result_location` 引用的文本块。`cited_text` 为来源原文
  摘录，不超过 150 字符且不超过来源的逐字词数上限。搜索错误使用
  `too_many_requests`、`invalid_tool_input`、`max_uses_exceeded`、`query_too_long`
  或 `unavailable`。同一组同时调用搜索与客户端工具时以 `stop_reason: "tool_use"`
  结束；下一请求的 user 消息只包含 `tool_result` 块、且为该组每个客户端调用都给出
  结果时才执行该搜索，缺少结果返回 `invalid_tool_history` 且不执行任何操作。响应
  以该搜索结果开头。`pause_turn` 只出现在尚未派发任何搜索的稳定检查点：请求剩余时间
  短于一次搜索超时，或已达生成轮数上限。继续时把 assistant 消息原样发回，并保持
  相同的工具。

搜索历史从 provider Accounts DB（`web_search_replay` 表）中按租户绑定的加密快照
还原，密钥由 reasoning replay keyring 派生。Kiro 当时看到的工具调用与结果由快照
提供，而不是由客户端提供；Messages 的 `encrypted_content` 与 `encrypted_index`
是 provider 自有 envelope，必须原样回传。与 Anthropic 的自包含值不同，它们认证
的是保存 `web_search_replay_ttl_ms`（或至少与引用它的 Responses 存储资源同寿）的
快照，更早的历史以 `web_search_replay_expired` 拒绝。被篡改、跨租户、未知或无法
认证的历史返回 `web_search_replay_invalid`、`web_search_replay_not_found` 或
`web_search_replay_key_unavailable`。进程停止时仍在执行的搜索在下次启动时标记为
`uncertain`，永不重新执行（`web_search_replay_uncertain`）。续接时先整组 claim
全部 pending 搜索，再执行其中任何一个；其中有调用已被另一请求持有时，整组都不
执行，请求返回 `web_search_replay_pending`。每轮生成保留各自的签名 reasoning；
既有冲突规则只在同一轮内生效，切换模型或 effort 时保留可见的搜索历史。

无论其中的搜索已完成、失败还是仍在 pending，搜索历史都把请求绑定到记录它的账户、
区域、profile 与 Kiro conversation。该 owner 无法服务时返回
`web_search_replay_owner_unavailable`，不会转到其他账户；搜索由不同 owner 记录的
历史以 `web_search_replay_invalid` 拒绝。存储的 Responses 资源无法延长其历史快照
期限时，请求以 `web_search_store_unavailable` 失败，不会存下比历史更长寿的响应。
还原的历史（包括 `/v1/messages/count_tokens`）计入
`max_inflight_request_body_bytes`。客户端断开或取消流时，进行中的搜索与生成随之
中止；结果未记录的搜索在请求释放账户 lease 之前标记为 `uncertain`。

关闭 `web_search_enabled` 只阻止新的搜索：未声明托管工具的请求仍可回放已有搜索
历史。快照表为追加 schema；旧 binary 可以打开该数据库，但无法服务托管搜索历史。
回滚到不含联网搜索的版本之前，须先从配置中删除全部 `web_search_*` 键：旧版本在
启动时拒绝未知键。

## 文件位置

所有 provider 自有文件都位于同一个用户级配置根目录下：

| 平台          | 根目录                                         | 文件                                                                                                                                                                       |
| ------------- | ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Linux / macOS | `$XDG_CONFIG_HOME` 或 `~/.config`              | `kiro-provider/config.json`、`kiro-provider/accounts.db`、`kiro-provider/service.instance`、`kiro-provider/reasoning-replay-keys.json`；OpenCode 导入源 `opencode/kiro.db` |
| Windows       | `%APPDATA%` 或 `%USERPROFILE%\AppData\Roaming` | `kiro-provider\config.json`、`kiro-provider\accounts.db`、`kiro-provider\service.instance`、`kiro-provider\reasoning-replay-keys.json`；OpenCode 导入源 `opencode\kiro.db` |

空的 `XDG_CONFIG_HOME` 或 `APPDATA` 视为未设置。v0.6 之前，配置文件在任何平台
上都只从 `~/.config/kiro-provider/config.json` 读取（包括 Windows）。Windows 上若
`%APPDATA%\kiro-provider\config.json` 不存在而旧的 `~/.config/kiro-provider/config.json`
存在，则仍使用旧文件；把它移动到 `%APPDATA%` 即完成迁移。使用 `--config <path>`
可完全绕过默认查找。

## 超时字段的取值范围

`request_timeout_ms` 和 `stream_idle_timeout_ms` 均接受 `1` 到 `2147483647`（2³¹−1）之间的整数毫秒值。小数、`0`、负数、`NaN` 以及超过 `2147483647` 的值都会在配置校验阶段被拒绝。这个上限来自 JS/Bun `setTimeout` 的 32 位安全计时器范围，并不是产品层面随意设定的上限——超出这个范围的值会悄悄提前触发，而不是明确报错。

`request_timeout_ms` 只保证网关自身应用层资源的确定性释放：一旦超过截止时间，管道队列锁、截止计时器、请求级空闲超时租约恢复，以及 SDK 迭代器/读取器的清理尝试都会被释放，无论客户端当时在做什么。但它**不能**保证底层 TCP 套接字的文件描述符或出站 `Send-Q` 会在同一时间窗口内关闭。在 Bun 1.3.14 上，一个因写入反压而暂停读取的客户端，即便网关已经完成自身清理，连接仍可能停留在 `ESTABLISHED`/`FIN-WAIT-1` 状态并持有非零 `Send-Q`——这是 Bun 当前传输层的平台级限制，不是 `request_timeout_ms` 本身能约束的范围。

如果需要一个不依赖客户端读取行为的连接生命周期硬上限，请在网关前面的反向代理上配置独立的发送/写入超时，或关注未来提供更强传输层保证的 Bun 版本。

## 配置文件示例

```json
{
  "host": "127.0.0.1",
  "port": 8787,
  "api_keys": ["sk-REPLACE-ME"],
  "enable_legacy_chat_completions": false,
  "protocol_projection_mode": "v3-auto",
  "responses_thinking_display_mode": "preserve",
  "session_affinity_mode": "explicit-only",
  "session_affinity_policy": "balanced",
  "auth_source": "local",
  "opencode_auth_db_path": null,
  "proxy_url": null,
  "default_region": "us-east-1",
  "sdk_http_keep_alive": false,
  "enforce_single_instance": true,
  "instance_lock_path": null,
  "runtime_endpoint_mode": "kiro-runtime",
  "dynamic_model_catalog": true,
  "model_catalog_ttl_ms": 900000,
  "model_catalog_stale_ttl_ms": 86400000,
  "model_catalog_request_timeout_ms": 10000,
  "account_selection_strategy": "lowest-usage",
  "account_inference_concurrency": 10,
  "rate_limit_max_retries": 3,
  "rate_limit_retry_delay_ms": 5000,
  "quota_recheck_interval_ms": 900000,
  "quota_recheck_timeout_ms": 10000,
  "quota_recheck_concurrency": 4,
  "account_maintenance_enabled": true,
  "account_maintenance_interval_ms": 60000,
  "account_maintenance_timeout_ms": 120000,
  "account_maintenance_concurrency": 4,
  "usage_refresh_interval_ms": 900000,
  "max_request_iterations": 20,
  "request_timeout_ms": 120000,
  "stream_idle_timeout_ms": 60000,
  "max_request_body_bytes": 33554432,
  "max_inflight_requests": 16,
  "max_inflight_request_body_bytes": 134217728,
  "token_expiry_buffer_ms": 300000,
  "session_affinity_ttl_ms": 86400000,
  "session_affinity_max_entries": 10000,
  "session_affinity_stall_failover_threshold": 2,
  "session_affinity_stall_window_ms": 600000,
  "reasoning_replay_key_path": null,
  "reasoning_replay_keys": [],
  "reasoning_replay_token_format": "portable-v2",
  "reasoning_replay_model_switch": "compatible",
  "reasoning_replay_account_failover": "verified",
  "reasoning_replay_legacy_account_failover": "strict",
  "reasoning_replay_ttl_ms": 86400000,
  "reasoning_replay_max_entries": 10000,
  "web_search_enabled": false,
  "web_search_max_calls": 20,
  "web_search_timeout_ms": 15000,
  "web_search_max_result_bytes": 262144,
  "web_search_max_history_bytes": 1048576,
  "web_search_replay_ttl_ms": 86400000,
  "web_search_max_cache_bytes": 268435456,
  "effort": null,
  "auto_effort_mapping": true,
  "log_level": "info"
}
```

以上与仓库根目录的 `config.example.json` 一致。部署前请把 `sk-REPLACE-ME` 换成私有的随机 Key；空的 `api_keys` 列表会在启动时被拒绝。

## 全局请求资源准入

Messages、Responses、启用的 Chat Completions 和 Messages count_tokens 在鉴权后、
读取请求体前，共享请求数与字节预算。超限请求返回 503 和 `Retry-After: 1`，
取消其 body，且不向 Kiro dispatch；health、ready 和模型目录不占该预算。

`max_inflight_requests` 默认 16，`max_inflight_request_body_bytes` 默认 128 MiB。
每次上传先预留 `max_request_body_bytes`，不相信 Content-Length；读完后降到实际字节，
并持有到响应结束及上游清理完成。因此默认单请求上限 32 MiB 时，同时尚未读完的
上传最多 4 个；已解析的小请求仍受 16 个总名额限制。增加单请求上限时必须同步保证
总字节预算不小于它，否则配置加载失败。

单请求默认值为 32 MiB（`33554432` 字节），限制的是 HTTP JSON 请求体，与模型的
token 上下文窗口独立。内联 base64 图片、工具结果历史和 reasoning envelope 都占用
请求体字节；Codex 带图片的长会话可能在上下文占用远低于 100% 时触及字节上限。
Bun 可以在应用 handler 执行前返回 HTTP 413 并关闭连接，Codex 随后可能显示
`stream disconnected before completion: error sending request`。

已有 JSON 配置若显式写了 `max_request_body_bytes: 10485760`，升级后仍保持 10 MiB。
需要将其改为 `33554432`，或设置 `KIRO_PROVIDER_MAX_REQUEST_BODY_BYTES=33554432`，
并在活动请求结束后重启网关。总预算仍为 128 MiB；应保留字节限制，避免历史无限增长。

此预算不是 JS heap 上限：解析、字符串、replay 和 SDK 序列化会放大驻留内存。
按受限环境的峰值测量设置服务内存预算，并限制并行构建和完整测试任务。每账号
`account_inference_concurrency` 仍独立生效；全局准入不改变账号资格、tenant 隔离或签名绑定。

## Responses 思考显示恢复

`responses_thinking_display_mode: "preserve"` 是默认值，保留现有 Responses
投影及其已报告的 `reasoning_summary_ignored` 兼容降级，不额外覆盖上游
thinking/display。需要显式请求 omitted 时，设置
`responses_thinking_display_mode: "omitted"` 或
`KIRO_PROVIDER_RESPONSES_THINKING_DISPLAY_MODE=omitted`，然后重启网关。

策略仅作用于已选定 stateless 路径的 Fable 5.1 或 Opus 5.5 Responses 请求，
并在认证、模型能力和历史回放验证通过后生效。发往上游的字段为
`thinking: { type: "adaptive", display: "omitted" }`，保持原有实际 effort。
JSON 与 SSE 均隐藏当前推理文本；经过认证的不透明回放 token 和历史签名仍可
用于续接。原生 Responses、其他模型及显式 `reasoning.effort: "none"`
保持原行为。

发生转换的响应带有 `x-kiro-thinking-display-mode: forced-omitted`。
`responses_thinking_display_forced` 审计仅含枚举与计数；签名诊断仅记录位置、
长度和关系枚举，不记录签名值、签名哈希或推理文本。严格模式仍会在派发前拒绝
现有不支持的 `reasoning.summary: "auto"`、`"concise"` 和 `"detailed"`
语义；summary 缺省、为 null 或为 `"none"` 也不会绕过其他严格模式检查。

此设置不会启用空前缀省略，也不放宽推理完整性检查。冲突签名和混合推理载荷
仍会失败；已接受的生成不会为了改变 display 或 effort 而重试。
`anthropic_thinking_display_mode` 仍仅作用于 Messages。将 Responses 模式改回
`preserve` 并重启即可关闭覆盖。

## Messages 思考显示恢复

`anthropic_thinking_display_mode: "preserve"` 保留客户端的显示请求。
Kiro 会话因 summarized 推理签名冲突而失败时，可以设置
`anthropic_thinking_display_mode: "omitted"` 或
`KIRO_PROVIDER_ANTHROPIC_THINKING_DISPLAY_MODE=omitted`，然后重启网关。
策略只在认证、模型能力和历史回放验证通过后，作用于 Fable 5.1 或
Opus 5.5 的已启用 summarized 思考。它修改当前输出的显示方式，
保留 effort、预算和历史推理，并为后续工具轮次启用不透明回放 token。

发生转换的 JSON 与 SSE 响应带有
`x-kiro-thinking-display-mode: forced-omitted`。
`anthropic_thinking_display_overridden` 审计只记录请求/实际显示模式枚举、
模型和流式标志，不记录思考文本或签名内容。已有的空前缀恢复可以另外返回
`x-kiro-reasoning-replay-mode: conflict-omitted`。非空、redacted、混合、晚到
或超限冲突仍会失败；已接受的生成不会为了切换显示模式而重试。
改回 `preserve` 并重启即可关闭覆盖。

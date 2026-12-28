# GPT 6.2 Astra 额度耗尽回放切换与 Codex 子代理回放

2026-12-28 在 `us-east-1` 排查两个 Codex Ultra 长会话的故障并验证修复。源码基线为 v3.12.0（`2c622c1`），客户端为 Codex 0.179.0。数字见[脱敏记录](evidence/astra-responses-replay-2026-12-28.json)。

## 故障

- 签名回放绑定原账号。原账号在 Kiro 接受请求前返回 402 额度耗尽时，Astra 不在已验证的跨账号回放名单里，网关不能换账号。两个会话收到 402 后，Codex 分别安排了约 24 小时和 22.5 小时的重试等待。
- Codex 0.179.0 创建子代理时，在待完成的 `function_call` 后插入输出为 `aborted` 的结果，之后才是原轮次的 `reasoning` 和子代理的 `developer` 消息。推理项因此与原调用断开，网关找不到签名对应的完整输出，子代理的首个请求返回 400 `invalid_reasoning_replay`。两个会话的直接子代理分别有 11 个中的 4 个、10 个中的 1 个这样失败。

## 放开 Astra 后处理的等待问题

恢复托管搜索快照的请求绑定原账号。原账号额度耗尽时，旧逻辑把额度复查时间当成限流重置时间来等待，等到客户端期限后才失败。修复前，已验证可迁移单元里的签名历史（如 Sol）和不含签名推理的历史会走到这段逻辑。Astra 的签名历史原先直接返回 402，加入同 profile 单元后也会走到这里。现在原账号额度耗尽时立即返回 503 `web_search_replay_owner_unavailable`，请求也不会换到同 profile 的其他账号。

## 验证

- `scripts/probe-replay-portability.ts --runtime-protocol codewhisperer --effort max --reasoning-challenge` 在共用同一 profile 的两个账号之间连续 3 次 A→B 通过。不带 `--reasoning-challenge` 的预备轮有 1 次首轮没有产生签名，不计入结果。
- `scripts/probe-codex-fork-replay.ts` 用真实 Codex 0.179.0 和合成上游复现子代理请求。修复前两种情形都返回 400。修复后，空摘要和非空摘要两种情形各 3 个请求全部完成，父子历史的签名均保留。
- 用合成上游离线核对原会话历史，会话内容没有发往上游。第一个会话的主线程 262 条签名、4 个失败子代理的 32、129、171、214 条签名均能完整回放，模拟 5 次同 profile 账号切换没有丢弃签名。第二个会话的主线程 180 条、失败子代理 8 条签名也能完整回放。
- 本机服务换上候选版本后，两个会话恢复执行，恢复后的 31 个和 18 个请求全部完成。

## 限制

- 只验证了 CodeWhisperer 运行时、`us-east-1` 和同一 profile。KiroRuntime、其他区域和不同 profile 仍绑定原账号。
- 子代理修复只匹配 Codex 0.179.0 的四项紧邻顺序，其他客户端的插入方式不在范围内。

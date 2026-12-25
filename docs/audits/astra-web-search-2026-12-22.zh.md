# GPT 6.2 Astra 接入和搜索验证

2026-12-22 在 `us-east-1` 使用隔离网关和测试账号副本验证。各轮的二进制摘要和客户端结果见[脱敏记录](evidence/astra-web-search-2026-12-22.json)。本次没有创建发行版本。

## 目录和推理

Kiro 管理接口为 `gpt-6.2-astra` 声明了 986,000 输入、64,000 输出、文本和图像输入。直接请求使用 `reasoning.effort`，从 `low` 到 `max` 五档均返回正确的合成测试答案，默认值为 `medium`。Codex 的 `Ultra` 在请求中解析为 `max`。Claude Code 的选择器使用 `[1m]` 标记，发送请求时移除该后缀。两者都保留原默认模型。

- 在工具输出后，Astra 有时才返回只含省略号的签名事件。Messages 先缓冲可见输出，等推理块结束后再按协议输出。若先前有真实摘要，随签名一起到达的 `...` 保留在已签名的原文中。其他迟到的实质文本和冲突签名仍会报错。
- 实际 Claude Code 续接时，隐藏的占位符曾触发 `reasoning_replay_not_found`。可移植模式没有旧式按文本查找的数据库记录。现在返回与本次输出绑定的加密令牌。测试覆盖了切换推理档位、恢复完整上游内容，以及改写历史后拒绝续接。
- Claude Code 2.1.354 的独立 WebSearch 请求只声明一个搜索工具，关闭思考并指定 `tool_choice`。按[指定工具的协议](https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools)，网关检查首次生成是否真正发起指定搜索，不允许先交付正文。普通函数、混合声明以及 `any` 不开放强制选择。

## 搜索结果与限制

- 使用 `scripts/prepare-web-search-gateway.ts` 创建隔离状态，`scripts/probe-web-search-live.ts --models gpt-6.2-astra` 的首轮 6 项和重启后的 18 项通过。两种协议都返回带引用的 JSON 和 SSE，混合工具轮交付了客户端校验值。篡改历史的四个请求均为 400。
- 使用 `scripts/probe-web-search-clients.ts --model gpt-6.2-astra` 验证真实客户端。Codex 的搜索和命令结果均能续接，Claude Code 从 `max` 切到 `low` 后成功续接。各阶段的测试范围分开记录。
- 最终候选同时配置两种搜索。Claude Code 和 Codex 各自用原生搜索和显式指定的 Google Search MCP 查证同一项 Python 文档，答案均正确。Fable 5.2 不在搜索验证名单，Codex 明确选择按模型启用后，仅使用客户端工具，也完成了未指定搜索引擎的查询。Google 是客户端备选，网关不会代传查询。配置见[联网搜索](../readme/CONFIGURATION.zh-CN.md#联网搜索)。
- 最终候选的一次开放式 Astra 客户端测试中，多个搜索子请求产生引用，但主循环未在探针的六轮上限内给出最终答案。后端也有部分搜索的结果未通过字段校验，返回 `unavailable`。直连复现过负数 `maxVerbatimWordLimit`，没有据此推断全部失败的原因，也没有放宽校验。

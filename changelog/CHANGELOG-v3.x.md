# Changelog

## [3.12.1](https://github.com/sunerpy/kiro-provider/compare/v3.12.0...v3.12.1) (2026-12-28)


### Bug Fixes

* **responses:** 修复 Astra 额度耗尽时无法换号回放与 Codex 子代理回放失败 ([#170](https://github.com/sunerpy/kiro-provider/issues/170)) ([4f94b69](https://github.com/sunerpy/kiro-provider/commit/4f94b69014aaa4cea5edff72243220050c09de1e))

## [3.12.0](https://github.com/sunerpy/kiro-provider/compare/v3.11.0...v3.12.0) (2026-12-25)


### Features

* **claude:** 支持 Claude Code 工具按需加载 ([#159](https://github.com/sunerpy/kiro-provider/issues/159)) ([87966ed](https://github.com/sunerpy/kiro-provider/commit/87966ed2184f54b9aa2bd8b605fc2130dc6fe741))
* **models:** 新增 GPT 6.2 Astra 并支持 Claude Code 指定联网搜索 ([#169](https://github.com/sunerpy/kiro-provider/issues/169)) ([2cfef0f](https://github.com/sunerpy/kiro-provider/commit/2cfef0f36512bec772ae9ab230aa31734b695526))


### Bug Fixes

* **claude:** 修复 Fable 5.2 与 Opus 5.5 推理前导空帧导致的 502 ([#168](https://github.com/sunerpy/kiro-provider/issues/168)) ([7e88405](https://github.com/sunerpy/kiro-provider/commit/7e88405f05ee4eafa89110baf9b4650453038b07))

## [3.11.0](https://github.com/sunerpy/kiro-provider/compare/v3.10.1...v3.11.0) (2026-12-01)


### Features

* **claude:** kiroclaude 默认在上下文 80% 时自动压缩 ([#155](https://github.com/sunerpy/kiro-provider/issues/155)) ([dd6ded0](https://github.com/sunerpy/kiro-provider/commit/dd6ded06db4d0598c0d5ff5c22e405c8d51d99de))


### Bug Fixes

* **accounts:** 凭证失效时不再用旧额度快照掩盖认证故障 ([#157](https://github.com/sunerpy/kiro-provider/issues/157)) ([9cbb0c4](https://github.com/sunerpy/kiro-provider/commit/9cbb0c4d636164323d276ee91ed223c9875de9f3))

## [3.10.1](https://github.com/sunerpy/kiro-provider/compare/v3.10.0...v3.10.1) (2026-11-26)


### Bug Fixes

* **replay:** 放行 Claude 5.5 系列同 profile 跨账号回放 ([#153](https://github.com/sunerpy/kiro-provider/issues/153)) ([1c34955](https://github.com/sunerpy/kiro-provider/commit/1c349555b8b70b01d2676e69c5d8448c48cfc878))

## [3.10.0](https://github.com/sunerpy/kiro-provider/compare/v3.9.1...v3.10.0) (2026-11-26)


### Features

* **accounts:** 新增会话优先调度并修复短时令牌续期 ([#149](https://github.com/sunerpy/kiro-provider/issues/149)) ([38c7c45](https://github.com/sunerpy/kiro-provider/commit/38c7c45200151a538ea58b1988db131753f2319a))
* **models:** 新增 Claude Fable 5.2、Sonnet 5.5 与 Haiku 5.5 ([#151](https://github.com/sunerpy/kiro-provider/issues/151)) ([b264840](https://github.com/sunerpy/kiro-provider/commit/b26484055acd22968c54edcb117da3398ee0d513))

## [3.9.1](https://github.com/sunerpy/kiro-provider/compare/v3.9.0...v3.9.1) (2026-10-31)


### Bug Fixes

* **replay:** 修复跨账号迁移和零帧续接失败 ([#146](https://github.com/sunerpy/kiro-provider/issues/146)) ([5764f63](https://github.com/sunerpy/kiro-provider/commit/5764f63e661c813d66d3dd6956cdb6b8bc72b948))

## [3.9.0](https://github.com/sunerpy/kiro-provider/compare/v3.8.6...v3.9.0) (2026-10-31)


### Features

* **auth:** 支持 Builder ID 登录与安全凭据导入 ([#144](https://github.com/sunerpy/kiro-provider/issues/144)) ([87f0ebb](https://github.com/sunerpy/kiro-provider/commit/87f0ebb17789bf411c547121aab97f6262f9599a))

## [3.8.6](https://github.com/sunerpy/kiro-provider/compare/v3.8.5...v3.8.6) (2026-10-22)


### Bug Fixes

* **provider:** 修复凭证续期与模型协议兼容 ([#141](https://github.com/sunerpy/kiro-provider/issues/141)) ([ac1f30a](https://github.com/sunerpy/kiro-provider/commit/ac1f30a297ee9fef9a2abff6d25c311e7d52cb0a))

## [3.8.5](https://github.com/sunerpy/kiro-provider/compare/v3.8.4...v3.8.5) (2026-10-09)


### Bug Fixes

* **replay:** 修复 Claude 原会话工具历史续接 ([#138](https://github.com/sunerpy/kiro-provider/issues/138)) ([62c27f2](https://github.com/sunerpy/kiro-provider/commit/62c27f2a13230ff8f538f5d5d91d1df9521a4d6c))

## [3.8.4](https://github.com/sunerpy/kiro-provider/compare/v3.8.3...v3.8.4) (2026-10-09)


### Bug Fixes

* **messages:** 恢复升级后的思考签名兼容 ([#136](https://github.com/sunerpy/kiro-provider/issues/136)) ([4accf96](https://github.com/sunerpy/kiro-provider/commit/4accf968cb0eb16808d0297faa41399b4a1cb934))

## [3.8.3](https://github.com/sunerpy/kiro-provider/compare/v3.8.2...v3.8.3) (2026-10-09)


### Bug Fixes

* **messages:** 修复 Claude 思考显示与 Goal 评估 ([#134](https://github.com/sunerpy/kiro-provider/issues/134)) ([48414d9](https://github.com/sunerpy/kiro-provider/commit/48414d9067c80fc4e438050c5f7660c773e63284))

## [3.8.2](https://github.com/sunerpy/kiro-provider/compare/v3.8.1...v3.8.2) (2026-10-08)


### Bug Fixes

* **messages:** 保留工具结果前缀后的图片交错顺序 ([#132](https://github.com/sunerpy/kiro-provider/issues/132)) ([8a0dc84](https://github.com/sunerpy/kiro-provider/commit/8a0dc84e91a777fd8e2317a17ada9c56892818f1))

## [3.8.1](https://github.com/sunerpy/kiro-provider/compare/v3.8.0...v3.8.1) (2026-10-07)


### Bug Fixes

* **responses:** 保留 Codex 图片包络顺序 ([#130](https://github.com/sunerpy/kiro-provider/issues/130)) ([d8283f5](https://github.com/sunerpy/kiro-provider/commit/d8283f575c64a45e16f15a585286c863b5ca2445))

## [3.8.0](https://github.com/sunerpy/kiro-provider/compare/v3.7.3...v3.8.0) (2026-10-05)


### Features

* **web-search:** 新增 provider 自有联网搜索 ([#122](https://github.com/sunerpy/kiro-provider/issues/122)) ([0f8b8fb](https://github.com/sunerpy/kiro-provider/commit/0f8b8fbac8163071c6f1a8d907c2763645533f0f))

## [3.7.3](https://github.com/sunerpy/kiro-provider/compare/v3.7.2...v3.7.3) (2026-10-04)


### Bug Fixes

* **replay:** 修复模型切换续接 ([#120](https://github.com/sunerpy/kiro-provider/issues/120)) ([557091b](https://github.com/sunerpy/kiro-provider/commit/557091b05dd223553341d5da80e08f82783f68cf))

## [3.7.2](https://github.com/sunerpy/kiro-provider/compare/v3.7.1...v3.7.2) (2026-09-27)


### Bug Fixes

* **reasoning:** 修复 Opus 5.5 空签名推理前缀冲突 ([4e9fd2b](https://github.com/sunerpy/kiro-provider/commit/4e9fd2b56df27d08b755fc215aed6f6a9f80137a))
* **reasoning:** 修复 Opus 5.5 空签名推理前缀冲突 ([d471dd7](https://github.com/sunerpy/kiro-provider/commit/d471dd70e5c52e82aca10197b6a3d490a6fe3cdc))

## [3.7.1](https://github.com/sunerpy/kiro-provider/compare/v3.7.0...v3.7.1) (2026-09-26)


### Bug Fixes

* **claude:** 让 KIROCLAUDE_EFFORT=max 真正生效 ([#116](https://github.com/sunerpy/kiro-provider/issues/116)) ([bef9484](https://github.com/sunerpy/kiro-provider/commit/bef948454d4eef4acfc6b5602a74221ae6d66e81))

## [3.7.0](https://github.com/sunerpy/kiro-provider/compare/v3.6.0...v3.7.0) (2026-09-26)


### Features

* **claude:** 让 picker 直接显示 Claude Opus 5.5 ([22049b6](https://github.com/sunerpy/kiro-provider/commit/22049b6986382858f5cb6fbd1133f57b9caf266b))
* **replay:** 准入 Opus 5.5 的跨账号回放单元 ([b787f91](https://github.com/sunerpy/kiro-provider/commit/b787f912183895ce19de2d9a1c1b4e89f808d537))


### Bug Fixes

* **test:** 用裸 socket 读取大请求体的 401 ([d86789c](https://github.com/sunerpy/kiro-provider/commit/d86789cda4380e17328734c2272702174fa27286))

## [3.6.0](https://github.com/sunerpy/kiro-provider/compare/v3.5.10...v3.6.0) (2026-09-25)


### Features

* **models:** 新增 Claude Opus 5.5 目录与 effort 变体 ([97e994e](https://github.com/sunerpy/kiro-provider/commit/97e994e7782025596a93580dd9006ebac3d35d01))


### Bug Fixes

* **claude:** small-fast 行改用 Sonnet 5 ([c10446f](https://github.com/sunerpy/kiro-provider/commit/c10446f8007669302cc8a4d633299834a713f2b8))

## [3.5.10](https://github.com/sunerpy/kiro-provider/compare/v3.5.9...v3.5.10) (2026-09-24)


### Bug Fixes

* **messages:** 结构化输出归一时剥掉整段 Markdown 代码围栏 ([ee1c1c4](https://github.com/sunerpy/kiro-provider/commit/ee1c1c45f6552f46cb859437243e4331be63c8ba))

## [3.5.9](https://github.com/sunerpy/kiro-provider/compare/v3.5.8...v3.5.9) (2026-09-24)


### Bug Fixes

* **messages:** 支持 Claude Code 会话标题的 output_config.format 本地 profile ([d6b4736](https://github.com/sunerpy/kiro-provider/commit/d6b4736ce088efb874889a1e7b7dfaf3601031fe))

## [3.5.8](https://github.com/sunerpy/kiro-provider/compare/v3.5.7...v3.5.8) (2026-09-24)


### Bug Fixes

* **gateway:** 修复 reasoning 回放迁移误触发与绑定过早提交 ([04bb8b8](https://github.com/sunerpy/kiro-provider/commit/04bb8b8ea42a458069159d3a811c51384220d438))

## [3.5.7](https://github.com/sunerpy/kiro-provider/compare/v3.5.6...v3.5.7) (2026-09-23)


### Bug Fixes

* **codex:** 修复自动标题和大图片会话请求 ([f5c0f62](https://github.com/sunerpy/kiro-provider/commit/f5c0f62c55adfc96daf7faa05a4afaced23718eb))

## [3.5.6](https://github.com/sunerpy/kiro-provider/compare/v3.5.5...v3.5.6) (2026-09-20)


### Bug Fixes

* **gateway:** 修复 Fable 回放与会话恢复并限制请求资源 ([#100](https://github.com/sunerpy/kiro-provider/issues/100)) ([d34b4f9](https://github.com/sunerpy/kiro-provider/commit/d34b4f9c9240f78aec35b5c61b666b01a75199ad))

## [3.5.5](https://github.com/sunerpy/kiro-provider/compare/v3.5.4...v3.5.5) (2026-09-18)


### Bug Fixes

* **stream:** 保留代码引用事件元数据 ([0d3dbb3](https://github.com/sunerpy/kiro-provider/commit/0d3dbb338e88115c3e09c7a9a438863b5d396a34))

## [3.5.4](https://github.com/sunerpy/kiro-provider/compare/v3.5.3...v3.5.4) (2026-09-17)


### Bug Fixes

* **workflow:** 修复并发调度与客户端上下文回放 ([#96](https://github.com/sunerpy/kiro-provider/issues/96)) ([e211adc](https://github.com/sunerpy/kiro-provider/commit/e211adcf3dff91ca9a36a438b04b579dd9d2b1d0))

## [3.5.3](https://github.com/sunerpy/kiro-provider/compare/v3.5.2...v3.5.3) (2026-09-17)


### Bug Fixes

* **anthropic:** 支持多个图片型工具结果 ([3de63f6](https://github.com/sunerpy/kiro-provider/commit/3de63f6a0c692b859b6e1109b9343d404391c3ea))
* **anthropic:** 支持多个图片型工具结果 ([80f6a96](https://github.com/sunerpy/kiro-provider/commit/80f6a963f647e8373b006cf394c4f43d645a7149))

## [3.5.2](https://github.com/sunerpy/kiro-provider/compare/v3.5.1...v3.5.2) (2026-09-17)


### Bug Fixes

* **auth:** 修复 IDC profile 与 Claude reasoning 回放 ([b455cf6](https://github.com/sunerpy/kiro-provider/commit/b455cf6265a64cb6e1da8d64907dec6d3448c930))
* **auth:** 修复 IDC profile 与 Claude reasoning 回放 ([3946a0b](https://github.com/sunerpy/kiro-provider/commit/3946a0b3c5cddd6b15f312136ef80f541396b4b1))
* **auth:** 禁止 relogin 更换既有 profile ([65a4ad2](https://github.com/sunerpy/kiro-provider/commit/65a4ad2809762efb011c9f20b354512d2f29f68a))

## [3.5.1](https://github.com/sunerpy/kiro-provider/compare/v3.5.0...v3.5.1) (2026-09-16)


### Bug Fixes

* **models:** 为 Fable 开放 Codex Ultra ([6c0240a](https://github.com/sunerpy/kiro-provider/commit/6c0240aca681738080759ab02ec290380f0cbaf2))
* **models:** 为 Fable 开放 Codex Ultra ([8e97e80](https://github.com/sunerpy/kiro-provider/commit/8e97e80f2f7427c219ea8e0bafabf823c957d327))

## [3.5.0](https://github.com/sunerpy/kiro-provider/compare/v3.4.3...v3.5.0) (2026-09-16)


### Features

* **claude:** 支持 GPT 晚签名与 Fable 5.1 ([a23f0fd](https://github.com/sunerpy/kiro-provider/commit/a23f0fd797e46c85044593ec545ecd0ceadc4368))
* **claude:** 支持 GPT 晚签名与 Fable 5.1 ([f5185a3](https://github.com/sunerpy/kiro-provider/commit/f5185a33c571f2e3ac5febfbf07cf6663fcbf857))

## [3.4.3](https://github.com/sunerpy/kiro-provider/compare/v3.4.2...v3.4.3) (2026-09-16)


### Bug Fixes

* **pipeline:** 卡死会话连续停滞后允许重新选路 ([5b07440](https://github.com/sunerpy/kiro-provider/commit/5b07440dec5e31e5a8af72cc8720f1a4d9eb72a3))
* **pipeline:** 卡死会话连续停滞后允许重新选路 ([f681223](https://github.com/sunerpy/kiro-provider/commit/f6812231691766b3bf6fda933f4ad92bcc3b297c))

## [3.4.2](https://github.com/sunerpy/kiro-provider/compare/v3.4.1...v3.4.2) (2026-09-16)


### Bug Fixes

* **anthropic:** 保留仅含签名的空思考块 ([7a6aaa3](https://github.com/sunerpy/kiro-provider/commit/7a6aaa37936701c8ddfdec3f97bc7aeea33ea262))

## [3.4.1](https://github.com/sunerpy/kiro-provider/compare/v3.4.0...v3.4.1) (2026-09-16)


### Bug Fixes

* **cli:** 加固自更新替换与版本比较 ([91514cf](https://github.com/sunerpy/kiro-provider/commit/91514cf58f072ed4e67a106298d70bc0629b9e74))
* **cli:** 加固自更新替换与版本比较 ([081992c](https://github.com/sunerpy/kiro-provider/commit/081992c89d2ec91cb073846cc1dc5221e792f631))

## [3.4.0](https://github.com/sunerpy/kiro-provider/compare/v3.3.1...v3.4.0) (2026-09-15)


### Features

* **cli:** 增加账号列表排序与版本自更新 ([e7fa4ca](https://github.com/sunerpy/kiro-provider/commit/e7fa4ca62e0fc1a879b58ddf4d96c6459809432c))
* **cli:** 增加账号列表排序与版本自更新 ([a0ef8fd](https://github.com/sunerpy/kiro-provider/commit/a0ef8fdc1f68468fde509d0a1b0f08dcdad650cf))

## [3.3.1](https://github.com/sunerpy/kiro-provider/compare/v3.3.0...v3.3.1) (2026-09-15)


### Bug Fixes

* **replay:** 修复历史会话额度耗尽后的账号切换 ([#77](https://github.com/sunerpy/kiro-provider/issues/77)) ([50900f6](https://github.com/sunerpy/kiro-provider/commit/50900f6d21c74c1d91a8ed08f4eb4b7594dc0895))

## [3.3.0](https://github.com/sunerpy/kiro-provider/compare/v3.2.9...v3.3.0) (2026-09-15)


### Features

* **replay:** 增加可移植回放与缓存适配 ([4e82788](https://github.com/sunerpy/kiro-provider/commit/4e82788f6eadc6fe7c5ba45d6f5d42d010a28d88))

## [3.2.9](https://github.com/sunerpy/kiro-provider/compare/v3.2.8...v3.2.9) (2026-09-15)


### Bug Fixes

* **claude:** 共享原生状态并隔离提供器路由 ([4b62e51](https://github.com/sunerpy/kiro-provider/commit/4b62e51bdcf5001e5c4a476c3a6bdecfcc1c4662))

## [3.2.8](https://github.com/sunerpy/kiro-provider/compare/v3.2.7...v3.2.8) (2026-09-15)


### Bug Fixes

* **responses:** 支持图片型工具结果 ([7125810](https://github.com/sunerpy/kiro-provider/commit/7125810377c99c8b3508b246b586c34fbb6618d2))

## [3.2.7](https://github.com/sunerpy/kiro-provider/compare/v3.2.6...v3.2.7) (2026-09-15)


### Bug Fixes

* **ci:** 禁用不兼容的 Bun 依赖更新 ([7a172d9](https://github.com/sunerpy/kiro-provider/commit/7a172d94ac0768fe384fc4b31e7abb26b0085dab))
* **ci:** 稳定流式交付存活测试 ([45645a0](https://github.com/sunerpy/kiro-provider/commit/45645a0b093751a997c39d0120083e252ffa4be6))

## [3.2.6](https://github.com/sunerpy/kiro-provider/compare/v3.2.5...v3.2.6) (2026-09-15)


### Bug Fixes

* **ci:** 精简发布验证链路 ([f64bfdf](https://github.com/sunerpy/kiro-provider/commit/f64bfdfd21dfb17b22d0d423f941d2feb6c358da))

## [3.2.5](https://github.com/sunerpy/kiro-provider/compare/v3.2.4...v3.2.5) (2026-09-15)


### Bug Fixes

* **anthropic:** 保留连续文本簇投影 ([dad2e2d](https://github.com/sunerpy/kiro-provider/commit/dad2e2def6e5a64fa600f4dc89822eaedeeb6e32))

## [3.2.4](https://github.com/sunerpy/kiro-provider/compare/v3.2.3...v3.2.4) (2026-09-15)


### Bug Fixes

* **anthropic:** 支持图片型工具结果 ([9e64658](https://github.com/sunerpy/kiro-provider/commit/9e6465819c85b97a2369fc793ff3c73729a51c63))

## [3.2.3](https://github.com/sunerpy/kiro-provider/compare/v3.2.2...v3.2.3) (2026-09-15)


### Bug Fixes

* **release:** 排除自动版本元数据格式化 ([7ad7f91](https://github.com/sunerpy/kiro-provider/commit/7ad7f910d8c0399d4f47b1d48ad7cc35f3439b9e))
* **release:** 避免 npm 索引传播假失败 ([0f52aa6](https://github.com/sunerpy/kiro-provider/commit/0f52aa61f0a73f5d01176b85ace674054ab21766))

## [3.2.2](https://github.com/sunerpy/kiro-provider/compare/v3.2.1...v3.2.2) (2026-09-14)


### Bug Fixes

* **release:** 统一 CI 与发布状态机 ([49c58dc](https://github.com/sunerpy/kiro-provider/commit/49c58dcf703172d51db14182f29d325e6f26eb25))

## [3.2.1](https://github.com/sunerpy/kiro-provider/compare/v3.2.0...v3.2.1) (2026-09-14)


### Bug Fixes

* **anthropic:** 修复流式背压与增量交付 ([61513ea](https://github.com/sunerpy/kiro-provider/commit/61513ea7314e808ccc220470b1f5d0ed139412f5))

## [3.2.0](https://github.com/sunerpy/kiro-provider/compare/v3.1.4...v3.2.0) (2026-09-14)


### Features

* **claude:** 增加 Claude Code 独立兼容支持 ([17a33c0](https://github.com/sunerpy/kiro-provider/commit/17a33c00afc59e192ea8b99c00cbf00f7ea2e45d))
* **claude:** 增加 Claude Code 独立兼容支持 ([65da471](https://github.com/sunerpy/kiro-provider/commit/65da471cf1c359e958cfc521d44e5c08ae05a516))

## [3.1.4](https://github.com/sunerpy/kiro-provider/compare/v3.1.3...v3.1.4) (2026-09-14)


### Bug Fixes

* **responses:** 统一用量语义并修复上下文压缩统计 ([#45](https://github.com/sunerpy/kiro-provider/issues/45)) ([70d983e](https://github.com/sunerpy/kiro-provider/commit/70d983efaef09371ede25bd781f85c1259a07ea5))

## [3.1.3](https://github.com/sunerpy/kiro-provider/compare/v3.1.2...v3.1.3) (2026-09-14)


### Bug Fixes

* **responses:** 修复工具回放与中断续接并恢复 Ultra ([112a4ec](https://github.com/sunerpy/kiro-provider/commit/112a4ec78f08ea90be2b8edf5116b9893998b5ac))

## [3.1.2](https://github.com/sunerpy/kiro-provider/compare/v3.1.1...v3.1.2) (2026-09-13)


### Bug Fixes

* **responses:** 分离历史工具回放与当前调用授权 ([#41](https://github.com/sunerpy/kiro-provider/issues/41)) ([880ade6](https://github.com/sunerpy/kiro-provider/commit/880ade68660e04365f5549ad4c59119c66710d3b))

## [3.1.1](https://github.com/sunerpy/kiro-provider/compare/v3.1.0...v3.1.1) (2026-09-13)


### Bug Fixes

* **stream:** 修复响应头与工具增量交付及 KiroRuntime 解码 ([#39](https://github.com/sunerpy/kiro-provider/issues/39)) ([da1b0e4](https://github.com/sunerpy/kiro-provider/commit/da1b0e46c229b2274ac1b39d21a6f046207abb6a))

## [3.1.0](https://github.com/sunerpy/kiro-provider/compare/v3.0.1...v3.1.0) (2026-09-11)


### Features

* **responses:** 提高 V3 原生调用保真并加固续接 ([#37](https://github.com/sunerpy/kiro-provider/issues/37)) ([ee71f26](https://github.com/sunerpy/kiro-provider/commit/ee71f26e596ad485ea6107d251c2b7c18dd97699))

## [3.0.1](https://github.com/sunerpy/kiro-provider/compare/v3.0.0...v3.0.1) (2026-09-06)


### Bug Fixes

* **models:** 修正 GPT-5.6 一百万上下文元数据 ([f611b6a](https://github.com/sunerpy/kiro-provider/commit/f611b6a9d8247fcc1cd02f6033d25e8a7d455c4c))

## [3.0.0](https://github.com/sunerpy/kiro-provider/compare/v0.8.1...v3.0.0) (2026-09-06)

### ⚠ BREAKING CHANGES

* 默认 `protocol_projection_mode` 改为 `v3-auto`
* `/v1/responses/compact` 与 `/v1/responses/input_tokens` 明确返回 HTTP 501

### Features

* **api:** 增加 KiroRuntime V3 Responses 提供器 ([459d010](https://github.com/sunerpy/kiro-provider/commit/459d0106e2235f70a4df1b2830fafb8a46a21e25))
* **responses:** 增加 native/stateless 自动路由与租户隔离的 Response 生命周期
* **telemetry:** 增加 payload-free 路由、attempt、effective effort 与 terminal 事件
* **research:** 增加 Kiro CLI 脱敏差分探针与 effort 对照研究工具

### Bug Fixes

* **responses:** Claude input 含 `system`/`developer` role 时自动回退 stateless

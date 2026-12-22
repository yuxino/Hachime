# ADR-0001：使用服务端有序规则实现条件灰度

## Status

Accepted

## Context

Hachime 当前只有一个 `isCurrent` 版本，构建完成后会直接替换线上版本。条件灰度需要让同一个项目域名根据请求上下文稳定地选择线上版或候选版，同时保证旧项目、旧 Workflow 和明确版本域名继续工作。系统仍是个人维护的 Express 单体和 MySQL，不适合引入独立网关、规则服务或通用脚本 DSL。

## Decision

新增独立的 `project_release_policies` 表，每个项目最多一行，保存构建模式、一个候选版本、有序规则组、启停状态和 revision。规则只接受固定 JSON v1 schema；组内支持 all/any，组间按数组顺序首个命中。导航未命中或解析异常时选择稳定版；已经签名到候选版的非导航请求若发现策略、revision 或候选已变化，则失败关闭，绝不回落稳定资源。

公共站点请求由 Express 在完成 Host 和项目口令解析后统一选版。明确版本域名绕过规则。页面导航重新匹配规则并签发与项目、版本和 revision 绑定的选版 Cookie；同一页面的相对资源请求沿用该 Cookie，避免混版。项目进入 `stage` 模式后关闭 live/custom host 的共享缓存，暂停期间也不恢复旧缓存；HTML 同时用 `Clear-Site-Data: "cache"` 清理采用灰度前遗留的浏览器 HTTP 缓存。版本化域名和 OSS 地址继续长期缓存。该响应头不清理 Service Worker、Cache Storage 或前置 CDN/代理缓存；活动 Service Worker 以及未 purge、未遵守 `private, no-store` 的共享缓存都是人工上线阻断项。

构建模式在 reserve 时固化到发布记录。`immediate` 保持旧行为；`stage` 的 finalize 只把产物标为可发布，不改变 current。所有同项目发布写操作先取得连接级项目互斥锁，再在数据库事务内按策略、目标构建、当前构建的顺序加行锁；因此不存在策略行的旧项目也不依赖 MySQL gap lock 或默认事务隔离级别。

## Consequences

### Positive

- 不需要新增代理或规则基础设施。
- 旧项目默认仍然构建后立即上线，迁移可以逐项目进行。
- Release Token 只能上传和确认产物，不能修改灰度规则或线上流量。
- 条件和路由选择可用纯函数测试，失败默认稳定版。

### Negative

- 灰度期间 live/custom host 不能使用共享缓存，源站请求会增加。
- 单项目只支持一个候选版本，不能同时运行多实验。
- 设备判断是有限分类，不是完整的浏览器能力检测。
- Service Worker 项目必须先移除或采用版本隔离策略。

### Neutral

- 条件灰度不是访问控制；能猜到版本地址的访问者仍可能直接访问候选产物。
- 规则修改会使已有灰度会话失效并重新匹配。

## Alternatives Considered

**按百分比分桶**：不符合本次需求，且无法表达指定设备、路径或测试者。

**构建先全量上线，再把部分请求切回旧版**：候选版本会短暂暴露给全部用户，并可能进入 CDN、浏览器或 Service Worker 缓存，拒绝采用。

**通用脚本 DSL 或独立边缘规则引擎**：表达力更强，但安全面和运维成本远超当前个人项目规模，暂不采用。

**把规则写入 ProjectRuntimeConfig 或 BuildRelease.buildInfo**：前者混合展示设置和发布状态，后者无法表达项目级并发与 revision，均不采用。

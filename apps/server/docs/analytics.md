# 页面访问统计

## 哪些来源带来了操作

在统计概览点「来源与流量」，选一个项目和日期，再选「下载链接点击」或「应用包与 ZIP 点击」。管理员也可以查询 `GET /api/v1/analytics/attribution?project=demo&event=download&target=package`。省略 `target` 可看所有下载点击，省略两个参数可看全部操作。支持概览的日期和维度。操作菜单列出最常见的 30 个事件，接口接受单个合法事件名。

按北京时间统计已存行为明细，包含自动化流量。明细 PV 不受操作选择影响。触发访问按项目与会话去重，使用每次操作发生时记录的来源。同一会话可能出现在多行。仅列操作最多的 20 个来源，总计始终覆盖所有匹配行。无法用明细推断未记录的访问、实际人数或安装完成数。应用包筛选只检查下载目标的 DMG、EXE、MSI、PKG、APK、DEB、RPM、AppImage、ZIP 后缀，忽略查询和片段。

`evidence.channels` 按已存的 `utm_source` 或可识别的渠道别名分组，覆盖全部匹配来源，最多展示 10 个有效标记。每项包含明细 PV、所选操作次数和触发访问。带 `?utm_source=newsletter` 的链接被转发后，操作可同时计入 `newsletter` 和浏览器报告的引流网站。两个视角不能相加，也不能用标记、应用环境或日志候选补写未知来源。

`evidence.unknownActions` 是来源未知的操作次数。其中 `taggedActions` 统计带任一已保存 UTM 字段的操作，`inAppActions` 统计带应用环境特征的操作，两者可重叠。只有活动名而没有来源标记的记录计入前者，但不进入标记排行。应用环境计数排除设备或浏览器标为 `bot` 的记录，PV 和操作总数仍包含这些记录。

未携带会话标识的 PV 只进入汇总。在保留期边界或触发容量限制时，明细可能不全。渠道、质量和版本对比按存储的 UTC 自然日展示，北京时间每天 08:00 换日。历史渠道日报没有逐条机器人标记，保留原分类。

## 浏览器访问目录

管理员接口 `GET /api/v1/analytics/browsers` 在所选北京时间日期及项目范围内返回浏览器目录，支持原有联合维度、`activity=all|repeat|multi|download|outbound`、最多 256 个 Unicode 字符的 `search`、非负 `offset` 及 `limit=25|50|100`（默认 50）。目录在一致快照中分批读取整个所选范围的已存事件，按完整浏览器 ID 归并，再执行活动、历史记录搜索、排序及分页。`sort=recent|visits|pageviews|downloads` 分别按最近访问、访问次数、页面数或下载点击数排序，默认 `recent`；指标平局依次按最近访问和完整 ID 排序。`pagination.matched` 为筛选后数量，`pagination.sort` 回显排序方式，`totals` 保留活动/搜索前的完整范围。搜索也支持安全的已存客户端 IP、带长项目名的完整站内 ID，排除 CDN 节点 IP 和连接地址；城市和网络组织等维度仍沿用原上限。

访问按项目和访问 ID 去重。缺失身份独立计数，混合身份保留各个准确身份的部分片段，不能相互附着或把各行访问次数相加。最近轨迹只取一次访问内最新的连续身份片段，最多 5 条，并以 `recentVisit.totalSteps` 说明省略；静态公开页面目录中的准确名称可通过可选 `title` 返回，原路径和 URL 不变。来源候选不升级为已证实来源，下载和外链数量只表示点击。识别到机器人时排除同范围整次访问；CDN 节点地区不参与访客地区筛选。

`coverage.eventLimit=null`、`truncated=false` 表示目录完整读取所选范围，`scannedEvents` 返回实际读取数；采集容量及部分记录仍由 `coverage` 报告。完整读取不能恢复未采集或已清理的数据，数字不表示生命周期、新访客、真实人数或工作台 UV。默认及显式 Hachime 范围均不提供控制台自身目录。接口沿用管理员认证、禁止缓存及 90 天事件保留，不新增采集或迁移。实际 SQL 和长访问测试位于 `test/analytics-behavior-mysql.test.ts`，仅在隔离 MySQL 测试库启用。

Hachime 通过托管 HTML 注入脚本，核心统计保存在 MySQL。选择 IP 地区服务后，服务端会向对应提供商查询公网 IP。默认关闭；开启后，已托管的 history SPA 与静态 HTML 自动获得同源采集脚本，无须重新构建各站点。认证页和 404 兜底页不注入。现有脚本库里的第三方监控属于独立配置，不会被删除或自动重复安装。

## 开启与迁移

统计需要 MySQL 8。SQLite 实例会关闭统计，即使已设置 `ANALYTICS_ENABLED=true`。在 `apps/server` 下运行迁移，先核对目标数据库并备份。迁移工具直接读取 `DB_HOST`、`DB_PORT`（默认 3306）、`DB_USER`、`DB_PASSWORD` 和 `DB_NAME`。

1. 运行 `npm ci` 和 `npm run build`，再用 `node dist/scripts/migrate-analytics.js` 预览 DDL。
2. 使用目标库有建表、增列权限的账号运行 `npm run migrate:analytics`。迁移会创建或升级统计表，并在已有的 `project_runtime_configs` 上补充 `analyticsConfig` 列。新表包含[来源、体验、版本及异常汇总](sql/2026-12-21-analytics-telemetry-v2.sql)。
3. 用运行账号执行 `npm run migrate:analytics:check`，确认所有统计表可用。启动时只检查核心统计表，附加报表需要单独确认。
4. 设置 `ANALYTICS_ENABLED=true` 后重启网关。反向代理需要保留实际 Host、可信 HTTPS 协议及 `POST /api/v1/analytics/collect` 转发。项目统计开关控制新加载页面的脚本注入，已打开页面及旧 HTML 缓存可能继续使用旧脚本。

## 来源、体验和灰度对比

这三类报表均要求管理员身份，响应禁止缓存。每天按 UTC 汇总，`from`、`to` 包含首尾日期，默认 UTC 今天及此前 6 天。数据表没有小时字段，无法将历史汇总精确换算成北京时间。北京时间 00:00 至 08:00 之间，共用日期选择器可能包含尚未开始的 UTC 日期。

| 管理接口 | 可用筛选和指标 |
| --- | --- |
| `GET /api/v1/analytics/acquisition` | 支持项目、来源。按 UTM、外部来源路径和应用内浏览器统计 PV 及入口数。 |
| `GET /api/v1/analytics/quality` | 支持项目、路径、设备、版本和灰度分组。异常汇总只按日期、项目、版本和分组筛选，`samplePath` 仅供定位。 |
| `GET /api/v1/analytics/release-comparison` | 必须指定项目。稳定组和候选组按访问时的分组分别计算。传入 `stableVersion` 或 `candidateVersion` 会再限定对应版本。未指定版本且同组有多个版本时，`version` 为空。预览流量只进入各版本总计。 |

`enabled: false` 表示未启用或报表不可用。另有 `unavailableReason: "schema"` 时，应先检查表结构。启用后计数为零表示该范围没有记录。未采集、脚本被拦截和采集开关关闭均可能导致缺失。旧脚本没有上报附加指标时，报表 PV 可能低于仪表盘。

- JS 异常率为异常次数除以 PV 再乘 100，每次浏览可能触发多次异常。`affectedSessions` 累加各页面对同类异常的首次报告，不能作为去重会话数。
- 平均活跃时长、滚动深度和跳出率以参与样本为分母。采集器将仅浏览一页、没有记录交互且前台停留不足 10 秒的样本计为跳出。
- 每个质量桶每项性能指标最多保留 64 个分位样本。P75 为样本估计，无保留样本时为空。达标率使用全部有效上报次数。
- 项目列表按北京时间统计最近 7 天 PV、UV，按 UTC 统计最近 7 天异常次数。有 PV 但无标识时 UV 为空，缺少异常表时异常次数为空。
- `test/analytics-mysql.test.ts` 中的 `synthetic sora` 用例用独立测试库写入 90 条稳定版 v3、10 条候选版 v4 和 1 条预览版 v4 浏览。每条均有参与和性能样本。候选组 2 次异常对应每百 PV 20 次，额外 1 次预览异常只进入 v4 汇总。日志中的 `SPA report` 为合成测试结果。

## 接口与指标

- `GET /api/v1/analytics/projects/:project?days=7|30`：仅管理员认证可读取。沿用 `{code,message,data}` 包装，`data` 包含 `project`、`days`、`timezone:"UTC"`、`enabled`、`totalPageViews`、`daily:[{date,pageViews}]`、`pages:[{path,pageViews}]`、`referrers:[{host,pageViews}]`。每日趋势补零，页面/来源各取前 50 项；关闭时返回 `enabled:false` 和零值，不访问数据库。响应禁止缓存。
- `POST /api/v1/analytics/collect`：公共写入入口，JSON 为 `{path:"/docs",referrer:"https://search.example",visitorId:"随机 UUID v4"}`；`visitorId` 可省略以兼容旧采集器，不接受客户端 project。服务端由已登记的 Host 与实际可用 release 确认站点，要求 Origin 同源。受保护站点还要求有效站点认证 cookie。成功/隐私退出/关闭时返回 204，无业务数据；格式错误 400、来源不符 403、站点不存在 404、认证失败 401、限流 429、数据库失败 503。
- PV 是页面浏览量：初次加载及 `history.pushState`、`replaceState`、`popstate` 的 pathname 变化计数。同路径重复状态更新、query/hash 变化不计数；hash 路由只按基础 pathname 汇总。刷新和从浏览器前进后退缓存恢复页面各新增一次 PV。预渲染页面在激活后才统计。工作台的 UV 使用随机浏览器标识在项目内去重；旧单项目汇总接口仍只返回 PV。
- `direct` 表示无可用来源，不能推断为主动输入网址；`internal` 表示普通域名的站内来源，不是外部推广渠道。来源为 IPv4/IPv6 字面量、`localhost` 或其子域时统一保存为 `other`，包括内网地址；其他来源只保留普通 hostname。SPA 后续导航保留本次文档的进入来源。

### 入口来源归因

采集器把入口来源和最近一次页面浏览时间保存在当前标签页的 `sessionStorage`。站内跳转、SPA 导航、刷新和历史恢复沿用有效入口。连续 30 分钟没有新 PV，入口失效，后续站内跳转归为 `internal`。点击、异常、停留上报和 query/hash 变化不会延长这个窗口。

新的外部入口替换原来源。新导航未提供来源时，不继承旧外部来源。浏览器阻止存储时仍可计 PV，同一文档内可以沿用入口，跨页面可能丢失。DNT、GPC 或暂停采集生效时，脚本不发送请求，也不读写来源存储。

- 来源排行优先采用浏览器报告的来源。缺失时，只有认可的 `utm_source` 或 `ref` 标记能补充排行，并保留参数前缀。例如 `?utm_source=hn` 记为 `utm_source:news.ycombinator.com`。这只能说明链接带了标记。
- 推广报表另外保存经校验的 `utm_source/medium/campaign/content/term` 和去敏后的外部来源路径。入口没有 `utm_source` 时，只从 `ref`、`via`、`from` 选择已知渠道。普通邀请码不会作为渠道上报。重复参数不合并。来源路径不含查询串、片段、端口或凭据，IP 与本地主机不保留。浏览器只提供域名时，无法恢复具体来源文章。
- 例如访客从 `https://forum.example/article` 打开 `/docs?utm_source=newsletter&utm_campaign=issue-5`。来源排行记为 `forum.example`，推广报表可按 `newsletter` 和 `issue-5` 分析。站内按钮点击沿用有效入口，不覆盖推广渠道。

来源 PV 是归因的页面浏览次数，不是引流人数或入口次数；同一浏览器可出现在多个来源 UV 分组。来源仍依赖浏览器提供的信息：no-referrer、复制链接、部分应用内打开等无法还原。推广参数不被当成已观察到的 referrer。历史原来源与计数保持不变，保留日志中的候选只通过补充字段标为未确证，不计入来源排行。跨新旧采集版本的来源结构变化不能直接当成推广效果变化。新增三个补充字段须先迁移数据库；部署 API 后新加载的托管页面获得新版脚本，已打开页面继续使用原脚本。

## 隐私、存储与边界

使用第一方随机浏览器标识，不使用指纹或第三方追踪服务。浏览器用安全随机 UUID v4 标识保存在同源 `localStorage`，最长复用 90 天；UV 服务器存储 `SHA-256([project, UUID])` 哈希，不存原始标识；跨站行为标识另见下文。行为事件向统计库保存可信请求的完整公网 IP（仅作辅助），不保存原始 User-Agent 或完整 URL 查询串和片段。选定的 UTM 标签、去敏后的外部来源路径和事件属性可能写入附加表；来源 URL 内的 IP 字面量也不保留。行为分析另存逐次页面/事件及匿名访问顺序，具体字段和边界见下节。浏览器与服务端均尊重 DNT=1 和 GPC，退出时不读写访客存储。聚合统计的路径与来源维持原有规范化；逐次行为另存去敏后的 pathname，去掉查询参数与片段。聚合路径中，邮箱、数字/UUID、长不透明值、已知账号/令牌等敏感路由后的动态段替换为 `:id`。

UV 表示项目内匿名浏览器标识数量，不是现实人数；跨项目行为关联使用独立的共享浏览器标识，UV 口径保持不变。不同设备、不同域名、清除存储或标识到期会重新计数；同浏览器不代表同一个人。无法取得或持久化浏览器标识时，仍可记录 PV，无法据此补出 UV。`uvComplete` 只说明匹配 PV 是否都有匿名标识，不能证明真实访客身份或消除上述估计误差。

公开路径和推广参数只使用静态、不含身份信息的标签。脚本和服务端会掩盖常见凭据、邮箱和敏感路径段，但无法可靠识别任意短码或错误文本中的个人信息。涉及敏感内容时应关闭对应采集。统计请求使用 `referrerPolicy: origin`，不发送整页查询串。站点和代理自身的访问日志需独立管理。

PV 表保存 UTC 日期、项目、有限维度及聚合计数；访客表保存日期、项目、桶哈希与项目内访客哈希，以完整主键去重，不保存逐次事件。一次 PV 的总数/路径/来源、已识别 PV 和访客集合在同一事务更新；以项目每日总计行锁串行化维度预算，每项目每天最多 500 种页面、100 种来源，额外长尾分别汇总至 `/:other`、`other`（各最多增加一个汇总桶）。所有查询均使用参数绑定。

每个服务进程每分钟最多接收 6000 次采集，单客户端每分钟 60 次。限流只在内存保存每分钟变化的加盐 HMAC 地址键，不记日志或入库；这不是跨进程共享限流，多副本部署应在可信入口加总量限制。公开采集无法验证“真实人类”，自报 PV 不能用于计费或安全审计。

保留今天及此前 89 天的聚合、访客去重和行为记录。收到流量时最多每小时清理一次更早数据；长期无流量时清理不会触发，运维按需清理时应对 `page_view_aggregates`、`analytics_buckets`、`analytics_visitors`、`analytics_events`、`analytics_event_budgets` 使用相同日期边界。关闭后不再采集/读取/清理，已有数据保留供运维按需处理。

禁用 JavaScript、广告拦截、禁止内联脚本或同源 fetch 的 CSP、网络故障会导致漏计。统计失败不会影响页面导航。开启后应使用实际部署的站点检查采集请求 204 和管理员统计增长；部署/CDN若缓存旧 HTML，需正常刷新对应 HTML 缓存。

## 验证

`npm test -- test/analytics.test.ts` 覆盖隐私归一化、浏览器初次/SPA 计数与 DNT/GPC、采集来源/项目/认证/限流、统计读取认证、参数校验、聚合写入事务及 schema 合约。`test/rollout-routing.test.ts` 验证实际托管 HTML 注入及域名绑定采集链路。汇总通过一条 SQL 查询获取同一视图中的总量、路径与来源，避免并发写入造成单次响应内部数值不一致。

`test/analytics-mysql.test.ts` 提供真实 MySQL 集成检查：幂等迁移、并发写入计数、维度预算与保留期。默认跳过；仅当 `MOFU_ANALYTICS_TEST_DATABASE=1` 时启用，使用固定本机数据库 `mofu_analytics_test`，连接可由 `MOFU_ANALYTICS_TEST_PORT`、`MOFU_ANALYTICS_TEST_USER`、`MOFU_ANALYTICS_TEST_PASSWORD` 指定，绝不读取应用的 `DB_*` 凭证。该测试会清空专用测试表，必须使用一次性测试数据库。仓库 CI 使用独立 MySQL 8 服务运行它。生产环境仍应显式运行迁移检查和采集冒烟测试。

## 访问路径与转化漏斗

新 tracker 以 30 分钟不活动为界，在当前标签页保存一次匿名访问的 UUID 和递增顺序。每次增强页面浏览或点击带独立事件 UUID，服务端只保存按项目隔离的哈希。页面浏览增加原有 PV/UV；自定义事件仅进入行为记录。重复事件与 PV/UV 计数位于同一事务，不会因重试增加 PV。老 tracker 的 PV 请求仍有效，但不能补出历史路径。 停留、性能和异常只进入质量统计，不占用访问序号，也不产生 PV 或 UV。跳出按收到的参与样本估计，页面离开时只有一次浏览、无已记录的其他行为且前台停留不足 10 秒才计入。

静态事件可以使用 `window.mofuAnalytics.track('download')`、`data-mofu-event="开始使用"`，或兼容的 `data-umami-event`。事件名称仅接受不超过 50 字、不带首尾空格的静态标签；可通过第三个参数或 `data-mofu-prop-*` 提交最多 8 个标量属性，避免传入身份信息和密钥。普通下载链接自动记为 `download`，其他站外链接记为 `outbound`。事件额外记录去敏后的点击目标；链接内有静态事件标签时，以标签为事件名并保留链接目标，一次点击只产生一个事件。命名 API 仍兼容原用法，也可传入第二个字符串参数 `window.mofuAnalytics.track('download', 'https://example.com/App_1.0.0.dmg')`。

目标仅限 HTTP(S)，最多 2048 字符：去掉用户名、密码、端口、查询参数、片段，省略 IP、localhost 和内网主机；保留域名和去敏路径。账号、令牌等敏感路由后的动态段、邮箱、长数字和不透明标识替换为 `:id`。例如 GitHub 的 `.../releases/download/v1.3.0/Lumen_1.3.0_aarch64.dmg` 可区分具体安装包，带签名参数的链接不会保存签名。目标规范化在浏览器和服务端分别执行，并在再次规范化时保持不变。这里记录的是**点击链接**，不会访问目标或追踪跳转后的最终下载结果，也不能据此声称下载完成。

DNT/GPC 开启时不生成、读取或上报身份信息；当前文档恢复采集后重新开始访问序列。无法访问会话存储或没有安全随机数时，仅发页面浏览，保留可验证的入口标签和发布信息，不创建临时身份补算 UV。带 opener 的新窗口首次导航会丢弃浏览器复制的访问身份，避免串联两个窗口；浏览器自行“复制标签页”且不提供 opener 的特殊情况无法完全区别于同标签页导航。

`GET /api/v1/analytics/behavior` 继承 dashboard 的日期和维度条件，必须指定 `project`，且仅允许管理员访问。先选择同一条记录满足全部条件的访问，再保留其所选日期内的其他步骤。响应包含 `totals.visits/pageViews/events`、按访问次数排名的 `nodes`、最多 100 条 `journeys`；每条路径最多展示 5 步，`continued` 表示后续仍有记录。总访问减去列出路径的访问之和是未列出部分，不能归为离开网站。

`recentVisits` 返回上述已读取范围内最近活动的 20 次连续访问，每次最多 50 步，包含 `firstEventAt`（范围内首条记录时间）、`lastEventAt`（该访问最大记录时间）、`totalSteps`、`startsMidVisit`（首条序号大于一）、`steps[{type,value,occurredAt}]`。管理员响应另包含 `visitId`（项目内会话哈希）、`visitorId`、`identityScope`、`clientIps` 与 `identityCoverage`。每步有已记录的 `pageUrl` 和 `clientIp`；历史空值保持未知。一段会话中标识变化时不指定单一访客。UTC ISO 时间由界面转为北京时间；顺序以 sequence 为准，客户端时间回调不改变步骤顺序，步骤间隔不代表停留时长。超出查询上限时不保证包含整个日期范围的最新访问，必须保留 coverage 提示。

`GET /api/v1/analytics/funnel` 使用同样的条件，增加 `steps`（JSON 数组，2–5 个 `{type:'path'|'event',value,target?}` 条件）与 `windowMinutes`（1–1440，默认 30）。`target` 只允许用于事件，且必须是已经去敏规范化的 HTTP(S) 地址：省略时统计这个事件的全部目标，提供时精确匹配目标。行为 `nodes` 和 `journeys` 按事件名与目标共同分组，旧事件省略 `target`，显示未记录；不能把未记录目标的历史节点误说成某个确定地址。最近访问 `recentVisits.steps` 同时返回 `path`（发生事件的去敏页面路径）和可用的 `target`。统计同一次访问内严格按顺序、每两步间隔不超过指定窗口的记录，允许其他步骤穿插。一个事件不能满足两个重复步骤；每级每次访问最多计一次。`dropped` 为上一级到这一级未继续的访问数，第一步为 0。

行为记录最多保留 90 个 UTC 日期，每项目每日最多接收 20,000 条增强事件。容量由有行锁的计数器限制，不对事件表逐次 COUNT。达到容量后新的增强请求返回 429，并设置 `coverage.captureLimited`；已接收事件的重试仍成功。被拒绝请求不增加 PV/UV，页面导航不受影响。旧 PV-only 请求不占事件容量。

单次报告最多读取 20,000 条记录，按完整访问边界裁剪，`coverage.truncated` 明确标示截断。查询参数只用于绑定值；实际先限定项目和日期再读取。若记录序号有缺口，该访问保留在访问/页面/事件总数中，但不拼成完整路径或转化漏斗，数量见 `coverage.incompleteVisits`。机器人识别沿用现有浏览器特征；行为报告排除已识别机器人，不能保证其余都是真人，原有 PV/UV 仍包含机器人。`firstEventAt` 表示项目当前保留记录中的开始时间，`retentionFrom` 表示保留边界；过去的汇总数据不会回填行为记录。“无后续记录”不代表已关闭页面，也可能是日期范围、隐私设置、网络或浏览器限制。

行为表由同一显式增量迁移创建，并在服务启动时检查列、二进制排序规则、唯一序列键、范围/保留索引和 InnoDB。`test/analytics-behavior-mysql.test.ts` 使用同一固定测试数据库，但创建/移除本文件专用的带随机后缀表，覆盖并发去重、容量锁、过滤后的完整路径、严格漏斗、北京时间边界与保留期。

实现参考 Umami 的访问事件、路径/漏斗和静态点击标签设计，具体版本与 MIT 许可见 [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md)。

`test/analytics-project-trends-mysql.test.ts` 在同一专用测试库创建带唯一后缀的独占表，覆盖超过 50 个项目、安静/历史目录、每项目前五项、同一联合筛选、90 天最早记录、默认隐藏 Hachime 且保留数据，以及跨桶/跨日/跨项目 UV 去重和 PV 不膨胀。结束只移除本文件创建的独占表。

## 全站统计工作台与联合筛选

工作台接口为 `GET /api/v1/analytics/dashboard`，仍仅管理员可读，响应禁止缓存。`from`、`to` 使用北京时间 `YYYY-MM-DD` 且包含首尾日期，默认最近 7 天；范围必须落在今天及此前 89 天之内。可选 `project` 限定项目；默认从 SQL 范围排除 `mofu` 控制台项目，返回 `excludedProjects:["mofu"]`，所有总量、趋势、排行和导出基础使用同一范围。显式 `project=mofu` 仍可读取并返回 `excludedProjects:[]`，不会停止采集或删除存量。可叠加 `path`、`referrer`、`country`、`region`、`city`、`operator`、`device`、`browser`、`os`、`language` 精确筛选，所有条件用 AND 组合；例如 `project=site&path=/docs&country=CN&device=mobile` 只计算该项目该页面来自中国的移动端访问。页面参数仍须使用归一化后的无 query/hash 路径。

返回数据包含：

- `range` / `previousRange`：当前区间与紧邻的等长前一区间。
- `metrics`：`pageViews`、`previousPageViews`、`uniqueVisitors`、`previousUniqueVisitors`、`changePercent`、`activeProjects`、`knownCountries`。前期为 0 或超出保留期时 PV 变化百分比为 null，不伪造增长率。
- `daily:[{date,pageViews,previousPageViews,uniqueVisitors,previousUniqueVisitors}]`：补零后的 北京时间每日趋势，前期值按同序日期对齐。每日 UV 不能相加作为周期 UV。
- `hours:[{hour,pageViews}]`：当前范围全部日期按北京时间 0–23 时汇总，并非单日实时流量。UV 模式额外返回 `uniqueVisitors`、`identifiedPageViews`、`uvComplete`，每个小时在整个日期范围内去重，各时段 UV 不可相加。
- `breakdownMetric`：可选请求参数 `pv`（默认）或 `uv`，响应回显实际排行指标；不会改变总量、每日趋势及联合筛选的范围。
- `breakdowns`：`projects`、`pages`、`referrers`、`countries`、`regions`、`cities`、`operators`、`devices`、`browsers`、`os`、`languages`，每组最多 50 项 `{value,pageViews}`，均受全部当前筛选条件约束。UV 模式额外返回 `uniqueVisitors`、`identifiedPageViews`、`uvComplete`，在完整维度上按已识别 UV 降序取前 50 项，同量按原始值排序；不会只重排 PV 的前 50 项。
- `coverage`：已识别地区 PV `geoPageViews`、未知地区 PV `unknownGeoPageViews`、维度容量溢出 PV `overflowPageViews`、前期是否完全位于保留区间 `comparisonComplete`，以及 `identifiedPageViews`、`previousIdentifiedPageViews`、`uvComplete`、`previousUvComplete`。比较期不完整时前期 PV/UV 仅表示可用日期内的数据，`previousUvComplete` 为 false。
- `geography:{configured,available}`：服务器是否配置地区提供商及其可用状态。
- `enabled`、`timezone:"Asia/Shanghai"`、`filters` 与生成时间 `generatedAt`。

读取通过一条 MySQL 8 CTE/UNION SQL 完成，确保多个面板来自同一个 InnoDB 读视图；前端看到的项目、页面、地域、设备分布是同一组访问的联合筛选结果，不是旧单维报表的交叉拼接。分组列表只展示前 50 项，因此分组列表的展示总和可能小于总体 PV。

### UV 与历史覆盖

周期 UV 将访客表按日期、项目、桶哈希连接到同一联合筛选结果，再在项目内跨桶、跨天去重。全项目 UV 是各项目 UV 之和，不跨项目去重；PV 独立聚合，不会因一个桶匹配多个访客而膨胀。`breakdownMetric=uv` 时，来源、页面等分组也采用整个日期范围内的项目内去重；同一浏览器可能出现在多个分组，各项 UV 与占比不能相加。PV 模式保持原有查询成本，UV 模式才进行额外维度去重，无须新增表或迁移。

有 PV 但 `identifiedPageViews=0` 时 UV 返回 null，表示没有可用访客数据；PV 为 0 时 UV 为 0。如果仅部分 PV 有标识，UV 返回已识别访客数量并标记 `uvComplete:false`，界面应显示“已识别”或保守下界，不能当作完整历史。旧 PV 不会按 1 PV = 1 UV 回填。每日也遵循相同 null/0 规则。

### 全项目趋势接口

`GET /api/v1/analytics/project-trends` 使用与 dashboard 相同的日期、联合筛选、默认排除与管理员权限，通过一次查询返回完整项目目录，不分页、不截取前 50。目录来自运行配置、构建记录及当前 90 天保留窗口内的聚合项目；安静项目和报告日期之外仍有保留记录的历史项目也会返回补零日序列。

每个项目包含名称/描述、周期 PV 与 UV、前期值、每日序列、覆盖信息，以及 `breakdowns:{referrers,pages,countries,devices}`；每组最多五项 `{value,pageViews}`，按项目及维度分别排名，数量降序、同量按值升序。这些明细仅计当前范围，且应用完全相同的联合筛选；不会用全局前五项冒充各项目明细。

`firstRecordedDate:string|null` 是当前 90 天保留窗口内该项目最早一条聚合桶的北京时间日期。它不受所选报告日期或页面、来源等明细筛选影响，因此可以晚于一个历史报告范围；没有保留桶时为 null。这不是项目上线、创建或统计启用时间，也不证明此前没有访问。

### 维度来源与地区启用

设备、浏览器和操作系统由服务器在内存中解析长度受限的 User-Agent，仅存类别，不存原始 UA 或版本；语言读取 Accept-Language 主语言（如 `zh`、`en`）。`device` 为 `desktop/mobile/tablet/bot/unknown`，`browser` 为 `chrome/edge/firefox/safari/opera/samsung/bot/unknown`，`os` 为 `windows/macos/ios/android/linux/chromeos/unknown`。这些是近似技术分类，不能保证识别所有浏览器、机器人或伪装 UA。

国家、省市与网络组织来自已配置的官方 HTTPS IP API。`ANALYTICS_GEO_PROVIDER` 选择 `ipinfo`（需要 Core 令牌）或 `ipwhois`；未配置、超时、限流、私网地址及无匹配结果均显示未知。查询只使用 Express 可信代理链中的公网 IP，不接收客户端自报地区或任意 CF-* 头；不存经纬度、邮编。配置、额度与历史修复见 [IP 地区查询](analytics-geography.md)。

`country` 为 ISO 两字母代码（例如 `CN`），未知为 `ZZ`；`region` 为国家前缀加一级行政区代码（例如 `CN-BJ`），未知为 `unknown`。它们是 IP 出口的推测，不代表访问者身份、国籍或设备位置。地区查询失败不影响访问计数和唯一 ID 关联。

### 新表、容量和历史数据

迁移命令现在还会创建/检查 `analytics_buckets` 联合聚合表；开启统计前需重新执行 `npm run migrate:analytics` 和 `npm run migrate:analytics:check`。新表要求 MySQL 8、InnoDB、指定二进制排序规则及完整主键。原有 `page_view_aggregates` 和单项目汇总接口保持兼容，采集在同一事务双写旧表和新表。

联合表保留日期、小时、项目及上述有限维度组合的 PV 和已识别 PV 计数，不存逐次事件或会话；UV 使用独立访客去重表。每个项目每天最多 2000 个常规联合桶，超出预算的新组合按小时并入最多 24 个溢出桶；已存在的组合继续准确递增。溢出时保留项目、日期、小时和 PV/访客哈希，页面变为 `/:other`，来源/设备等变为 `other`，地区未知；`overflowPageViews` 明确展示这部分信息损失。具体页面/国家/设备筛选不会把丢失细节的溢出访问算进精确结果。

旧单维历史无法恢复“某页面 × 某地区 × 某设备”等联合信息，因此不会伪造回填。新工作台的数据从新版采集启用起累积，旧单项目报表可能包含更早数据；前期未采集时不能把空白解释成真实无人访问。联合表沿用 90 天、收到流量时最多每小时一次的保留清理规则；停用后运维可按需清理旧聚合。

`test/analytics-dashboard.test.ts` 验证范围/筛选/权限/一致视图与 schema 合约。可选 MySQL 集成测试进一步验证真实 SQL 的多项目与跨维度筛选、前期趋势、并发联合桶容量及旧报表兼容。地区分类模块有独立测试；生产启用后仍需检查官方 API 可用性与真实代理链。

### 精确筛选下的容量提示

`coverage.scopeOverflowPageViews` 统计当前日期与项目范围内的溢出 PV，刻意忽略页面、来源、国家、地区、城市、网络组织、设备、浏览器、系统和语言细分条件。它和各面板在同一 SQL 读视图计算。选择某个页面或国家后，丢失维度的溢出访问无法匹配这些精确条件；此字段仍保留容量信息损失提示，避免筛选让提示错误消失。

原 `coverage.overflowPageViews` 继续表示当前所有筛选条件下实际匹配的溢出 PV。`scopeOverflowPageViews` 仅用于完整性提示，不能加入 `metrics.pageViews`、趋势、分布或精确筛选的比例分母；不同项目或日期范围的溢出也不会混入当前范围。

### 中国省市与网络组织

现在可用 `city`、`operator` 参与同一组精确联合筛选，响应分别在 `breakdowns.cities`、`breakdowns.operators` 返回前 50 项。`city` 使用所选 API 返回的城市名称，清理控制字符且最多 128 字符；未知为 `unknown`。同名城市未加前缀，跨地区可能合并，可先选择 `country` 与 `region` 再选城市以消除歧义。省州仍是 ISO 国家/行政区代码，前端将中国省区代码映射为中文展示。城市仅作粗粒度聚合，不代表访问者精确位置。

`operator` 使用同一次 IP 查询返回的网络组织名称，清理后最多 128 字符。该组织可能是云服务商、企业或网络出口组织。查询可能只返回地区，未返回组织名时 `operator=unknown`。用这个筛选条件查看 `breakdowns.countries` 和 `breakdowns.cities`，并核对 `coverage.overflowPageViews`，容量合并也会丢失组织和地区。网络组织与引流来源分别统计。`network` 和 `geography` 都报告所选服务的 `{configured,available,provider}`。

国家旗帜根据公开 ISO 国家代码在前端展示，不增加采集字段。UA 分析只保存设备、浏览器、操作系统类别与语言，不采集完整 User-Agent 或指纹；采集 API 仍拒绝客户端提交 city、operator、IP、UA 等额外字段。

已有 `analytics_buckets` 可直接运行相同显式迁移命令，迁移先检查列，仅对缺失的 `city` / `operator` 执行 `ADD COLUMN ... NOT NULL DEFAULT 'unknown'`，不删除表、不重建数据、不伪造旧访问的城市或网络信息。旧计数和桶主键不变，旧数据在两个新维度下归为 unknown；未知新维度的后续访问沿用旧桶哈希，避免重复占用维度容量。新维度仍受原每日 2000 个联合桶上限与完整性提示约束。


### 统计时区

工作台和全部项目趋势返回 `timezone:"Asia/Shanghai"`，每天北京时间 00:00 换日；页面日期筛选、小时分布、生成时间及 CSV 均按北京时间展示。历史小时桶在查询时转换，UTC 16:00 对应次日北京时间 00:00。原始 UTC `day`/`hour`、访客关联键及保留清理规则保持不变，无需迁移或重写历史数据。UV 先按原始键关联，再按北京时间日期去重，跨 UTC 日不会重复计算同一浏览器。

保留窗口最早的 UTC 日期从北京时间 08:00 开始，涉及该不完整日期的前期不会标记为完整。旧版 `/analytics/projects/:project` 仅有按日聚合的历史数据，仍明确返回 UTC；工作台不使用该兼容接口。先部署 API（包括北京时间健康检查），再部署控制台。

## 内容与后续分析（2026-09-13）

行为接口新增 `activity` 与 `pageTitles`，兼容原有响应。`activity` 基于本次读取的所有连续完整序列计算，独立于最近 20 次 / 前 5 步的展示截断。重复刷新保留 PV，只在后续目的地计算中合并。每个页面及页面到下一步的去向按访问去重；同次访问可返回页面后产生不同去向，因此去向不能相加。入口要求序号为 1；最后记录不表示退出或读完。缺失步骤的访问不参与这些判断。

UA 分类补充 GoogleOther（含 Image/Video）、Google-InspectionTool，以及不以 bot/spider 自报的常见抓取（ChatGPT-User、Claude-User、meta-externalagent、Chrome-Lighthouse、Mediapartners-Google 等）。汇总 PV/UV 仍包含机器人，行为分析排除采集时识别的机器人；历史 UA 未保存，规则修复不会自动还原过去的分类。预渲染文档在访客真正打开前不上报。

当前源码的 `src/analytics/public-pages.ts` 默认不附带项目专用公开路径和标题。未列出的路径按隐私规则归一化，历史上的 `:id` 无法恢复。

### 采集前的数据处理

新版浏览器采集器与接收端都会折叠账号、邀请、重置、令牌路径段以及邮箱、长随机串和编码分隔符，页面 URL、点击目标和脚本错误来源均适用。脚本错误消息会过滤常见凭据与链接参数，无法识别所有业务字段。站点不应将个人数据放进 URL、异常消息、事件属性或活动标签。处理仅影响新事件，旧数据需按原保留策略管理，不会自动改写。在不适合收集异常的项目中关闭错误采集。

## 浏览器唯一编号与跨站轨迹（2026-09-16）

新增行为列 `visitorHash`、`identityHash`、`identityScope`、`clientIp`、`pageUrl`，默认空值；`target` 扩至 2048 字符，并增加 `(identityHash,identityScope,occurredAt)` 索引。部署前用管理员数据库账号运行 `npm run migrate:analytics`，随后 `npm run migrate:analytics:check`。不能只部署新采集器而跳过迁移；运行账号无需 DDL 权限。审核 SQL 见 [身份增量 SQL](sql/2026-09-16-analytics-identity.sql)。旧记录不根据 IP、时间、UA 或相邻记录补造 ID、IP 或 URL，也不合并历史 UV。

HTTPS 且 hostname 等于 `RELEASE_ROOT_DOMAIN` 或其子域时，采集器使用 `mofu_analytics_browser_v1` 第一方 Cookie：安全随机 UUID v4、Domain 为配置根域、Path=/、SameSite=Lax、Secure，固定 90 天过期，不因访问续期。必须写入后读回成功才上报 `browserId`。其它域名、HTTP 或 Cookie 被阻止时仍使用站内 localStorage `visitorId`，不能跨站推断。DNT/GPC 退出时不读写标识、不发送事件；不使用 IP 或指纹替代。浏览器清理存储、换浏览器/设备或标识到期会产生新编号；不同人使用同一浏览器仍可能共享编号。首次并发开多个子域标签有短暂建立标识竞态，后续读取共享 Cookie 后趋于一致。

服务端根据已验证请求 hostname、HTTPS 和根域配置决定共享范围，拒绝客户端提交 scope/IP。共享 ID 是 `SHA-256(["shared", rootDomain, browserId])`；站内 ID 是既有项目内 visitorHash。对外管理员编号为 `shared:<64位哈希>` 或 `site:<project>:<64位哈希>`。客户端 UUID 不是账号认证凭据，公开采集仍可能被自动化或伪造，唯一编号表示浏览器标识，不保证现实身份。完整公网 IP 来自 Express 的可信代理边界并规范化 IPv4/IPv6；私网、回环等不可用地址为空。IP 变化不会合并或分裂编号。

`GET /api/v1/analytics/visitor?visitorId=...&from=YYYY-MM-DD&to=YYYY-MM-DD` 仅管理员可用，按北京时间查询最近 90 天。精确匹配 shared ID 时返回各项目；site ID 只查询其项目。响应为 `enabled,timezone,range,visitorId,identityScope,generatedAt,coverage:{truncated,eventLimit},totals:{projects,visits,pageViews,events},records`。记录包含项目、访客编号、范围、会话编号、IP、时间、去敏后的页面 URL、聚合路径、事件名、目标和设备/地区上下文。按时间倒序及项目/事件哈希稳定排序，最多 20000 条，截断时 totals 仅统计已返回样本；访问数按项目与会话组合去重。未记录身份的历史事件无法在此关联；不能把空结果解释为该人从未访问。

`pageUrl` 来自当前 `location.origin + location.pathname`，服务端验证同源，再去掉凭据、query、hash；逐次行为记录会遮盖常见敏感路径段，原有 PV/UV 聚合路径及漏斗语义不变。去敏后的 pathname 仍可能包含站点自行设计的动态内容，管理员展示和导出须文本转义，不能将它当 HTML。访客编号、完整 IP 和逐次 URL 仅存在管理员接口，保留期沿用行为事件 90 天。


### 当前 IP 在线查询诊断

管理员只读 `GET /api/v1/analytics/browser-context` 返回 `geolocation:{configured,available,provider,queriedAt,cacheHit}`。provider 为 `ipinfo`、`ipwhois` 或 null；queriedAt 是该 IP 成功查询的实际 UTC ISO 时间，缓存命中时不改变。无可用结果时 queriedAt 为 null、地区未知。诊断不写入访问数据，不返回令牌或供应商原始响应。

此接口不创建浏览器 ID、不设置身份 Cookie、不写入访问事件；IP 仍取 Express 可信代理边界。城市是所选 API 对当前网络出口的推测，不能证明人在该城市。历史复核使用保存的原始 IP，并单独记录查询来源与时间；没有原 IP 的旧地区清为未知。

### 机器人与普通访问统计

`dashboard.traffic`、`project-trends.traffic` 和 `project-trends.projects[].traffic` 均返回 `bots`、`nonBots`、`unclassified`，每组字段为 `{pageViews, uniqueVisitors, identifiedPageViews, uvComplete}`。全部使用当前日期和全部筛选条件，并与现有总数保持同一 SQL 读视图；原总数仍包含机器人。

容量合并桶 (`isOverflow=1`) 优先归入 `unclassified`，不会假装属于机器人或真人。其他桶中 `device=bot OR browser=bot` 属于 bots，其余 nonBots 仅表示“未识别为机器人”，包括未知 UA。详细筛选无法匹配的容量访问继续通过 `scopeOverflowPageViews` 披露，不纳入精确筛选结果。

UV 使用已有 `(project, visitorHash)` 组内跨日、跨桶去重，不使用 IP、PV 或事件数替代，不补身份。同一编号可在不同分类出现，因此三组 UV 不可相加；跨项目编号维持项目独立口径。组无 PV 时 UV 为 0，有 PV 但无身份时为 null，部分身份时显示已观测 UV 且 `uvComplete=false`。

### Acquisition evidence

`direct` means **来源未知**: no usable entry Referrer was provided. It does not establish a typed URL or a human visit. Entry attribution retains only reviewed `utm_source` and `ref` labels through the existing 30-minute tab window. See the [source vocabulary](../src/analytics/source.ts). The reviewed UTM vocabulary includes the console's established social, developer, search and AI channels; `ref` remains limited to Xinquji and Product Hunt.

The collector accepts optional `linkSource: { param: "utm_source" | "ref", value: <reviewed alias> }`. An observed referrer takes precedence. Without one, the source dimension preserves the parameter name, for example `ref:producthunt.com`. The acquisition report separately stores validated campaign labels and sanitized external referrer paths. A missing referrer cannot be reconstructed from a campaign or an app name.

An explicit `android-app://<package>` referrer is accepted only for [reviewed package names](../src/analytics/source.ts). The tracker retains the app origin and the collector stores `android-app:<package>`. This identifies a reported app, not a specific feature. For example, a Google app referral does not establish a search. Historical unknown rows remain unchanged.

Event contexts expose optional `sourceParam`, `sourceValue`, `sourceEvidence`. `tracker` identifies directly collected link metadata. `log_candidate` is an unconfirmed historical supplement matched from retained logs; it never changes source rankings, PV or UV. All source metadata follows event retention and admin-only access. Apply the reviewed additive migration before deployment. Older API versions tolerate the new empty-default columns.


Historical supplement maintenance (log-owning production host only): run `node dist/scripts/backfill-analytics-sources.js --dry-run` with the existing private DB environment, inspect the aggregate groups, then use `--apply`. The default operation is read-only. Apply writes only empty supplemental fields and creates a private, fsynced backup under `/root/mofu-analytics-source-backups/` before writing. It verifies aggregate/bucket/visitor/budget counters in the same snapshot. A second run skips filled rows. Retain the backup for a conditional rollback: clear only the three supplemental fields for exact project/eventHash rows whose referrer and all new source fields still match the backup. Never clear fields changed by a later run. The tool does not rewrite any historical source attribution.

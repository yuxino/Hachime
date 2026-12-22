# IP 地区查询

地区来自服务端调用官方 HTTPS API。只把 Express 可信代理链得到的公网 IP 发送到已选择的服务，既不接收客户端自报地区，也不根据语言或时区猜城市。没有本地地理库或备用供应商。IP 表示网络出口的粗略位置，不代表设备定位；跨站浏览器关联始终使用唯一 ID。

## 配置

先执行显式统计迁移，增加事件来源 `geoSource` 和 UTC 毫秒时间 `geoQueriedAt`。运行环境和 GitHub 部署使用相同配置：

```dotenv
ANALYTICS_GEO_PROVIDER=ipinfo
IPINFO_TOKEN=your-server-only-core-api-token
ANALYTICS_GEO_DAILY_LIMIT=800
```

`ipinfo` 调用 [IPinfo Core API](https://ipinfo.io/developers/core-api) 的 `https://api.ipinfo.io/lookup/{ip}`，令牌通过 Authorization Bearer 头发送。需要具有 Core 城市级数据权限的账户；Lite 只提供国家等信息，不能替代城市接口。密钥只保存到服务端私密配置及 GitHub `IPINFO_TOKEN` Secret，不能进入前端、仓库或日志。

`ipwhois` 调用 [IPWhois 官方接口](https://ipwhois.io/documentation) 的 `https://ipwho.is/{ip}`，请求简体中文及国家、省市、网络组织字段。这个无密钥免费端点允许商业使用，官方当前限额为每天 1,000 次，不保证可用性；应用默认每进程每 24 小时最多 800 次外部查询。达到限额或服务失败时地区显示未知，PV、事件和唯一 ID 正常记录。官方实际额度是最终限制，不应靠重启绕过。

空 `ANALYTICS_GEO_PROVIDER` 表示关闭地区查询。无效供应商会阻止启动；选择 `ipinfo` 但未配置有效格式令牌也会阻止启动。部署工作流从 GitHub Variables 读取 provider 和每日上限，从 Secrets 读取令牌。

## 查询和来源

单次查询最多等待 1.8 秒，只访问固定 HTTPS 主机并拒绝重定向；验证返回 IP 与请求完全一致，响应限制 16 KiB。最多同时处理 4 个不同 IP 的查询，同一个 IP 的并发请求合并。成功结果缓存 6 小时、最多 4,096 项；缓存命中保留原查询时间。过期或失败结果不会用旧城市替代。429 按 Retry-After 暂停后续外部请求，无有效值时暂停 24 小时；失败地址短暂缓存，避免重复请求。

`country` 为两位国家代码，`region` 为国家加一级行政区代码或名称，`city`、`operator` 去除控制字符后最多 128 字符。未知值为 `ZZ` / `unknown`。`operator` 是网络组织，可能为运营商、云服务商或企业。不会存经纬度、邮编、原始 UA 或原始浏览器 UUID。

事件与当前浏览器核对都会返回实际服务名称和查询时间。当前只读 `/analytics/browser-context` 还区分缓存命中；它不会创建身份或写入访问事件。事件数据库只存已验证来源的枚举和 UTC epoch 毫秒，API 转为 ISO 时间。

## 修复历史数据

[修复工具](../scripts/repair-analytics-geography.md) 接受按原始 IP 从在线服务获取的查询结果。先备份、dry-run，再校验原数据未变化后事务应用；不得从有限事件重建全部聚合计数。只有事件与聚合桶、UV 成员能完整对应时才能重算桶地理维度，其余旧定位清为未知。没有原始 IP 的记录不能用同一浏览器的新 IP 补猜。

修复保留原事件时间和唯一 ID，另记本次查询时间；当前 API 结果不证明历史访问当时的设备位置。总 PV、已识别 PV、非地理维度和按项目去重的 UV 必须保持不变，原始备份保存在受限运维目录，不能提交到 Git。

### IP 来源与 CDN 节点

`analytics_events` 新增 `clientIpSource`（`varchar(24) ascii_bin`，默认 `legacy-unverified`）与 `connectionIp`（`varchar(45) ascii_bin`，默认空串）。部署前执行可重复迁移 `docs/sql/2026-09-19-analytics-ip-provenance.sql`，并运行 schema readiness check。迁移不会猜测旧记录来源。

访客地址仍只取 Express 的可信 `req.ip`。仅 socket 为 loopback 的请求可使用 nginx 覆盖写入的 `X-Mofu-Client-Ip-Source` / `X-Mofu-Connection-Ip`：连接地址和访客地址必须为有效公网 IP，`direct` 时二者还必须相同。`aliyun-cdn` 由 nginx 校验 CDN 私有回源验证值后，再取 CDN 写入的 `Ali-Cdn-Real-IP`；不能仅凭头存在或任意 X-Forwarded-For 就信任。nginx 必须覆盖客户端同名头，不能转发原值。缺少有效证据的 loopback 请求为 `legacy-unverified`；远程 socket 的这些头会被忽略，来源为 `direct`，连接地址取 socket。不会接受请求头指定 `cdn-node`。配置和验收说明见 [ops/nginx](../ops/nginx/README.md)。

管理员 `browser-context` 与 `visitor.records[]` 返回 `clientIpSource` 和 `connectionIp: string|null`；`recentVisits.context`、每个 step 同样返回，访问级另有 `clientIpSources[]` 与 `connectionIps[]`。无 IP 的 step 省略 `clientIp`。这些信息不会生成或合并浏览器 ID。

只有受控历史核实可将记录标为 `cdn-node`。此类记录保留原 `clientIp` 以便诊断，`connectionIp` 缺失时回退原地址；它不代表访客 IP。行为与访客明细会把其国家、地区、城市、运营商及在线查询来源/时间显示为 unknown/null，地理筛选也不会匹配该节点的旧城市。聚合表不含 IP 来源，既存聚合错误需单独审计并修复，不能仅靠这个展示保护修正。

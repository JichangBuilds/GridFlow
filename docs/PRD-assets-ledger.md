# 资源台账（基础设施、域名解析、在线日志与凭据管理）— 产品需求规格说明书（PRD）

> **文档状态**：按当前实现整理
>
> **所属系统**：GridFlow · 格流 研发项目管理工作台（主 PRD 见 [docs/PRD.md](./PRD.md)）
>
> **技术栈**：`pnpm` Monorepo ｜前端 `Vue 3 + TypeScript + Vite + Element Plus + UnoCSS + Pinia`｜后端 `Node.js + TypeScript + Fastify 5 + Zod + Prisma 6 + ssh2 + exceljs`｜数据库 `MySQL 5.7+ / 8.0+`

---

## 1. 业务目标与模块范围

将研发团队离线维护的基础设施台账全面升级为内置于 GridFlow · 格流 的 **「资源台账」** 模块，覆盖 **5 大资产子类 + 2 项深度运维能力 + 凭据安全与双向 Excel 运维**：

1. **五类资产结构化托管与关联**：
   - **服务器与面板**（`/assets/servers`）：管理主机公网/内网 IP、环境、用途、运行状态、到期时间、SSH 与运维面板（1Panel/宝塔）凭据、一键复制 SSH 命令及关联项目/云账号；
   - **服务与端口**（`/assets/services`）：登记服务端口与 Redis DB 映射，打通 `云账号 → 服务器 → 服务端口` 关联，阻止同主机端口冲突，提供 **Redis DB 0~15 可视化槽位图**；
   - **微信小程序**（`/assets/miniprograms`）：托管客户主体、AppID、加密 `AppSecret`、管理员信息与年审到期倒计时，支持「一键完成年审（默认顺延 1 年）」；
   - **域名与解析**（`/assets/domains`）：支持**阿里云多主体 OpenAPI 聚合同步**与手工登记、**多项目关联**、主体/单域名双重只读锁、10 种线上 DNS 记录实时 CRUD（自动反查 `A` 记录对应的台账服务器）、公网 NS 归属实时校验与单条解析生效探活；
   - **云账号**（`/assets/cloud-accounts`）：高密级资产，管理各云厂商控制台加密凭据及阿里云 RAM OpenAPI 接入（内置最小权限 RAM 策略模板与连通性测试）。
2. **服务器在线 SSH 日志中心**：
   - 支持通过 SSH 自动探测目标服务器上的 Docker 容器与常见 Java/Node/Python 日志目录（`.log` / `.out` / `.txt`），在线按行数与关键字拉取 Tail 或通过 SSE 开启最长达 15 分钟的实时跟踪流；
   - 支持**个人加密 SSH 凭据隔离**（优先使用本人凭据，未配置时回退主机托管凭据）与**内网 IP 优先连接**（4s 超时自动回退公网 IP）。
3. **到期自动预警体系**：
   - 实时计算微信小程序年审倒计时、服务器过期倒计时与域名过期倒计时，并在侧边栏、页头状态胶囊与工作台雷达同步高亮；废弃服务器（`DEPRECATED`）与云端已移除域名（`REMOVED`）不触发续费预警。
4. **凭据加密与全链路审计**：
   - SSH 密码、面板密码、个人 SSH 凭据、小程序 `AppSecret`、云账号密码及阿里云 RAM AccessKey 全部采用 **AES-256-GCM** 密文存库；
   - 所有列表响应永不返回密文或明文，揭露/复制凭据、线上 DNS 变更、在线 SSH 日志操作与完整明文导出均强制记入 `AssetAuditLog` 与系统 `OperationLog`。
5. **双向 Excel 能力**：
   - 支持 4 类核心台账（云账号、服务器、服务、小程序）的 Excel 解析预览与事务入库（基于 15 分钟内存 `previewToken` 防明文回传），支持导出脱敏版或完整备份版 Excel（含「总览」与「域名与解析」Sheet）。

---

## 2. 安全红线与工程约束

1. **禁止破坏既有加密密钥派生**（[apps/server/src/lib/crypto.ts](../apps/server/src/lib/crypto.ts)）：
   - 云效 PAT 使用 `encryptSecret` / `decryptSecret`（基于 `YUNXIAO_TOKEN_SECRET` 或 `JWT_SECRET` 派生）；
   - 资源台账凭据、个人 SSH 凭据、阿里云 RAM AccessKey 与 OBS 凭据使用独立的 `encryptAssetSecret` / `decryptAssetSecret` / `maskAssetSecret`（基于 `ASSET_SECRET_KEY`，未配置时逐级回退派生）。**严禁修改既有派生逻辑**，否则已存密文将无法解密。
2. **数据脱敏与响应头保护**：
   - 所有 `/api/assets/*` 响应均附带 `Cache-Control: no-store`；
   - 严禁在控制台日志、列表接口、审计日志中输出明文密码、明文 `AppSecret` 或 RAM `AccessKeySecret`；
   - 严禁将包含真实凭据的 `.xlsx` 或 `.env*` 文件提交至 Git 仓库。
3. **数据库 Schema 三处同步**：
   - 变更任意 `asset_*` 或 `user_server_ssh_credentials` 表结构时，须同步更新 `apps/server/prisma/schema.prisma`、`apps/server/src/lib/db-migrations.ts`（末尾追加）与 `apps/server/src/lib/db-comments.ts` 并重新生成 `comments.sql`。

---

## 3. 信息架构、导航落位与 RBAC 权限体系

### 3.1 左侧导航与页头布局
在主工作台侧边栏 `研发交付` 与 `帮助中心` 之间为 **`资源台账`** 可折叠分组（`key: 'assets'`，按每项 `:view` 权限动态渲染）：

```text
资源台账 (assets)
├── 服务器与面板  /assets/servers         [asset:server:view]         右侧显示临期/过期预警徽标
├── 服务与端口    /assets/services        [asset:service:view]
├── 微信小程序    /assets/miniprograms    [asset:miniprogram:view]    右侧显示年审临期/逾期徽标
├── 域名与解析    /assets/domains         [asset:domain:view]         右侧显示临期/过期预警徽标
└── 云账号        /assets/cloud-accounts  [asset:cloud_account:view]
```

- **统一页头组件（`AssetsHeaderBar.vue`）**：展示当前子页标题、`ASSET LEDGER` 标识、实时状态统计胶囊（在服务器/小程序/域名页存在预警时支持点击一键切换「仅看预警」筛选）、子页专属操作插槽以及按权限控制的 `导入 Excel`（非域名页）、`导出`（脱敏版 / 下拉完整备份版）、`审计日志`、`刷新` 按钮。
- **路由守卫**：前端路由使用 `meta.permission` 校验；无权访问时拦截回落首页并 Toast 提示缺失权限。

### 3.2 细粒度 RBAC 权限矩阵（18 个 `asset:*` 权限码）

权威定义位于 [packages/shared/src/permissions.ts](../packages/shared/src/permissions.ts)，前后端双重强制校验：

| 子域 | 权限码 | 名称 | 风险 | 前置依赖 | 后端强制范围与边界 |
| :--- | :--- | :--- | :---: | :--- | :--- |
| **服务器** | `asset:server:view` | 查看服务器 | 普通 | — | 访问服务器列表与详情（不含明文密码；无 `asset:cloud_account:view` 时隐藏 `cloudAccount` 字段） |
| | `asset:server:manage` | 维护服务器 | 中 | `asset:server:view` | 新增、编辑、删除服务器（编辑 IP 自动联动更新关联服务的 `hostIp`） |
| | `asset:server:logs` | 服务器在线日志 (SSH) | 高 | `asset:server:view` | 维护个人加密 SSH 凭据、发现容器/日志文件、拉取 Tail 与开启 SSE 实时日志流 |
| **服务端口** | `asset:service:view` | 查看服务与端口 | 普通 | — | 访问服务列表与 Redis DB 槽位全景图 |
| | `asset:service:manage` | 新增/编辑服务端口 | 普通 | `asset:service:view` | 新增与编辑服务及 Redis 映射（同时允许调 `GET /servers` 选择宿主机） |
| | `asset:service:delete` | 删除服务端口 | 中 | `asset:service:view` | 删除已登记的服务端口记录 |
| **小程序** | `asset:miniprogram:view` | 查看微信小程序 | 普通 | — | 查看小程序列表、AppID、管理员与年审倒计时 |
| | `asset:miniprogram:manage` | 维护微信小程序 | 中 | `asset:miniprogram:view` | 新增、编辑、删除小程序及执行「完成年审」 |
| **域名/DNS** | `asset:domain:view` | 查看域名与解析 | 普通 | — | 查看域名主体摘要、域名台账、实时阿里云 DNS 记录列表、公网 NS 检测与解析生效探活 |
| | `asset:domain:manage` | 维护域名与同步 | 中 | `asset:domain:view` | 手工新增/编辑/删除本地域名台账、配置多项目关联与单域名只读锁、触发阿里云域名同步 |
| | `asset:dns:manage` | 操作阿里云 DNS 解析 | 高 | `asset:domain:view` | 在阿里云 DNS 新增、修改、启停、删除线上解析记录（仍受主体/单域名只读锁强制拦截） |
| **云账号与安全** | `asset:cloud_account:view` | 查看云账号 | 中 | — | 访问云账号列表与服务器关联云账号信息（不含明文密码与 AK 明文） |
| | `asset:cloud_account:manage` | 维护云账号与 OpenAPI | 高 | `asset:cloud_account:view` | 增改删云账号、查看 RAM 最小权限策略、配置/清空阿里云 AccessKey 与主体只读锁、测试 API 连通性 |
| | `asset:secret:reveal` | 查看/复制加密凭据明文 | 高 | — | **须叠加对应资产 `:view`（`requireAllPermissions`）** 才可解密服务器 SSH/面板密码、小程序 `AppSecret` 或云账号密码 |
| | `asset:import` | Excel 导入资源台账 | 中 | — | 上传预览并提交导入 4 类核心台账 |
| | `asset:export` | 导出脱敏台账 | 普通 | — | 导出脱敏版 Excel（是否包含「云账号」Sheet 取决于是否同时持有 `asset:cloud_account:view`） |
| | `asset:export_full` | 导出完整明文台账 | 高 | `asset:export` | 导出含明文密码、`AppSecret` 与云账号 Sheet 的完整备份（请求即记入 `EXPORT_FULL` 审计，越权拒访亦记审计） |
| | `asset:audit:view` | 查看台账审计日志 | 普通 | — | 分页查询与筛选 `asset_audit_logs` |

> **总览统计接口（`GET /api/assets/summary`）**：持任意一项资产查看权限（`ASSET_READ_PERMISSIONS`）即可访问，但服务端会逐子域按用户实际持有的 `:view` 权限分别查询汇总，无 `asset:cloud_account:view` 时 `cloudAccounts` 返回 `null`。

---

## 4. 数据库 Schema 设计（8 张核心表）

权威定义见 [apps/server/prisma/schema.prisma](../apps/server/prisma/schema.prisma)，与 `Project`、`User` 双向关联（关联删除均采用 `SetNull` 或受控 `Cascade`）：

### 4.1 枚举定义
- `AssetEnv`：`PROD` | `STAGING` | `TEST` | `GRAY`（注：服务与端口入参校验限定 `PROD | TEST | STAGING`）
- `AssetServerStatus`：`ACTIVE`（运行中）| `DEPRECATED`（已废弃）
- `AssetPanelType`：`ONE_PANEL`（1Panel）| `BT`（宝塔）| `NONE`（无）
- `AssetDomainSource`：`BOTH`（注册 + 解析）| `ALIDNS_ONLY`（仅解析托管）| `DOMAIN_ONLY`（仅注册域名）| `MANUAL`（手工登记）
- `AssetDomainSyncStatus`：`ACTIVE`（云端正常/手工活跃）| `REMOVED`（云端已移除）
- `AssetAuditTargetType`：`SERVER` | `SERVICE` | `MINI_PROGRAM` | `CLOUD_ACCOUNT` | `DOMAIN` | `DNS_RECORD` | `LEDGER`

### 4.2 数据表清单与关键字段

| 表名（Prisma Model） | 唯一键 / 关键约束 | 核心字段与关系摘要 |
| :--- | :--- | :--- |
| `asset_cloud_accounts` (`AssetCloudAccount`) | `@@unique([provider, account])` | `provider`（阿里云/华为云/腾讯云/其他）、`entityName`、`consoleUrl`、`account`、`passwordEncrypted`/`Mask`、`contact`；OpenAPI 字段：`apiEnabled`、`apiAccessKeyIdEnc`/`Mask`、`apiAccessKeySecEnc`/`Mask`、`apiDnsReadOnly`、`apiLastSyncAt`/`Status`/`Error`；关联 `servers`、`domains` |
| `asset_servers` (`AssetServer`) | `ip` 唯一 | `name`、`provider`、`ip`（公网）、`internalIp`（内网，SSH 优先）、`env`、`purpose`、`status`、`expireAt`、`sshPort`(默认22)、`sshAccount`、`sshPasswordEncrypted`/`Mask`、`panelType`、`panelUrl`、`panelAccount`、`panelPasswordEncrypted`/`Mask`、`projectId`、`cloudAccountId`、`remark`；关联 `services`、`userSshCredentials` |
| `user_server_ssh_credentials` (`UserServerSshCredential`) | `@@unique([userId, serverId])` | 按用户与服务器隔离的个人 SSH 凭据：`sshAccount`、`sshPasswordEncrypted`、`sshPasswordMask`、`lastVerifiedAt`；随用户或服务器级联删除 |
| `asset_services` (`AssetService`) | `@@unique([hostIp, port])` | `name`、`systemModule`、`serverId`（删服务器时 `SetNull`）、`hostIp`、`port`、`redisHost`、`redisDb`（**严禁对 `(redisHost, redisDb)` 加唯一约束，允许合法共享**）、`env`、`projectId`、`remark` |
| `asset_mini_programs` (`AssetMiniProgram`) | `appId` 唯一 | `customerName`、`name`、`appId`、`appSecretEncrypted`/`Mask`、`adminName`、`adminContact`、`annualReviewDate`、`projectId`、`remark` |
| `asset_domains` (`AssetDomain`) | `@@unique([cloudAccountId, domainName])` | `cloudAccountId`、`provider`、`domainName`、`punycode`、`source`、`syncStatus`、`alidnsDomainId`、`domainInstanceId`、`dnsServersJson`、`recordCount`、`versionCode`、`registerAt`、`expireAt`、`domainStatus`、`isReadOnly`、`projectId`（主项目兼容字段）、`remark`、`lastSyncedAt`；关联多对多 `domainProjects` |
| `asset_domain_projects` (`AssetDomainProject`) | `@@id([domainId, projectId])` | 域名与项目多对多关联表，支持一个域名同时归属多个业务项目（级联删除） |
| `asset_audit_logs` (`AssetAuditLog`) | 索引 `(targetType, createdAt)`、`(operatorId, createdAt)` | `operatorId`、`targetType`、`targetId`、`targetLabel`、`action`、`detail`、`createdAt` |

---

## 5. 核心业务规则与计算逻辑

### 5.1 到期预警统一计算（`modules/assets/formatters.ts`）
基于自然日 `today = dayjs().startOf('day')` 与目标日期差值 `daysRemaining` 实时计算：

1. **微信小程序年审状态（`reviewUrgency`）**：
   - `annualReviewDate === null` → `NONE`
   - `daysRemaining < 0` → `EXPIRED`（已逾期，红标）
   - `0 <= daysRemaining <= 30` → `EXPIRING`（30 天内临期，橙/黄标）
   - `daysRemaining > 30` → `NORMAL`（正常，绿标）
2. **服务器过期状态（`expireUrgency`）**：
   - `status === 'DEPRECATED'` 或 `expireAt === null` → `NONE`（废弃主机不触发预警）
   - `daysRemaining < 0` → `EXPIRED`（红标）
   - `0 <= daysRemaining <= 30` → `URGENT`（紧急，红/橙标）
   - `31 <= daysRemaining <= 60` → `WARNING`（预警，黄标）
   - `daysRemaining > 60` → `NORMAL`（绿标）
3. **域名过期状态（`expireUrgency`）**：
   - `syncStatus === 'REMOVED'` 或 `expireAt === null` → `NONE`（云端已移除域名不触发预警）
   - 阈值与服务器一致：`< 0` 为 `EXPIRED`，`0..30` 为 `URGENT`，`31..60` 为 `WARNING`，`> 60` 为 `NORMAL`。

### 5.2 密码与密钥三态更新约定
编辑服务器、小程序、云账号及 OBS/API 凭据时统一遵循三态语义：
- `undefined`：保持原加密凭据不变；
- `""` 或 `null`（或显式 `clearApiKey: true`）：清空原凭据与掩码；
- 非空字符串：重新 AES-256-GCM 加密并生成最新掩码覆盖。

### 5.3 服务端口防撞与宿主机双向联动
- 新增/编辑服务时运行于 `Serializable` 隔离级别事务中：
  - 传入 `serverId` 时自动带出该服务器 `ip` 作为 `hostIp`；仅填 `hostIp` 时尝试精确反查并自动关联 `serverId`；
  - 校验 `(hostIp, port)` 冲突，如被占用返回 `409` 并明确提示：`宿主机 ${hostIp} 的端口 ${port} 已被「${exist.name}」占用`；
- 编辑服务器 `ip` 时，自动同步更新所有 `serverId = id` 的服务 `hostIp`；删除服务器时服务 `serverId` 自动置空（`SetNull`），不级联删服务。

### 5.4 阿里云域名聚合、双重只读锁与线上 DNS 管理
- **多主体同步**：对已启用阿里云 OpenAPI（`provider === '阿里云' && apiEnabled`）的云账号并行拉取阿里云 DNS 解析域（`DescribeDomains`）与域名注册列表（`QueryDomainList`），按来源合并标记 `BOTH / ALIDNS_ONLY / DOMAIN_ONLY`；云端不再存在的同步域名标记为 `REMOVED` 而非物理删除，保留本地备注与项目关联。
- **最小权限 RAM 策略**：服务端直接提供标准只读+解析最小权限 JSON 策略模板（仅含 `alidns:*` 必要动作与 `domain:QueryDomainList`/`QueryDomainByInstanceId`），避免授予主账号全权 AK。
- **多项目关联**：单个域名可关联多个项目（通过 `projectIds` 写入 `asset_domain_projects` 并同步首项至 `projectId` 兼容字段），支持按任意关联项目检索与导出。
- **双重只读锁保护**：`effectiveReadOnly = domain.isReadOnly || cloudAccount.apiDnsReadOnly`。凡任一层级锁定，后端强制拒绝所有线上 DNS 写操作（新增/修改/启停/删除），仅允许查看与公网探活。
- **跨域名篡改防护与全量快照审计**：修改/启停/删除 DNS 记录前，服务端先回查该 `recordId` 归属域名，若与目标域名不一致返回 `403` 拦截；所有 DNS 变更均将 `subject / domain / recordId / before / after` 写入 `AssetAuditLog`（`targetType = 'DNS_RECORD'`）。
- **支持 10 种记录类型与公网探活**：支持 `A / CNAME / AAAA / TXT / MX / NS / SRV / CAA / REDIRECT_URL / FORWARD_URL`；查询记录时自动将 `A` 记录 IP 与台账 `asset_servers` 匹配出 `matchedServer`；支持公网 NS 归属实时校验（`MATCH / MISMATCH / UNCONFIGURED / ERROR`）与单条记录公网生效探活（`MATCHED / MISMATCH / NOT_FOUND / UNSUPPORTED / ERROR` 及耗时）。

### 5.5 服务器在线 SSH 日志中心安全机制
- **凭据优先级**：`个人加密 SSH 凭据 (PERSONAL)` > `管理员托管主机 SSH 凭据 (SERVER)` > `未配置 (NONE，引导用户录入个人凭据)`；保存个人凭据前必须先执行真实 SSH 登录验证通过才加密落库；废弃服务器禁止查看日志。
- **网络自动择优**：若服务器配置了与公网不同的 `internalIp`，先以 `4s` 超时尝试连接内网 IP，仅在网络/超时错误时回退公网 IP（`10s` 超时），认证失败不静默回退。
- **严格防命令注入**：
  - Docker 容器名严格校验 `/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/`；
  - 日志文件路径严格校验绝对路径正则、禁止 `..` 路径穿越且仅允许 `.log / .out / .txt`（含轮转数字后缀）；
  - 所有命令参数经过 `shellQuote` 安全转义；Tail 限制 `10~2000` 行与 `1.5MB` 单次输出上限；SSE 实时流限制 `10~1000` 初始行、每 15 秒心跳保活、单次连接最长 `15 分钟`自动断开释放 SSH 通道。
- **自动日志源发现**：一键探测主机运行/停止的 Docker 容器，以及从运行中 Java `-jar` 进程目录与常见目录（`/data/java-project/*/logs`、`/root/logs`、`/www/wwwlogs`）自动发现最新日志目录与文件。

### 5.6 Excel 导入解析与导出规则
- **解析容错（`modules/assets/importer.ts`）**：统一提取单元格，自动处理公式 `{ formula, result }`、超链接 `{ text, hyperlink }`（URL 字段优先取 `http(s)://` 链接，账号类字段取 `text` 且**严禁保留 `mailto:` 前缀**）、富文本 `richText`、纯数字手机号转无小数字符串，以及将 `/`、`-`、`无`、空串归一化为 `null`。
- **安全预览与事务提交**：`preview` 阶段校验格式、比对数据库重复主键（服务器 `ip`、服务 `(hostIp, port)`、小程序 `appId`、云账号 `(provider, account)`）、项目列有值时按项目名精确匹配，未填写时在描述中查找已有项目名，并将加密后的解析对象暂存服务端内存 Map（**TTL 15 分钟**，按用户覆盖刷新），仅向前端返回 `previewToken` 与脱敏预览行；`commit` 阶段在 `Serializable` 事务中按 `云账号 → 服务器 → 服务（自动按 IP 关联 serverId）→ 小程序` 顺序落库。未指定云账号时，按同一厂商及服务器用途中包含的实名主体匹配云账号。导入操作记入 `IMPORT` 审计日志。
- **多 Sheet 规范导出（`modules/assets/exporter.ts`）**：包含「总览」「服务器与面板」「服务与端口」「微信小程序」，存在域名数据时自动输出「域名与解析」Sheet，仅当具备相应权限时输出「云账号」Sheet；到期/年审状态列自动着色（红/黄/绿），表头冻结且列宽自适应。

---

## 6. 完整后端 API 契约（前缀 `/api/assets`）

### 6.1 总览与审计
- `GET /api/assets/summary`（`requireAnyPermission(ASSET_READ_PERMISSIONS)`）：按权限返回 5 类资产汇总与预警计数。
- `GET /api/assets/audit-logs`（`asset:audit:view`）：按 `targetType`（7 种枚举）、`action` 分页查询审计轨迹（默认 `pageSize=30`，上限 `100`）。

### 6.2 服务器与面板 & 在线日志
- `GET /api/assets/servers`（`asset:server:view` 或 `asset:service:manage`）：支持 `keyword`（名称/公网IP/内网IP/用途）、`env`、`provider`、`panelType`、`status`、`projectId`、`onlyWarning` 筛选。
- `GET /api/assets/servers/:id/detail`（`asset:server:view`）：返回服务器详情及按端口升序排列的已部署 `services`。
- `POST /api/assets/servers` / `PATCH /api/assets/servers/:id` / `DELETE /api/assets/servers/:id`（`asset:server:manage`）。
- `POST /api/assets/servers/:id/reveal`（`asset:server:view` + `asset:secret:reveal`）：Body `{ field: 'sshPassword' | 'panelPassword', action?: 'VIEW' | 'COPY' }`。
- **在线 SSH 日志（全部需 `asset:server:logs`）**：
  - `GET /api/assets/servers/:id/logs/credential`：查询当前用户对该主机的 SSH 凭据状态与生效来源；
  - `PUT /api/assets/servers/:id/logs/credential`：验证并加密保存个人 SSH 凭据（写 `SAVE_SSH_CREDENTIAL` 审计）；
  - `DELETE /api/assets/servers/:id/logs/credential`：清除个人 SSH 凭据（写 `DELETE_SSH_CREDENTIAL` 审计）；
  - `GET /api/assets/servers/:id/logs/sources`：自动探测 Docker 容器与日志目录/文件（写 `DISCOVER_LOGS` 审计）；
  - `POST /api/assets/servers/:id/logs/tail`：按 `sourceType`、`target`、`lines`、`keyword` 拉取日志尾部（写 `VIEW_LOGS` 审计）；
  - `GET /api/assets/servers/:id/logs/stream`：开启 SSE 实时日志流（`event: status | log | ping | error`，写 `STREAM_LOGS` 审计）。

### 6.3 服务与端口
- `GET /api/assets/services`（`asset:service:view`）：支持 `keyword`、`env`、`hostIp`、`serverId`、`redisHost`、`projectId` 筛选。
- `GET /api/assets/services/redis-map`（`asset:service:view`）：返回按 `redisHost` 分组的 `DB 0~15`（及 `>15` 动态扩展）槽位分布（`FREE / SINGLE / SHARED`）。
- `POST /api/assets/services` / `PATCH /api/assets/services/:id`（`asset:service:manage`）：端口防撞与宿主机双向联动。
- `DELETE /api/assets/services/:id`（`asset:service:delete`）。

### 6.4 微信小程序
- `GET /api/assets/mini-programs`（`asset:miniprogram:view`）：支持 `keyword`、`projectId`、`urgency`，默认逾期/临期置顶按年审日期升序（空值置尾）。
- `POST /api/assets/mini-programs` / `PATCH /api/assets/mini-programs/:id` / `DELETE /api/assets/mini-programs/:id`（`asset:miniprogram:manage`）。
- `POST /api/assets/mini-programs/:id/complete-review`（`asset:miniprogram:manage`）：Body `{ nextReviewDate? }`，未传时基于原到期日与今日较晚者顺延 `+1 年` 并写 `COMPLETE_REVIEW` 审计。
- `POST /api/assets/mini-programs/:id/reveal`（`asset:miniprogram:view` + `asset:secret:reveal`）：Body `{ action?: 'VIEW' | 'COPY' }`。

### 6.5 域名与阿里云 DNS 解析
- `GET /api/assets/domains/accounts`（`asset:domain:view`）：返回阿里云主体摘要列表（严格不含登录账号与密钥）及手工登记域名数。
- `GET /api/assets/domains`（`asset:domain:view`）：支持 `keyword`、`cloudAccountId`（数字 ID 或 `'MANUAL'`）、`projectId`（匹配多对多项目）、`source`、`syncStatus`、`onlyWarning`，按活跃态→预警紧急度→剩余天数→域名升序排列。
- `POST /api/assets/domains` / `PATCH /api/assets/domains/:id` / `DELETE /api/assets/domains/:id`（`asset:domain:manage`）：手工登记、维护多项目关联/备注/到期日/单域名只读锁、移除本地台账（不影响阿里云端）。
- `POST /api/assets/domains/sync`（`asset:domain:manage`）：Body `{ cloudAccountId? }`，全主体或单主体同步阿里云域名并写 `SYNC` 审计。
- `POST /api/assets/domains/:id/check-ns`（`asset:domain:view`）：公网 NS 归属实时校验。
- `POST /api/assets/domains/:id/probe-record`（`asset:domain:view`）：单条 DNS 解析公网生效探活。
- `GET /api/assets/domains/:id/records`（`asset:domain:view`）：实时拉取阿里云解析记录并匹配台账服务器、顺带刷新本地 `recordCount`。
- `POST /api/assets/domains/:id/records` / `PATCH /api/assets/domains/:id/records/:recordId` / `PATCH /api/assets/domains/:id/records/:recordId/status` / `DELETE /api/assets/domains/:id/records/:recordId`（`asset:dns:manage`，受双重只读锁与防跨域名篡改保护）。

### 6.6 云账号与 OpenAPI
- `GET /api/assets/cloud-accounts`（`asset:cloud_account:view`）：支持 `keyword`、`provider`，返回 `serverCount`、`domainCount` 及凭据/API 掩码状态。
- `POST /api/assets/cloud-accounts` / `PATCH /api/assets/cloud-accounts/:id` / `DELETE /api/assets/cloud-accounts/:id`（`asset:cloud_account:manage`）。
- `POST /api/assets/cloud-accounts/:id/reveal`（`asset:cloud_account:view` + `asset:secret:reveal`）。
- `GET /api/assets/cloud-accounts/aliyun-policy`（`asset:cloud_account:manage`）：获取阿里云最小权限 RAM 策略 JSON。
- `PATCH /api/assets/cloud-accounts/:id/api-config`（`asset:cloud_account:manage`）：配置/清空 RAM AccessKey 与主体级 DNS 只读锁（写 `CONFIG_API` 审计）。
- `POST /api/assets/cloud-accounts/:id/test-api`（`asset:cloud_account:manage`）：测试阿里云 DNS 与域名列表 API 连通性。

### 6.7 台账 Excel 导入导出
- `POST /api/assets/excel/import/preview`（`asset:import`，`multipart` `.xlsx`）：解析 4 类台账并返回脱敏预览与 15 分钟 `previewToken`。
- `POST /api/assets/excel/import/commit`（`asset:import`）：Body `{ previewToken, conflictStrategy: 'skip' | 'overwrite' }`。
- `GET /api/assets/excel/export`（`asset:export`；`mode=full` 额外强制校验 `asset:export_full`）：下载 `assets-masked.xlsx` 或 `assets-full.xlsx`。

---

## 7. 前端页面与核心组件清单

### 7.1 五个业务视图页面（`apps/web/src/views/assets/`）
1. **`AssetsServersView.vue`（`/assets/servers`）**：支持多维筛选、一键复制 `ssh user@ip [-p port]` 命令、点击服务数滑出主机详情抽屉（含其下全部服务与快捷新增服务入口）、一键打开「在线日志」抽屉（`ServerLogDrawer`）、到期预警徽标与 `SecretCell` 凭据解密。
2. **`AssetsServicesView.vue`（`/assets/services`）**：突出「Redis 槽位图」与「新增服务」入口；端口等宽徽标一键复制；同主机共享 Redis DB 标注 `共享` 轻标签；端口冲突错误表单内清晰提示冲突服务名。
3. **`AssetsMiniProgramsView.vue`（`/assets/miniprograms`）**：按年审紧急度置顶展示，支持「完成年审」确认框（默认顺延 1 年可微调日期）与 `AppSecret` 揭露审计。
4. **`AssetsDomainsView.vue`（`/assets/domains`）**：顶部按云主体/手工登记快速切换 Tab，支持一键同步全部或单个阿里云主体并弹出同步汇总弹窗；多项目彩色标签展示（超 4 个折叠悬停展示）、单行实时 NS 归属检测、只读锁状态标识，点击域名打开「DNS 解析抽屉」（`DomainDnsDrawer`）。
5. **`AssetsCloudAccountsView.vue`（`/assets/cloud-accounts`）**：展示云厂商、实名主体、控制台直达入口、登录凭据（`SecretCell`）、阿里云 OpenAPI 状态与上次同步时间、一键同步域名与跳转该主体域名列表、旗下主机数。

### 7.2 通用资产组件（`apps/web/src/components/assets/`）
- `AssetsHeaderBar.vue`：统一页头、可点击预警筛选状态胶囊、导入/导出/审计/刷新动作条；
- `AssetList.vue` / `AssetEditDialog.vue` / `fields.ts` / `ui.ts`：通用资产列表骨架、表单编辑面板与配色/字段元数据；
- `SecretCell.vue`：安全凭据单元格（未录入 / 无 `asset:secret:reveal` 时只读掩码 / 有权限时支持点击复制或查看明文并 10 秒自动隐藏）；
- `CopyValue.vue` / `ExpiryBadge.vue`：等宽一键复制值组件、统一到期倒计时色标徽标；
- `RedisSlotDrawer.vue`：按 `redisHost` 切换的 `4×4`（`DB 0~15`）槽位全景网格，点击空闲槽位直接唤起新增服务并预填 Redis 主机与 DB 号；
- `ServerLogDrawer.vue`：服务器在线 SSH 日志抽屉（个人凭据配置/清除、容器与日志文件树选择、行数/关键字 Tail、SSE 实时跟踪启停与自动滚动）；
- `DomainDnsDrawer.vue` / `DnsRecordDialog.vue` / `DomainEditDialog.vue`：线上 DNS 记录实时列表（含 `A` 记录匹配服务器跳转/展示、单条解析公网生效探活、记录增改启停删）及本地域名多项目/只读锁编辑面板；
- `CloudAccountApiDialog.vue`：阿里云 RAM AccessKey 配置、最小权限策略一键复制与在线连通性测试抽屉；
- `AssetExcelImportDialog.vue`：3 步 Excel 导入向导（上传 → 4 Tab 脱敏预览与冲突策略 → 提交结果汇总）；
- `AssetAuditDrawer.vue`：按 7 类目标类型与动作筛选的分页审计抽屉，高敏操作（`REVEAL_SECRET`、`COPY_SECRET`、`EXPORT_FULL`、DNS 变更、SSH 日志）高亮标识。

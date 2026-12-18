# GridFlow · 格流（研发项目管理工作台）— 产品需求规格说明书（PRD）

> **文档状态**：按当前实现整理
>
> **专题文档**：资源台账模块详细规格见 [docs/PRD-assets-ledger.md](./PRD-assets-ledger.md)
>
> **技术栈**：`pnpm` Monorepo（Node.js ≥ 20）｜前端 `Vue 3 + TypeScript + Vite + Element Plus + UnoCSS + Pinia + ECharts`｜后端 `Node.js + TypeScript + Fastify 5 + Zod + Prisma 6`｜数据库 `MySQL 5.7+ / 8.0+`

---

## 1. 背景、演进与产品定位

### 1.1 起源痛点
项目最初旨在彻底替代团队基于钉钉在线表格的双周迭代排期模式，解决以下痛点：
1. **跨月断层与手工结转繁琐**：每月新建文件导致交付轨迹割裂，未完成事项需人工跨 Sheet / 跨文件搬运；
2. **表格公式与合并单元格易损**：依赖 `RANDBETWEEN` / `VLOOKUP` 与合并单元格，插行极易错位；
3. **重型研发工具维护成本高**：传统工具增改需求频繁弹窗填大表单，远不如在线表格直接原地编辑高效；
4. **跨环节协同割裂**：客户反馈分散在微信群与腾讯文档、代码与发版在云效、服务器/端口/域名/小程序凭据在离线 Excel、客户使用手册与发版说明缺乏统一对外门户。

### 1.2 当前产品全景与 9 大核心域

GridFlow · 格流 已演进为面向研发与交付团队的一体化协同工作台，覆盖以下 9 大业务板块：

| 业务域 | 核心目标 | 已落地功能范围 |
| :--- | :--- | :--- |
| **1. 双视角工作台** | 登录后首屏总览，按角色提供全局驾驶舱或个人研发工作台 | 超级管理员专属「管理全局视角」与全员可用「个人研发视角」双模式切换、当前迭代态势、常用入口与研发交付快轨、待办/风险任务卡、客户反馈关注、项目进度、成员负载、资源到期雷达、最近动态流 |
| **2. 项目管理与迭代排期** | **Grid-first 类在线表格体验**，闭环管理待办池与双周迭代 | 零弹窗原地增改/粘贴建行、多级分组折叠、需求富媒体（截图 + 12 类文档附件上传与免下载预览）、产品待办池、双周迭代三视角（表格/状态看板/成员负载）、迭代管理与一键结转归档快照、全量需求列表、ECharts 迭代统计、Excel 幂等导入与标准 Excel / 日报周报 Markdown 导出 |
| **3. 客户反馈本与对外分享** | 统一沉淀客户产线反馈，打通评估、转研发排期、状态自动回传与客户公开进度页 | 多客户产线反馈本、专题页签、8 态闭环、与研发需求多对多关联及**进展状态自动同步**、单条/拆分/批量转研发排期、客户版本发布记录、Excel 与腾讯文档（扫码 OAuth / 手动令牌）单/批量智能导入、免登录客户分享门户（访问码保护、客户在线提单+图文附件、钉钉群机器人通知）、客户同步版/内部完整版双模式导出 |
| **4. 研发交付（阿里云效）** | 直连阿里云效 OpenAPI，工作台内完成代码浏览与服务发布 | 多套云效企业配置与主配置切换、成员个人 PAT 加密绑定（含管理员代绑/解绑）、Codeup 代码组/仓库/分支/提交/MR 浏览、Flow 流水线分组/详情/参数化触发/终止运行/实时步骤日志与主机部署日志；另提供 `pnpm deploy:prod` 生产流水线一键发版 CLI |
| **5. 资源台账** | 结构化托管基础设施、加密凭据、线上 DNS 与实时日志 | 涵盖「服务器与面板」「服务与端口」「微信小程序」「域名与解析」「云账号」5 大子类；含端口冲突防撞、Redis DB 0~15 可视化槽位图、到期自动预警、AES-256-GCM 凭据解密审计、服务器在线 SSH 日志（个人凭据隔离 + 实时 SSE 流）、阿里云多主体域名同步与线上 DNS 管理/探活、Excel 双向导入导出（详见 [PRD-assets-ledger.md](./PRD-assets-ledger.md)） |
| **6. 帮助中心与客户门户** | 统一编写并对外发布产品手册与版本更新日志 | 「客户专版 > 同产线通用基线 > 全局通用」三层内容继承与同 `slug` 覆写机制、多级栏目树拖拽排序、双栏沉浸式 Markdown 编辑器（源码行号双向同步、图片与视频上传、断链检测与一键修复）、发布日志（支持从已上线需求与客户反馈一键拉取亮点候选）、客户站点与专属链接管理、免登录公开门户（全文搜索、更新日志、异步队列 + SSE 推送整本导出 Markdown/PDF） |
| **7. 系统管理与安全审计** | 细粒度 RBAC 权限治理、外部存储集成与全链路安全审计 | 项目与客户线（含钉钉群机器人 Webhook/密钥）、团队成员与多角色绑定（自动推荐用户名、12 位随机临时密码、生效权限溯源）、细粒度 RBAC 角色管理、云效企业配置、华为云 OBS 多配置与签名代理、登录日志与全量写操作日志（180 天自动清理与敏感信息脱敏）、个人设置 |
| **8. 版本发布** | 管理客户端更新 | 应用与版本包管理、发布与客户端更新检查 |
| **9. 产品演示** | 提供统一演示目录 | 产品配置、口令解锁、健康检查与审计 |

---

## 2. 身份认证、安全防线与 RBAC 权限体系

### 2.1 账号认证与登录安全
- **JWT 鉴权**：登录签发 JWT（默认有效期 `7d`，可由 `JWT_EXPIRES_IN` 配置）；JWT 载荷仅携带兼容基础字段，**每次请求的账号启停状态与有效权限均由服务端实时从数据库解析并缓存 30 秒**（角色或用户变更时立即失效缓存），停用账号立刻返回 `401` 并强制退出。
- **滑块拼图人机验证**：
  - 服务端生成真栅格 PNG 背景与拼图缺口，校验落点容差与拖拽行为轨迹，验证通过后下发一次性 `captchaToken` 并在 `/api/auth/login` 查库前原子消费，防止绕过与重放；
  - **生产环境（`NODE_ENV=production`）代码级强制锁定开启**，忽略任何关闭环境变量；非生产环境默认开启，可通过 `LOGIN_CAPTCHA_ENABLED=false` 临时关闭便于本地调试。
- **防暴破限流与锁定**：
  - **单 IP 频率限制**：登录默认每分钟最多 `20` 次（`LOGIN_IP_MAX_PER_MINUTE`），获取/校验验证码默认每分钟最多 `30` 次（`CAPTCHA_IP_MAX_PER_MINUTE`），超限返回 `429` 与 `Retry-After`；
  - **同账号连续失败锁定**：同账号在 `15` 分钟窗口内连续密码/账号错误达 `5` 次（`LOGIN_LOCKOUT_MAX_ATTEMPTS`），自动触发 `15` 分钟冷却锁定（`LOGIN_LOCKOUT_DURATION_MINUTES`），成功登录后清零；
  - 部署在反向代理后时通过 `TRUST_PROXY=true` 解析真实客户端 IP。
- **账号密码安全**：管理员新建成员或重置密码时若留空密码，系统自动生成 **12 位高强度随机临时密码**，不再回退弱默认密码。

### 2.2 细粒度 RBAC 权限模型
权限注册表前后端唯一权威源为 [packages/shared/src/permissions.ts](../packages/shared/src/permissions.ts)，共定义 **8 大权限域、61 个细粒度权限码**：
- **多角色并集**：单用户可绑定多个角色（`user_roles`），最终生效权限取所绑定角色的并集，并支持在成员管理页排查每项权限的角色来源；
- **超级管理员判定**：不再依赖历史 `users.role` 枚举（仅作兼容字段保留），而以用户是否绑定 `isSuperAdmin = true` 的角色为准；超级管理员自动拥有当前及未来新增的全部权限；
- **前置依赖联动**：在角色配置中勾选子权限时自动补全其 `dependsOn` 前置权限（如勾选 `work_item:manage_all` 自动补全 `work_item:write`），取消前置权限时自动级联取消下级依赖权限；
- **前后端双重校验**：后端路由通过 `requirePermission` / `requireAnyPermission` / `requireAllPermissions` 强制拦截；前端路由守卫（`meta.permission`）、侧边栏菜单、命令面板及页内按钮显隐消费同一份权限码。

#### 预置角色模板（共 5 个）

| 角色代码 | 名称 | 类型 | 定位说明 |
| :--- | :--- | :--- | :--- |
| `SUPER_ADMIN` | 超级管理员 | 内置系统角色（`isSuperAdmin`） | 系统最高权限，自动拥有全部功能与数据权限，不可删除 |
| `MEMBER` | 研发成员 | 内置系统角色 | 默认研发协作角色：可维护本人需求、参与云效代码与部署、登记反馈与导出、查看常规资源台账/在线日志/操作 DNS、维护帮助文档与发布日志、查看应用版本和演示门户 |
| `PM` | 项目/产品经理 | 首次初始化预置模板（可调整/删除） | 具备全局需求管理、迭代管理、排期导入导出、客户反馈评审/转研发/分享/发版、管理帮助中心、应用版本、演示门户和项目字典 |
| `OPS` | 运维人员 | 首次初始化预置模板（可调整/删除） | 具备资源台账全权（含云账号、凭据解密、DNS、SSH 日志、完整导出与审计）、云效部署触发、应用版本管理、演示门户查看、OBS 配置与登录/操作日志查看 |
| `VIEWER` | 只读访客 | 首次初始化预置模板（可调整/删除） | 仅可浏览项目管理各视图、客户反馈、帮助中心、演示门户及基础导出，无写操作与运维台账权限 |

#### 8 大域 61 个权限码总览

| 权限域 | 权限码数量 | 包含权限码 |
| :--- | :---: | :--- |
| **项目管理** | 10 | 页面查看：`project:sprints:view`、`project:backlog:view`、`project:requirements:view`、`project:sprint_manage:view`、`project:analytics:view`<br>操作管理：`work_item:write`、`work_item:manage_all`、`work_item:import`、`work_item:export`、`sprint:manage` |
| **客户反馈** | 13 | 协作：`feedback:view`、`feedback:submit`、`feedback:review`、`feedback:convert`、`feedback:delete`<br>产线与交付：`feedback:board:manage`、`feedback:board:delete`、`feedback:share:manage`、`feedback:release:manage`<br>导入导出：`feedback:import`、`feedback:tencent_docs:auth`、`feedback:export`、`feedback:export_internal` |
| **研发交付** | 3 | `devops:repo:view`、`devops:deploy:view`、`devops:deploy:trigger`（高危） |
| **资源台账** | 18 | 服务器：`asset:server:view`、`asset:server:manage`、`asset:server:logs`<br>服务：`asset:service:view`、`asset:service:manage`、`asset:service:delete`<br>小程序：`asset:miniprogram:view`、`asset:miniprogram:manage`<br>域名/DNS：`asset:domain:view`、`asset:domain:manage`、`asset:dns:manage`<br>云账号/安全：`asset:cloud_account:view`、`asset:cloud_account:manage`、`asset:secret:reveal`、`asset:import`、`asset:export`、`asset:export_full`、`asset:audit:view` |
| **帮助中心** | 6 | `help:doc:view`、`help:doc:manage`、`help:release:view`、`help:release:manage`、`help:site:view`、`help:site:manage` |
| **版本发布** | 2 | `release:app:view`、`release:app:manage` |
| **产品演示** | 2 | `demo:portal:view`、`demo:portal:manage` |
| **系统管理** | 7 | `system:project:manage`、`system:user:view`、`system:user:manage`、`system:role:manage`、`system:yunxiao:manage`、`system:storage:manage`、`system:log:view` |

> **共享基础读接口说明**：工作台聚合（`/api/workbench/overview`，按用户能力裁剪返回模块）、项目字典列表、团队成员基础列表、迭代列表、OBS 上传启用状态、个人设置等接口仅要求已登录（`authenticate`），敏感字段按具体权限码动态脱敏。

### 2.3 核心数据级权限边界

1. **研发需求（`WorkItem`）**（前后端共用规则，见 [packages/shared/src/index.ts](../packages/shared/src/index.ts)）：
   - 具备任意需求读权限即可透明查看全团队需求；
   - 无 `work_item:manage_all` 时（仅持 `work_item:write`）：
     - **新增**：负责人仅可设为本人或留空；不可向 `CLOSED`（已归档）迭代新增；
     - **编辑/排序**：仅可修改**未归档迭代**中由自己负责、或未分配且由本人创建的需求；不可转派给他人，清空负责人仅限本人创建条目；
     - **删除**：仅可删除未归档迭代中由本人创建且未指派给他人的需求；
   - 具备 `work_item:manage_all` 时可跨成员编辑/转派/删除，并支持对已归档迭代条目进行兜底修正；服务端在更新、删除、批量更新及排期变更时均在事务内加行锁复核迭代归档状态。
2. **客户反馈（`CustomerFeedbackItem`）**：
   - `feedback:review`：可评审与修改状态、优先级、类型、排期提示、评估人天、对外客户答复及批量更新；
   - 仅有 `feedback:submit` 时：可新增/粘贴录入反馈、随时补充内部研发备注，以及修改/删除**本人创建且仍处于 `PENDING`（待确认）的草稿**；触碰评审字段或非本人/已确认条目返回 `403`；
   - 删除任意反馈需 `feedback:delete`；转研发/关联需求需 `feedback:convert`；删除客户产线需 `feedback:board:delete`（级联删除产线下反馈与发版记录，但不影响已转入研发需求）；
   - 导出默认输出隐藏内部备注的客户同步版（`feedback:export`），导出含内部评估与研发排期的完整版需叠加 `feedback:export_internal`。
3. **工作台视角（`Workbench`）**：
   - 管理员视角（`admin`）仅对超级管理员开放，普通成员强行请求仍按 `member` 研发视角返回；超级管理员可在两视角间自由切换并持久化偏好。
4. **资源台账凭据与在线日志**：
   - 列表与详情默认仅返回密码存在标记与脱敏掩码；解密查看/复制需同时满足「对应资产 `:view` + `asset:secret:reveal`」（`requireAllPermissions`）并强制记入 `AssetAuditLog` 与 `OperationLog`；
   - 云账号列表、详情及服务器关联的云账号信息仅对持 `asset:cloud_account:view` 者返回；
   - 个人 SSH 凭据按 `userId + serverId` 严格隔离，仅本人可读写删除；完整明文导出需 `asset:export_full`。
5. **公开免登录门户**：
   - 客户反馈分享页（`/share/feedback/:token`）与帮助中心公开门户（`/r/:token`）均通过不可猜测的强随机 Token 访问，严格使用公开 DTO 白名单，绝不返回内部备注、成员账号、研发排期与草稿/归档内容。

---

## 3. 核心业务模块规格

### 3.1 双视角工作台（`/workbench`）
作为已登录用户的默认落地首页，采用分带等高布局，聚合跨模块实时态势：
- **顶部态势条**：问候语、日期、当前活跃迭代名称/起止与倒计时、一键刷新、快速导出日报/周报、视角切换器（仅超级管理员可见）。
- **常用入口与研发交付快轨**：前置展示高频页面入口（按权限过滤），并将云效绑定状态、代码库与部署快轨合一呈现，未绑定时一键唤起个人 PAT 绑定向导。
- **核心业务卡片（按视角与权限动态编排）**：
  - **研发视角**：我的当前迭代指标（总数、已完成/已上线、进行中、待上线、延期项、P0 缺陷）、我的待办与我创建的事项、研发交付/风险预警、客户反馈待关注项、所属项目进度、最近动态；
  - **管理员视角**：全局迭代交付健康度（未分配、P0 未闭环、延期结转、待上线）、团队风险/待上线/未分配任务卡、成员当前迭代负载分布、各项目完成进度条、客户反馈待确认与已确认未转研发池、资源台账到期预警雷达（服务器/域名/小程序）、全团队最近动态。

---

### 3.2 项目管理与双周迭代排期

#### 3.2.1 核心字段与状态联动

| 字段 | 类型 | 必填 | 规则说明 |
| :--- | :--- | :---: | :--- |
| **项目** | 单选标签 | 是 | 关联 `projects` 字典（区分 `PRODUCT` 标准产品与 `CUSTOMER` 客户交付线，带色标与排序） |
| **功能模块** | 可输可选联想 | 否 | 按所选项目自动联想历史模块名，可直接输入新模块名 |
| **编号 (`code`)** | 系统批量分配 | 是 | 规则：`REQ`（需求）、`BUG`（缺陷）、`OTH`（调研/其他），格式 `{前缀}-{YYYYMMDD}-{6位码}`，全局唯一；历史导入保留原编号 |
| **类型 (`type`)** | 枚举 | 是 | `REQ`（需求，默认）/ `BUG`（缺陷）/ `RESEARCH`（调研）/ `OTHER`（其他） |
| **详细描述** | 富媒体多行文本 | 是 | 支持纯文本 + 粘贴/上传截图 + 12 类文档附件混排与免下载预览 |
| **优先级** | 枚举色标 | 是 | `P0`（红）/ `P1`（橙，默认）/ `P2`（蓝） |
| **负责人** | 成员单选 | 否 | 支持姓名/拼音搜索，待办池阶段可留空 |
| **所属迭代** | 迭代单选 | 否 | 空值即在产品待办池（未排期）；选定迭代即排入该 Sprint |
| **完成状态** | 枚举色标 | 是 | `UNSCHEDULED`（未排期）/ `NOT_STARTED`（未开始）/ `IN_PROGRESS`（开发中）/ `INTEGRATING`（联调中）/ `COMPLETED`（已完成）/ `PENDING_RELEASE`（待上线）/ `RELEASED`（已上线） |
| **延期结转标记** | 只读徽标 | - | 自动记录跨迭代结转次数（`延1`、`延2`…） |
| **备注** | 富媒体文本 | 否 | 支持表格内简略展示，右侧详情抽屉内可完整编辑图文附件 |
| **上线版本/时间** | 可选元数据 | 否 | `releaseVersion` / `releasedAt`，配合发版归档 |
| **关联客户反馈** | 只读反向引用 | - | 展示来源客户反馈编号与摘要（`feedbackRefs`），支持点击追溯 |

**状态与排期自动联动规则**：
- 新建于待办池且无迭代时，默认状态为 `未排期`；
- 新建于具体迭代内或将待办排入迭代时，若原状态为 `未排期`，自动流转为 `未开始`；
- 移出迭代退回待办池时，若当前状态为 `未开始`，自动恢复为 `未排期`；
- 任意有效状态允许下拉直接切换，变更自动写入 `work_item_logs` 并触发已关联客户反馈的状态自动联动。

#### 3.2.2 类在线表格体验（`components/grid/`）
- **零弹窗快速建行**：分组尾部及表底常驻 `+ 新增一行`，自动继承当前分组的项目与模块，敲回车连续录入；
- **行内即时编辑**：下拉列（项目、类型、优先级、负责人、迭代、状态）单击即改并乐观更新；文本列双击/回车进入原地编辑，`Cmd/Ctrl+Enter` 或失焦保存，`Esc` 取消；支持键盘方向与 `Tab` 导航；
- **富媒体原地展示与编辑**：单元格内以紧凑徽标展示附图与附件数量，点击图片放大预览、点击文档附件直接弹出免下载预览窗；
- **批量粘贴建行**：支持从钉钉表格、Excel 或纯文本多行粘贴，预览列映射后一键批量创建；
- **智能分组与拖拽排序**：支持不分组 / 按项目分组 / 按项目 → 功能二级分组折叠，支持行拖拽重排（`POST /api/work-items/reorder`）；
- **批量操作与详情抽屉**：勾选多行后底部浮出批量工具条（改状态、负责人、优先级、排期、删除）；右侧抽屉展示完整富媒体描述/备注、关联客户反馈、结转历史与操作轨迹。

#### 3.2.3 多页面与迭代生命周期
- **双周迭代（`/sprints`）**：支持在**表格视图 / 状态看板（6 列拖拽改状态）/ 成员负载视图**间共享筛选条件实时切换；顶部展示当前迭代完成率统计条；
- **产品待办（`/backlog`）**：沉淀未排期与待跟进需求，支持快捷 Tab 切换、批量排入迭代与 Excel 一键导入；
- **迭代管理（`/sprint-manage`）**：分页展示全部迭代台账（按年份/状态筛选与全局汇总指标）；新建迭代自动按双周（14 天）顺延命名与日期；删除迭代支持 3 种明确策略（`block` 阻止删除非空迭代、`unschedule` 退回待办池、`delete_items` 连同需求删除）；
- **迭代一键结转（Carry-over）**：对当前迭代自动列出所有未闭环条目（`未开始 / 开发中 / 联调中 / 待上线`），选择目标迭代（或现场新建下一期）后事务原子执行：写入 `sprint_carry_over_records` 归档快照、更新目标迭代与 `carryOverCount + 1`、原迭代置 `CLOSED`、可选将目标迭代置 `ACTIVE`；
- **需求列表（`/requirements`）**：全量历史需求总台账，支持跨迭代检索与多条件筛选；
- **迭代统计（`/analytics`）**：ECharts 四维图表——当前迭代状态分布环图、按项目进度对比横向柱图、按成员工作负载堆叠柱图、近 6 期跨迭代计划量 vs 交付量趋势折线图。

#### 3.2.4 Excel 幂等导入与多格式导出
- **排期 Excel 导入**：3 步向导（上传 `.xlsx` → 自动还原合并单元格、跨 Sheet 按 ID 聚合、清洗 `@成员` 姓名并可视化预览与冲突策略选择 → 事务入库并可选为新识别成员批量建号），借助 `importId` + InnoDB 行锁回执保障幂等，防重复提交与载荷篡改；
- **导出标准 Excel**：支持按当前迭代、当前筛选或整月导出规范 `.xlsx`（按项目→功能排序、冻结表头、自适应列宽）；
- **导出日报 / 周报 Markdown**：支持按「项目」或「负责人」分组、按今日/本周/当前迭代范围筛选，生成结构化中文汇报文案并支持面板内微调与一键复制。

---

### 3.3 客户反馈本与对外免登录门户（`/customer-feedback`、`/share/feedback/:token`）

#### 3.3.1 产线反馈本与专题结构
- **客户反馈本（`CustomerFeedbackBoard`）**：按客户或业务线独立建本，配置唯一产线简称 `code`（自动生成展示编号如 `SDYG-001`）、色标、默认研发项目、负责人、关联外部文档链接及**「全部关联需求已上线后自动标记已上线」开关（`autoReleaseOnWorkItemsDone`）**；
- **专题页签（`CustomerFeedbackSection`）**：每个反馈本下可细分多个专题（如不同业务子系统或版本阶段），专题可单独覆盖默认研发项目。

#### 3.3.2 反馈字段、8 态生命周期与研发联动
- **类型**：`REQ`（需求）/ `BUG`（缺陷）/ `OPT`（优化）/ `CONSULT`（咨询）；
- **来源**：`INTERNAL`（内部登记）/ `IMPORT`（表格导入）/ `PUBLIC_FORM`（客户提单）；
- **优先级**：`P0`（高）/ `P1`（中）/ `P2`（低）；
- **8 态流转**：`PENDING`（待确认）→ `CONFIRMED`（已确认）→ `SCHEDULED`（已排期）→ `IN_PROGRESS`（处理中）→ `COMPLETED`（已完成）→ `RELEASED`（已上线）；另设终态 `DEFERRED`（暂缓处理）、`REJECTED`（不处理）；
- **转研发需求与多对多关联**：
  - 支持单条直接转入或**一条客户反馈拆分为多条研发需求**，也支持多条反馈批量转入待办池或指定未归档迭代；转入时**自动无损携带原始正文、截图与文档附件**；
  - 支持将反馈与已有研发需求建立或取消关联（`feedback_work_item_links`）。
- **退回客户反馈池**：已上线需求不可退回。通过权限校验后，由反馈直接生成的需求会被删除，事后关联的独立需求只解除关联。系统记录操作并根据剩余关联重算反馈状态。
- **状态自动联动规则（`modules/feedback/sync.ts`）**：当反馈启用 `autoSyncStatus` 且当前不处于人工终态（`RELEASED / DEFERRED / REJECTED`）时，关联研发需求任意状态或排期变更都会实时重算反馈状态并写入 `customer_feedback_logs`：
  1. 全部关联需求为 `RELEASED`：若产线开启 `autoReleaseOnWorkItemsDone` 则自动置为 `RELEASED`（写入 `closedAt`），否则置为 `COMPLETED`；
  2. 全部关联需求处于 `COMPLETED / PENDING_RELEASE / RELEASED`：置为 `COMPLETED`；
  3. 存在任意关联需求处于 `IN_PROGRESS / INTEGRATING / COMPLETED / PENDING_RELEASE / RELEASED`：置为 `IN_PROGRESS`；
  4. 存在任意关联需求已排入迭代或处于 `NOT_STARTED`：置为 `SCHEDULED`；
  5. 仅关联了未排期需求：保持 `CONFIRMED`；
  6. **防卡死自动回退**：当最后一条关联需求被解绑或删除且反馈停留在研发推进态（`SCHEDULED / IN_PROGRESS / COMPLETED`）时，自动回退为 `CONFIRMED`。

#### 3.3.3 客户版本发布与导入导出
- **客户版本发布（`CustomerRelease`）**：维护版本号、发版日期与更新摘要；发布时可批量勾选已完成反馈自动归属该版本并置为 `RELEASED`，实时同步展示至客户分享门户；
- **Excel 与腾讯文档智能导入**：
  - 支持上传 `.xlsx` 或粘贴单个/多个腾讯文档链接智能识别反馈 Sheet 与发版日志 Sheet、自动映射表头列、去重预览后单事务提交（均支持 `importId` 幂等防重）；
  - 腾讯文档支持**微信/QQ 扫码 OAuth 授权**与手动配置/解绑团队共享访问令牌；批量多文档导入支持自动匹配已有产线或一键新建产线（新建产线需同时具备 `feedback:board:manage`）；
- **双模式导出**：`customer` 模式导出隐藏内部备注与排期细节的客户同步版 Excel；`internal` 模式导出含内部备注、评估人天与关联研发需求明细的内部完整版 Excel。

#### 3.3.4 对外客户分享门户与钉钉通知
- 每个反馈本可独立控制 `shareEnabled`（分享开关）、`shareToken`（随机分享 Token，支持随时重置）、`sharePasscode`（可选访问码，仅持分享管理权者可见）以及 `allowPublicSubmit`（允许客户在线提单）；
- 客户通过 `/share/feedback/:token` 免登录即可查看各专题反馈实时进度、对外答复、版本发版日志，开启在线提单后可提交新反馈并上传截图与文档附件；
- 内部备注附件使用私有存储和鉴权代理。对外答复写入时拦截内部附件引用，公开输出时再次脱敏，覆盖纯文本、Markdown 链接和标题。分享页统计与筛选使用一致的状态口径。
- 客户通过公开门户提交反馈后，若该产线或专题绑定了配置有钉钉群机器人 Webhook（可选加签 `dingtalkSecret`）的项目，系统**异步推送 Markdown 新反馈通知到对应钉钉群**（通知失败不阻塞主提单流程）。

---

### 3.4 研发交付 — 阿里云效原生集成（`/code-repos`、`/deployments`）
- **企业配置与个人 PAT 绑定**：
  - 系统支持维护**多套云效企业配置（`YunxiaoEnterpriseConfig`）**并随时切换主配置；
  - 成员在个人设置或引导面板中绑定自己的云效 PAT（通过 `YUNXIAO_TOKEN_SECRET` 派生密钥 AES-256-GCM 加密落库，验证并缓存云效账号信息），有权限的管理员也可在成员管理中代绑/解绑。
- **代码管理（`/code-repos` · Codeup）**：按代码组树浏览仓库、搜索仓库、查看分支（含默认/保护标记）、提交记录与合并请求（MR），支持一键复制克隆地址与跳转云效原页。
- **服务部署（`/deployments` · Flow）**：按流水线分组查看全部流水线与最近运行状态、参数化选择分支/全局参数一键触发部署（需 `devops:deploy:trigger`）、手动终止运行中任务、查看分阶段（Stage/Job）状态与实时日志（同时兼容常规步骤构建日志与主机组部署 VM Deploy 日志，并自动反查操作执行人姓名）。
- **CLI 生产一键部署**：仓库内置 `scripts/deploy-prod.mjs`（`pnpm deploy:prod`），支持通过云效 PAT 或工作台账号触发生产发布流水线并轮询结果。

---

### 3.5 资源台账（`/assets/*`）

资源台账统一管理研发与运维基础设施资产，全部 5 个子页面与完整契约详见专题文档 **[docs/PRD-assets-ledger.md](./PRD-assets-ledger.md)**。核心能力摘要：
1. **服务器与面板（`/assets/servers`）**：维护公网/内网 IP、环境、用途、运行状态、到期倒计时预警、SSH/面板加密凭据与一键复制 SSH 命令；支持抽屉查看主机下部署的全部服务；集成**在线 SSH 日志中心**（个人加密凭据优先、内网 IP 优先连接、Docker 容器与日志文件自动发现、Tail 与 15 分钟 SSE 实时跟踪、全程审计）；
2. **服务与端口（`/assets/services`）**：登记服务端口与 Redis 映射，基于 Serializable 事务执行 `(hostIp, port)` 端口防撞，提供 **Redis DB 0~15 可视化槽位图**（空闲槽位一键新建服务、合法业务共享高亮标识）；
3. **微信小程序（`/assets/miniprograms`）**：托管 AppID、加密 `AppSecret`、管理员信息与年审到期日，逾期/30 天内临期自动置顶标色，支持「一键完成年审（默认顺延 1 年）」；
4. **域名与解析（`/assets/domains`）**：聚合阿里云多主体域名（支持多项目关联、到期预警、主体/单域名双重只读锁），支持实时查询与管理 10 种线上 DNS 记录（自动匹配 `A` 记录对应的台账服务器），提供公网 NS 归属检测与单条解析生效探活；
5. **云账号（`/assets/cloud-accounts`）**：高密级资产，管理各云厂商控制台加密凭据及阿里云 RAM OpenAPI 接入配置（内置最小权限 RAM 策略模板与连通性测试）；
6. **双向 Excel 与审计**：支持 4 类核心台账 Excel 预览与事务导入（15 分钟内存 `previewToken` 避免明文落地）、脱敏版/完整备份版导出（含域名 Sheet），所有变更与明文揭露均写入 `AssetAuditLog` 与 `OperationLog`。

---

### 3.6 帮助中心与客户公开门户（`/help/*`、`/r/:token`）

#### 3.6.1 三层可见性与继承覆写架构
帮助中心通过 `HelpSite`（支持 `isGeneral` 产线通用基线标识）、`HelpDocCategory`（多级父子栏目树）与 `HelpDoc` 实现灵活的「一套通用文档 + 客户差异化定制」模式：
- **三层可见范围**：某客户站点最终可见内容由 `当前客户专版 (SITE)` + `同产线通用基线 (GENERAL)` + `全局通用 (GLOBAL, siteId = null)` 聚合构成；
- **同 `slug` 优先级覆写**：当不同层级存在相同 `slug` 的已发布文档时，按 **当前站点 > 同产线通用基线 > 全局通用** 优先级取最高者（同优先级取最新更新）；
- **自动裁剪与作用域校验**：公开文档树仅输出启用状态栏目与已发布文档，自动裁掉无文档/无有效子栏目的空分支；编辑文档或栏目时自动校验祖先栏目链的作用域合法性，避免跨产线错误挂载。

#### 3.6.2 管理端三大页面与编辑器
- **文档中心（`/help/docs` + 新建/编辑页 `/help/docs/new`、`/help/docs/:id/edit`）**：
  - 左侧多级栏目树支持新增/编辑/启停/删除与拖拽重排；右侧支持按站点（含「模拟客户最终可见」视角）、状态、关键词筛选文档及批量发布/归档/删除；
  - **双栏沉浸式 Markdown 编辑器**：支持源码与渲染区**行号级精准双向同步与光标对齐**、图片上传/粘贴（OBS）、视频上传（支持 OBS 直传预签名或服务端代理）、历史 `.md` 相对链接断链扫描与一键修复；
  - 支持打开**客户视角预览（`/help-preview`）**即时校验对外效果。
- **发布日志（`/help/releases`）**：
  - 维护各站点的版本发布日志（类型 `FEATURE / MAJOR / MINOR / PATCH`，状态 `DRAFT / PUBLISHED / ARCHIVED`）；
  - 产线通用基线站点的发布日志自动向下继承至同产线全部已启用客户专版，并直观展示受影响的客户名单（`sharedAudienceNames`）；
  - 支持智能版本号递增建议，并支持从站点关联项目（`linkedProjectId`）或客户反馈本（`linkedFeedbackBoardId`）一键拉取近期已完成/已上线项作为更新亮点候选。
- **客户站点（`/help/sites`）**：
  - 管理客户站点基本信息、关联项目/反馈本、启停与批量操作、配置公开访问域名（`help_public_base_url`）、复制客户专属门户链接以及高危重置 `shareToken`。

#### 3.6.3 客户公开门户与整本导出（`/r/:token`）
- **免登录阅读体验**：访问 `/r/:token` 自动定位首篇可见文档，可通过 `/r/:token/docs/:slug` 直达文档，支持目录树折叠导航、页面右侧 H2/H3 锚点目录、阅读时长估算、上一篇/下一篇切换、历史 `.md` 相对链接智能兜底跳转；
- **全文检索与更新日志**：顶部搜索弹窗同时检索可见文档（标题/小节/正文高亮定位）与更新日志（`/r/:token/changelog`）；
- **整本导出（Markdown / PDF）**：
  - 支持异步导出任务队列（`/r/:token/export-jobs`，基于数据库原子抢占 worker + SSE 实时进度推送，保留 7 天自动清理）及直接下载端点；
  - PDF 导出通过服务端渲染并内置中文字体支持（运行时镜像已预装字体，可通过 `HELP_PDF_FONT_PATH` 指定仿宋等自定义字体），确保中文排版清晰无乱码。

---

### 3.7 富媒体附件与华为云 OBS 对象存储

- **多配置托管**：`StorageObsConfig` 支持配置多套对象存储并切换主配置，支持启用/停用、目录前缀、自定义域名、ACL（`none` / `public-read`）、访问模式（`public` 公有直链 / `proxy` 私有桶签名代理），AK/SK 采用 AES-256-GCM 密文存储并提供连通性与读写测试。
- **统一富媒体协议**（见 [packages/shared/src/storage.ts](../packages/shared/src/storage.ts)）：
  - 在需求描述/备注、客户反馈内容/答复/内部备注中支持纯文本、图片（`![alt](url)`，单张上限 `10MB`）与文档附件（`[name](url "pm-file|size")`，单文件上限 `20MB`）无损混排，不误伤普通 Markdown 超链接；
  - **12 种文档附件白名单**：`.doc`、`.docx`、`.pdf`、`.md`、`.markdown`、`.txt`、`.xls`、`.xlsx`、`.csv`、`.ppt`、`.pptx`、`.zip`；
  - **强安全校验**：上传时严格执行扩展名白名单 + 文件头魔数（PDF `%PDF-`、ZIP/OOXML `PK`、OLE2/RTF、纯文本零字节检测）校验；代理访问（`/api/storage/obs/file`、`/api/storage/obs/image`）通过 HMAC 签名防越权，且强制下发防 XSS 安全头（文本类强制 `text/plain; charset=utf-8`、规范 UTF-8 `Content-Disposition`）。
- **免下载在线预览**：前端内置 `AttachmentPreviewModal`，无需下载即可在线阅读 `.docx`（`docx-preview` 支持缩放）、`.pdf`（校验交叉引用结构，预览失败可重试）、`.md/.markdown`（渲染/源码双视图）、`.csv`（表格/源码双视图，自动兼容 UTF-8 与 GB18030 编码）、`.xlsx`（可切换工作表）及 `.txt`，全格式均提供一键下载。

---

### 3.8 系统管理与安全审计（`/system/*`）

- **项目与客户线（`/system/projects`）**：维护标准产品与客户交付线名称、分类、色标、排序、归档状态，以及各项目专属钉钉群机器人 Webhook 与加签密钥。
- **团队成员（`/system/users`）**：支持新增/编辑/启停账号、输入姓名自动拼音推荐用户名、多角色分配、留空自动生成 12 位随机临时密码、重置密码、管理员代绑/解绑成员云效 PAT；提供「生效权限抽屉」直观排查成员全部生效权限及对应来源角色。
- **角色与权限（`/system/roles`）**：管理预置与自定义角色，按 8 大权限域树形勾选权限（自动联动前置依赖并标识中/高风险）、恢复预置角色默认权限、管理角色下属成员。
- **云效企业配置（`/system/yunxiao`）**：维护多套云效 OpenAPI 地址、默认组织 ID/名称，支持主配置切换并查看各配置已绑定成员数。
- **对象存储（`/system/storage`）**：维护多套 OBS 存储配置、主配置切换与连通/写入验证。
- **登录与操作日志（`/system/login-logs`）**：
  - 顶部统计卡展示今日登录/活跃去重人数、今日登录失败次数、近 7 天活跃人数、今日操作次数与日志保留天数（默认 `180` 天，服务启动后每 24 小时自动清理过期日志、导入幂等回执与过期帮助导出缓存）；
  - 登录日志区分 `PASSWORD`（密码登录）与 `SESSION_RESUME`（会话续登），精准记录失败原因（`USER_NOT_FOUND` / `WRONG_PASSWORD` / `USER_DISABLED` / `CAPTCHA_FAILED` / `RATE_LIMITED`）、IP 与 UA；
  - 操作日志基于响应后异步钩子 + 路由目录（`operation-catalog.ts`）记录全量写接口及敏感读接口（凭据解密、完整导出、SSH 日志等），摘要自动递归脱敏密码、访问码、Webhook 与令牌。
- **个人设置（`/system/profile`）**：全员可用，维护本人姓名、修改登录密码与绑定/校验/解绑个人云效 PAT。

---

### 3.9 版本发布（`/release/app-updates`）

- 持 `release:app:view` 可查看应用、版本包及客户端接入说明。维护应用、编辑和发布版本包需 `release:app:manage`。普通管理员仅可编辑未发布的草稿包。删除应用前须清理全部版本包。
- 客户端先检查高于当前宿主版本的原生包，同版本优先应用市场（`STORE`）。没有更高原生包时，再匹配高于当前资源版本且兼容宿主的 `WGT` 包。强制更新标志在同阶段的合格版本间汇总。
- 应用市场包必须填写最低宿主版本码。非强制更新可留空跳转链接，强制更新必须提供有效链接。

### 3.10 产品演示（`/demo-portal`、`/demo`）

- 管理页按 `demo:portal:view` 和 `demo:portal:manage` 区分查看与维护，支持配置产品入口、查看健康检查结果与审计记录。
- 访客可直接访问演示目录。内部入口需要口令解锁，修改口令后原解锁会话失效。

---

## 4. 信息架构与全局交互规范

### 4.1 路由与侧边栏导航结构

```mermaid
flowchart LR
    subgraph Public["免登录公开入口"]
        Login["登录页 /login"]
        Demo["演示目录 /demo"]
        PubFB["客户反馈门户 /share/feedback/:token"]
        PubHelp["客户帮助中心 /r/:token (docs / changelog / export-jobs)"]
    end

    subgraph Independent["登录态独立视图"]
        HelpPreview["帮助中心客户视角预览 /help-preview"]
    end

    Login --> Layout["主工作台 MainLayout (可折叠侧边栏 + ⌘K 命令面板)"]
    Layout --> WB["工作台 /workbench (默认首页)"]
    Layout --> G1["项目管理"]
    Layout --> G2["研发交付"]
    Layout --> G3["资源台账"]
    Layout --> G4["帮助中心"]
    Layout --> G6["版本发布"] --> R1["应用热更新 /release/app-updates"]
    Layout --> G7["产品演示"] --> P1["演示门户配置 /demo-portal"]
    G7 --> Demo
    Layout --> G5["系统管理"]

    G1 --> M0["客户反馈 /customer-feedback"]
    G1 --> M1["双周迭代 /sprints"]
    G1 --> M2["产品待办 /backlog"]
    G1 --> M3["迭代管理 /sprint-manage"]
    G1 --> M4["需求列表 /requirements"]
    G1 --> M5["迭代统计 /analytics"]

    G2 --> D1["代码管理 /code-repos"]
    G2 --> D2["服务部署 /deployments"]

    G3 --> A1["服务器与面板 /assets/servers"]
    G3 --> A2["服务与端口 /assets/services"]
    G3 --> A3["微信小程序 /assets/miniprograms"]
    G3 --> A4["域名与解析 /assets/domains"]
    G3 --> A5["云账号 /assets/cloud-accounts"]

    G4 --> H1["文档中心 /help/docs (+ 新建/编辑页)"]
    G4 --> H2["发布日志 /help/releases"]
    G4 --> H3["客户站点 /help/sites"]

    G5 --> S1["项目与客户线 /system/projects"]
    G5 --> S2["团队成员 /system/users"]
    G5 --> S3["角色与权限 /system/roles"]
    G5 --> S4["云效企业配置 /system/yunxiao"]
    G5 --> S5["对象存储 /system/storage"]
    G5 --> S6["登录日志 /system/login-logs"]
    G5 --> S7["个人设置 /system/profile"]
```

> 兼容路由：`/settings?tab=projects|users|roles|yunxiao|obs|profile` 自动按权限重定向至对应 `/system/*` 子页。

### 4.2 全局体验细节
- **抽屉交互**：配置与编辑流程复用 `AppDrawer`，在当前列表上下文中完成操作。
- **快捷键**：`⌘/Ctrl + K` 唤起全局命令面板（快速跳转有权限的任意页面、实时模糊检索研发需求）；`⌘/Ctrl + B` 展开/收起侧边栏（记忆收起与分组折叠状态，窄屏 `< 1080px` 默认收起）。
- **实时状态徽标**：侧边栏自动呈现待确认客户反馈数、服务器/小程序/域名到期预警角标（逾期红 / 临期橙）及云效 PAT 绑定状态点。
- **路由切换与韧性**：鼠标悬停菜单预加载对应异步 chunk；切换路由自动中止上一页在途 GET 请求；发版导致旧 chunk 404 时自动无感刷新一次；非 401 业务错误自动弹出接口中文提示，5xx 附带 `requestId` 追踪号。

---

## 5. MySQL 数据模型全景

当前数据库包含 **39 张业务表（另含 `_app_schema_migrations` 迁移登记表）与 24 个枚举**，权威定义见 [apps/server/prisma/schema.prisma](../apps/server/prisma/schema.prisma)。

### 5.1 核心域关系总览

```mermaid
erDiagram
    users ||--o{ user_roles : "binds"
    roles ||--o{ user_roles : "assigned_to"
    roles ||--o{ role_permissions : "grants"
    users ||--o| user_yunxiao_bindings : "binds_pat"
    users ||--o{ login_logs : "logs"
    users ||--o{ operation_logs : "audits"

    projects ||--o{ work_items : "contains"
    sprints ||--o{ work_items : "schedules"
    users ||--o{ work_items : "owns_or_creates"
    work_items ||--o{ work_item_logs : "tracks"
    work_items ||--o{ sprint_carry_over_records : "carried"
    sprints ||--o{ sprint_carry_over_records : "from_or_to"

    projects ||--o{ customer_feedback_boards : "default_project"
    customer_feedback_boards ||--o{ customer_feedback_sections : "has"
    customer_feedback_boards ||--o{ customer_feedback_items : "contains"
    customer_feedback_boards ||--o{ customer_releases : "publishes"
    customer_feedback_items ||--o{ feedback_work_item_links : "links"
    work_items ||--o{ feedback_work_item_links : "linked_by"
    customer_feedback_items ||--o{ customer_feedback_logs : "tracks"

    asset_cloud_accounts ||--o{ asset_servers : "hosts"
    asset_cloud_accounts ||--o{ asset_domains : "owns"
    asset_servers ||--o{ asset_services : "runs"
    asset_servers ||--o{ user_server_ssh_credentials : "personal_ssh"
    asset_domains ||--o{ asset_domain_projects : "maps"
    projects ||--o{ asset_domain_projects : "mapped_by"
    users ||--o{ asset_audit_logs : "audits"

    app_release_applications ||--o{ app_release_packages : "publishes"
    help_sites ||--o{ help_releases : "publishes"
    help_sites ||--o{ help_doc_categories : "organizes"
    help_sites ||--o{ help_docs : "owns"
    help_doc_categories ||--o{ help_docs : "contains"
    help_sites ||--o{ help_export_jobs : "exports"
```

### 5.2 全部 39 张业务表索引

| 所属域 | 数据表（Model → MySQL 表名） | 核心职责 |
| :--- | :--- | :--- |
| **用户与 RBAC（5）** | `User` (`users`)、`Role` (`roles`)、`RolePermission` (`role_permissions`)、`UserRoleBinding` (`user_roles`)、`SystemSetting` (`system_settings`) | 账号信息、角色与细粒度权限映射、用户多角色绑定、全局运行时配置与导入幂等回执 |
| **项目管理（5）** | `Project` (`projects`)、`Sprint` (`sprints`)、`WorkItem` (`work_items`)、`WorkItemLog` (`work_item_logs`)、`SprintCarryOverRecord` (`sprint_carry_over_records`) | 项目/客户线字典、双周迭代、研发需求台账、变更轨迹、迭代结转归档快照 |
| **客户反馈（6）** | `CustomerFeedbackBoard` (`customer_feedback_boards`)、`CustomerFeedbackSection` (`customer_feedback_sections`)、`CustomerRelease` (`customer_releases`)、`CustomerFeedbackItem` (`customer_feedback_items`)、`FeedbackWorkItemLink` (`feedback_work_item_links`)、`CustomerFeedbackLog` (`customer_feedback_logs`) | 客户产线反馈本、专题页签、版本发版记录、反馈条目、与研发需求多对多关联、流转日志 |
| **资源台账（8）** | `AssetCloudAccount` (`asset_cloud_accounts`)、`AssetServer` (`asset_servers`)、`UserServerSshCredential` (`user_server_ssh_credentials`)、`AssetService` (`asset_services`)、`AssetMiniProgram` (`asset_mini_programs`)、`AssetDomain` (`asset_domains`)、`AssetDomainProject` (`asset_domain_projects`)、`AssetAuditLog` (`asset_audit_logs`) | 云账号与 OpenAPI、服务器与面板、个人加密 SSH 凭据、服务与端口、微信小程序、域名与多项目关联、资源操作审计 |
| **帮助中心（5）** | `HelpSite` (`help_sites`)、`HelpRelease` (`help_releases`)、`HelpDocCategory` (`help_doc_categories`)、`HelpDoc` (`help_docs`)、`HelpExportJob` (`help_export_jobs`) | 客户站点、发布日志、多级文档栏目树、Markdown 帮助文档、异步导出任务队列 |
| **版本发布（2）** | `AppReleaseApplication` (`app_release_applications`)、`AppReleasePackage` (`app_release_packages`) | 应用与版本包 |
| **产品演示（3）** | `DemoPortalProduct` (`demo_portal_products`)、`DemoPortalHealthLog` (`demo_portal_health_logs`)、`DemoPortalAuditLog` (`demo_portal_audit_logs`) | 演示目录、健康检查与操作审计 |
| **外部集成与日志（5）** | `YunxiaoEnterpriseConfig` (`yunxiao_enterprise_configs`)、`UserYunxiaoBinding` (`user_yunxiao_bindings`)、`StorageObsConfig` (`storage_obs_configs`)、`LoginLog` (`login_logs`)、`OperationLog` (`operation_logs`) | 云效多企业配置、成员 PAT 绑定、OBS 多存储配置、登录审计日志、全局写操作与敏感读日志 |

---

## 6. 系统架构、安全与工程运维规范

### 6.1 Monorepo 与部署架构
- **目录结构**：
  - `packages/shared`（`@proj-manager/shared`）：枚举元数据、DTO、RBAC 权限注册表、数据权限规则与富媒体编解码；
  - `apps/server`（`@proj-manager/server`）：Fastify 5 + Prisma 6 + Zod + ESM，17 个显式注册业务模块；
  - `apps/web`（`@proj-manager/web`）：Vue 3 + Vite + Element Plus + UnoCSS + Pinia + ECharts；
  - `scripts/`：生产流水线一键发版脚本 `deploy-prod.mjs` 与宿主机部署脚本 `host-docker-deploy.sh`。
- **单容器交付**：生产环境由后端通过 `@fastify/static` 直接托管 `apps/web/dist`（前端静态资源强缓存，`/api` 外未命中路由回退 `index.html`），监听 `3001` 端口，健康检查端点 `GET /api/health` 同时输出数据库结构自愈摘要。

### 6.2 数据库 Schema 三处同步与启动自愈（强约束）
生产环境不运行 `prisma db push`，而是在服务启动时由 `lib/db-bootstrap.ts`（受 `AUTO_MIGRATE_DDL` 控制，默认开启）获取 MySQL 分布式锁，检查 `information_schema` 并幂等补齐缺失表、列、索引、外键、列类型以及全库表/列中文注释（记录于 `_app_schema_migrations`）。凡新增/变更表结构，必须同步维护三处：
1. `apps/server/prisma/schema.prisma`（生成 Prisma Client）；
2. `apps/server/src/lib/db-migrations.ts`（**仅在末尾追加** `YYYYMMDD_NNN_description` 迁移条目，禁止改动已发布条目；`NOT NULL` 新增列须带 `DEFAULT`）；
3. `apps/server/src/lib/db-comments.ts` 并运行 `pnpm db:comments:generate` 刷新静态 SQL `apps/server/prisma/comments.sql`（受单测强制校验）。

### 6.3 敏感凭据加密与密钥隔离
所有敏感凭据统一使用 AES-256-GCM 密文存储，密钥派生彼此隔离（密钥一旦变更将导致既有密文无法解密，严禁随意修改派生逻辑）：
- **JWT 签名**：`JWT_SECRET`；
- **云效 PAT**：`YUNXIAO_TOKEN_SECRET`（未配置时基于 `JWT_SECRET` 独立派生）；
- **资源台账凭据 / 个人 SSH 凭据 / 阿里云 RAM AccessKey / OBS AK/SK**：`ASSET_SECRET_KEY`（未配置时逐级回退派生）。

### 6.4 质量校验基线
项目无独立 linter，所有版本变更均以以下命令作为强制质量门禁：
- `pnpm typecheck`（按 `shared → server → web` 顺序全量类型检查）；
- `pnpm test`（无库契约与核心单测，覆盖 RBAC、附件校验、滑块验证码、限流防暴破、导入幂等、反馈联动、帮助中心继承/导出、全库表注释同步等）；
- `pnpm test:mysql`（需本地 MySQL，验证事务回滚、行锁与真实 SQL 契约）；
- `pnpm build`（按 `shared → server → web` 顺序构建生产产物）。

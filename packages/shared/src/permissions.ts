/**
 * 统一权限码注册表与 RBAC 类型定义（前后端唯一权威源）
 *
 * 约定：
 * - 页面访问权以 `:view` 结尾（系统管理部分独占配置页直接与 `:manage` 绑定）
 * - 后端路由守卫、前端路由守卫、侧边栏菜单、按钮显隐、角色配置树均直接消费此文件
 */

export const ALL_PERMISSION_CODES = [
  // 1. 项目管理
  'project:sprints:view',
  'project:backlog:view',
  'project:requirements:view',
  'project:sprint_manage:view',
  'project:analytics:view',
  'performance:view_self',
  'work_item:write',
  'work_item:manage_all',
  'work_item:import',
  'work_item:export',
  'weekly:export',
  'sprint:manage',
  'performance:view_self',
  'performance:view_all',
  'performance:manage',
  'performance:export',

  // 2. 客户反馈
  'feedback:view',
  'feedback:submit',
  'feedback:review',
  'feedback:convert',
  'feedback:delete',
  'feedback:board:manage',
  'feedback:board:delete',
  'feedback:share:manage',
  'feedback:release:manage',
  'feedback:import',
  'feedback:tencent_docs:auth',
  'feedback:export',
  'feedback:export_internal',

  // 3. 研发交付（云效）
  'devops:repo:view',
  'devops:repo:manage',
  'devops:deploy:view',
  'devops:deploy:trigger',
  'devops:deploy:manage',

  // 3.5 版本发布（应用热更新）
  'release:app:view',
  'release:app:manage',
  'release:app:lifecycle',

  // 4. 资源台账
  'asset:server:view',
  'asset:server:manage',
  'asset:server:logs',
  'asset:service:view',
  'asset:service:manage',
  'asset:service:delete',
  'asset:database:view',
  'asset:database:production',
  'asset:database:tunnel',
  'asset:database:manage',
  'asset:database:query',
  'asset:database:execute',
  'asset:database:export',
  'asset:miniprogram:view',
  'asset:miniprogram:manage',
  'asset:domain:view',
  'asset:domain:manage',
  'asset:dns:manage',
  'asset:cloud_account:view',
  'asset:cloud_account:manage',
  'asset:secret:reveal',
  'asset:import',
  'asset:export',
  'asset:audit:view',

  // 5. 帮助中心
  'help:doc:view',
  'help:doc:manage',
  'help:release:view',
  'help:release:manage',
  'help:site:view',
  'help:site:manage',

  // 6. 产品演示
  'demo:portal:view',
  'demo:portal:manage',

  // 7. 系统管理
  'system:project:manage',
  'system:user:view',
  'system:user:manage',
  'system:role:manage',
  'system:yunxiao:manage',
  'system:storage:manage',
  'system:model:manage',
  'system:log:view'
] as const

export type PermissionCode = (typeof ALL_PERMISSION_CODES)[number]

export type PermissionDomainKey =
  | 'project'
  | 'feedback'
  | 'devops'
  | 'release'
  | 'assets'
  | 'help'
  | 'demo'
  | 'system'

export type PermissionKind = 'page' | 'action' | 'sensitive'

export type PermissionRisk = 'normal' | 'medium' | 'high'

export interface PermissionDefinition {
  code: PermissionCode
  label: string
  description: string
  kind: PermissionKind
  risk: PermissionRisk
  dependsOn?: PermissionCode[]
}

export interface PermissionModuleGroup {
  key: string
  label: string
  description?: string
  items: PermissionDefinition[]
}

export interface PermissionDomainGroup {
  key: PermissionDomainKey
  label: string
  description: string
  modules: PermissionModuleGroup[]
}

export const PERMISSION_CATALOG: PermissionDomainGroup[] = [
  {
    key: 'project',
    label: '项目管理',
    description: '控制迭代排期、需求池、需求台账、统计分析与排期表导入导出',
    modules: [
      {
        key: 'project-pages',
        label: '视图与页面访问',
        items: [
          {
            code: 'project:sprints:view',
            label: '双周迭代',
            description: '访问「双周迭代」表格、看板与成员负载视图',
            kind: 'page',
            risk: 'normal'
          },
          {
            code: 'project:backlog:view',
            label: '产品待办',
            description: '访问「产品待办」未排期需求池',
            kind: 'page',
            risk: 'normal'
          },
          {
            code: 'project:requirements:view',
            label: '需求列表',
            description: '访问「需求列表」全量历史需求总台账',
            kind: 'page',
            risk: 'normal'
          },
          {
            code: 'project:sprint_manage:view',
            label: '迭代管理',
            description: '访问「迭代管理」迭代台账与进度统计',
            kind: 'page',
            risk: 'normal'
          },
          {
            code: 'project:analytics:view',
            label: '迭代统计',
            description: '访问「迭代统计」完成率与成员负载图表',
            kind: 'page',
            risk: 'normal'
          }
        ]
      },
      {
        key: 'project-work-items',
        label: '需求操作与越权管理',
        items: [
          {
            code: 'work_item:write',
            label: '维护本人需求',
            description: '在活跃迭代中新增/批量新增需求，编辑自己负责或自建未分配需求，删除本人未指派需求',
            kind: 'action',
            risk: 'normal'
          },
          {
            code: 'work_item:manage_all',
            label: '全局需求管理',
            description: '编辑/删除任意成员的需求、将需求指派或转派给他人、操作已归档迭代中的需求',
            kind: 'sensitive',
            risk: 'medium',
            dependsOn: ['work_item:write']
          },
          {
            code: 'sprint:manage',
            label: '迭代生命周期管理',
            description: '新建/编辑/归档/删除迭代，以及执行迭代结转',
            kind: 'action',
            risk: 'medium',
            dependsOn: ['project:sprint_manage:view']
          },
          {
            code: 'work_item:import',
            label: 'Excel 导入排期',
            description: '通过 Excel 模板预览与批量导入需求排期表',
            kind: 'action',
            risk: 'medium'
          },
          {
            code: 'work_item:export',
            label: '导出 Excel 与 Markdown 摘要',
            description: '导出排期 Excel 和日报、周报 Markdown 摘要',
            kind: 'action',
            risk: 'normal'
          },
          {
            code: 'weekly:export',
            label: '导出研发团队周报 PDF',
            description: '在双周迭代生成、预览、编辑和下载团队周报，启用模型后可调用 AI 归纳',
            kind: 'action',
            risk: 'medium',
            dependsOn: ['project:sprints:view']
          }
        ]
      },
      {
        key: 'project-performance',
        label: '月度绩效考核',
        items: [
          {
            code: 'performance:view_self',
            label: '查看个人绩效',
            description: '访问「绩效考核」页，仅查看本人已定稿开放的月度平均分、等级与逐项任务打分凭据（不可见他人数据）',
            kind: 'page',
            risk: 'normal'
          },
          {
            code: 'performance:view_all',
            label: '查看全员绩效',
            description: '查看研发团队全部成员的月度绩效榜单、逐项打分明细与历史趋势',
            kind: 'sensitive',
            risk: 'high'
          },
          {
            code: 'performance:manage',
            label: '绩效考核管理与打分',
            description: '新建月度考核周期、绑定双周迭代、对全员任务细项进行 10 分制打分、定级（A/B/C）、定稿归档与解封',
            kind: 'sensitive',
            risk: 'high',
            dependsOn: ['performance:view_all']
          },
          {
            code: 'performance:export',
            label: '导出全员绩效凭据',
            description: '导出全员月度绩效汇总 Excel 及逐项打分明细',
            kind: 'sensitive',
            risk: 'high',
            dependsOn: ['performance:view_all']
          }
        ]
      }
    ]
  },
  {
    key: 'feedback',
    label: '客户反馈',
    description: '控制客户产线反馈本、内部登记、评审答复、转研发排期、对外分享、版本发布与文档导入导出',
    modules: [
      {
        key: 'feedback-core',
        label: '反馈查看与协作',
        items: [
          {
            code: 'feedback:view',
            label: '查看客户反馈',
            description: '访问「客户反馈」页，查看各客户产线、条目、版本记录与流转日志',
            kind: 'page',
            risk: 'normal'
          },
          {
            code: 'feedback:submit',
            label: '登记反馈与内部备注',
            description: '新增/粘贴批量录入客户反馈、维护内部研发备注，编辑或删除本人待确认草稿',
            kind: 'action',
            risk: 'normal',
            dependsOn: ['feedback:view']
          },
          {
            code: 'feedback:review',
            label: '反馈评审与对外答复',
            description: '确认/暂缓/不处理反馈，调整状态、优先级、类型、排期提示与客户对外答复，批量更新状态',
            kind: 'action',
            risk: 'medium',
            dependsOn: ['feedback:view']
          },
          {
            code: 'feedback:convert',
            label: '转入与关联研发需求',
            description: '将客户反馈单条/拆分或批量转入产品待办与双周迭代，以及关联或取消关联已有研发需求',
            kind: 'sensitive',
            risk: 'medium',
            dependsOn: ['feedback:view']
          },
          {
            code: 'feedback:delete',
            label: '删除反馈条目',
            description: '单条删除任意客户反馈记录或勾选批量删除（不影响已关联的研发需求）',
            kind: 'sensitive',
            risk: 'high',
            dependsOn: ['feedback:view']
          }
        ]
      },
      {
        key: 'feedback-boards-delivery',
        label: '客户产线与对外交付',
        items: [
          {
            code: 'feedback:board:manage',
            label: '维护客户产线与专题',
            description: '新建/编辑/归档与恢复客户产线反馈本、管理专题页签与默认研发项目绑定',
            kind: 'action',
            risk: 'medium',
            dependsOn: ['feedback:view']
          },
          {
            code: 'feedback:board:delete',
            label: '删除客户产线',
            description: '彻底删除客户产线反馈本并级联清除其下全部反馈与发版记录（已转入研发的需求不受影响）',
            kind: 'sensitive',
            risk: 'high',
            dependsOn: ['feedback:board:manage']
          },
          {
            code: 'feedback:share:manage',
            label: '对外免登录分享配置',
            description: '开启/关闭客户分享页、查看与设置访问码、重置随机分享链接、开放客户在线提单',
            kind: 'sensitive',
            risk: 'medium',
            dependsOn: ['feedback:view']
          },
          {
            code: 'feedback:release:manage',
            label: '客户版本发布管理',
            description: '新建/编辑/删除客户版本发布记录，勾选待发版或已上线反馈归档至版本记录并同步客户分享页',
            kind: 'action',
            risk: 'medium',
            dependsOn: ['feedback:view']
          }
        ]
      },
      {
        key: 'feedback-io-integration',
        label: '数据导入导出与文档集成',
        items: [
          {
            code: 'feedback:import',
            label: '导入客户反馈数据',
            description: '通过 Excel 表格或腾讯文档链接智能分析并导入/同步客户反馈（批量新建产线需同时具备产线维护权）',
            kind: 'action',
            risk: 'medium',
            dependsOn: ['feedback:view']
          },
          {
            code: 'feedback:tencent_docs:auth',
            label: '腾讯文档全局授权配置',
            description: '通过微信/QQ 扫码 OAuth 授权或手动配置、解绑全团队共用的腾讯文档访问令牌',
            kind: 'sensitive',
            risk: 'high',
            dependsOn: ['feedback:import']
          },
          {
            code: 'feedback:export',
            label: '导出客户同步版',
            description: '导出隐藏内部研发备注与排期细节的客户同步版 Excel',
            kind: 'action',
            risk: 'normal',
            dependsOn: ['feedback:view']
          },
          {
            code: 'feedback:export_internal',
            label: '导出内部完整版',
            description: '导出包含内部评估/研发备注与关联研发排期的完整版 Excel',
            kind: 'sensitive',
            risk: 'medium',
            dependsOn: ['feedback:export']
          }
        ]
      }
    ]
  },
  {
    key: 'devops',
    label: '研发交付',
    description: '控制云效 Codeup 代码仓库浏览与云效 Flow 服务部署流水线操作',
    modules: [
      {
        key: 'devops-core',
        label: '代码与流水线',
        items: [
          {
            code: 'devops:repo:view',
            label: '代码管理',
            description: '访问「代码管理」页，浏览云效 Codeup 仓库、分支、提交与合并请求',
            kind: 'page',
            risk: 'normal'
          },
          {
            code: 'devops:repo:manage',
            label: '创建代码组与代码库',
            description: '在云效 Codeup 中新建代码组（含子代码组）及新建/导入代码库（仍受本人云效 PAT 权限约束）',
            kind: 'action',
            risk: 'medium',
            dependsOn: ['devops:repo:view']
          },
          {
            code: 'devops:deploy:view',
            label: '服务部署（查看）',
            description: '访问「服务部署」页，查看流水线列表、历史运行记录与构建日志',
            kind: 'page',
            risk: 'normal'
          },
          {
            code: 'devops:deploy:trigger',
            label: '触发/终止部署流水线',
            description: '触发云效 Flow 流水线发版部署或手动终止运行中的流水线',
            kind: 'sensitive',
            risk: 'high',
            dependsOn: ['devops:deploy:view']
          },
          {
            code: 'devops:deploy:manage',
            label: '创建与复制流水线',
            description: '在云效 Flow 中新建流水线或基于现有流水线复制配置并归入分组（仍受本人云效 PAT 权限约束）',
            kind: 'sensitive',
            risk: 'high',
            dependsOn: ['devops:deploy:view']
          }
        ]
      }
    ]
  },
  {
    key: 'release',
    label: '版本发布',
    description: '控制客户端应用台账、WGT 热更新包与整包上传、灰度放量策略与一键回滚',
    modules: [
      {
        key: 'release-app',
        label: '应用热更新',
        items: [
          {
            code: 'release:app:view',
            label: '访问应用热更新',
            description: '访问「版本发布 → 应用热更新」页，查看应用与版本包台账及客户端接入文档',
            kind: 'page',
            risk: 'normal'
          },
          {
            code: 'release:app:manage',
            label: '管理应用与版本包草稿',
            description: '新建/编辑/停用应用、上传 WGT/APK/IPA/HAP 版本包草稿并编辑草稿配置',
            kind: 'sensitive',
            risk: 'medium',
            dependsOn: ['release:app:view']
          },
          {
            code: 'release:app:lifecycle',
            label: '发布、回滚与删除版本包',
            description: '执行版本包正式发布/立即发布、停用、一键回滚、归档、删除、编辑已发布版本包及删除应用',
            kind: 'sensitive',
            risk: 'high',
            dependsOn: ['release:app:view', 'release:app:manage']
          }
        ]
      }
    ]
  },
  {
    key: 'assets',
    label: '资源台账',
    description: '控制服务器、服务端口、小程序、域名解析、云账号以及加密凭据与在线日志',
    modules: [
      {
        key: 'assets-servers',
        label: '服务器与面板',
        items: [
          {
            code: 'asset:server:view',
            label: '查看服务器',
            description: '访问「服务器与面板」页，查看主机 IP、环境与用途（默认隐藏密码明文与云账号）',
            kind: 'page',
            risk: 'normal'
          },
          {
            code: 'asset:server:manage',
            label: '维护服务器',
            description: '新增、编辑、删除服务器记录与运维面板配置',
            kind: 'action',
            risk: 'medium',
            dependsOn: ['asset:server:view']
          },
          {
            code: 'asset:server:logs',
            label: '服务器在线日志 (SSH)',
            description: '通过 SSH 探测容器/日志文件并在线查看或实时跟踪服务器日志',
            kind: 'sensitive',
            risk: 'high',
            dependsOn: ['asset:server:view']
          }
        ]
      },
      {
        key: 'assets-services',
        label: '服务与端口',
        items: [
          {
            code: 'asset:service:view',
            label: '查看服务与端口',
            description: '访问「服务与端口」页与 Redis DB 槽位分布图',
            kind: 'page',
            risk: 'normal'
          },
          {
            code: 'asset:service:manage',
            label: '新增/编辑服务端口',
            description: '新增与编辑服务端口及 Redis 映射登记',
            kind: 'action',
            risk: 'normal',
            dependsOn: ['asset:service:view']
          },
          {
            code: 'asset:service:delete',
            label: '删除服务端口',
            description: '删除已登记的服务与端口记录',
            kind: 'action',
            risk: 'medium',
            dependsOn: ['asset:service:view']
          }
        ]
      },
      {
        key: 'assets-databases',
        label: '数据库管理',
        items: [
          {
            code: 'asset:database:view',
            label: '查看数据库管理',
            description: '访问「数据库管理」页，查看数据库地址、引擎、连通状态与服务关联关系（默认隐藏密码明文）',
            kind: 'page',
            risk: 'normal'
          },
          {
            code: 'asset:database:production',
            label: '访问生产数据库',
            description: '生产连接的额外授权，仍需超级管理员逐库授权及对应操作权限',
            kind: 'sensitive',
            risk: 'high',
            dependsOn: ['asset:database:view']
          },
          {
            code: 'asset:database:tunnel',
            label: '使用数据库 SSH 隧道',
            description: '允许通过已验证的跳板机建立数据库连接，台账跳板另需服务器查看权限',
            kind: 'sensitive',
            risk: 'high',
            dependsOn: ['asset:database:view']
          },
          {
            code: 'asset:database:manage',
            label: '维护数据库与关联',
            description: '新增、编辑、删除数据库连接台账、配置 SSH 隧道与只读锁、维护与服务的关联关系及执行连接测试',
            kind: 'action',
            risk: 'medium',
            dependsOn: ['asset:database:view']
          },
          {
            code: 'asset:database:query',
            label: 'SQL 在线只读查询',
            description: '进入 SQL 工作台，浏览库表结构与表数据，执行受限只读查询（SELECT/SHOW/EXPLAIN）与管理 SQL 片段',
            kind: 'sensitive',
            risk: 'medium',
            dependsOn: ['asset:database:view']
          },
          {
            code: 'asset:database:execute',
            label: '执行 SQL 写操作 (DML/DDL)',
            description: '在未启用只读锁的数据库上执行数据变更或表结构变更语句（需二次确认并全量审计，拦截无 WHERE 写操作）',
            kind: 'sensitive',
            risk: 'high',
            dependsOn: ['asset:database:query']
          },
          {
            code: 'asset:database:export',
            label: '导出 SQL 结果与数据字典',
            description: '需逐库批准，可将脱敏 SQL 查询结果导出为 CSV/Excel/JSON，或将表结构导出为 Markdown/Excel 数据字典',
            kind: 'sensitive',
            risk: 'medium',
            dependsOn: ['asset:database:query']
          }
        ]
      },
      {
        key: 'assets-miniprograms',
        label: '微信小程序',
        items: [
          {
            code: 'asset:miniprogram:view',
            label: '查看微信小程序',
            description: '访问「微信小程序」页，查看 AppID、主体与年审提醒',
            kind: 'page',
            risk: 'normal'
          },
          {
            code: 'asset:miniprogram:manage',
            label: '维护微信小程序',
            description: '新增、编辑、删除小程序记录及标记完成年审',
            kind: 'action',
            risk: 'medium',
            dependsOn: ['asset:miniprogram:view']
          }
        ]
      },
      {
        key: 'assets-domains',
        label: '域名与解析',
        items: [
          {
            code: 'asset:domain:view',
            label: '查看域名与解析',
            description: '访问「域名与解析」页，查看域名台账、DNS 解析记录及 NS/生效探测',
            kind: 'page',
            risk: 'normal'
          },
          {
            code: 'asset:domain:manage',
            label: '维护域名与同步',
            description: '新增、编辑、删除域名记录及触发阿里云域名批量同步',
            kind: 'action',
            risk: 'medium',
            dependsOn: ['asset:domain:view']
          },
          {
            code: 'asset:dns:manage',
            label: '操作阿里云 DNS 解析',
            description: '在阿里云 DNS 中新增、修改、启停、删除线上解析记录',
            kind: 'sensitive',
            risk: 'high',
            dependsOn: ['asset:domain:view']
          }
        ]
      },
      {
        key: 'assets-cloud-and-security',
        label: '云账号、凭据与台账运维',
        items: [
          {
            code: 'asset:cloud_account:view',
            label: '查看云账号',
            description: '访问「云账号」页，以及查看服务器关联的云账号主体信息',
            kind: 'page',
            risk: 'medium'
          },
          {
            code: 'asset:cloud_account:manage',
            label: '维护云账号与 OpenAPI',
            description: '新增/编辑/删除云账号，配置并测试阿里云 RAM AccessKey',
            kind: 'sensitive',
            risk: 'high',
            dependsOn: ['asset:cloud_account:view']
          },
          {
            code: 'asset:secret:reveal',
            label: '查看/复制加密凭据明文',
            description: '解密查看或复制服务器 SSH/面板密码、小程序 AppSecret、云账号及数据库密码（仍需对应查看权，数据库须逐库授权并验证登录密码）',
            kind: 'sensitive',
            risk: 'high'
          },
          {
            code: 'asset:import',
            label: 'Excel 导入资源台账',
            description: '通过 Excel 工作簿批量导入资源台账',
            kind: 'action',
            risk: 'medium'
          },
          {
            code: 'asset:export',
            label: '导出脱敏台账',
            description: '导出密码已脱敏的资源台账 Excel',
            kind: 'action',
            risk: 'normal'
          },
          {
            code: 'asset:audit:view',
            label: '查看台账审计日志',
            description: '查看资源台账的新增、变更与明文凭据揭露审计记录',
            kind: 'action',
            risk: 'normal'
          }
        ]
      }
    ]
  },
  {
    key: 'help',
    label: '帮助中心',
    description: '控制帮助文档、文档栏目树、产线发布日志以及对外客户站点与专属链接管理',
    modules: [
      {
        key: 'help-docs',
        label: '文档中心',
        items: [
          {
            code: 'help:doc:view',
            label: '访问文档中心',
            description: '访问「文档中心」页，浏览各产线帮助文档与多级栏目树',
            kind: 'page',
            risk: 'normal'
          },
          {
            code: 'help:doc:manage',
            label: '维护文档与栏目',
            description: '新建/编辑/发布/归档/删除帮助文档、管理栏目树排序、上传图片与视频媒体',
            kind: 'action',
            risk: 'medium',
            dependsOn: ['help:doc:view']
          }
        ]
      },
      {
        key: 'help-releases',
        label: '发布日志',
        items: [
          {
            code: 'help:release:view',
            label: '访问发布日志',
            description: '访问「发布日志」页，查看各产线通用版与客户专版发版记录',
            kind: 'page',
            risk: 'normal'
          },
          {
            code: 'help:release:manage',
            label: '维护发布日志',
            description: '新建/编辑/发布/归档/删除版本发布日志并向客户门户同步更新',
            kind: 'action',
            risk: 'medium',
            dependsOn: ['help:release:view']
          }
        ]
      },
      {
        key: 'help-sites',
        label: '客户站点与链接',
        items: [
          {
            code: 'help:site:view',
            label: '访问客户站点',
            description: '访问「客户站点」页，查看各客户入口状态、复制分享链接与预览公开页',
            kind: 'page',
            risk: 'normal'
          },
          {
            code: 'help:site:manage',
            label: '维护客户站点与链接',
            description: '新建/编辑/启停/删除客户帮助站点、重置客户专属链接 Token 与配置公开域名',
            kind: 'sensitive',
            risk: 'high',
            dependsOn: ['help:site:view']
          }
        ]
      }
    ]
  },
  {
    key: 'demo',
    label: '产品演示',
    description: '控制产品演示门户的产品线展示、加密演示凭据、公司宣传资料、访问口令与探活监控',
    modules: [
      {
        key: 'demo-portal',
        label: '演示门户配置',
        items: [
          {
            code: 'demo:portal:view',
            label: '访问产品演示配置',
            description: '访问「产品演示」页，查看产品演示入口、环境探活状态与口令解锁审计日志',
            kind: 'page',
            risk: 'normal'
          },
          {
            code: 'demo:portal:manage',
            label: '维护演示门户与凭据',
            description: '新增/编辑/启停演示产品线、维护加密演示账号密码、上传小程序码与画册、修改内部访问口令与探活告警',
            kind: 'sensitive',
            risk: 'high',
            dependsOn: ['demo:portal:view']
          }
        ]
      }
    ]
  },
  {
    key: 'system',
    label: '系统管理',
    description: '控制项目字典、成员账号、角色权限、云效企业接入、对象存储、大模型与安全日志',
    modules: [
      {
        key: 'system-core',
        label: '系统配置与权限治理',
        items: [
          {
            code: 'system:project:manage',
            label: '项目与客户线管理',
            description: '访问「项目与客户线」页，维护项目字典、归档状态及钉钉群机器人 Webhook/密钥',
            kind: 'page',
            risk: 'medium'
          },
          {
            code: 'system:user:view',
            label: '查看团队成员',
            description: '访问「团队成员」页，查看全部成员（含已停用账号）及角色分配概况',
            kind: 'page',
            risk: 'normal'
          },
          {
            code: 'system:user:manage',
            label: '管理团队成员',
            description: '新增/编辑/启停成员账号、分配角色、重置密码以及代绑/解绑成员云效账号',
            kind: 'sensitive',
            risk: 'high',
            dependsOn: ['system:user:view']
          },
          {
            code: 'system:role:manage',
            label: '角色与权限管理',
            description: '访问「角色与权限」页，创建/编辑/删除角色、配置功能权限及调整角色成员',
            kind: 'sensitive',
            risk: 'high'
          },
          {
            code: 'system:yunxiao:manage',
            label: '云效企业配置',
            description: '访问「云效企业配置」页，管理多套阿里云云效组织配置与主配置切换',
            kind: 'sensitive',
            risk: 'high'
          },
          {
            code: 'system:storage:manage',
            label: '对象存储 (OBS) 配置',
            description: '访问「对象存储」页，管理华为云 OBS 存储桶、AK/SK 凭据及连通测试',
            kind: 'sensitive',
            risk: 'high'
          },
          {
            code: 'system:model:manage',
            label: '大模型配置',
            description: '管理周报使用的阿里云百炼模型、API Key、连接测试和启停状态',
            kind: 'sensitive',
            risk: 'high'
          },
          {
            code: 'system:log:view',
            label: '登录与操作日志',
            description: '访问「登录日志」页，审计系统登录记录与全量写操作日志',
            kind: 'page',
            risk: 'normal'
          }
        ]
      }
    ]
  }
]

const VALID_PERMISSION_SET = new Set<string>(ALL_PERMISSION_CODES)

export const PERMISSION_META_MAP: Record<PermissionCode, PermissionDefinition> = (() => {
  const map = {} as Record<PermissionCode, PermissionDefinition>
  for (const domain of PERMISSION_CATALOG) {
    for (const mod of domain.modules) {
      for (const item of mod.items) {
        map[item.code] = item
      }
    }
  }
  return map
})()

export function isValidPermissionCode(code: string): code is PermissionCode {
  return VALID_PERMISSION_SET.has(code)
}

export function getPermissionMeta(code: PermissionCode): PermissionDefinition {
  return PERMISSION_META_MAP[code]
}

export function getPermissionLabel(code: PermissionCode): string {
  return PERMISSION_META_MAP[code]?.label ?? code
}

/** 勾选权限集合时，自动补全其依赖的前置权限 */
export function expandPermissionDependencies(codes: Iterable<PermissionCode>): PermissionCode[] {
  const set = new Set<PermissionCode>()
  const addWithDeps = (code: PermissionCode) => {
    if (set.has(code)) return
    set.add(code)
    const deps = PERMISSION_META_MAP[code]?.dependsOn
    if (deps) {
      for (const dep of deps) addWithDeps(dep)
    }
  }
  for (const code of codes) {
    if (isValidPermissionCode(code)) addWithDeps(code)
  }
  return ALL_PERMISSION_CODES.filter((c) => set.has(c))
}

/** 取消勾选某个权限时，自动移除所有直接或间接依赖它的下级权限 */
export function removePermissionWithDependents(
  current: Iterable<PermissionCode>,
  removed: PermissionCode
): PermissionCode[] {
  const set = new Set<PermissionCode>(current)
  const queue: PermissionCode[] = [removed]
  while (queue.length > 0) {
    const target = queue.shift()!
    if (!set.delete(target)) continue
    for (const code of ALL_PERMISSION_CODES) {
      if (!set.has(code)) continue
      const deps = PERMISSION_META_MAP[code]?.dependsOn
      if (deps?.includes(target)) {
        queue.push(code)
      }
    }
  }
  return ALL_PERMISSION_CODES.filter((c) => set.has(c))
}

// ============================================================
// 内置 / 预置角色模板（启动初始化与「恢复默认权限」共用）
// ============================================================

export interface PresetRoleTemplate {
  code: string
  name: string
  description: string
  color: string
  isSystem: boolean
  isSuperAdmin: boolean
  sortOrder: number
  permissions: PermissionCode[]
}

export const MEMBER_DEFAULT_PERMISSIONS: PermissionCode[] = [
  'project:sprints:view',
  'project:backlog:view',
  'project:requirements:view',
  'project:sprint_manage:view',
  'project:analytics:view',
  'performance:view_self',
  'work_item:write',
  'work_item:export',
  'feedback:view',
  'feedback:submit',
  'feedback:export',
  'feedback:export_internal',
  'devops:repo:view',
  'devops:deploy:view',
  'devops:deploy:trigger',
  'release:app:view',
  'asset:server:view',
  'asset:server:logs',
  'asset:service:view',
  'asset:service:manage',
  'asset:database:view',
  'asset:miniprogram:view',
  'asset:domain:view',
  'asset:dns:manage',
  'asset:export',
  'help:doc:view',
  'help:doc:manage',
  'help:release:view',
  'help:release:manage',
  'help:site:view',
  'demo:portal:view'
]

export const PM_DEFAULT_PERMISSIONS: PermissionCode[] = [
  'project:sprints:view',
  'project:backlog:view',
  'project:requirements:view',
  'project:sprint_manage:view',
  'project:analytics:view',
  'performance:view_self',
  'work_item:write',
  'work_item:manage_all',
  'work_item:import',
  'work_item:export',
  'sprint:manage',
  'feedback:view',
  'feedback:submit',
  'feedback:review',
  'feedback:convert',
  'feedback:delete',
  'feedback:board:manage',
  'feedback:share:manage',
  'feedback:release:manage',
  'feedback:import',
  'feedback:export',
  'feedback:export_internal',
  'devops:repo:view',
  'devops:deploy:view',
  'release:app:view',
  'release:app:manage',
  'asset:server:view',
  'asset:service:view',
  'asset:database:view',
  'asset:miniprogram:view',
  'asset:domain:view',
  'asset:export',
  'help:doc:view',
  'help:doc:manage',
  'help:release:view',
  'help:release:manage',
  'help:site:view',
  'help:site:manage',
  'demo:portal:view',
  'demo:portal:manage',
  'system:project:manage'
]

export const OPS_DEFAULT_PERMISSIONS: PermissionCode[] = [
  'project:sprints:view',
  'project:requirements:view',
  'project:analytics:view',
  'performance:view_self',
  'feedback:view',
  'feedback:submit',
  'devops:repo:view',
  'devops:deploy:view',
  'devops:deploy:trigger',
  'release:app:view',
  'release:app:manage',
  'asset:server:view',
  'asset:server:manage',
  'asset:server:logs',
  'asset:service:view',
  'asset:service:manage',
  'asset:service:delete',
  'asset:database:view',
  'asset:database:manage',
  'asset:database:query',
  'asset:database:export',
  'asset:miniprogram:view',
  'asset:miniprogram:manage',
  'asset:domain:view',
  'asset:domain:manage',
  'asset:dns:manage',
  'asset:cloud_account:view',
  'asset:cloud_account:manage',
  'asset:secret:reveal',
  'asset:import',
  'asset:export',
  'asset:audit:view',
  'demo:portal:view',
  'system:storage:manage',
  'system:log:view'
]

export const VIEWER_DEFAULT_PERMISSIONS: PermissionCode[] = [
  'project:sprints:view',
  'project:backlog:view',
  'project:requirements:view',
  'project:sprint_manage:view',
  'project:analytics:view',
  'work_item:export',
  'feedback:view',
  'feedback:export',
  'help:doc:view',
  'help:release:view',
  'help:site:view',
  'demo:portal:view'
]

export const PRESET_ROLE_TEMPLATES: PresetRoleTemplate[] = [
  {
    code: 'SUPER_ADMIN',
    name: '超级管理员',
    description: '系统最高权限角色，自动拥有当前及未来新增的全部功能与数据管理权限',
    color: '#dc2626',
    isSystem: true,
    isSuperAdmin: true,
    sortOrder: 10,
    permissions: [...ALL_PERMISSION_CODES]
  },
  {
    code: 'MEMBER',
    name: '研发成员',
    description: '默认研发协作角色，可维护本人需求、参与研发交付、登记反馈与查看常规资源台账',
    color: '#2563eb',
    isSystem: true,
    isSuperAdmin: false,
    sortOrder: 20,
    permissions: MEMBER_DEFAULT_PERMISSIONS
  },
  {
    code: 'PM',
    name: '项目/产品经理',
    description: '负责需求排期与迭代管理、客户反馈评审转研发、项目与客户线维护',
    color: '#7c3aed',
    isSystem: false,
    isSuperAdmin: false,
    sortOrder: 30,
    permissions: PM_DEFAULT_PERMISSIONS
  },
  {
    code: 'OPS',
    name: '运维人员',
    description: '负责资源台账维护、云账号与 DNS 解析管理、服务器日志、部署流水线与存储配置',
    color: '#0d9488',
    isSystem: false,
    isSuperAdmin: false,
    sortOrder: 40,
    permissions: OPS_DEFAULT_PERMISSIONS
  },
  {
    code: 'VIEWER',
    name: '只读访客',
    description: '仅可浏览迭代进度、需求列表、统计图表与客户反馈，不具备写操作与运维台账权限',
    color: '#64748b',
    isSystem: false,
    isSuperAdmin: false,
    sortOrder: 50,
    permissions: VIEWER_DEFAULT_PERMISSIONS
  }
]

export function getPresetRoleTemplate(code: string): PresetRoleTemplate | undefined {
  return PRESET_ROLE_TEMPLATES.find((t) => t.code === code)
}

// ============================================================
// 权限校验辅助函数（前后端共用）
// ============================================================

export interface PermissionSubject {
  role?: 'ADMIN' | 'MEMBER'
  isSuperAdmin?: boolean
  roles?: ReadonlyArray<{ isSuperAdmin?: boolean }>
  permissions?: readonly PermissionCode[]
}

export function isSuperAdminSubject(subject: PermissionSubject | null | undefined): boolean {
  if (!subject) return false
  if (subject.isSuperAdmin === true) return true
  // 兼容旧版缓存（未带 permissions / isSuperAdmin 字段）
  if (subject.isSuperAdmin === undefined && subject.permissions === undefined && subject.role === 'ADMIN') {
    return true
  }
  return false
}

/** 统一判断账号是否属于管理员（超级管理员角色或 legacy ADMIN） */
export function isAdminUser(subject: PermissionSubject | null | undefined): boolean {
  if (!subject) return false
  if (subject.isSuperAdmin === true || subject.role === 'ADMIN') return true
  return Boolean(subject.roles?.some((r) => r.isSuperAdmin))
}

/** 统一判断账号是否属于非管理员普通业务成员 */
export function isNonAdminUser(subject: PermissionSubject | null | undefined): boolean {
  return Boolean(subject) && !isAdminUser(subject)
}

export function hasPermission(
  subject: PermissionSubject | null | undefined,
  code: PermissionCode
): boolean {
  if (!subject) return false
  if (isSuperAdminSubject(subject)) return true
  return Boolean(subject.permissions?.includes(code))
}

export function hasAnyPermission(
  subject: PermissionSubject | null | undefined,
  codes: readonly PermissionCode[]
): boolean {
  if (!subject) return false
  if (isSuperAdminSubject(subject)) return true
  if (!subject.permissions || subject.permissions.length === 0) return false
  return codes.some((c) => subject.permissions!.includes(c))
}

export function hasAllPermissions(
  subject: PermissionSubject | null | undefined,
  codes: readonly PermissionCode[]
): boolean {
  if (!subject) return false
  if (isSuperAdminSubject(subject)) return true
  if (!subject.permissions) return false
  return codes.every((c) => subject.permissions!.includes(c))
}

export const WORK_ITEM_READ_PERMISSIONS: readonly PermissionCode[] = [
  'project:sprints:view',
  'project:backlog:view',
  'project:requirements:view',
  'project:sprint_manage:view',
  'project:analytics:view',
  'performance:view_self',
  'feedback:view',
  'feedback:review',
  'feedback:convert'
]

export const IMAGE_UPLOAD_PERMISSIONS: readonly PermissionCode[] = [
  'work_item:write',
  'work_item:manage_all',
  'feedback:submit',
  'feedback:review',
  'feedback:convert',
  'help:doc:manage'
]

export const ATTACHMENT_UPLOAD_PERMISSIONS: readonly PermissionCode[] = IMAGE_UPLOAD_PERMISSIONS

export const HELP_READ_PERMISSIONS: readonly PermissionCode[] = [
  'help:doc:view',
  'help:release:view',
  'help:site:view'
]

export const ASSET_READ_PERMISSIONS: readonly PermissionCode[] = [
  'asset:server:view',
  'asset:service:view',
  'asset:database:view',
  'asset:miniprogram:view',
  'asset:domain:view',
  'asset:cloud_account:view'
]

export const PERFORMANCE_ACCESS_PERMISSIONS: readonly PermissionCode[] = [
  'performance:view_self',
  'performance:view_all',
  'performance:manage'
]

// ============================================================
// 角色 DTO 定义
// ============================================================

export interface RoleSummaryDTO {
  id: number
  code: string
  name: string
  color: string
  isSystem: boolean
  isSuperAdmin: boolean
}

export interface RoleDTO extends RoleSummaryDTO {
  description: string | null
  sortOrder: number
  permissions: PermissionCode[]
  userCount: number
  createdAt: string
  updatedAt: string
}

export interface RoleMemberDTO {
  id: number
  username: string
  realName: string
  isActive: boolean
  roles: RoleSummaryDTO[]
}

export interface UserEffectivePermissionsDTO {
  userId: number
  isSuperAdmin: boolean
  roles: RoleSummaryDTO[]
  permissions: PermissionCode[]
  /** 每个权限码来源于哪些角色名称（用于成员生效权限排查） */
  sources: Partial<Record<PermissionCode, RoleSummaryDTO[]>>
}

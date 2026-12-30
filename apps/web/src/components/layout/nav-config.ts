import {
  PERFORMANCE_ACCESS_PERMISSIONS,
  type PermissionCode
} from '@proj-manager/shared'
import type { NavIconName } from './NavIcon.vue'

export type NavGroupKey = 'project' | 'devops' | 'assets' | 'help' | 'demo' | 'system'

export interface NavChildItem {
  name: string
  path: string
  label: string
  icon: NavIconName
  description?: string
  permission?: PermissionCode
  anyPermission?: readonly PermissionCode[]
  /** 行尾附带的轻量外链快捷打开入口（如直接打开对外演示门户） */
  quickExternal?: {
    path: string
    title: string
  }
}

export interface NavGroupDef {
  key: NavGroupKey
  label: string
  icon: NavIconName
  defaultOpen: boolean
  showYunxiaoStatus?: boolean
  children: NavChildItem[]
}

export const SIDEBAR_GROUPS_STORAGE_KEY = 'pm_sidebar_groups_v2'

export const ALL_NAV_GROUPS: NavGroupDef[] = [
  {
    key: 'project',
    label: '项目管理',
    icon: 'project',
    defaultOpen: true,
    children: [
      {
        name: 'customer-feedback',
        path: '/customer-feedback',
        label: '客户反馈',
        icon: 'feedback',
        description: '各客户产线独立反馈跟踪、评估与排期联动',
        permission: 'feedback:view'
      },
      {
        name: 'sprints',
        path: '/sprints',
        label: '双周迭代',
        icon: 'sprint',
        description: '双周迭代排期表格、状态看板与成员负载视图',
        permission: 'project:sprints:view'
      },
      {
        name: 'backlog',
        path: '/backlog',
        label: '产品待办',
        icon: 'backlog',
        description: '集中管理尚未排入迭代的新增与储备需求',
        permission: 'project:backlog:view'
      },
      {
        name: 'sprint-manage',
        path: '/sprint-manage',
        label: '迭代管理',
        icon: 'sprint-manage',
        description: '维护全部双周迭代周期、结转与归档台账',
        permission: 'project:sprint_manage:view'
      },
      {
        name: 'requirements',
        path: '/requirements',
        label: '需求列表',
        icon: 'requirements',
        description: '跨年跨月全量历史需求检索与统计台账',
        permission: 'project:requirements:view'
      },
      {
        name: 'analytics',
        path: '/analytics',
        label: '迭代统计',
        icon: 'analytics',
        description: '交付完成率、跨期趋势与成员负荷图表',
        permission: 'project:analytics:view'
      },
      {
        name: 'performance',
        path: '/performance',
        label: '绩效考核',
        icon: 'performance',
        description: '月度双周迭代汇总与 10 分制任务打分定级',
        anyPermission: PERFORMANCE_ACCESS_PERMISSIONS
      }
    ]
  },
  {
    key: 'devops',
    label: '研发与发布',
    icon: 'devops',
    defaultOpen: true,
    showYunxiaoStatus: true,
    children: [
      {
        name: 'code-repos',
        path: '/code-repos',
        label: '代码管理',
        icon: 'code',
        description: '云效 Codeup 代码组、代码库、分支、提交与 MR 管理',
        permission: 'devops:repo:view'
      },
      {
        name: 'deployments',
        path: '/deployments',
        label: '服务部署',
        icon: 'deploy',
        description: '云效 Flow 流水线触发、实时运行日志与发布管理',
        permission: 'devops:deploy:view'
      },
      {
        name: 'release-app-updates',
        path: '/release/app-updates',
        label: '应用热更新',
        icon: 'app-release',
        description: 'APP WGT 热更新、整包发版、应用市场灰度放量与回滚',
        permission: 'release:app:view'
      }
    ]
  },
  {
    key: 'assets',
    label: '资源台账',
    icon: 'assets',
    defaultOpen: false,
    children: [
      {
        name: 'assets-servers',
        path: '/assets/servers',
        label: '服务器与面板',
        icon: 'server',
        description: '集中管理服务器 IP、SSH 凭据、运维面板与实时日志',
        permission: 'asset:server:view'
      },
      {
        name: 'assets-services',
        path: '/assets/services',
        label: '服务与端口',
        icon: 'service',
        description: '宿主机端口分布、服务部署清单与 Redis 槽位占用',
        permission: 'asset:service:view'
      },
      {
        name: 'assets-databases',
        path: '/assets/databases',
        label: '数据库管理',
        icon: 'database',
        description: '数据库连接凭据加密托管、服务关联与在线 SQL 查询工作台',
        permission: 'asset:database:view'
      },
      {
        name: 'assets-miniprograms',
        path: '/assets/miniprograms',
        label: '微信小程序',
        icon: 'miniprogram',
        description: '微信小程序 AppID、加密密钥及认证年审到期提醒',
        permission: 'asset:miniprogram:view'
      },
      {
        name: 'assets-domains',
        path: '/assets/domains',
        label: '域名与解析',
        icon: 'domain',
        description: '阿里云多主体域名到期监控与 DNS 解析管理',
        permission: 'asset:domain:view'
      },
      {
        name: 'assets-cloud-accounts',
        path: '/assets/cloud-accounts',
        label: '云账号',
        icon: 'cloud-key',
        description: '云厂商控制台账号与 OpenAPI 凭据 AES-256 加密托管',
        permission: 'asset:cloud_account:view'
      }
    ]
  },
  {
    key: 'help',
    label: '帮助中心',
    icon: 'help',
    defaultOpen: false,
    children: [
      {
        name: 'help-docs',
        path: '/help/docs',
        label: '文档中心',
        icon: 'doc',
        description: '多级栏目树与沉浸式 Markdown 帮助文档管理',
        permission: 'help:doc:view'
      },
      {
        name: 'help-releases',
        path: '/help/releases',
        label: '发布日志',
        icon: 'changelog',
        description: '产线通用版与客户专版版本更新日志维护',
        permission: 'help:release:view'
      },
      {
        name: 'help-sites',
        path: '/help/sites',
        label: '客户站点',
        icon: 'site',
        description: '客户帮助中心入口、专属访问链接与公开域名',
        permission: 'help:site:view'
      }
    ]
  },
  {
    key: 'demo',
    label: '产品演示',
    icon: 'demo',
    defaultOpen: false,
    children: [
      {
        name: 'demo-portal',
        path: '/demo-portal',
        label: '演示门户配置',
        icon: 'demo',
        description: '维护产品演示入口、加密演示凭据、小程序码与探活状态',
        permission: 'demo:portal:view',
        quickExternal: {
          path: '/demo',
          title: '在新标签页打开对外演示门户 (/demo)'
        }
      }
    ]
  },
  {
    key: 'system',
    label: '系统管理',
    icon: 'system',
    defaultOpen: false,
    children: [
      {
        name: 'system-projects',
        path: '/system/projects',
        label: '项目与客户线',
        icon: 'projects',
        description: '维护标准产品与客户产线字典、标识色及钉钉通知配置',
        permission: 'system:project:manage'
      },
      {
        name: 'system-users',
        path: '/system/users',
        label: '团队成员',
        icon: 'users',
        description: '成员账号、多角色分配与云效绑定状态',
        permission: 'system:user:view'
      },
      {
        name: 'system-roles',
        path: '/system/roles',
        label: '角色与权限',
        icon: 'roles',
        description: '自定义角色、RBAC 功能权限树与成员授权',
        permission: 'system:role:manage'
      },
      {
        name: 'system-yunxiao',
        path: '/system/yunxiao',
        label: '云效企业配置',
        icon: 'yunxiao',
        description: '多套云效企业组织与 OpenAPI 主配置切换',
        permission: 'system:yunxiao:manage'
      },
      {
        name: 'system-model',
        path: '/system/model',
        label: '大模型配置',
        icon: 'model',
        description: '多套大模型接入配置、主配置切换与连通测试',
        permission: 'system:model:manage'
      },
      {
        name: 'system-storage',
        path: '/system/storage',
        label: '对象存储',
        icon: 'storage',
        description: '多套华为云 OBS 存储桶配置与连通测试',
        permission: 'system:storage:manage'
      },
      {
        name: 'system-login-logs',
        path: '/system/login-logs',
        label: '登录日志',
        icon: 'logs',
        description: '系统登录审计与操作日志追踪',
        permission: 'system:log:view'
      }
    ]
  }
]

export function readInitialOpenGroups(): Record<NavGroupKey, boolean> {
  const defaults: Record<NavGroupKey, boolean> = {
    project: true,
    devops: true,
    assets: false,
    help: false,
    demo: false,
    system: false
  }
  try {
    const raw = localStorage.getItem(SIDEBAR_GROUPS_STORAGE_KEY)
    if (!raw) return defaults
    const parsed = JSON.parse(raw) as Partial<Record<NavGroupKey, boolean>>
    return {
      project: typeof parsed.project === 'boolean' ? parsed.project : defaults.project,
      devops: typeof parsed.devops === 'boolean' ? parsed.devops : defaults.devops,
      assets: typeof parsed.assets === 'boolean' ? parsed.assets : defaults.assets,
      help: typeof parsed.help === 'boolean' ? parsed.help : defaults.help,
      demo: typeof parsed.demo === 'boolean' ? parsed.demo : defaults.demo,
      system: typeof parsed.system === 'boolean' ? parsed.system : defaults.system
    }
  } catch {
    return defaults
  }
}

export function normalizeActiveRouteName(raw: string): string {
  if (raw === 'help-doc-create' || raw === 'help-doc-edit') return 'help-docs'
  if (raw === 'assets-database-console') return 'assets-databases'
  return raw
}

export interface BreadcrumbMeta {
  groupLabel: string | null
  pageLabel: string
  description?: string
  icon: NavIconName
}

export function resolveBreadcrumbMeta(routeName: string, fallbackTitle?: string): BreadcrumbMeta {
  if (routeName === 'workbench') {
    return {
      groupLabel: null,
      pageLabel: '工作台',
      description: '管理全局与个人研发双视角实时态势概览',
      icon: 'home'
    }
  }
  if (routeName === 'system-profile') {
    return {
      groupLabel: '个人账号',
      pageLabel: '个人设置',
      description: '管理显示姓名、登录密码、云效 PAT 令牌与界面偏好',
      icon: 'profile'
    }
  }
  if (routeName === 'help-doc-create') {
    return {
      groupLabel: '帮助中心',
      pageLabel: '新建文档',
      description: '创建沉浸式 Markdown 帮助文档',
      icon: 'doc'
    }
  }
  if (routeName === 'help-doc-edit') {
    return {
      groupLabel: '帮助中心',
      pageLabel: '编辑文档',
      description: '编辑 Markdown 帮助文档与发布状态',
      icon: 'doc'
    }
  }
  if (routeName === 'assets-database-console') {
    return {
      groupLabel: '资源台账',
      pageLabel: 'SQL 工作台',
      description: '在线库表结构浏览、受控 SQL 执行与数据字典导出',
      icon: 'database'
    }
  }

  for (const group of ALL_NAV_GROUPS) {
    const found = group.children.find((item) => item.name === routeName)
    if (found) {
      return {
        groupLabel: group.label,
        pageLabel: found.label,
        description: found.description,
        icon: found.icon
      }
    }
  }

  return {
    groupLabel: null,
    pageLabel: fallbackTitle || 'GridFlow · 格流',
    icon: 'home'
  }
}

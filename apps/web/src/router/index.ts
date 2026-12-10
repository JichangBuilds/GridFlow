import { ref } from 'vue'
import { createRouter, createWebHistory } from 'vue-router'
import { ElMessage } from 'element-plus'
import { useAuthStore } from '@/stores/auth'
import { abortRouteRequests } from '@/api/client'

const routeLoaders = {
  login: () => import('@/views/LoginView.vue'),
  layout: () => import('@/layouts/MainLayout.vue'),
  'assets-servers': () => import('@/views/assets/AssetsServersView.vue'),
  'assets-services': () => import('@/views/assets/AssetsServicesView.vue'),
  'assets-miniprograms': () => import('@/views/assets/AssetsMiniProgramsView.vue'),
  'assets-domains': () => import('@/views/assets/AssetsDomainsView.vue'),
  'assets-cloud-accounts': () => import('@/views/assets/AssetsCloudAccountsView.vue'),
  sprints: () => import('@/views/SprintsView.vue'),
  backlog: () => import('@/views/BacklogView.vue'),
  'sprint-manage': () => import('@/views/SprintManageView.vue'),
  requirements: () => import('@/views/RequirementsView.vue'),
  analytics: () => import('@/views/AnalyticsView.vue'),
  settings: () => import('@/views/SettingsView.vue'),
  'system-login-logs': () => import('@/views/system/LoginLogsView.vue'),
  'code-repos': () => import('@/views/CodeReposView.vue'),
  deployments: () => import('@/views/DeploymentsView.vue')
} as const

type RouteLoaderKey = keyof typeof routeLoaders

const prefetchedRoutes = new Set<string>()

/** 鼠标悬停菜单时提前拉取异步路由 chunk，降低点击切换延迟 */
export function prefetchRoute(name: string) {
  if (prefetchedRoutes.has(name) || !(name in routeLoaders)) return
  prefetchedRoutes.add(name)
  void routeLoaders[name as RouteLoaderKey]().catch(() => {
    prefetchedRoutes.delete(name)
  })
}

/** 正在切换中的目标路由名，用于侧边栏即时高亮与顶部轻量进度条 */
export const navigatingTo = ref<string | null>(null)

const router = createRouter({
  history: createWebHistory(),
  routes: [
    {
      path: '/login',
      name: 'login',
      component: routeLoaders.login,
      meta: { public: true, title: '登录' }
    },
    {
      path: '/',
      component: routeLoaders.layout,
      redirect: '/sprints',
      children: [
        {
          path: 'assets/servers',
          name: 'assets-servers',
          component: routeLoaders['assets-servers'],
          meta: { title: '服务器与面板' }
        },
        {
          path: 'assets/services',
          name: 'assets-services',
          component: routeLoaders['assets-services'],
          meta: { title: '服务与端口' }
        },
        {
          path: 'assets/miniprograms',
          name: 'assets-miniprograms',
          component: routeLoaders['assets-miniprograms'],
          meta: { title: '微信小程序' }
        },
        {
          path: 'assets/domains',
          name: 'assets-domains',
          component: routeLoaders['assets-domains'],
          meta: { title: '域名与解析' }
        },
        {
          path: 'assets/cloud-accounts',
          name: 'assets-cloud-accounts',
          component: routeLoaders['assets-cloud-accounts'],
          meta: { title: '云账号', requiresAdmin: true }
        },
        {
          path: 'sprints',
          name: 'sprints',
          component: routeLoaders.sprints,
          meta: { title: '双周迭代' }
        },
        {
          path: 'backlog',
          name: 'backlog',
          component: routeLoaders.backlog,
          meta: { title: '产品待办' }
        },
        {
          path: 'sprint-manage',
          name: 'sprint-manage',
          component: routeLoaders['sprint-manage'],
          meta: { title: '迭代管理' }
        },
        {
          path: 'requirements',
          name: 'requirements',
          component: routeLoaders.requirements,
          meta: { title: '需求列表' }
        },
        {
          path: 'analytics',
          name: 'analytics',
          component: routeLoaders.analytics,
          meta: { title: '迭代统计' }
        },
        {
          path: 'settings',
          name: 'settings',
          component: routeLoaders.settings,
          meta: { title: '基础管理' }
        },
        {
          path: 'system/login-logs',
          name: 'system-login-logs',
          component: routeLoaders['system-login-logs'],
          meta: { title: '登录日志', requiresAdmin: true }
        },
        {
          path: 'code-repos',
          name: 'code-repos',
          component: routeLoaders['code-repos'],
          meta: { title: '代码管理' }
        },
        {
          path: 'deployments',
          name: 'deployments',
          component: routeLoaders.deployments,
          meta: { title: '服务部署' }
        }
      ]
    },
    {
      path: '/:pathMatch(.*)*',
      redirect: '/sprints'
    }
  ]
})

router.beforeEach((to, from) => {
  const auth = useAuthStore()
  if (!to.meta.public && !auth.isAuthenticated) {
    return { name: 'login', query: { redirect: to.fullPath } }
  }
  if (to.meta.requiresAdmin && !auth.isAdmin) {
    ElMessage.warning(`仅管理员可查看「${String(to.meta.title || '该页面')}」`)
    return to.path.startsWith('/assets') ? { name: 'assets-servers' } : { name: 'sprints' }
  }
  if (to.name === 'login' && auth.isAuthenticated) {
    return { name: 'sprints' }
  }

  if (to.path !== from.path) {
    abortRouteRequests()
    navigatingTo.value = typeof to.name === 'string' ? to.name : null
  }
})

const APP_TITLE = '研发项目管理工作台'

router.afterEach((to) => {
  navigatingTo.value = null
  const pageTitle = typeof to.meta.title === 'string' ? to.meta.title : ''
  document.title = pageTitle ? `${pageTitle} · ${APP_TITLE}` : APP_TITLE
})

router.onError((error, to) => {
  navigatingTo.value = null
  const msg = error instanceof Error ? error.message : String(error || '')
  const isChunkError =
    /Failed to fetch dynamically imported module|Importing a module script failed|ChunkLoadError|Loading chunk|error loading dynamically imported module/i.test(
      msg
    )

  if (isChunkError && to?.fullPath) {
    const reloadKey = `pm_chunk_reload:${to.fullPath}`
    if (!sessionStorage.getItem(reloadKey)) {
      sessionStorage.setItem(reloadKey, '1')
      ElMessage.info('系统已发布新版本，正在刷新页面...')
      window.location.assign(to.fullPath)
      return
    }
    sessionStorage.removeItem(reloadKey)
    ElMessage.error('页面资源加载失败，请手动刷新浏览器后重试')
    return
  }

  ElMessage.error('页面切换失败，请重试')
})

export default router

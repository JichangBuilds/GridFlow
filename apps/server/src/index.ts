import { buildApp } from './app.js'
import { env, validateRuntimeSecurity } from './config/env.js'
import { migrateSnippetText } from './modules/assets/databases/snippets.js'
import { migrateDatabaseCredentials } from './modules/assets/databases/credential-migration.js'
import { ensureDatabaseSchema } from './lib/db-bootstrap.js'
import { prisma } from './lib/prisma.js'
import { ensureRbacInitialized } from './lib/rbac.js'
import { ensureDemoPortalInitialized } from './modules/demo-portal/bootstrap.js'
import { ensureBacklogFeedbackItemsRepaired } from './modules/feedback/repair.js'

async function start() {
  const securityCheck = validateRuntimeSecurity()
  if (securityCheck.errors.length > 0) {
    for (const msg of securityCheck.errors) {
      console.error(`[Security] 启动被拦截：${msg}`)
    }
    process.exit(1)
  }

  try {
    await ensureDatabaseSchema()
    if (env.NODE_ENV.trim().toLowerCase() === 'production' && env.AUTO_MIGRATE_DDL) {
      await migrateDatabaseCredentials(prisma)
      await migrateSnippetText(prisma)
    }
    await ensureRbacInitialized()
    await ensureDemoPortalInitialized()
    await ensureBacklogFeedbackItemsRepaired()
  } catch (err) {
    console.error(err instanceof Error ? err.message : err)
    await prisma.$disconnect()
    process.exit(1)
  }

  const app = await buildApp()

  const closeGracefully = async () => {
    await app.close()
    await prisma.$disconnect()
    process.exit(0)
  }

  process.on('SIGINT', closeGracefully)
  process.on('SIGTERM', closeGracefully)

  try {
    await app.listen({ port: env.PORT, host: env.HOST })
    console.log(`ProjManager Server running at http://${env.HOST}:${env.PORT}`)
    for (const warn of securityCheck.warnings) {
      app.log.warn(`[Security] ${warn}`)
    }
    if (env.LOGIN_CAPTCHA_IGNORED_DISABLE_FLAG) {
      app.log.warn(
        '检测到生产环境配置了 LOGIN_CAPTCHA_ENABLED=false，出于公网安全策略已强制保持登录滑块验证开启'
      )
    } else if (!env.LOGIN_CAPTCHA_ENABLED) {
      app.log.warn('本地开发环境已通过 LOGIN_CAPTCHA_ENABLED=false 暂时关闭登录滑块验证')
    }
  } catch (err) {
    app.log.error(err)
    await prisma.$disconnect()
    process.exit(1)
  }
}

start()

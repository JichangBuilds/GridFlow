import crypto from 'node:crypto'
import 'dotenv/config'

export const DEFAULT_DEV_JWT_SECRET = 'proj-manager-dev-secret-change-me'

export interface LoginCaptchaEnvResolution {
  enabled: boolean
  forcedByProduction: boolean
  ignoredDisableFlag: boolean
}

export interface ProductionSecurityValidationResult {
  errors: string[]
  warnings: string[]
}

/**
 * 解析 CORS 允许源配置：
 * - 显式配置了逗号分隔的白名单源时，返回源列表（自动剔除首尾引号与空白）；
 * - 生产环境留空时返回 false（禁用跨域反射，仅同源访问，避免 origin: true + credentials: true 导致任意跨站携带凭证）；
 * - 非生产环境未配置时默认放行本地前端开发地址 http://localhost:5173，显式留空时返回 false。
 */
export function resolveCorsOriginOption(
  nodeEnv: string | undefined,
  rawCorsOrigin: string | undefined
): string[] | false {
  const isProd = (nodeEnv || '').trim().toLowerCase() === 'production'
  if (rawCorsOrigin === undefined) {
    return isProd ? false : ['http://localhost:5173']
  }
  const origins = rawCorsOrigin
    .split(',')
    .map((s) => s.trim().replace(/^["']+|["']+$/g, '').trim())
    .filter(Boolean)
  if (origins.length === 0) {
    return false
  }
  if (isProd && origins.includes('*')) {
    return false
  }
  return origins
}

/**
 * 生产环境启动安全配置校验：
 * - errors：高危缺口（如默认/占位/过短 JWT_SECRET，或在 credentials:true 下配置通配符 CORS_ORIGIN=*），阻止启动；
 * - warnings：建议加固项（如未开启 TRUST_PROXY），启动后打印告警日志。
 */
export function validateProductionSecurityEnv(cfg: {
  nodeEnv: string | undefined
  jwtSecret: string | undefined
  assetSecretKey: string | undefined
  yunxiaoTokenSecret: string | undefined
  corsOrigin: string | undefined
  trustProxy: boolean
}): ProductionSecurityValidationResult {
  const isProd = (cfg.nodeEnv || '').trim().toLowerCase() === 'production'
  if (!isProd) {
    return { errors: [], warnings: [] }
  }

  const errors: string[] = []
  const warnings: string[] = []

  const jwtSecret = (cfg.jwtSecret || '').trim()
  if (
    !jwtSecret ||
    jwtSecret === DEFAULT_DEV_JWT_SECRET ||
    jwtSecret.startsWith('please-replace') ||
    jwtSecret.length < 16
  ) {
    errors.push(
      '生产环境禁止使用默认、占位或长度不足 16 位的 JWT_SECRET，请使用 openssl rand -hex 32 生成独立密钥'
    )
  }

  const rawCors = (cfg.corsOrigin || '').trim()
  if (
    rawCors
      .split(',')
      .map((s) => s.trim().replace(/^["']+|["']+$/g, '').trim())
      .includes('*')
  ) {
    errors.push('生产环境启用了 credentials:true，禁止将 CORS_ORIGIN 配置为通配符 *，同源部署请留空')
  }

  const assetKey = cfg.assetSecretKey?.trim() || ''
  if (
    assetKey.length < 32 || assetKey !== cfg.assetSecretKey ||
    /^(?:please[-_]replace|change[-_]?me|your[-_]|example|default|replace[-_])/i.test(assetKey) ||
    new Set(assetKey).size < 8 ||
    [jwtSecret, cfg.yunxiaoTokenSecret?.trim(), `${jwtSecret}:asset-secret-key-v1`, `${jwtSecret}:yunxiao-pat-key-v1`].includes(assetKey)
  ) {
    errors.push('生产环境必须配置独立的随机 ASSET_SECRET_KEY，禁止空值、示例值、弱密钥或与登录及云效密钥复用')
  }

  if (!cfg.trustProxy) {
    warnings.push(
      '生产环境 TRUST_PROXY 当前为 false；若部署在 Nginx/SLB 反向代理之后，请设为 true 以获取真实客户端 IP，避免登录限流误伤与审计 IP 失真'
    )
  }

  return { errors, warnings }
}

/**
 * 解析登录人机验证开关：
 * - 生产环境（NODE_ENV=production）强制锁定开启，忽略任何关闭配置，杜绝发版误关导致公网裸奔；
 * - 非生产环境默认开启，可通过 LOGIN_CAPTCHA_ENABLED=false 暂时关闭，便于本地开发与调试。
 */
export function resolveLoginCaptchaEnabled(
  nodeEnv: string | undefined,
  rawFlag: string | undefined
): LoginCaptchaEnvResolution {
  const isProd = (nodeEnv || '').trim().toLowerCase() === 'production'
  const normalized = (rawFlag ?? '').trim().toLowerCase()
  const explicitlyDisabled = normalized === 'false' || normalized === '0' || normalized === 'off'
  if (isProd) {
    return {
      enabled: true,
      forcedByProduction: true,
      ignoredDisableFlag: explicitlyDisabled
    }
  }
  return {
    enabled: !explicitlyDisabled,
    forcedByProduction: false,
    ignoredDisableFlag: false
  }
}

const nodeEnv = process.env.NODE_ENV || 'development'
const loginCaptchaResolution = resolveLoginCaptchaEnabled(nodeEnv, process.env.LOGIN_CAPTCHA_ENABLED)

function resolveJwtSecret(): string {
  const configured = process.env.JWT_SECRET?.trim()
  if (configured) return configured
  if (nodeEnv === 'production') {
    throw new Error('JWT_SECRET environment variable must be configured in production')
  }
  const ephemeral = crypto.randomBytes(32).toString('hex')
  console.warn('[env] JWT_SECRET not set; generated ephemeral dev secret for this process')
  return ephemeral
}
export const env = {
  PORT: Number(process.env.PORT || 3001),
  HOST: process.env.HOST || '0.0.0.0',
  DATABASE_URL: process.env.DATABASE_URL || '',
  JWT_SECRET: resolveJwtSecret(),
  JWT_EXPIRES_IN: process.env.JWT_EXPIRES_IN || '7d',
  CORS_ORIGIN:
    process.env.CORS_ORIGIN !== undefined
      ? process.env.CORS_ORIGIN.trim()
      : nodeEnv === 'production'
        ? ''
        : 'http://localhost:5173',
  YUNXIAO_API_BASE_URL: process.env.YUNXIAO_API_BASE_URL || 'https://openapi-rdc.aliyuncs.com',
  YUNXIAO_DEFAULT_ORG_ID: process.env.YUNXIAO_DEFAULT_ORG_ID?.trim() || '',
  YUNXIAO_DEFAULT_ORG_NAME: process.env.YUNXIAO_DEFAULT_ORG_NAME?.trim() || '',
  YUNXIAO_TOKEN_SECRET: process.env.YUNXIAO_TOKEN_SECRET || '',
  ASSET_SECRET_KEY: process.env.ASSET_SECRET_KEY || '',
  ASSET_DB_ALLOWED_TARGETS: process.env.ASSET_DB_ALLOWED_TARGETS || '',
  ASSET_DB_TLS_NAMES: process.env.ASSET_DB_TLS_NAMES || '{}',
  ASSET_SSH_HOST_KEYS: process.env.ASSET_SSH_HOST_KEYS || '{}',
  AUTO_MIGRATE_DDL: process.env.AUTO_MIGRATE_DDL !== 'false' && process.env.AUTO_MIGRATE_DDL !== '0',
  /** 部署在 Nginx 等反向代理之后时设为 true，日志与登录限流才能从 X-Forwarded-For 取到真实客户端 IP */
  TRUST_PROXY: process.env.TRUST_PROXY === 'true' || process.env.TRUST_PROXY === '1',
  /** 登录日志与操作日志保留天数 */
  LOG_RETENTION_DAYS: Math.max(1, Number(process.env.LOG_RETENTION_DAYS) || 180),
  /** 登录滑块人机验证开关（NODE_ENV=production 时代码级强制为 true） */
  LOGIN_CAPTCHA_ENABLED: loginCaptchaResolution.enabled,
  LOGIN_CAPTCHA_FORCED_BY_PROD: loginCaptchaResolution.forcedByProduction,
  LOGIN_CAPTCHA_IGNORED_DISABLE_FLAG: loginCaptchaResolution.ignoredDisableFlag,
  /** 防暴破：同账号连续密码错误最大次数（窗口期内达到后触发冷却锁定） */
  LOGIN_LOCKOUT_MAX_ATTEMPTS: Math.max(3, Number(process.env.LOGIN_LOCKOUT_MAX_ATTEMPTS) || 5),
  /** 防暴破：账号失败统计窗口（分钟） */
  LOGIN_LOCKOUT_WINDOW_MINUTES: Math.max(1, Number(process.env.LOGIN_LOCKOUT_WINDOW_MINUTES) || 15),
  /** 防暴破：账号触发锁定后的冷却时长（分钟） */
  LOGIN_LOCKOUT_DURATION_MINUTES: Math.max(1, Number(process.env.LOGIN_LOCKOUT_DURATION_MINUTES) || 15),
  /** 防暴破：单 IP 每分钟最大登录尝试次数 */
  LOGIN_IP_MAX_PER_MINUTE: Math.max(5, Number(process.env.LOGIN_IP_MAX_PER_MINUTE) || 20),
  /** 防暴破：单 IP 每分钟最大验证码拉取/校验次数 */
  CAPTCHA_IP_MAX_PER_MINUTE: Math.max(10, Number(process.env.CAPTCHA_IP_MAX_PER_MINUTE) || 30),
  /** 帮助中心 PDF 导出字体路径（如 NotoSansSC-Regular.ttf），未配置时自动探测本机中文字体 */
  HELP_PDF_FONT_PATH: (process.env.HELP_PDF_FONT_PATH || '').trim(),
  /** 帮助中心导出任务缓存目录（默认位于项目数据目录） */
  HELP_EXPORT_DIR: (process.env.HELP_EXPORT_DIR || '').trim(),
  /** 帮助中心公开访问域名默认兜底（可被系统设置项 help_public_base_url 覆盖） */
  HELP_PUBLIC_BASE_URL: (process.env.HELP_PUBLIC_BASE_URL || '').trim(),
  /** 产品演示门户定时探活开关（默认开启，设为 false/0 可在单测或离线环境关闭） */
  DEMO_HEALTH_CHECK_ENABLED:
    process.env.DEMO_HEALTH_CHECK_ENABLED !== 'false' && process.env.DEMO_HEALTH_CHECK_ENABLED !== '0',
  /** 产品演示门户定时探活间隔（毫秒，默认 5 分钟） */
  DEMO_HEALTH_CHECK_INTERVAL_MS: Math.max(
    30_000,
    Number(process.env.DEMO_HEALTH_CHECK_INTERVAL_MS) || 5 * 60 * 1000
  ),
  /** 产品演示门户初始内部访问口令（仅在数据库未设置口令时用于首次初始化） */
  DEMO_INIT_ACCESS_CODE: (process.env.DEMO_INIT_ACCESS_CODE || '').trim(),
  NODE_ENV: nodeEnv
}

export function validateRuntimeSecurity() {
  return validateProductionSecurityEnv({
    nodeEnv: env.NODE_ENV,
    jwtSecret: env.JWT_SECRET,
    assetSecretKey: env.ASSET_SECRET_KEY,
    yunxiaoTokenSecret: env.YUNXIAO_TOKEN_SECRET,
    corsOrigin: env.CORS_ORIGIN,
    trustProxy: env.TRUST_PROXY
  })
}

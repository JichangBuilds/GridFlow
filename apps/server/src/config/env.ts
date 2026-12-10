import crypto from 'node:crypto'
import 'dotenv/config'

const nodeEnv = process.env.NODE_ENV || 'development'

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
  DEFAULT_MEMBER_PASSWORD: process.env.DEFAULT_MEMBER_PASSWORD?.trim() || '',
  YUNXIAO_API_BASE_URL: process.env.YUNXIAO_API_BASE_URL || 'https://openapi-rdc.aliyuncs.com',
  YUNXIAO_DEFAULT_ORG_ID: process.env.YUNXIAO_DEFAULT_ORG_ID?.trim() || '',
  YUNXIAO_DEFAULT_ORG_NAME: process.env.YUNXIAO_DEFAULT_ORG_NAME?.trim() || '',
  YUNXIAO_TOKEN_SECRET: process.env.YUNXIAO_TOKEN_SECRET || '',
  ASSET_SECRET_KEY: process.env.ASSET_SECRET_KEY || '',
  AUTO_MIGRATE_DDL: process.env.AUTO_MIGRATE_DDL !== 'false' && process.env.AUTO_MIGRATE_DDL !== '0',
  /** 部署在 Nginx 等反向代理之后时设为 true，日志才能从 X-Forwarded-For 取到真实客户端 IP */
  TRUST_PROXY: process.env.TRUST_PROXY === 'true' || process.env.TRUST_PROXY === '1',
  /** 登录日志与操作日志保留天数 */
  LOG_RETENTION_DAYS: Math.max(1, Number(process.env.LOG_RETENTION_DAYS) || 180),
  NODE_ENV: nodeEnv
}

/** 获取初始成员密码：优先读取环境变量，否则生成一次性随机高强度密码 */
export function resolveInitialMemberPassword(): string {
  return env.DEFAULT_MEMBER_PASSWORD || crypto.randomBytes(9).toString('base64url')
}

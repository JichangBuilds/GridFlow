import { isIP } from 'node:net'
import { fail } from './schema.js'

export function endpoint(host: string, port: number) {
  return `${isIP(host) === 6 ? '[' + host + ']' : host.toLowerCase()}:${port}`
}

export function configuredHostValue(config: string, key: string): string | undefined {
  try {
    const map: unknown = JSON.parse(config)
    if (map && typeof map === 'object' && !Array.isArray(map)) {
      const value = (map as Record<string, unknown>)[key]
      if (value === undefined || typeof value === 'string') return value
    }
  } catch { /* 不将配置内容带入异常 */ }
  fail(503, '服务器身份验证配置格式有误，请联系管理员')
}

import { createHash } from 'node:crypto'
import { isIP } from 'node:net'
import { env } from '../../config/env.js'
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

// 指纹通过受信任的部署配置分发。台账服务器额外绑定 ID，防止改址后复用其他服务器的指纹。
export function sshHostVerifier(host: string, port: number, serverId?: number) {
  const key = (serverId ? `server/${serverId}@` : 'custom@') + endpoint(host, port)
  const expected = configuredHostValue(env.ASSET_SSH_HOST_KEYS, key)
  if (!expected || !/^SHA256:[A-Za-z0-9+/]{43}=?$/.test(expected)) {
    fail(400, '该 SSH 主机尚未配置可信指纹，请联系管理员核验')
  }
  return (rawKey: Buffer) => {
    const actual = createHash('sha256').update(rawKey).digest('base64').replace(/=+$/, '')
    return 'SHA256:' + actual === expected.replace(/=+$/, '')
  }
}

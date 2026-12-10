import crypto from 'node:crypto'
import { env } from '../config/env.js'

const ALGORITHM = 'aes-256-gcm'
const IV_LENGTH = 12

function getKey(): Buffer {
  const raw = env.YUNXIAO_TOKEN_SECRET || `${env.JWT_SECRET}:yunxiao-pat-key-v1`
  return crypto.createHash('sha256').update(raw, 'utf8').digest()
}

export function encryptSecret(plainText: string): string {
  const iv = crypto.randomBytes(IV_LENGTH)
  const cipher = crypto.createCipheriv(ALGORITHM, getKey(), iv)
  const encrypted = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()])
  const authTag = cipher.getAuthTag()
  return `${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`
}

export function decryptSecret(cipherText: string): string {
  const parts = cipherText.split(':')
  if (parts.length !== 3) {
    throw new Error('已保存的云效令牌格式无效，请重新绑定')
  }
  const [ivHex, authTagHex, dataHex] = parts
  const decipher = crypto.createDecipheriv(ALGORITHM, getKey(), Buffer.from(ivHex, 'hex'))
  decipher.setAuthTag(Buffer.from(authTagHex, 'hex'))
  const decrypted = Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()])
  return decrypted.toString('utf8')
}

export function maskToken(token: string): string {
  const trimmed = token.trim()
  if (trimmed.length <= 10) {
    return `${trimmed.slice(0, 3)}****`
  }
  return `${trimmed.slice(0, 7)}****${trimmed.slice(-4)}`
}

function assetKey() {
  const raw = env.ASSET_SECRET_KEY || env.YUNXIAO_TOKEN_SECRET || `${env.JWT_SECRET}:asset-secret-key-v1`
  return crypto.createHash('sha256').update(raw).digest()
}

export function encryptAssetSecret(value: string) {
  const iv = crypto.randomBytes(IV_LENGTH)
  const cipher = crypto.createCipheriv(ALGORITHM, assetKey(), iv)
  const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
  return [iv, cipher.getAuthTag(), ciphertext].map(part => part.toString('hex')).join(':')
}

export function decryptAssetSecret(value: string) {
  const [iv, tag, ciphertext] = value.split(':').map(part => Buffer.from(part, 'hex'))
  const cipher = crypto.createDecipheriv(ALGORITHM, assetKey(), iv)
  cipher.setAuthTag(tag)
  return Buffer.concat([cipher.update(ciphertext), cipher.final()]).toString('utf8')
}

export function maskAssetSecret(value: string) {
  return value.length > 12 ? `${value.slice(0, 4)}****${value.slice(-4)}` : '••••••••'
}

import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { test } from 'node:test'
import Fastify from 'fastify'
import cors from '@fastify/cors'
import {
  DEFAULT_DEV_JWT_SECRET,
  resolveCorsOriginOption,
  validateProductionSecurityEnv
} from '../src/config/env.ts'

test('resolveCorsOriginOption：生产环境留空或配置 * 禁用跨域反射，显式白名单正常解析', () => {
  assert.equal(resolveCorsOriginOption('production', ''), false)
  assert.equal(resolveCorsOriginOption('production', '   '), false)
  assert.equal(resolveCorsOriginOption('production', undefined), false)
  assert.equal(resolveCorsOriginOption('production', '*'), false)
  assert.deepEqual(
    resolveCorsOriginOption('production', 'https://app.example.com, https://admin.example.com '),
    ['https://app.example.com', 'https://admin.example.com']
  )
  assert.deepEqual(resolveCorsOriginOption('development', undefined), ['http://localhost:5173'])
  assert.deepEqual(resolveCorsOriginOption('development', '"http://localhost:5173"'), [
    'http://localhost:5173'
  ])
  assert.equal(resolveCorsOriginOption('development', ''), false)
})

test('@fastify/cors 在生产 CORS_ORIGIN 留空时不反射任意恶意 Origin', async () => {
  const app = Fastify()
  await app.register(cors, {
    origin: resolveCorsOriginOption('production', ''),
    credentials: true
  })
  app.get('/api/ping', async () => ({ ok: true }))

  const res = await app.inject({
    method: 'GET',
    url: '/api/ping',
    headers: { origin: 'https://evil.example.com' }
  })
  assert.equal(res.statusCode, 200)
  assert.equal(res.headers['access-control-allow-origin'], undefined)

  await app.close()
})

test('validateProductionSecurityEnv：生产环境拦截弱/默认 JWT_SECRET 与通配符 CORS，提示独立密钥与 TRUST_PROXY', () => {
  const bad = validateProductionSecurityEnv({
    nodeEnv: 'production',
    jwtSecret: DEFAULT_DEV_JWT_SECRET,
    assetSecretKey: '',
    yunxiaoTokenSecret: 'some-secret',
    corsOrigin: '*',
    trustProxy: false
  })
  assert.equal(bad.errors.length, 2)
  assert.equal(bad.warnings.length, 2)
  assert.ok(bad.errors.some(msg => msg.includes('JWT_SECRET')))
  assert.ok(bad.errors.some(msg => msg.includes('CORS_ORIGIN')))

  const placeholder = validateProductionSecurityEnv({
    nodeEnv: 'production',
    jwtSecret: 'please-replace-with-openssl-rand-hex-32',
    assetSecretKey: 'a'.repeat(32),
    yunxiaoTokenSecret: 'b'.repeat(32),
    corsOrigin: '',
    trustProxy: true
  })
  assert.equal(placeholder.errors.length, 1)
  assert.equal(placeholder.warnings.length, 0)

  const good = validateProductionSecurityEnv({
    nodeEnv: 'production',
    jwtSecret: 'a'.repeat(32),
    assetSecretKey: randomBytes(32).toString('hex'),
    yunxiaoTokenSecret: 'c'.repeat(32),
    corsOrigin: '',
    trustProxy: true
  })
  assert.deepEqual(good, { errors: [], warnings: [] })

  const dev = validateProductionSecurityEnv({
    nodeEnv: 'development',
    jwtSecret: DEFAULT_DEV_JWT_SECRET,
    assetSecretKey: '',
    yunxiaoTokenSecret: '',
    corsOrigin: '',
    trustProxy: false
  })
  assert.deepEqual(dev, { errors: [], warnings: [] })
})

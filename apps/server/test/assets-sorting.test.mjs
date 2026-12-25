import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  compareCloudAccountsDefault,
  compareServersDefault,
  compareServicesDefault
} from '../src/modules/assets/formatters.ts'

test('compareServersDefault 按环境优先级聚合且同环境内临期/过期置顶，已废弃沉底', () => {
  const list = [
    { status: 'DEPRECATED', expireUrgency: 'NONE', daysToExpire: null, env: 'PROD', name: 'old' },
    { status: 'ACTIVE', expireUrgency: 'NORMAL', daysToExpire: 120, env: 'TEST', name: 'test-1' },
    { status: 'ACTIVE', expireUrgency: 'NORMAL', daysToExpire: 120, env: 'PROD', name: 'prod-1' },
    { status: 'ACTIVE', expireUrgency: 'EXPIRED', daysToExpire: -3, env: 'TEST', name: 'expired-test' },
    { status: 'ACTIVE', expireUrgency: 'URGENT', daysToExpire: 12, env: 'PROD', name: 'urgent-prod' }
  ]

  list.sort(compareServersDefault)
  assert.deepEqual(
    list.map((i) => i.name),
    ['urgent-prod', 'prod-1', 'expired-test', 'test-1', 'old']
  )
})

test('compareServicesDefault 按宿主机聚合且同机按端口升序', () => {
  const list = [
    { hostIp: '10.0.0.2', port: 9000, name: 'b', server: { name: '主机A' } },
    { hostIp: '10.0.0.3', port: 8080, name: 'c', server: { name: '主机B' } },
    { hostIp: '10.0.0.2', port: 8081, name: 'a', server: { name: '主机A' } }
  ]

  list.sort(compareServicesDefault)
  assert.deepEqual(
    list.map((i) => `${i.server?.name}:${i.port}`),
    ['主机A:8081', '主机A:9000', '主机B:8080']
  )
})

test('compareCloudAccountsDefault 按云厂商优先级与 API 启用状态排序', () => {
  const list = [
    { provider: '腾讯云', apiEnabled: false, entityName: '腾讯主体' },
    { provider: '阿里云', apiEnabled: false, entityName: '阿里未启' },
    { provider: '阿里云', apiEnabled: true, entityName: '阿里已启' },
    { provider: '华为云', apiEnabled: false, entityName: '华为主体' }
  ]

  list.sort(compareCloudAccountsDefault)
  assert.deepEqual(
    list.map((i) => i.entityName),
    ['阿里已启', '阿里未启', '华为主体', '腾讯主体']
  )
})

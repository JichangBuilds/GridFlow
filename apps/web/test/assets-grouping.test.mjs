import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  groupCloudAccounts,
  groupMiniPrograms,
  groupServers,
  groupServices,
  sortServers,
  sortServices
} from '../src/components/assets/grouping.ts'

test('sortServers 与 groupServers 按运行状态、到期紧急度与环境优先级有序排布', () => {
  const rows = [
    {
      id: 1,
      name: '测试机-B',
      provider: '阿里云',
      ip: '1.1.1.1',
      internalIp: null,
      env: 'TEST',
      purpose: '',
      status: 'ACTIVE',
      expireAt: '2027-06-01',
      sshPort: 22,
      sshAccount: 'root',
      panelType: 'NONE',
      panelUrl: null,
      panelAccount: null,
      hasSshPassword: false,
      hasPanelPassword: false,
      sshPasswordMask: null,
      panelPasswordMask: null,
      expireUrgency: 'NORMAL',
      daysToExpire: 200,
      cloudAccountId: null,
      serviceCount: 2,
      cloudAccount: null,
      projectId: null,
      project: null,
      remark: null
    },
    {
      id: 2,
      name: '废弃老机器',
      provider: '腾讯云',
      ip: '2.2.2.2',
      internalIp: null,
      env: 'PROD',
      purpose: '',
      status: 'DEPRECATED',
      expireAt: '2025-01-01',
      sshPort: 22,
      sshAccount: 'root',
      panelType: 'NONE',
      panelUrl: null,
      panelAccount: null,
      hasSshPassword: false,
      hasPanelPassword: false,
      sshPasswordMask: null,
      panelPasswordMask: null,
      expireUrgency: 'NONE',
      daysToExpire: null,
      cloudAccountId: null,
      serviceCount: 0,
      cloudAccount: null,
      projectId: null,
      project: null,
      remark: null
    },
    {
      id: 3,
      name: '生产核心-A',
      provider: '华为云',
      ip: '3.3.3.3',
      internalIp: null,
      env: 'PROD',
      purpose: '',
      status: 'ACTIVE',
      expireAt: '2026-12-30',
      sshPort: 22,
      sshAccount: 'root',
      panelType: 'ONE_PANEL',
      panelUrl: null,
      panelAccount: null,
      hasSshPassword: false,
      hasPanelPassword: false,
      sshPasswordMask: null,
      panelPasswordMask: null,
      expireUrgency: 'URGENT',
      daysToExpire: 5,
      cloudAccountId: null,
      serviceCount: 8,
      cloudAccount: null,
      projectId: 10,
      project: { id: 10, name: '核心平台' },
      remark: null
    }
  ]

  const sorted = sortServers(rows, 'default')
  assert.deepEqual(
    sorted.map((r) => r.id),
    [3, 1, 2]
  )

  const byEnv = groupServers(rows, 'env', 'default')
  assert.deepEqual(
    byEnv.map((g) => g.label),
    ['生产环境', '测试环境']
  )
  assert.equal(byEnv[0].metaText, '8 个部署服务 · 1 台临期/过期')
  assert.equal(byEnv[1].metaText, '2 个部署服务')

  const byServices = sortServers(rows, 'services')
  assert.deepEqual(
    byServices.map((r) => r.id),
    [3, 1, 2]
  )
})

test('groupServices 默认按宿主机分组且组内按端口号升序并汇总端口范围', () => {
  const rows = [
    {
      id: 1,
      name: 'admin-api',
      systemModule: '后端',
      serverId: 10,
      hostIp: '10.0.0.2',
      port: 8090,
      redisHost: null,
      redisDb: null,
      env: 'PROD',
      server: { id: 10, name: '生产主机-1', ip: '10.0.0.2', purpose: '', env: 'PROD' },
      projectId: 1,
      project: { id: 1, name: '核心系统' },
      remark: null
    },
    {
      id: 2,
      name: 'gateway',
      systemModule: '网关',
      serverId: 10,
      hostIp: '10.0.0.2',
      port: 8080,
      redisHost: null,
      redisDb: null,
      env: 'PROD',
      server: { id: 10, name: '生产主机-1', ip: '10.0.0.2', purpose: '', env: 'PROD' },
      projectId: 1,
      project: { id: 1, name: '核心系统' },
      remark: null
    },
    {
      id: 3,
      name: 'test-job',
      systemModule: '定时任务',
      serverId: 11,
      hostIp: '10.0.0.3',
      port: 9001,
      redisHost: null,
      redisDb: null,
      env: 'TEST',
      server: { id: 11, name: '测试主机-2', ip: '10.0.0.3', purpose: '', env: 'TEST' },
      projectId: null,
      project: null,
      remark: null
    }
  ]

  const byHost = groupServices(rows, 'host')
  assert.equal(byHost.length, 2)
  assert.equal(byHost[0].label, '生产主机-1')
  assert.equal(byHost[0].metaText, ':8080 – :8090')
  assert.deepEqual(
    byHost[0].items.map((i) => i.port),
    [8080, 8090]
  )
  assert.equal(byHost[1].metaText, ':9001')

  assert.deepEqual(
    sortServices(rows, 'host_port').map((i) => `${i.hostIp}:${i.port}`),
    ['10.0.0.2:8080', '10.0.0.2:8090', '10.0.0.3:9001']
  )
  assert.deepEqual(
    sortServices(rows, 'port').map((i) => i.port),
    [8080, 8090, 9001]
  )
})

test('groupMiniPrograms 与 groupCloudAccounts 正确按客户/云厂商聚合统计', () => {
  const minis = [
    {
      id: 1,
      customerName: '示例客户B',
      name: '患者端',
      appId: 'wx1',
      hasAppSecret: true,
      appSecretMask: '****',
      adminName: null,
      adminContact: null,
      annualReviewDate: '2027-03-01',
      reviewUrgency: 'NORMAL',
      daysToReview: 60,
      projectId: null,
      project: null,
      remark: null
    },
    {
      id: 2,
      customerName: '示例客户A',
      name: '运维端',
      appId: 'wx2',
      hasAppSecret: true,
      appSecretMask: '****',
      adminName: null,
      adminContact: null,
      annualReviewDate: '2026-12-10',
      reviewUrgency: 'EXPIRED',
      daysToReview: -15,
      projectId: null,
      project: null,
      remark: null
    }
  ]

  const mpGroups = groupMiniPrograms(minis, 'customer')
  assert.deepEqual(
    mpGroups.map((g) => g.label),
    ['示例客户A', '示例客户B']
  )

  const clouds = [
    {
      id: 1,
      provider: '腾讯云',
      entityName: '腾讯主体',
      consoleUrl: null,
      account: 'tx',
      hasPassword: true,
      passwordMask: '****',
      contact: null,
      serverCount: 2,
      domainCount: 0,
      apiEnabled: false,
      hasApiKey: false,
      apiAccessKeyIdMask: null,
      apiAccessKeySecMask: null,
      apiDnsReadOnly: false,
      apiLastSyncAt: null,
      apiLastSyncStatus: null,
      apiLastSyncError: null,
      remark: null
    },
    {
      id: 2,
      provider: '阿里云',
      entityName: '阿里主体A',
      consoleUrl: null,
      account: 'ali',
      hasPassword: true,
      passwordMask: '****',
      contact: null,
      serverCount: 3,
      domainCount: 5,
      apiEnabled: true,
      hasApiKey: true,
      apiAccessKeyIdMask: '****',
      apiAccessKeySecMask: '****',
      apiDnsReadOnly: false,
      apiLastSyncAt: null,
      apiLastSyncStatus: 'OK',
      apiLastSyncError: null,
      remark: null
    }
  ]

  const cloudGroups = groupCloudAccounts(clouds, 'provider')
  assert.deepEqual(
    cloudGroups.map((g) => g.label),
    ['阿里云', '腾讯云']
  )
  assert.equal(cloudGroups[0].metaText, '3 台主机 · 5 个域名')
})

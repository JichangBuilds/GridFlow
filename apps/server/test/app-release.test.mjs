import assert from 'node:assert/strict'
import { test } from 'node:test'
import zlib from 'node:zlib'
import {
  computeDeviceBucket,
  evaluateAppUpdateCheck,
  parseWhitelistDevices,
  serializeWhitelistDevices
} from '../src/modules/app-release/checker.ts'
import { extractWgtManifestMeta } from '../src/modules/app-release/wgt-manifest.ts'
import { ALL_PERMISSION_CODES, expandPermissionDependencies } from '@proj-manager/shared'
import { resolveOperationMeta } from '../src/modules/system/operation-catalog.ts'

function makePkg(overrides = {}) {
  return {
    id: 1,
    platform: 'ALL',
    packageType: 'WGT',
    channel: 'prod',
    versionName: '1.1.0',
    versionCode: 10100,
    minNativeVersionCode: null,
    downloadUrl: 'https://obs.example.com/demo-1.1.0.wgt',
    fileName: 'demo-1.1.0.wgt',
    fileSize: 2048000,
    checksumSha256: 'a'.repeat(64),
    checksumMd5: 'b'.repeat(32),
    forceUpdate: false,
    silentUpdate: true,
    rolloutPercent: 100,
    whitelistDevicesJson: '[]',
    releaseNotes: '修复若干问题',
    status: 'PUBLISHED',
    publishedAt: new Date('2026-12-16T08:00:00.000Z'),
    ...overrides
  }
}

test('parseWhitelistDevices / serializeWhitelistDevices 去重与容错', () => {
  assert.deepEqual(parseWhitelistDevices('["dev-1", " dev-2 ", "dev-1", ""]'), ['dev-1', 'dev-2'])
  assert.deepEqual(parseWhitelistDevices('not-json'), [])
  assert.equal(serializeWhitelistDevices(['a', ' a ', 'b', '']), '["a","b"]')
})

test('基础版本比对：仅返回高于当前 versionCode 且已发布的版本', () => {
  const packages = [
    makePkg({ id: 1, versionCode: 10100, versionName: '1.1.0', status: 'PUBLISHED' }),
    makePkg({ id: 2, versionCode: 10200, versionName: '1.2.0', status: 'DRAFT' }),
    makePkg({ id: 3, versionCode: 10300, versionName: '1.3.0', status: 'ROLLED_BACK' })
  ]

  const res = evaluateAppUpdateCheck({
    appKey: 'demo-app',
    appName: '示例APP',
    platform: 'ANDROID',
    channel: 'prod',
    currentVersionCode: 10000,
    nativeVersionCode: 10000,
    deviceId: 'device-001',
    packages
  })

  assert.equal(res.hasUpdate, true)
  assert.equal(res.latest?.versionCode, 10100)
  assert.equal(res.rolloutReason, 'FULL')

  const alreadyLatest = evaluateAppUpdateCheck({
    appKey: 'demo-app',
    appName: '示例APP',
    platform: 'ANDROID',
    channel: 'prod',
    currentVersionCode: 10100,
    nativeVersionCode: 10100,
    deviceId: 'device-001',
    packages
  })
  assert.equal(alreadyLatest.hasUpdate, false)
  assert.equal(alreadyLatest.latest, null)
})

test('灰度分桶与白名单：rolloutPercent=0 仅白名单命中，灰度按设备稳定分桶', () => {
  const pkg = makePkg({
    id: 42,
    versionCode: 10500,
    versionName: '1.5.0',
    rolloutPercent: 0,
    whitelistDevicesJson: JSON.stringify(['qa-iphone-01'])
  })

  const whitelistRes = evaluateAppUpdateCheck({
    appKey: 'demo-app',
    appName: '示例APP',
    platform: 'IOS',
    channel: 'prod',
    currentVersionCode: 10000,
    nativeVersionCode: 10000,
    deviceId: 'qa-iphone-01',
    packages: [pkg]
  })
  assert.equal(whitelistRes.hasUpdate, true)
  assert.equal(whitelistRes.rolloutReason, 'WHITELIST')

  const normalRes = evaluateAppUpdateCheck({
    appKey: 'demo-app',
    appName: '示例APP',
    platform: 'IOS',
    channel: 'prod',
    currentVersionCode: 10000,
    nativeVersionCode: 10000,
    deviceId: 'normal-user-99',
    packages: [pkg]
  })
  assert.equal(normalRes.hasUpdate, false)

  // 确定性分桶验证
  const bucket = computeDeviceBucket('demo-app', 42, 'gray-device-a')
  assert.equal(bucket, computeDeviceBucket('demo-app', 42, 'gray-device-a'))
  const grayPkg = makePkg({ id: 42, versionCode: 10500, rolloutPercent: bucket + 1 })
  const grayHit = evaluateAppUpdateCheck({
    appKey: 'demo-app',
    appName: '示例APP',
    platform: 'ANDROID',
    channel: 'prod',
    currentVersionCode: 10000,
    nativeVersionCode: 10000,
    deviceId: 'gray-device-a',
    packages: [grayPkg]
  })
  assert.equal(grayHit.hasUpdate, true)
  assert.equal(grayHit.rolloutReason, 'GRAY')
})

test('WGT 最低宿主版本校验：老基座跳过不兼容 WGT 并降级匹配 APK 整包', () => {
  const packages = [
    makePkg({
      id: 10,
      platform: 'ALL',
      packageType: 'WGT',
      versionCode: 20100,
      versionName: '2.1.0',
      minNativeVersionCode: 20000
    }),
    makePkg({
      id: 9,
      platform: 'ANDROID',
      packageType: 'APK',
      versionCode: 20000,
      versionName: '2.0.0',
      forceUpdate: true
    })
  ]

  const oldShellRes = evaluateAppUpdateCheck({
    appKey: 'demo-app',
    appName: '示例APP',
    platform: 'ANDROID',
    channel: 'prod',
    currentVersionCode: 10500,
    nativeVersionCode: 10000,
    deviceId: 'android-old',
    packages
  })
  assert.equal(oldShellRes.hasUpdate, true)
  assert.equal(oldShellRes.latest?.packageType, 'APK')
  assert.equal(oldShellRes.latest?.versionCode, 20000)
  assert.equal(oldShellRes.nativeUpgradeRequired, true)
  assert.equal(oldShellRes.latest?.forceUpdate, true)
  assert.equal(oldShellRes.latest?.silentUpdate, false)

  const newShellRes = evaluateAppUpdateCheck({
    appKey: 'demo-app',
    appName: '示例APP',
    platform: 'ANDROID',
    channel: 'prod',
    currentVersionCode: 20000,
    nativeVersionCode: 20000,
    deviceId: 'android-new',
    packages
  })
  assert.equal(newShellRes.hasUpdate, true)
  assert.equal(newShellRes.latest?.packageType, 'WGT')
  assert.equal(newShellRes.latest?.versionCode, 20100)
})

test('跨版本升级聚合中间版本的 forceUpdate 强制标志', () => {
  const packages = [
    makePkg({ id: 1, versionCode: 10100, versionName: '1.1.0', forceUpdate: true, silentUpdate: false }),
    makePkg({ id: 2, versionCode: 10200, versionName: '1.2.0', forceUpdate: false, silentUpdate: true })
  ]

  const res = evaluateAppUpdateCheck({
    appKey: 'demo-app',
    appName: '示例APP',
    platform: 'ANDROID',
    channel: 'prod',
    currentVersionCode: 10000,
    nativeVersionCode: 10000,
    deviceId: 'dev-x',
    packages
  })

  assert.equal(res.hasUpdate, true)
  assert.equal(res.latest?.versionCode, 10200)
  assert.equal(res.latest?.forceUpdate, true)
  assert.equal(res.latest?.silentUpdate, false)
})

test('版本发布权限码依赖链与操作日志目录登记完整', () => {
  assert.ok(ALL_PERMISSION_CODES.includes('release:app:view'))
  assert.ok(ALL_PERMISSION_CODES.includes('release:app:manage'))
  assert.deepEqual(expandPermissionDependencies(['release:app:manage']), [
    'release:app:view',
    'release:app:manage'
  ])
  assert.deepEqual(resolveOperationMeta('POST', '/api/app-release/packages/:id/publish'), {
    module: '版本发布',
    action: '发布应用版本包'
  })
  assert.deepEqual(resolveOperationMeta('POST', '/api/app-release/packages/:id/rollback'), {
    module: '版本发布',
    action: '回滚应用版本包'
  })
})

function buildSingleFileZip(fileName, content, method = 8) {
  const nameBuf = Buffer.from(fileName, 'utf8')
  const rawBuf = Buffer.from(content, 'utf8')
  const dataBuf = method === 8 ? zlib.deflateRawSync(rawBuf) : rawBuf

  const localHeader = Buffer.alloc(30 + nameBuf.length)
  localHeader.writeUInt32LE(0x04034b50, 0)
  localHeader.writeUInt16LE(20, 4)
  localHeader.writeUInt16LE(method, 8)
  localHeader.writeUInt32LE(dataBuf.length, 18)
  localHeader.writeUInt32LE(rawBuf.length, 22)
  localHeader.writeUInt16LE(nameBuf.length, 26)
  nameBuf.copy(localHeader, 30)

  const cdOffset = localHeader.length + dataBuf.length
  const cdHeader = Buffer.alloc(46 + nameBuf.length)
  cdHeader.writeUInt32LE(0x02014b50, 0)
  cdHeader.writeUInt16LE(20, 4)
  cdHeader.writeUInt16LE(20, 6)
  cdHeader.writeUInt16LE(method, 10)
  cdHeader.writeUInt32LE(dataBuf.length, 20)
  cdHeader.writeUInt32LE(rawBuf.length, 24)
  cdHeader.writeUInt16LE(nameBuf.length, 28)
  cdHeader.writeUInt32LE(0, 42)
  nameBuf.copy(cdHeader, 46)

  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(1, 8)
  eocd.writeUInt16LE(1, 10)
  eocd.writeUInt32LE(cdHeader.length, 12)
  eocd.writeUInt32LE(cdOffset, 16)

  return Buffer.concat([localHeader, dataBuf, cdHeader, eocd])
}

test('老宿主跳过不兼容 WGT 并降级命中应用市场 STORE 更新', () => {
  const packages = [
    makePkg({
      id: 2,
      platform: 'ANDROID',
      packageType: 'WGT',
      versionName: '1.2.1',
      versionCode: 121,
      minNativeVersionCode: 120,
      silentUpdate: true
    }),
    makePkg({
      id: 3,
      platform: 'ANDROID',
      packageType: 'STORE',
      versionName: '1.2.0',
      versionCode: 120,
      minNativeVersionCode: null,
      forceUpdate: true,
      silentUpdate: false,
      downloadUrl: 'https://appgallery.huawei.com/app/C123456',
      fileSize: 0,
      checksumSha256: null,
      releaseNotes: '请前往应用市场升级主包'
    })
  ]

  const res = evaluateAppUpdateCheck({
    appKey: 'demo-app',
    uniAppId: '__UNI__DEMO001',
    packageName: 'com.example.demo',
    appName: '示例APP',
    platform: 'ANDROID',
    channel: 'prod',
    currentVersionCode: 101,
    nativeVersionCode: 101,
    deviceId: 'android-001',
    packages
  })
  assert.equal(res.hasUpdate, true)
  assert.equal(res.nativeUpgradeRequired, true)
  assert.equal(res.latest?.packageType, 'STORE')
  assert.equal(res.latest?.downloadUrl, 'https://appgallery.huawei.com/app/C123456')
  assert.equal(res.latest?.forceUpdate, true)
  assert.equal(res.latest?.silentUpdate, false)
})

test('WGT manifest.json 解析器支持 Deflate/Stored 压缩与带注释 JSON，损坏文件安全返回 null', () => {
  const manifestText = `\uFEFF// UniApp manifest
{
  "id": "__UNI__DEMO001",
  "name": "示例移动应用",
  "version": {
    "name": "1.0.2",
    "code": "102"
  }
}`
  const deflateZip = buildSingleFileZip('manifest.json', manifestText, 8)
  assert.deepEqual(extractWgtManifestMeta(deflateZip), {
    uniAppId: '__UNI__DEMO001',
    appName: '示例移动应用',
    versionName: '1.0.2',
    versionCode: 102
  })

  const storedZip = buildSingleFileZip('./manifest.json', manifestText, 0)
  assert.equal(extractWgtManifestMeta(storedZip)?.versionCode, 102)

  assert.equal(extractWgtManifestMeta(Buffer.from('not-a-zip')), null)
})

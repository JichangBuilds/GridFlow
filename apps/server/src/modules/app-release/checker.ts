import crypto from 'node:crypto'
import type {
  AppReleasePackageStatus,
  AppReleasePackageType,
  AppReleasePlatform,
  AppReleaseRolloutReason,
  PublicAppUpdateCheckResultDTO
} from '@proj-manager/shared'

export interface CheckableAppPackage {
  id: number
  platform: AppReleasePlatform
  packageType: AppReleasePackageType
  channel: string
  versionName: string
  versionCode: number
  minNativeVersionCode: number | null
  downloadUrl: string
  fileName: string | null
  fileSize: number
  checksumSha256: string | null
  checksumMd5: string | null
  forceUpdate: boolean
  silentUpdate: boolean
  rolloutPercent: number
  whitelistDevicesJson: string
  releaseNotes: string
  status: AppReleasePackageStatus
  publishedAt: Date | null
}

export interface EvaluateAppUpdateInput {
  appKey: string
  uniAppId?: string | null
  packageName?: string | null
  appName: string
  platform: Exclude<AppReleasePlatform, 'ALL'>
  channel: string
  currentVersionCode: number
  nativeVersionCode: number | null
  deviceId: string | null
  packageTypeFilter?: AppReleasePackageType | null
  packages: readonly CheckableAppPackage[]
}

export function parseWhitelistDevices(raw: string | null | undefined): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const set = new Set<string>()
    for (const item of parsed) {
      const val = String(item ?? '').trim()
      if (val) set.add(val)
    }
    return [...set]
  } catch {
    return []
  }
}

export function serializeWhitelistDevices(items: readonly string[] | undefined): string {
  if (!items || items.length === 0) return '[]'
  const set = new Set<string>()
  for (const item of items) {
    const val = String(item ?? '').trim()
    if (val) set.add(val)
  }
  return JSON.stringify([...set])
}

/**
 * 确定性灰度哈希分桶 [0, 99]：同一设备对同一版本包永远落入同一分桶，避免刷新抖动。
 */
export function computeDeviceBucket(appKey: string, packageId: number, deviceId: string): number {
  const digest = crypto
    .createHash('sha256')
    .update(`${appKey}:${packageId}:${deviceId.trim()}`, 'utf8')
    .digest()
  return digest.readUInt32BE(0) % 100
}

function resolveRolloutEligibility(
  appKey: string,
  pkg: CheckableAppPackage,
  deviceId: string | null
): AppReleaseRolloutReason | null {
  const normalizedDevice = deviceId?.trim() || ''
  if (normalizedDevice) {
    const whitelist = parseWhitelistDevices(pkg.whitelistDevicesJson)
    if (whitelist.includes(normalizedDevice)) {
      return 'WHITELIST'
    }
  }
  if (pkg.rolloutPercent >= 100) {
    return 'FULL'
  }
  if (pkg.rolloutPercent <= 0) {
    return null
  }
  if (!normalizedDevice) {
    // 未提供 deviceId 时无法做稳定分桶，仅接受全量包
    return null
  }
  const bucket = computeDeviceBucket(appKey, pkg.id, normalizedDevice)
  return bucket < pkg.rolloutPercent ? 'GRAY' : null
}

function isPlatformCompatible(
  pkgPlatform: AppReleasePlatform,
  clientPlatform: Exclude<AppReleasePlatform, 'ALL'>
): boolean {
  return pkgPlatform === 'ALL' || pkgPlatform === clientPlatform
}

function packageTypePriority(pkgType: AppReleasePackageType): number {
  // 同 versionCode 下：WGT 热更新最优先（体积小）；其次整包 APK/IPA/HAP；应用市场跳转 STORE 兜底
  if (pkgType === 'WGT') return 0
  if (pkgType === 'STORE') return 2
  return 1
}

/**
 * 纯函数客户端检查更新匹配引擎：
 * 1) 过滤 status === 'PUBLISHED'、channel 匹配、platform 兼容、versionCode > currentVersionCode 的包
 * 2) 校验灰度放量与白名单设备资格
 * 3) 若客户端上报了 nativeVersionCode，跳过 minNativeVersionCode > nativeVersionCode 的 WGT 热更新包，
 *    自动降级匹配可用整包（APK/IPA/HAP），若无可用整包则标记 nativeUpgradeRequired=true
 * 4) 聚合中间版本强制更新标志：从 currentVersionCode 到目标版本间若存在任意命中资格的强制更新包，则强制更新生效
 */
export function evaluateAppUpdateCheck(input: EvaluateAppUpdateInput): PublicAppUpdateCheckResultDTO {
  const normalizedChannel = input.channel.trim() || 'prod'
  const effectiveNative = input.nativeVersionCode

  const higherPublished = input.packages
    .filter((pkg) => {
      if (pkg.status !== 'PUBLISHED') return false
      if (pkg.channel !== normalizedChannel) return false
      if (!isPlatformCompatible(pkg.platform, input.platform)) return false
      if (input.packageTypeFilter && pkg.packageType !== input.packageTypeFilter) return false
      if (pkg.versionCode <= input.currentVersionCode) return false
      return true
    })
    .sort((a, b) => {
      if (b.versionCode !== a.versionCode) return b.versionCode - a.versionCode
      return packageTypePriority(a.packageType) - packageTypePriority(b.packageType) || b.id - a.id
    })

  const eligible: Array<{ pkg: CheckableAppPackage; reason: AppReleaseRolloutReason }> = []
  for (const pkg of higherPublished) {
    const reason = resolveRolloutEligibility(input.appKey, pkg, input.deviceId)
    if (reason) {
      eligible.push({ pkg, reason })
    }
  }

  let nativeUpgradeRequired = false
  let chosen: { pkg: CheckableAppPackage; reason: AppReleaseRolloutReason } | null = null

  for (const entry of eligible) {
    const { pkg } = entry
    if (
      pkg.packageType === 'WGT' &&
      pkg.minNativeVersionCode !== null &&
      effectiveNative !== null &&
      effectiveNative < pkg.minNativeVersionCode
    ) {
      nativeUpgradeRequired = true
      continue
    }
    chosen = entry
    break
  }

  if (!chosen) {
    return {
      hasUpdate: false,
      appKey: input.appKey,
      uniAppId: input.uniAppId ?? null,
      packageName: input.packageName ?? null,
      appName: input.appName,
      platform: input.platform,
      channel: normalizedChannel,
      currentVersionCode: input.currentVersionCode,
      nativeVersionCode: effectiveNative,
      rolloutReason: 'NONE',
      nativeUpgradeRequired,
      latest: null
    }
  }

  // 若跨版本升级，中间任意一个同条件命中资格的版本声明了 forceUpdate，则最终仍要求强制更新
  const aggregatedForceUpdate = eligible.some(
    ({ pkg }) =>
      pkg.versionCode <= chosen!.pkg.versionCode &&
      pkg.forceUpdate &&
      !(
        pkg.packageType === 'WGT' &&
        pkg.minNativeVersionCode !== null &&
        effectiveNative !== null &&
        effectiveNative < pkg.minNativeVersionCode
      )
  )

  const target = chosen.pkg
  return {
    hasUpdate: true,
    appKey: input.appKey,
    uniAppId: input.uniAppId ?? null,
    packageName: input.packageName ?? null,
    appName: input.appName,
    platform: input.platform,
    channel: normalizedChannel,
    currentVersionCode: input.currentVersionCode,
    nativeVersionCode: effectiveNative,
    rolloutReason: chosen.reason,
    nativeUpgradeRequired: target.packageType !== 'WGT' ? nativeUpgradeRequired : false,
    latest: {
      id: target.id,
      versionName: target.versionName,
      versionCode: target.versionCode,
      platform: target.platform,
      packageType: target.packageType,
      channel: target.channel,
      downloadUrl: target.downloadUrl,
      fileName: target.fileName,
      fileSize: target.fileSize,
      checksumSha256: target.checksumSha256,
      checksumMd5: target.checksumMd5,
      forceUpdate: aggregatedForceUpdate,
      silentUpdate: target.packageType === 'WGT' && !aggregatedForceUpdate ? target.silentUpdate : false,
      minNativeVersionCode: target.minNativeVersionCode,
      releaseNotes: target.releaseNotes,
      publishedAt: target.publishedAt ? target.publishedAt.toISOString() : null
    }
  }
}

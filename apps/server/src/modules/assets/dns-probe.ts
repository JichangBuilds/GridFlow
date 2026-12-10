import { Resolver } from 'node:dns/promises'
import type { DnsRecordProbeResultDTO, DomainNsCheckResultDTO } from '@proj-manager/shared'

const PUBLIC_DNS_SERVERS = ['223.5.5.5', '119.29.29.29']

function normalizeHost(host: string): string {
  return host.trim().toLowerCase().replace(/\.+$/, '')
}

function normalizeText(value: string): string {
  return value.trim().replace(/^"(.*)"$/, '$1')
}

async function runWithFallback<T>(
  fn: (resolver: Resolver) => Promise<T>
): Promise<{ data: T; resolverUsed: string }> {
  const pub = new Resolver({ timeout: 3500, tries: 1 })
  pub.setServers(PUBLIC_DNS_SERVERS)
  try {
    const data = await fn(pub)
    return { data, resolverUsed: '阿里云公共 DNS (223.5.5.5)' }
  } catch (pubErr) {
    const code = (pubErr as NodeJS.ErrnoException)?.code
    // If authoritative NXDOMAIN / NODATA from public DNS, no need to blame network; return directly
    if (code === 'ENOTFOUND' || code === 'ENODATA') {
      throw Object.assign(pubErr as Error, { resolverUsed: '阿里云公共 DNS (223.5.5.5)' })
    }
    const sys = new Resolver({ timeout: 3500, tries: 1 })
    try {
      const data = await fn(sys)
      return { data, resolverUsed: '服务器默认 DNS' }
    } catch (sysErr) {
      throw Object.assign(sysErr as Error, { resolverUsed: '服务器默认 DNS' })
    }
  }
}

export async function checkDomainNs(
  domainName: string,
  punycode: string | null,
  expectedNsRaw: string[]
): Promise<DomainNsCheckResultDTO> {
  const queryTarget = normalizeHost(punycode || domainName)
  const expectedNs = Array.from(new Set(expectedNsRaw.map(normalizeHost).filter(Boolean))).sort()
  const checkedAt = new Date().toISOString()

  try {
    const { data, resolverUsed } = await runWithFallback((r) => r.resolveNs(queryTarget))
    const actualNs = Array.from(new Set(data.map(normalizeHost).filter(Boolean))).sort()

    if (expectedNs.length === 0) {
      return {
        domainName,
        status: 'UNCONFIGURED',
        expectedNs: [],
        actualNs,
        resolverUsed,
        checkedAt,
        message: actualNs.length
          ? `已查到当前公网 NS（${actualNs.join(', ')}），但该域名未记录阿里云分配 NS，暂无法自动比对`
          : '未查询到该域名的公网 NS 记录'
      }
    }

    const expectedSet = new Set(expectedNs)
    const matchedCount = actualNs.filter((ns) => expectedSet.has(ns)).length
    const allMatched = matchedCount === expectedNs.length && matchedCount === actualNs.length
    const partialMatched = matchedCount > 0

    if (allMatched) {
      return {
        domainName,
        status: 'MATCH',
        expectedNs,
        actualNs,
        resolverUsed,
        checkedAt,
        message: '公网 NS 与当前阿里云主体分配一致，在此修改解析将实时生效'
      }
    }

    if (partialMatched) {
      return {
        domainName,
        status: 'MATCH',
        expectedNs,
        actualNs,
        resolverUsed,
        checkedAt,
        message: `公网 NS 已命中当前主体分配的解析服务器（${matchedCount}/${expectedNs.length} 匹配），建议核对是否存在额外 NS`
      }
    }

    return {
      domainName,
      status: 'MISMATCH',
      expectedNs,
      actualNs,
      resolverUsed,
      checkedAt,
      message: `公网实际 NS（${actualNs.join(', ') || '无'}）未指向当前阿里云主体分配的 NS（${expectedNs.join(', ')}），在此主体修改解析可能不会生效！`
    }
  } catch (err) {
    const e = err as NodeJS.ErrnoException & { resolverUsed?: string }
    const msg =
      e.code === 'ENOTFOUND' || e.code === 'ENODATA'
        ? '公网未查到该域名的 NS 记录（域名可能未生效、已过期或暂停解析）'
        : `查询公网 NS 失败：${e.message || e.code || '未知错误'}`
    return {
      domainName,
      status: 'ERROR',
      expectedNs,
      actualNs: [],
      resolverUsed: e.resolverUsed || '223.5.5.5',
      checkedAt,
      message: msg
    }
  }
}

export async function probeDnsRecord(input: {
  domainName: string
  punycode?: string | null
  rr: string
  type: string
  expectedValue: string
  priority?: number | null
}): Promise<DnsRecordProbeResultDTO> {
  const startedAt = Date.now()
  const checkedAt = new Date().toISOString()
  const type = input.type.trim().toUpperCase()
  const baseDomain = normalizeHost(input.punycode || input.domainName)
  const rr = input.rr.trim()

  const isWildcard = rr.includes('*')
  const probeRr = isWildcard ? rr.replace(/\*/g, `_pm-probe-${Date.now().toString(36).slice(-4)}`) : rr
  const fqdn = probeRr === '@' || probeRr === '' ? baseDomain : `${normalizeHost(probeRr)}.${baseDomain}`
  const displayFqdn = rr === '@' || rr === '' ? input.domainName : `${rr}.${input.domainName}`

  if (type === 'REDIRECT_URL' || type === 'FORWARD_URL') {
    return {
      fqdn: displayFqdn,
      type,
      expectedValue: input.expectedValue,
      status: 'UNSUPPORTED',
      actualValues: [],
      resolverUsed: 'N/A',
      latencyMs: Date.now() - startedAt,
      checkedAt,
      message: '显性/隐性 URL 转发由阿里云边缘节点代理，建议直接在浏览器打开域名验证跳转效果'
    }
  }

  try {
    const { data: actualValues, resolverUsed } = await runWithFallback(async (resolver) => {
      switch (type) {
        case 'A':
          return await resolver.resolve4(fqdn)
        case 'AAAA':
          return await resolver.resolve6(fqdn)
        case 'CNAME':
          return (await resolver.resolveCname(fqdn)).map(normalizeHost)
        case 'TXT':
          return (await resolver.resolveTxt(fqdn)).map((chunks) => chunks.join(''))
        case 'MX':
          return (await resolver.resolveMx(fqdn))
            .sort((a, b) => a.priority - b.priority)
            .map((m) => `${m.priority} ${normalizeHost(m.exchange)}`)
        case 'NS':
          return (await resolver.resolveNs(fqdn)).map(normalizeHost)
        case 'SRV':
          return (await resolver.resolveSrv(fqdn)).map(
            (s) => `${s.priority} ${s.weight} ${s.port} ${normalizeHost(s.name)}`
          )
        case 'CAA':
          return (await resolver.resolveCaa(fqdn)).map((c) => {
            const tag = c.issue
              ? `issue "${c.issue}"`
              : c.issuewild
                ? `issuewild "${c.issuewild}"`
                : c.iodef
                  ? `iodef "${c.iodef}"`
                  : JSON.stringify(c)
            return `${c.critical} ${tag}`
          })
        default:
          throw Object.assign(new Error(`暂不支持 ${type} 记录自动探活`), { code: 'UNSUPPORTED_TYPE' })
      }
    })

    const latencyMs = Date.now() - startedAt
    const expectedNorm =
      type === 'CNAME' || type === 'NS'
        ? normalizeHost(input.expectedValue)
        : type === 'MX'
          ? normalizeHost(input.expectedValue)
          : type === 'TXT'
            ? normalizeText(input.expectedValue)
            : input.expectedValue.trim().toLowerCase()

    const matched = actualValues.some((val) => {
      if (type === 'MX') {
        const hostOnly = normalizeHost(val.split(/\s+/).slice(1).join(' '))
        const fullNorm = val.trim().toLowerCase()
        const withPriority =
          input.priority != null ? `${input.priority} ${expectedNorm}` : expectedNorm
        return hostOnly === expectedNorm || fullNorm === withPriority
      }
      if (type === 'TXT') {
        return normalizeText(val) === expectedNorm
      }
      return val.trim().toLowerCase().replace(/\.+$/, '') === expectedNorm
    })

    const wildcardNote = isWildcard ? `（泛解析使用探针子域 ${fqdn}）` : ''
    if (matched) {
      return {
        fqdn: displayFqdn,
        type,
        expectedValue: input.expectedValue,
        status: 'MATCHED',
        actualValues,
        resolverUsed,
        latencyMs,
        checkedAt,
        message: `公网解析已生效，返回值与配置一致${wildcardNote}`
      }
    }

    return {
      fqdn: displayFqdn,
      type,
      expectedValue: input.expectedValue,
      status: 'MISMATCH',
      actualValues,
      resolverUsed,
      latencyMs,
      checkedAt,
      message: `公网当前返回 [${actualValues.join(', ')}]，与预期值 [${input.expectedValue}] 不一致（可能在 TTL 缓存中或 NS 未指向此主体）${wildcardNote}`
    }
  } catch (err) {
    const e = err as NodeJS.ErrnoException & { resolverUsed?: string }
    const latencyMs = Date.now() - startedAt
    if (e.code === 'UNSUPPORTED_TYPE') {
      return {
        fqdn: displayFqdn,
        type,
        expectedValue: input.expectedValue,
        status: 'UNSUPPORTED',
        actualValues: [],
        resolverUsed: 'N/A',
        latencyMs,
        checkedAt,
        message: e.message
      }
    }
    if (e.code === 'ENOTFOUND' || e.code === 'ENODATA') {
      return {
        fqdn: displayFqdn,
        type,
        expectedValue: input.expectedValue,
        status: 'NOT_FOUND',
        actualValues: [],
        resolverUsed: e.resolverUsed || '223.5.5.5',
        latencyMs,
        checkedAt,
        message: `公网暂未查到该 ${type} 记录（若刚新增/修改，可能受缓存或暂停状态影响；也请确认 NS 是否指向此主体）`
      }
    }
    return {
      fqdn: displayFqdn,
      type,
      expectedValue: input.expectedValue,
      status: 'ERROR',
      actualValues: [],
      resolverUsed: e.resolverUsed || '223.5.5.5',
      latencyMs,
      checkedAt,
      message: `公网探活查询失败：${e.message || e.code || '网络超时'}`
    }
  }
}

#!/usr/bin/env node
/**
 * 本地一键触发阿里云效 Flow 生产发布流水线
 *
 * 支持两种鉴权方式（自动从环境变量或仓库根目录 .env.deploy.local 读取）：
 *   1. 直连阿里云效 OpenAPI：配置 YUNXIAO_PAT（无需启动本地工作台）
 *   2. 通过工作台后端 API：配置 PM_USERNAME + PM_PASSWORD（或 PM_TOKEN），复用工作台已绑定的云效 PAT
 *
 * 常用示例：
 *   pnpm deploy:prod
 *   pnpm deploy:prod -- --branch main --comment "修复菜单卡顿"
 *   pnpm deploy:prod -- --no-wait
 *   pnpm deploy:prod -- --dry-run
 */

import fs from 'node:fs'
import path from 'node:path'
import { execSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = path.resolve(__dirname, '..')
const LOCAL_ENV_FILE = path.join(ROOT_DIR, '.env.deploy.local')

const DEFAULT_PIPELINE_ID = ''
const DEFAULT_PIPELINE_NAME = process.env.DEPLOY_PIPELINE_NAME || 'production-deploy'
const DEFAULT_ORG_ID = ''
const DEFAULT_YUNXIAO_BASE_URL = 'https://openapi-rdc.aliyuncs.com'
const DEFAULT_PM_BASE_URL = 'http://127.0.0.1:3001'

function loadDotEnv(filePath) {
  if (!fs.existsSync(filePath)) return
  const content = fs.readFileSync(filePath, 'utf8')
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const eqIdx = line.indexOf('=')
    if (eqIdx <= 0) continue
    const key = line.slice(0, eqIdx).trim()
    let val = line.slice(eqIdx + 1).trim()
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1)
    }
    if (!(key in process.env)) {
      process.env[key] = val
    }
  }
}

function parseArgs(argv) {
  const opts = {
    pipelineId: process.env.DEPLOY_PIPELINE_ID || DEFAULT_PIPELINE_ID,
    branch: process.env.DEPLOY_BRANCH || 'main',
    comment: '',
    wait: true,
    dryRun: false,
    pollIntervalSec: 5
  }

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--') continue
    if (arg === '--help' || arg === '-h') {
      printUsage()
      process.exit(0)
    } else if (arg === '--pipeline' && argv[i + 1]) {
      opts.pipelineId = argv[++i]
    } else if (arg === '--branch' && argv[i + 1]) {
      opts.branch = argv[++i]
    } else if (arg === '--comment' && argv[i + 1]) {
      opts.comment = argv[++i]
    } else if (arg === '--wait') {
      opts.wait = true
    } else if (arg === '--no-wait') {
      opts.wait = false
    } else if (arg === '--dry-run') {
      opts.dryRun = true
    } else if (arg === '--interval' && argv[i + 1]) {
      const sec = Number(argv[++i])
      if (Number.isFinite(sec) && sec >= 2) opts.pollIntervalSec = sec
    } else {
      console.error(`未知参数: ${arg}`)
      printUsage()
      process.exit(1)
    }
  }

  if (!opts.comment) {
    try {
      const latest = execSync('git log -1 --pretty=format:"%h %s"', { cwd: ROOT_DIR, encoding: 'utf8' }).trim()
      if (latest) opts.comment = `发布 ${latest}`.slice(0, 200)
    } catch {
      opts.comment = '本地一键触发生产发布'
    }
  }

  return opts
}

function printUsage() {
  console.log(`用法: pnpm deploy:prod [-- 选项]

选项:
  --pipeline <id>    指定流水线 ID（也可通过环境变量 DEPLOY_PIPELINE_ID 配置）
  --branch <name>    指定发布分支（默认 main）
  --comment <text>   本次运行备注（默认取最新 git commit 摘要）
  --wait             触发后轮询直到发布完成（默认开启）
  --no-wait          触发成功后立即退出，不等待完成
  --interval <sec>   轮询间隔秒数（默认 5）
  --dry-run          仅预览配置和参数，不实际触发流水线
  -h, --help         显示帮助

鉴权配置（写入 .env.deploy.local 或系统环境变量）:
  方式 1（直连云效 OpenAPI）: YUNXIAO_PAT（可选 YUNXIAO_ORG_ID）
  方式 2（走工作台 API）   : PM_USERNAME + PM_PASSWORD（或 PM_TOKEN，可选 PM_BASE_URL）
`)
}

async function fetchJson(url, options = {}) {
  const res = await fetch(url, options)
  const text = await res.text()
  let data = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = text
  }
  if (!res.ok) {
    const msg =
      (data && typeof data === 'object' && (data.message || data.errorMessage || data.error)) ||
      (typeof data === 'string' && data) ||
      `HTTP ${res.status}`
    throw new Error(`${msg} (${res.status} ${url})`)
  }
  return data
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function isFinalStatus(status) {
  const s = String(status || '').toUpperCase()
  return ['SUCCESS', 'FINISH', 'FAIL', 'FAILED', 'ERROR', 'CANCELED', 'CANCELLED', 'STOPPED'].includes(s)
}

function isSuccessStatus(status) {
  const s = String(status || '').toUpperCase()
  return s === 'SUCCESS' || s === 'FINISH'
}

function formatDuration(sec) {
  if (sec < 60) return `${sec}s`
  return `${Math.floor(sec / 60)}m ${sec % 60}s`
}

// ---------------- 模式 1：直连云效 Flow OpenAPI ----------------
async function runViaYunxiao(opts) {
  const pat = process.env.YUNXIAO_PAT.trim()
  const orgId = (process.env.YUNXIAO_ORG_ID || DEFAULT_ORG_ID).trim()
  if (!orgId) {
    throw new Error('缺少 YUNXIAO_ORG_ID，请在 .env.deploy.local 或环境变量中配置云效组织 ID')
  }
  if (!opts.pipelineId) {
    throw new Error('缺少 DEPLOY_PIPELINE_ID，请传入 --pipeline <id> 或在 .env.deploy.local 中配置')
  }
  const baseUrl = (process.env.YUNXIAO_API_BASE_URL || DEFAULT_YUNXIAO_BASE_URL).replace(/\/+$/, '')
  const prefix = `${baseUrl}/oapi/v1/flow/organizations/${encodeURIComponent(orgId)}/pipelines/${encodeURIComponent(opts.pipelineId)}`
  const headers = {
    'Content-Type': 'application/json',
    'x-yunxiao-token': pat
  }

  console.log(`[deploy] 模式: 直连阿里云效 Flow OpenAPI`)
  console.log(`[deploy] 流水线: ${opts.pipelineId} (${DEFAULT_PIPELINE_NAME}) | 分支: ${opts.branch}`)
  console.log(`[deploy] 备注: ${opts.comment}`)

  if (opts.dryRun) {
    console.log(`[deploy] --dry-run 模式，不执行实际触发。目标接口: POST ${prefix}/runs`)
    return
  }

  const runningBranchs = {}
  try {
    const detail = await fetchJson(prefix, { headers })
    const sources = detail?.pipelineConfig?.sources || detail?.sources || []
    for (const s of sources) {
      const repo = s?.data?.repo || s?.repo
      if (repo) runningBranchs[repo] = opts.branch
    }
  } catch (err) {
    console.warn(`[deploy] 获取流水线代码源信息失败，将使用默认分支触发: ${err.message}`)
  }

  const paramsObj = {
    ...(Object.keys(runningBranchs).length ? { runningBranchs } : {}),
    ...(opts.comment ? { comment: opts.comment } : {})
  }
  const body = Object.keys(paramsObj).length ? { params: JSON.stringify(paramsObj) } : {}

  const triggered = await fetchJson(`${prefix}/runs`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body)
  })
  const runId =
    typeof triggered === 'number' || typeof triggered === 'string'
      ? String(triggered)
      : String(triggered?.pipelineRunId || triggered?.id || '')

  if (!runId) {
    throw new Error(`触发成功但未返回 pipelineRunId: ${JSON.stringify(triggered)}`)
  }
  console.log(`[deploy] 已触发流水线运行 #${runId}`)

  if (!opts.wait) return

  const startAt = Date.now()
  let lastLine = ''
  while (true) {
    const detail = await fetchJson(`${prefix}/runs/${encodeURIComponent(runId)}`, { headers })
    const status = detail?.status || 'UNKNOWN'
    const stages = (detail?.stages || [])
      .map((st) => `${st.name || st.stageInfo?.name || '阶段'}:${st.stageInfo?.status || st.status || '-'}`)
      .join(' | ')
    const elapsed = formatDuration(Math.floor((Date.now() - startAt) / 1000))
    const line = `[deploy] #${runId} 状态=${status} (${elapsed})${stages ? ` | ${stages}` : ''}`
    if (line !== lastLine) {
      console.log(line)
      lastLine = line
    }
    if (isFinalStatus(status)) {
      if (isSuccessStatus(status)) {
        console.log(`[deploy] 发布成功！运行 #${runId} 总耗时 ${elapsed}`)
        return
      }
      throw new Error(`流水线运行 #${runId} 结束，状态异常: ${status}`)
    }
    await sleep(opts.pollIntervalSec * 1000)
  }
}

// ---------------- 模式 2：通过工作台后端 API ----------------
async function runViaProjManager(opts) {
  if (!opts.pipelineId) {
    throw new Error('缺少 DEPLOY_PIPELINE_ID，请传入 --pipeline <id> 或在 .env.deploy.local 中配置')
  }
  const baseUrl = (process.env.PM_BASE_URL || DEFAULT_PM_BASE_URL).replace(/\/+$/, '')
  let token = (process.env.PM_TOKEN || '').trim()

  console.log(`[deploy] 模式: 工作台后端 API (${baseUrl})`)
  console.log(`[deploy] 流水线: ${opts.pipelineId} (${DEFAULT_PIPELINE_NAME}) | 分支: ${opts.branch}`)
  console.log(`[deploy] 备注: ${opts.comment}`)

  if (opts.dryRun) {
    console.log(
      `[deploy] --dry-run 模式，不执行实际触发。目标接口: POST ${baseUrl}/api/yunxiao/flow/pipelines/${opts.pipelineId}/runs`
    )
    return
  }

  if (!token) {
    const username = (process.env.PM_USERNAME || '').trim()
    const password = (process.env.PM_PASSWORD || '').trim()
    const loginRes = await fetchJson(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password })
    })
    token = loginRes?.token || ''
    if (!token) throw new Error('登录工作台失败：未获取到 token')
  }

  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`
  }

  const runningBranchs = {}
  try {
    const detail = await fetchJson(`${baseUrl}/api/yunxiao/flow/pipelines/${encodeURIComponent(opts.pipelineId)}`, {
      headers
    })
    const pipeline = detail?.pipeline || detail
    for (const s of pipeline?.sources || []) {
      if (s?.repo) runningBranchs[s.repo] = opts.branch
    }
  } catch (err) {
    console.warn(`[deploy] 获取流水线代码源失败，将使用默认分支触发: ${err.message}`)
  }

  const triggered = await fetchJson(
    `${baseUrl}/api/yunxiao/flow/pipelines/${encodeURIComponent(opts.pipelineId)}/runs`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        runningBranchs: Object.keys(runningBranchs).length ? runningBranchs : undefined,
        comment: opts.comment || undefined
      })
    }
  )

  const runId = String(triggered?.pipelineRunId || '')
  if (!runId) {
    throw new Error(`触发成功但未返回 pipelineRunId: ${JSON.stringify(triggered)}`)
  }
  console.log(`[deploy] 已触发流水线运行 #${runId}`)

  if (!opts.wait) return

  const startAt = Date.now()
  let lastLine = ''
  while (true) {
    const detail = await fetchJson(
      `${baseUrl}/api/yunxiao/flow/pipelines/${encodeURIComponent(opts.pipelineId)}/runs/${encodeURIComponent(runId)}`,
      { headers }
    )
    const run = detail?.run || detail
    const status = run?.status || 'UNKNOWN'
    const stages = (run?.stages || []).map((st) => `${st.name}:${st.status}`).join(' | ')
    const elapsed = formatDuration(Math.floor((Date.now() - startAt) / 1000))
    const line = `[deploy] #${runId} 状态=${status} (${elapsed})${stages ? ` | ${stages}` : ''}`
    if (line !== lastLine) {
      console.log(line)
      lastLine = line
    }
    if (isFinalStatus(status)) {
      if (isSuccessStatus(status)) {
        console.log(`[deploy] 发布成功！运行 #${runId} 总耗时 ${elapsed}`)
        return
      }
      throw new Error(`流水线运行 #${runId} 结束，状态异常: ${status}`)
    }
    await sleep(opts.pollIntervalSec * 1000)
  }
}

async function main() {
  loadDotEnv(LOCAL_ENV_FILE)
  const opts = parseArgs(process.argv.slice(2))

  const hasYunxiaoPat = Boolean(process.env.YUNXIAO_PAT?.trim())
  const hasPmAuth =
    Boolean(process.env.PM_TOKEN?.trim()) ||
    Boolean(process.env.PM_USERNAME?.trim() && process.env.PM_PASSWORD?.trim())

  if (hasYunxiaoPat) {
    await runViaYunxiao(opts)
  } else if (hasPmAuth) {
    await runViaProjManager(opts)
  } else if (opts.dryRun) {
    console.log(`[deploy] --dry-run 模式（尚未检测到鉴权配置）`)
    console.log(`[deploy] 目标流水线: ${opts.pipelineId} (${DEFAULT_PIPELINE_NAME}) | 分支: ${opts.branch}`)
    console.log(`[deploy] 备注: ${opts.comment}`)
    console.log(`[deploy] 请复制 .env.deploy.example 为 .env.deploy.local 并填入鉴权信息后即可一键发布。`)
  } else {
    console.error(`[deploy] 未检测到发布鉴权配置！`)
    console.error(`请先执行: cp .env.deploy.example .env.deploy.local`)
    console.error(`然后二选一填入：`)
    console.error(`  1) YUNXIAO_PAT（直连阿里云效 Flow OpenAPI，推荐）`)
    console.error(`  2) PM_USERNAME + PM_PASSWORD（通过工作台 API 触发）`)
    process.exit(1)
  }
}

main().catch((err) => {
  console.error(`[deploy] 发布失败: ${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
})

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import {
  Check,
  CircleCheck,
  CircleClose,
  Connection,
  CopyDocument,
  Lock,
  Refresh
} from '@element-plus/icons-vue'
import type {
  HuaweiObsAccessMode,
  HuaweiObsAcl,
  HuaweiObsConfigDTO,
  HuaweiObsTestResultDTO
} from '@proj-manager/shared'
import { storageApi } from '@/api'
import { copyText } from '@/utils/clipboard'

const HUAWEI_OBS_ENDPOINTS = [
  { label: '华北-北京四 (cn-north-4)', value: 'obs.cn-north-4.myhuaweicloud.com' },
  { label: '华北-北京一 (cn-north-1)', value: 'obs.cn-north-1.myhuaweicloud.com' },
  { label: '华东-上海一 (cn-east-3)', value: 'obs.cn-east-3.myhuaweicloud.com' },
  { label: '华东-上海二 (cn-east-2)', value: 'obs.cn-east-2.myhuaweicloud.com' },
  { label: '华南-广州 (cn-south-1)', value: 'obs.cn-south-1.myhuaweicloud.com' },
  { label: '西南-贵阳一 (cn-southwest-2)', value: 'obs.cn-southwest-2.myhuaweicloud.com' },
  { label: '华北-乌兰察布一 (cn-north-9)', value: 'obs.cn-north-9.myhuaweicloud.com' }
]

const obsMeta = ref<HuaweiObsConfigDTO | null>(null)
const obsForm = reactive({
  enabled: false,
  endpoint: 'obs.cn-north-4.myhuaweicloud.com',
  bucket: '',
  pathPrefix: 'gridflow/work-items',
  customDomain: '',
  acl: 'none' as HuaweiObsAcl,
  accessMode: 'public' as HuaweiObsAccessMode,
  accessKeyId: '',
  secretAccessKey: '',
  clearKeys: false
})

const loading = ref(false)
const loaded = ref(false)
const saving = ref(false)
const testing = ref(false)
const testResult = ref<HuaweiObsTestResultDTO | null>(null)

const isServiceActive = computed(() =>
  Boolean(obsMeta.value?.enabled && obsMeta.value?.hasAccessKey && obsMeta.value?.bucket && obsMeta.value?.endpoint)
)

const normalizedPrefix = computed(() =>
  (obsForm.pathPrefix.trim() || 'gridflow/work-items').replace(/^\/+|\/+$/g, '')
)

const normalizedEndpoint = computed(() =>
  obsForm.endpoint
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/+$/, '')
)

const sampleObjectKey = computed(() => `${normalizedPrefix.value}/2026/12/screenshot_demo.png`)

const sampleAccessUrl = computed(() => {
  if (obsForm.accessMode === 'proxy') {
    return `/api/storage/obs/object?key=${encodeURIComponent(sampleObjectKey.value)}`
  }
  const custom = obsForm.customDomain.trim().replace(/\/+$/, '')
  if (custom) {
    return `${custom}/${sampleObjectKey.value}`
  }
  const bucket = obsForm.bucket.trim() || '{bucket}'
  const ep = normalizedEndpoint.value || '{endpoint}'
  return `https://${bucket}.${ep}/${sampleObjectKey.value}`
})

const checklist = computed(() => {
  const hasAkSk =
    !obsForm.clearKeys &&
    (Boolean(obsMeta.value?.hasAccessKey) ||
      Boolean(obsForm.accessKeyId.trim() && obsForm.secretAccessKey.trim()))
  return [
    { label: '区域 Endpoint 已配置', ok: Boolean(normalizedEndpoint.value) },
    { label: 'Bucket 桶名称已填写', ok: Boolean(obsForm.bucket.trim()) },
    { label: 'AK / SK 凭证已就绪', ok: hasAkSk },
    { label: 'OBS 上传开关已启用', ok: Boolean(obsForm.enabled && !obsForm.clearKeys) }
  ]
})

async function loadObsConfig() {
  loading.value = true
  try {
    const cfg = await storageApi.getObsConfig()
    obsMeta.value = cfg
    Object.assign(obsForm, {
      enabled: cfg.enabled,
      endpoint: cfg.endpoint || 'obs.cn-north-4.myhuaweicloud.com',
      bucket: cfg.bucket,
      pathPrefix: cfg.pathPrefix || 'gridflow/work-items',
      customDomain: cfg.customDomain,
      acl: cfg.acl,
      accessMode: cfg.accessMode,
      accessKeyId: '',
      secretAccessKey: '',
      clearKeys: false
    })
    loaded.value = true
  } finally {
    loading.value = false
  }
}

async function handleTestObs() {
  testResult.value = null
  testing.value = true
  try {
    testResult.value = await storageApi.testObsConfig({
      endpoint: obsForm.endpoint.trim(),
      bucket: obsForm.bucket.trim(),
      pathPrefix: obsForm.pathPrefix.trim(),
      customDomain: obsForm.customDomain.trim(),
      acl: obsForm.acl,
      accessKeyId: obsForm.accessKeyId.trim() || undefined,
      secretAccessKey: obsForm.secretAccessKey.trim() || undefined
    })
  } catch (err: unknown) {
    const msg =
      (err as { response?: { data?: { message?: string } } })?.response?.data?.message ||
      '连通测试请求失败，请检查网络或参数配置'
    testResult.value = { ok: false, bucketReachable: false, writeVerified: false, message: msg }
  } finally {
    testing.value = false
  }
}

async function handleSaveObsConfig() {
  saving.value = true
  try {
    const saved = await storageApi.updateObsConfig({
      enabled: obsForm.clearKeys ? false : obsForm.enabled,
      endpoint: obsForm.endpoint.trim(),
      bucket: obsForm.bucket.trim(),
      pathPrefix: obsForm.pathPrefix.trim() || 'gridflow/work-items',
      customDomain: obsForm.customDomain.trim(),
      acl: obsForm.acl,
      accessMode: obsForm.accessMode,
      accessKeyId: obsForm.accessKeyId.trim() || undefined,
      secretAccessKey: obsForm.secretAccessKey.trim() || undefined,
      clearKeys: obsForm.clearKeys || undefined
    })
    obsMeta.value = saved
    obsForm.enabled = saved.enabled
    obsForm.endpoint = saved.endpoint
    obsForm.bucket = saved.bucket
    obsForm.pathPrefix = saved.pathPrefix
    obsForm.customDomain = saved.customDomain
    obsForm.acl = saved.acl
    obsForm.accessMode = saved.accessMode
    obsForm.accessKeyId = ''
    obsForm.secretAccessKey = ''
    obsForm.clearKeys = false
    ElMessage.success('华为云 OBS 对象存储配置已保存')
  } finally {
    saving.value = false
  }
}

async function copyPreviewUrl() {
  try {
    await copyText(sampleAccessUrl.value)
    ElMessage.success('已复制示例访问地址')
  } catch {
    ElMessage.error('复制失败，请手动选中复制')
  }
}

onMounted(() => {
  void loadObsConfig()
})
</script>

<template>
  <div class="sys-page">
    <header class="sys-header">
      <div class="header-top">
        <div>
          <div class="title-row">
            <h1 class="page-title">对象存储 (OBS)</h1>
            <span class="pm-kicker">OBJECT STORAGE</span>
            <span
              v-if="loaded"
              class="pm-pill compact-pill"
              :style="
                isServiceActive
                  ? { color: '#15803d', backgroundColor: '#f0fdf4', borderColor: '#bbf7d0' }
                  : { color: '#64748b', backgroundColor: '#f1f5f9', borderColor: '#cbd5e1' }
              "
            >
              <span
                class="pm-pill-dot"
                :style="{ background: isServiceActive ? '#16a34a' : '#94a3b8' }"
              />
              {{
                isServiceActive
                  ? obsMeta?.accessMode === 'proxy'
                    ? '已启用 · 私有代理'
                    : '已启用 · 公开直链'
                  : '未启用'
              }}
            </span>
          </div>
          <p class="page-sub">
            配置华为云 OBS 用于双周迭代、产品待办与需求详情中的截图粘贴及图片上传；访问密钥采用 AES-256-GCM 加密托管
          </p>
        </div>

        <div class="header-actions">
          <el-button size="small" :icon="Refresh" :loading="loading" @click="loadObsConfig">
            刷新
          </el-button>
          <el-tooltip
            :disabled="!obsForm.clearKeys"
            content="已勾选清空 AK/SK，取消勾选后可执行连通测试"
            placement="bottom"
          >
            <span>
              <el-button
                size="small"
                :icon="Connection"
                :loading="testing"
                :disabled="obsForm.clearKeys"
                @click="handleTestObs"
              >
                测试连通与写入
              </el-button>
            </span>
          </el-tooltip>
          <el-button size="small" type="primary" :loading="saving" @click="handleSaveObsConfig">
            保存 OBS 配置
          </el-button>
        </div>
      </div>
    </header>

    <div class="sys-scroll-body">
      <div v-if="loading && !loaded" class="max-w-[1200px] pm-card p-6">
        <el-skeleton :rows="10" animated />
      </div>

      <div v-else class="content-grid">
        <!-- Left Column: Grouped Configuration Cards -->
        <div class="col-main">
          <!-- 1. Service Toggle & Bucket Connection -->
          <section class="pm-card section-card">
            <div class="switch-banner" :class="{ 'is-enabled': obsForm.enabled && !obsForm.clearKeys }">
              <div class="switch-info">
                <div class="switch-title">启用华为云 OBS 图片存储服务</div>
                <div class="switch-desc">
                  开启后，所有成员可在需求「详细描述」和「备注」中直接粘贴截图（⌘/Ctrl+V）或拖拽上传图片
                </div>
              </div>
              <el-switch
                v-model="obsForm.enabled"
                class="shrink-0"
                :disabled="obsForm.clearKeys"
                active-text="已启用"
                inactive-text="已停用"
              />
            </div>

            <el-form label-position="top" class="mt-5">
              <div class="grid grid-cols-1 md:grid-cols-2 gap-x-4">
                <el-form-item label="区域 Endpoint（接入域名）" required>
                  <el-select
                    v-model="obsForm.endpoint"
                    filterable
                    allow-create
                    default-first-option
                    class="w-full"
                    placeholder="选择或输入如 obs.cn-north-4.myhuaweicloud.com"
                  >
                    <el-option
                      v-for="ep in HUAWEI_OBS_ENDPOINTS"
                      :key="ep.value"
                      :label="`${ep.label} · ${ep.value}`"
                      :value="ep.value"
                    />
                  </el-select>
                </el-form-item>

                <el-form-item label="Bucket 桶名称" required>
                  <el-input
                    v-model="obsForm.bucket"
                    class="font-mono-code"
                    placeholder="例如：gridflow-assets"
                  />
                </el-form-item>

                <el-form-item label="存储目录前缀" class="md:col-span-2 mb-0">
                  <el-input
                    v-model="obsForm.pathPrefix"
                    class="font-mono-code"
                    placeholder="gridflow/work-items"
                  />
                  <div class="field-hint">
                    图片将自动按年月归档至 <code class="font-mono-code">{前缀}/YYYY/MM/</code> 目录下，避免根目录对象堆积。
                  </div>
                </el-form-item>
              </div>
            </el-form>
          </section>

          <!-- 2. Access Credentials -->
          <section class="pm-card section-card">
            <div class="section-head">
              <div>
                <h2 class="section-title">访问凭证（Access Key）</h2>
                <p class="section-desc">
                  建议使用仅具备目标桶读写权限的华为云 IAM 最小权限子账号 AK/SK。
                </p>
              </div>
              <span class="sec-badge">
                <el-icon :size="12"><Lock /></el-icon>
                <span>AES-256-GCM 加密</span>
              </span>
            </div>

            <div v-if="obsMeta?.hasAccessKey && !obsForm.clearKeys" class="saved-key-strip">
              <span>当前已加密保存凭证：</span>
              <code class="font-mono-code">AK {{ obsMeta.accessKeyIdMask || '****' }}</code>
              <span>·</span>
              <code class="font-mono-code">SK {{ obsMeta.secretKeyMask || '****' }}</code>
              <span class="text-slate-400">（下方留空将保持原密钥不变）</span>
            </div>

            <el-form label-position="top" class="mt-4">
              <div class="grid grid-cols-1 md:grid-cols-2 gap-x-4">
                <el-form-item label="华为云 Access Key ID (AK)" required>
                  <el-input
                    v-model="obsForm.accessKeyId"
                    class="font-mono-code"
                    autocomplete="off"
                    :disabled="obsForm.clearKeys"
                    :placeholder="
                      obsMeta?.accessKeyIdMask
                        ? `已保存（${obsMeta.accessKeyIdMask}），留空不变`
                        : '请输入华为云 IAM 子账号 AK'
                    "
                  />
                </el-form-item>

                <el-form-item label="华为云 Secret Access Key (SK)" required>
                  <el-input
                    v-model="obsForm.secretAccessKey"
                    type="password"
                    show-password
                    autocomplete="new-password"
                    :disabled="obsForm.clearKeys"
                    :placeholder="
                      obsMeta?.hasAccessKey ? '已加密保存，留空保持不变' : '请输入华为云 SK'
                    "
                  />
                </el-form-item>
              </div>

              <div v-if="obsMeta?.hasAccessKey" class="clear-key-box">
                <el-checkbox v-model="obsForm.clearKeys" size="small">
                  <span class="text-red-700 font-medium">清空已保存的 AK/SK 凭证并立即停用 OBS 上传</span>
                </el-checkbox>
              </div>
            </el-form>
          </section>

          <!-- 3. Access Policy -->
          <section class="pm-card section-card">
            <div class="section-head">
              <div>
                <h2 class="section-title">图片访问策略</h2>
                <p class="section-desc">
                  根据桶权限与安全等级选择浏览器加载截图的方式。
                </p>
              </div>
            </div>

            <div class="mode-picker mt-4">
              <button
                type="button"
                class="mode-option"
                :class="{ 'is-selected': obsForm.accessMode === 'public' }"
                @click="obsForm.accessMode = 'public'"
              >
                <div class="mode-title">
                  <span>公开直链访问</span>
                  <span class="mode-tag">推荐 · CDN</span>
                </div>
                <p class="mode-desc">
                  适合公共读存储桶或已绑定 CDN 加速域名；浏览器直接加载图片，零应用服务器出口流量消耗。
                </p>
              </button>

              <button
                type="button"
                class="mode-option"
                :class="{ 'is-selected': obsForm.accessMode === 'proxy' }"
                @click="obsForm.accessMode = 'proxy'"
              >
                <div class="mode-title">
                  <span>私有桶代理访问</span>
                  <span class="mode-tag is-sec">高安全</span>
                </div>
                <p class="mode-desc">
                  存储桶保持完全私有，不暴露公网读权限；所有图片请求经由本服务端实时签名校验后代理返回。
                </p>
              </button>
            </div>

            <el-form v-if="obsForm.accessMode === 'public'" label-position="top" class="mt-4">
              <div class="grid grid-cols-1 md:grid-cols-2 gap-x-4">
                <el-form-item label="自定义访问域名 / CDN（可选）" class="mb-0">
                  <el-input
                    v-model="obsForm.customDomain"
                    class="font-mono-code"
                    placeholder="留空默认 https://{bucket}.{endpoint}"
                  />
                </el-form-item>

                <el-form-item label="上传对象 ACL" class="mb-0">
                  <el-select v-model="obsForm.acl" class="w-full">
                    <el-option label="继承桶默认权限（推荐）" value="none" />
                    <el-option label="上传时附加 public-read" value="public-read" />
                  </el-select>
                </el-form-item>
              </div>
            </el-form>
          </section>
        </div>

        <!-- Right Column: Live Diagnostics, Preview & Checklist -->
        <div class="col-side">
          <!-- Diagnostics Card -->
          <section class="pm-card section-card">
            <div class="section-head">
              <div>
                <h2 class="section-title">连通性与写入权限诊断</h2>
                <p class="section-desc">
                  无需先保存即可使用当前表单参数执行实时探测（写入后自动清理测试对象）。
                </p>
              </div>
            </div>

            <div class="diag-steps mt-4">
              <div class="diag-step">
                <span
                  class="diag-dot"
                  :class="
                    !testResult
                      ? 'is-idle'
                      : testResult.bucketReachable
                        ? 'is-ok'
                        : 'is-fail'
                  "
                >
                  <el-icon v-if="testResult?.bucketReachable" :size="12"><Check /></el-icon>
                </span>
                <div class="min-w-0">
                  <div class="diag-title">1. Bucket 桶连通性校验（HEAD）</div>
                  <div class="diag-sub">验证 Endpoint 域名、桶名称及 AK/SK 签名是否正确</div>
                </div>
              </div>

              <div class="diag-step">
                <span
                  class="diag-dot"
                  :class="
                    !testResult
                      ? 'is-idle'
                      : testResult.writeVerified
                        ? 'is-ok'
                        : 'is-fail'
                  "
                >
                  <el-icon v-if="testResult?.writeVerified" :size="12"><Check /></el-icon>
                </span>
                <div class="min-w-0">
                  <div class="diag-title">2. 对象上传与清理权限（PUT + DELETE）</div>
                  <div class="diag-sub">写入临时探测文件并立即删除，确认实际截图上传可用</div>
                </div>
              </div>
            </div>

            <div
              v-if="testResult"
              class="diag-result mt-4"
              :class="testResult.ok ? 'is-ok' : 'is-fail'"
            >
              <el-icon :size="16" class="mt-0.5 shrink-0">
                <CircleCheck v-if="testResult.ok" />
                <CircleClose v-else />
              </el-icon>
              <span>{{ testResult.message }}</span>
            </div>

            <div class="mt-4 flex items-center gap-2">
              <el-button
                class="flex-1"
                :icon="Connection"
                :loading="testing"
                :disabled="obsForm.clearKeys"
                @click="handleTestObs"
              >
                执行连通与写入测试
              </el-button>
              <el-button type="primary" :loading="saving" @click="handleSaveObsConfig">
                保存配置
              </el-button>
            </div>
          </section>

          <!-- Live URL Preview Card -->
          <section class="pm-card section-card">
            <div class="section-head">
              <div>
                <h2 class="section-title">路径与访问地址预览</h2>
                <p class="section-desc">根据当前填写参数实时生成的对象键与页面加载 URL 示例</p>
              </div>
              <el-button size="small" link type="primary" :icon="CopyDocument" @click="copyPreviewUrl">
                复制 URL
              </el-button>
            </div>

            <div class="preview-block mt-3">
              <div class="preview-k">对象存储 Key</div>
              <div class="preview-v font-mono-code">{{ sampleObjectKey }}</div>
              <div class="preview-k mt-2.5">浏览器访问地址</div>
              <div class="preview-v font-mono-code text-blue-700">{{ sampleAccessUrl }}</div>
            </div>
          </section>

          <!-- Checklist & Specs Card -->
          <section class="pm-card section-card">
            <h2 class="section-title mb-3">就绪检查清单</h2>
            <div class="check-list">
              <div v-for="item in checklist" :key="item.label" class="check-row">
                <span class="check-ico" :class="item.ok ? 'is-ok' : 'is-pending'">
                  <el-icon v-if="item.ok" :size="11"><Check /></el-icon>
                </span>
                <span :class="item.ok ? 'text-slate-800' : 'text-slate-400'">{{ item.label }}</span>
              </div>
            </div>
            <div class="spec-note mt-4">
              支持图片格式：<strong class="font-mono-code">PNG / JPG / GIF / WEBP / BMP</strong>，单张上限
              <strong class="font-mono-code">10 MB</strong>。
            </div>
          </section>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.sys-page {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.sys-header {
  padding: 12px 20px 10px;
  background: var(--surface-card);
  border-bottom: 1px solid var(--border-subtle);
  flex-shrink: 0;
}

.header-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}

.title-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.page-title {
  margin: 0;
  font-size: 18px;
  font-weight: 700;
  line-height: 1.3;
  letter-spacing: -0.01em;
  color: var(--text-primary);
}

.page-sub {
  margin: 3px 0 0;
  font-size: 12px;
  color: var(--text-muted);
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.header-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}

.sys-scroll-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 16px 20px 28px;
}

.content-grid {
  max-width: 1200px;
  display: grid;
  grid-template-columns: minmax(0, 7fr) minmax(0, 5fr);
  gap: 16px;
  align-items: start;
}

@media (max-width: 980px) {
  .content-grid {
    grid-template-columns: 1fr;
  }
}

.col-main,
.col-side {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}

.section-card {
  padding: 20px;
}

.section-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.section-title {
  margin: 0;
  font-size: 15px;
  font-weight: 700;
  color: var(--text-primary);
  letter-spacing: -0.01em;
}

.section-desc {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--text-muted);
  line-height: 1.5;
}

.switch-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
  padding: 14px 16px;
  border-radius: 10px;
  background: oklch(0.978 0.005 250);
  border: 1px solid var(--border-subtle);
  transition: background-color 160ms var(--ease-out-expo), border-color 160ms var(--ease-out-expo);
}

.switch-info {
  flex: 1;
  min-width: 240px;
}

.switch-banner.is-enabled {
  background: #f0fdf4;
  border-color: #bbf7d0;
}

.switch-title {
  font-size: 14px;
  font-weight: 700;
  color: var(--text-primary);
}

.switch-desc {
  margin-top: 2px;
  font-size: 12px;
  color: var(--text-secondary);
}

.field-hint {
  margin-top: 5px;
  font-size: 11.5px;
  color: var(--text-muted);
  line-height: 1.5;
}

.sec-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  color: #15803d;
  background: #f0fdf4;
  border: 1px solid #bbf7d0;
  white-space: nowrap;
}

.saved-key-strip {
  margin-top: 12px;
  padding: 8px 12px;
  border-radius: 8px;
  background: oklch(0.978 0.006 250);
  border: 1px solid var(--border-subtle);
  font-size: 12px;
  color: var(--text-secondary);
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.clear-key-box {
  padding-top: 8px;
  border-top: 1px dashed var(--border-subtle);
}

.mode-picker {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

@media (max-width: 640px) {
  .mode-picker {
    grid-template-columns: 1fr;
  }
}

.mode-option {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
  padding: 12px 14px;
  border-radius: 10px;
  border: 1px solid var(--border-default);
  background: var(--surface-card);
  text-align: left;
  font-family: inherit;
  cursor: pointer;
  transition: border-color 140ms var(--ease-out-expo), background-color 140ms var(--ease-out-expo);
}

.mode-option:hover {
  border-color: var(--border-strong);
  background: var(--surface-hover);
}

.mode-option.is-selected {
  border-color: var(--brand-primary);
  background: var(--brand-soft);
}

.mode-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 700;
  color: var(--text-primary);
}

.mode-tag {
  font-size: 10.5px;
  font-weight: 600;
  padding: 0 6px;
  border-radius: 4px;
  background: #eff6ff;
  color: #1d4ed8;
  border: 1px solid #bfdbfe;
  line-height: 18px;
}

.mode-tag.is-sec {
  background: #f0fdf4;
  color: #15803d;
  border-color: #bbf7d0;
}

.mode-desc {
  margin: 0;
  font-size: 11.5px;
  color: var(--text-secondary);
  line-height: 1.5;
}

/* Diagnostics */
.diag-steps {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.diag-step {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 10px 12px;
  border-radius: 9px;
  background: oklch(0.98 0.005 250);
  border: 1px solid var(--border-subtle);
}

.diag-dot {
  width: 20px;
  height: 20px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  flex-shrink: 0;
  margin-top: 1px;
}

.diag-dot.is-idle {
  border: 1.5px solid var(--border-strong);
  background: #ffffff;
}

.diag-dot.is-ok {
  background: #16a34a;
  color: #ffffff;
}

.diag-dot.is-fail {
  background: #dc2626;
  color: #ffffff;
}

.diag-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.diag-sub {
  margin-top: 2px;
  font-size: 11.5px;
  color: var(--text-muted);
}

.diag-result {
  padding: 10px 12px;
  border-radius: 9px;
  border: 1px solid transparent;
  font-size: 12px;
  line-height: 1.5;
  display: flex;
  align-items: flex-start;
  gap: 8px;
}

.diag-result.is-ok {
  background: #f0fdf4;
  border-color: #bbf7d0;
  color: #166534;
}

.diag-result.is-fail {
  background: #fef2f2;
  border-color: #fecaca;
  color: #991b1b;
}

.preview-block {
  padding: 12px;
  border-radius: 9px;
  background: oklch(0.978 0.006 250);
  border: 1px solid var(--border-subtle);
}

.preview-k {
  font-size: 11px;
  color: var(--text-muted);
  margin-bottom: 3px;
}

.preview-v {
  font-size: 12px;
  color: var(--text-primary);
  overflow-wrap: anywhere;
  line-height: 1.45;
}

.check-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.check-row {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12.5px;
}

.check-ico {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  flex-shrink: 0;
}

.check-ico.is-ok {
  background: #dcfce7;
  color: #15803d;
}

.check-ico.is-pending {
  border: 1.5px dashed var(--border-strong);
}

.spec-note {
  padding-top: 10px;
  border-top: 1px solid var(--border-subtle);
  font-size: 11.5px;
  color: var(--text-muted);
  line-height: 1.5;
}
</style>

<script setup lang="ts">
import { computed, onUnmounted, reactive, ref, watch } from 'vue'
import { isAxiosError } from 'axios'
import { ElMessage } from 'element-plus'
import { CircleCheck, CircleClose, Connection, Lock, Refresh } from '@element-plus/icons-vue'
import {
  BAILIAN_REGIONS,
  BAILIAN_REGION_NAMES,
  bailianBaseUrl,
  isBailianWorkspace,
  parseBailianBaseUrl,
  type BailianRegion,
  type ModelConfigItemDTO,
  type ModelConfigTestResultDTO,
  type ModelProvider
} from '@proj-manager/shared'
import { modelApi } from '@/api/model'
import AppDrawer from '@/components/common/AppDrawer.vue'

const DEFAULT_MODELS = ['qwen-plus', 'qwen-flash', 'qwen-max']

const props = defineProps<{
  modelValue: boolean
  editingItem: ModelConfigItemDTO | null
  configsCount: number
  environmentModel: string
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  saved: []
}>()

const visible = computed({
  get: () => props.modelValue,
  set: (v: boolean) => emit('update:modelValue', v)
})

const saving = ref(false)
const testing = ref(false)
const testResult = ref<ModelConfigTestResultDTO | null>(null)

const models = ref<string[]>()
const loadingModels = ref(false)
const catalogError = ref('')
let catalogRequest: AbortController | undefined

const form = reactive({
  name: '',
  provider: 'bailian' as ModelProvider,
  enabled: true,
  isPrimary: false,
  region: 'cn-beijing' as BailianRegion,
  workspace: '',
  model: 'qwen-plus',
  apiKey: '',
  clearKey: false,
  remark: ''
})

const showEnvironmentOption = computed(
  () => Boolean(props.environmentModel) || props.editingItem?.provider === 'environment'
)

const baseUrl = computed(() =>
  form.provider === 'bailian' ? bailianBaseUrl(form.region, form.workspace.trim()) : ''
)

const workspaceError = computed(() =>
  form.provider === 'bailian' && !isBailianWorkspace(form.workspace)
    ? '请输入业务空间 ID，或粘贴「按量付费」下的 OpenAI Base URL（以 /compatible-mode/v1 结尾）'
    : ''
)

const changedScope = computed(() =>
  Boolean(
    props.editingItem?.provider === 'bailian' &&
      props.editingItem?.hasKey &&
      (props.editingItem.region !== form.region || props.editingItem.workspace !== form.workspace.trim())
  )
)

const canReuseKey = computed(() =>
  Boolean(
    props.editingItem?.provider === 'bailian' &&
      props.editingItem?.hasKey &&
      !changedScope.value &&
      !form.clearKey
  )
)

const canFetchCatalog = computed(
  () =>
    form.provider === 'bailian' &&
    Boolean(baseUrl.value) &&
    !form.clearKey &&
    (Boolean(form.apiKey.trim()) || canReuseKey.value)
)

function resetCatalog() {
  catalogRequest?.abort()
  catalogRequest = undefined
  models.value = undefined
  catalogError.value = ''
  loadingModels.value = false
}

function hydrateForm() {
  resetCatalog()
  testResult.value = null
  const row = props.editingItem
  if (row) {
    Object.assign(form, {
      name: row.name,
      provider: row.provider,
      enabled: row.enabled,
      isPrimary: row.isPrimary,
      region: row.region,
      workspace: row.workspace,
      model: row.model,
      apiKey: '',
      clearKey: false,
      remark: row.remark || ''
    })
  } else {
    Object.assign(form, {
      name: '',
      provider: 'bailian' as ModelProvider,
      enabled: true,
      isPrimary: props.configsCount === 0,
      region: 'cn-beijing' as BailianRegion,
      workspace: '',
      model: 'qwen-plus',
      apiKey: '',
      clearKey: false,
      remark: ''
    })
  }
}

watch(
  () => [props.modelValue, props.editingItem] as const,
  ([open]) => {
    if (open) {
      hydrateForm()
    } else {
      resetCatalog()
    }
  },
  { immediate: true }
)

watch(
  [
    () => form.provider,
    () => form.region,
    () => form.workspace,
    () => form.apiKey,
    () => form.clearKey
  ],
  () => {
    resetCatalog()
    testResult.value = null
  }
)

watch(
  () => form.model,
  () => {
    testResult.value = null
  }
)

watch(
  () => form.clearKey,
  (cleared) => {
    if (cleared) {
      form.apiKey = ''
      form.enabled = false
      if (!props.editingItem?.isPrimary) {
        form.isPrimary = false
      }
    }
  }
)

watch(
  () => form.isPrimary,
  (primary) => {
    if (primary && !props.editingItem?.isPrimary) {
      form.enabled = true
      form.clearKey = false
    }
  }
)

onUnmounted(resetCatalog)

function handleProviderChange() {
  form.apiKey = ''
  form.clearKey = false
  if (form.provider === 'environment' && props.environmentModel) {
    form.model = props.environmentModel
  } else if (form.provider === 'bailian' && !form.model.trim()) {
    form.model = 'qwen-plus'
  }
}

function handleRegionChange() {
  form.apiKey = ''
  form.clearKey = false
}

function updateWorkspace(value: string) {
  const address = parseBailianBaseUrl(value)
  if (!address) {
    form.workspace = value.trim()
    return
  }
  if (form.region !== address.region) {
    form.apiKey = ''
    form.clearKey = false
  }
  form.region = address.region
  form.workspace = address.workspace
}

async function fetchModels() {
  if (!canFetchCatalog.value || loadingModels.value || saving.value || testing.value) return
  const request = new AbortController()
  catalogRequest = request
  loadingModels.value = true
  catalogError.value = ''
  try {
    const list = await modelApi.models(
      {
        configId: props.editingItem?.id,
        region: form.region,
        workspace: form.workspace.trim(),
        apiKey: form.apiKey.trim() || undefined
      },
      request.signal
    )
    if (!request.signal.aborted) models.value = list
  } catch (err) {
    if (!request.signal.aborted) {
      catalogError.value =
        (isAxiosError(err) && err.response?.data?.message) || '拉取失败，请重试或手动输入模型名'
    }
  } finally {
    if (catalogRequest === request) {
      loadingModels.value = false
      catalogRequest = undefined
    }
  }
}

function openModels(dropdownVisible: boolean) {
  if (dropdownVisible && !models.value && !catalogError.value) {
    void fetchModels()
  }
}

function validateBailian(requireComplete: boolean): string | null {
  if (!form.model.trim()) return '请填写模型名称'
  if (workspaceError.value) return workspaceError.value
  if (requireComplete && !baseUrl.value) return '请填写当前地域的业务空间 ID'
  if (
    !form.apiKey.trim() &&
    !canReuseKey.value &&
    (requireComplete || (changedScope.value && !form.clearKey))
  ) {
    return '请填写对应地域和业务空间的 API Key'
  }
  return null
}

async function handleTest() {
  if (testing.value || saving.value || form.clearKey) return
  if (form.provider === 'bailian') {
    const errMsg = validateBailian(true)
    if (errMsg) {
      ElMessage.warning(errMsg)
      return
    }
  }

  testing.value = true
  testResult.value = null
  try {
    testResult.value = await modelApi.testDraft({
      configId: props.editingItem?.id,
      provider: form.provider,
      region: form.region,
      workspace: form.workspace.trim(),
      model: form.model.trim(),
      apiKey: form.apiKey.trim() || undefined,
      clearKey: form.clearKey || undefined
    })
  } catch (err) {
    testResult.value = {
      ok: false,
      message:
        (isAxiosError(err) && err.response?.data?.message) || '测试未完成，请检查连接参数后重试'
    }
  } finally {
    testing.value = false
  }
}

async function handleSave() {
  if (saving.value || testing.value) return
  const name = form.name.trim()
  if (!name) {
    ElMessage.warning('请填写配置名称，便于在多套大模型配置中区分')
    return
  }

  const nextEnabled = form.clearKey ? false : form.enabled
  const promotingPrimary = Boolean(!props.editingItem?.isPrimary && form.isPrimary)
  const requireComplete = nextEnabled || promotingPrimary

  if (form.provider === 'bailian') {
    const errMsg = validateBailian(requireComplete)
    if (errMsg) {
      ElMessage.warning(errMsg)
      return
    }
  }

  saving.value = true
  try {
    if (props.editingItem) {
      await modelApi.updateConfig(props.editingItem.id, {
        name,
        provider: form.provider,
        enabled: nextEnabled,
        isPrimary: props.editingItem.isPrimary ? undefined : form.isPrimary,
        region: form.region,
        workspace: form.provider === 'bailian' ? form.workspace.trim() : '',
        model: form.model.trim(),
        apiKey: form.provider === 'bailian' ? form.apiKey.trim() || undefined : undefined,
        clearKey: form.clearKey || undefined,
        remark: form.remark.trim() || null
      })
      ElMessage.success(`已更新大模型配置「${name}」`)
    } else {
      await modelApi.createConfig({
        name,
        provider: form.provider,
        enabled: nextEnabled,
        isPrimary: form.isPrimary,
        region: form.region,
        workspace: form.provider === 'bailian' ? form.workspace.trim() : '',
        model: form.model.trim(),
        apiKey: form.provider === 'bailian' ? form.apiKey.trim() || undefined : undefined,
        remark: form.remark.trim() || null
      })
      ElMessage.success(`已新增大模型配置「${name}」${form.isPrimary ? '并设为主配置' : ''}`)
    }
    visible.value = false
    emit('saved')
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <AppDrawer
    v-model="visible"
    :title="editingItem ? `编辑大模型配置 · ${editingItem.name}` : '新增大模型配置'"
    size="md"
    mode="form"
  >
    <el-form label-position="top" class="model-config-form" :disabled="saving" @submit.prevent="handleSave">
      <div class="grid grid-cols-1 sm:grid-cols-12 gap-x-4">
        <el-form-item label="配置名称" required class="sm:col-span-5">
          <el-input
            v-model="form.name"
            maxlength="100"
            placeholder="例如：北京按量付费主模型、新加坡备用"
          />
        </el-form-item>

        <el-form-item label="模型服务" class="sm:col-span-4">
          <el-select v-model="form.provider" class="w-full" @change="handleProviderChange">
            <el-option label="阿里云百炼（DashScope）" value="bailian" />
            <el-option
              v-if="showEnvironmentOption"
              :label="environmentModel ? `服务端环境变量 · ${environmentModel}` : '服务端环境变量'"
              value="environment"
            />
          </el-select>
        </el-form-item>

        <el-form-item label="启用状态" class="sm:col-span-3">
          <div class="h-8 flex items-center">
            <el-switch
              v-model="form.enabled"
              :disabled="form.clearKey"
              active-text="启用"
              inactive-text="停用"
              aria-label="启用该模型配置"
            />
          </div>
        </el-form-item>
      </div>

      <template v-if="form.provider === 'bailian'">
        <div class="form-section-title">百炼接入参数</div>

        <div class="grid grid-cols-1 sm:grid-cols-2 gap-x-4">
          <el-form-item label="服务地域" required>
            <el-select v-model="form.region" class="w-full" @change="handleRegionChange">
              <el-option
                v-for="region in BAILIAN_REGIONS"
                :key="region"
                :value="region"
                :label="BAILIAN_REGION_NAMES[region]"
              />
            </el-select>
          </el-form-item>

          <el-form-item label="业务空间 ID 或 Base URL">
            <el-input
              :model-value="form.workspace"
              class="font-mono-code"
              placeholder="粘贴 OpenAI Base URL 或输入 ID"
              clearable
              @update:model-value="updateWorkspace"
            />
          </el-form-item>
        </div>

        <el-alert
          v-if="workspaceError"
          type="error"
          :closable="false"
          :title="workspaceError"
          class="mb-3"
        />
        <div v-else class="url-preview-strip mb-3">
          <span class="text-[11px] text-slate-400 shrink-0">接入地址</span>
          <code class="font-mono-code text-[11.5px] text-blue-700 url-preview-val">
            {{ baseUrl || '填写业务空间 ID 或粘贴 Base URL 后自动生成' }}
          </code>
        </div>
        <p class="field-hint -mt-1.5 mb-3">
          可从百炼「API Key → 按量付费」复制左侧 OpenAI Base URL 粘贴至上方，系统将自动识别地域和业务空间。
          <span v-if="bailianBaseUrl(form.region, '')">留空使用公共接入地址。</span>
        </p>

        <div class="form-section-title flex items-center justify-between">
          <span>访问凭据与模型选择（AES-256-GCM 加密托管）</span>
          <span
            v-if="editingItem?.hasKey && !form.clearKey && !changedScope"
            class="text-[11px] font-normal text-emerald-700"
          >
            已加密保存 · 留空保持不变
          </span>
        </div>

        <el-form-item label="API Key" :required="form.enabled || form.isPrimary">
          <el-input
            v-model="form.apiKey"
            type="password"
            autocomplete="new-password"
            :prefix-icon="Lock"
            :disabled="form.clearKey"
            :placeholder="canReuseKey ? '已加密保存，留空沿用原密钥' : '填写按量付费的完整 API Key'"
            :maxlength="512"
            show-password
          />
          <p v-if="changedScope" class="field-hint text-amber-600">
            已更改地域或业务空间，请重新填写对应密钥。
          </p>
          <p v-else class="field-hint">
            支持 sk-ws- 开头的按量付费密钥，请使用创建时保存的完整值（列表中的星号脱敏值不可用）。密钥加密保存，不会回显。
          </p>
        </el-form-item>

        <div v-if="editingItem?.hasKey" class="mb-3 -mt-1">
          <el-checkbox v-model="form.clearKey" size="small">
            <span class="text-red-700">清空已保存的 API Key 并停用该配置</span>
          </el-checkbox>
        </div>

        <el-form-item label="模型名称" required>
          <div class="model-select">
            <el-select
              v-model="form.model"
              filterable
              allow-create
              default-first-option
              class="w-full"
              :loading="loadingModels"
              loading-text="正在拉取百炼模型…"
              placeholder="搜索或输入模型名称"
              @visible-change="openModels"
            >
              <el-option
                v-for="model in models ?? DEFAULT_MODELS"
                :key="model"
                :label="model"
                :value="model"
              />
            </el-select>
            <el-button
              :icon="Refresh"
              :loading="loadingModels"
              :disabled="!canFetchCatalog"
              @click="fetchModels"
            >
              {{ models ? '刷新列表' : '拉取模型列表' }}
            </el-button>
          </div>
          <p v-if="catalogError" class="field-hint text-red-600" role="alert">{{ catalogError }}</p>
          <p v-else-if="models?.length" class="field-hint">
            已从百炼拉取 {{ models.length }} 个模型，可输入名称搜索。
          </p>
          <p v-else-if="models" class="field-hint">
            当前列表为空，请核对业务空间或手动输入模型名。
          </p>
          <p v-else class="field-hint">
            填写密钥后展开列表即可自动拉取，也可手动输入模型名并按回车确认；建议先通过「测试连接」确认权限与 JSON 输出能力。
          </p>
        </el-form-item>
      </template>

      <div v-else class="env-info-box mb-4">
        <div class="text-[12.5px] font-semibold text-slate-800">服务端环境变量配置</div>
        <p class="field-hint mt-1">
          使用服务端环境变量 <code class="font-mono-code">WEEKLY_AI_URL</code> /
          <code class="font-mono-code">WEEKLY_AI_MODEL</code> /
          <code class="font-mono-code">WEEKLY_AI_KEY</code>
          维护的 OpenAI 兼容接口，地址与密钥仅在服务端读取。
          <span v-if="environmentModel">当前模型：<strong class="font-mono-code">{{ environmentModel }}</strong></span>
        </p>
      </div>

      <el-form-item label="备注（可选）">
        <el-input
          v-model="form.remark"
          maxlength="500"
          placeholder="例如：用于双周迭代研发周报 AI 归纳，归属主业务空间"
        />
      </el-form-item>

      <div class="primary-switch-row">
        <div class="min-w-0">
          <div class="text-[13px] font-semibold text-slate-800">设为当前主配置</div>
          <div class="text-[11.5px] text-slate-500 mt-0.5">
            <template v-if="!editingItem && configsCount === 0">
              首个完整配置保存后将自动设为系统主配置；主配置全局仅保留一套。
            </template>
            <template v-else-if="editingItem?.isPrimary">
              当前已为主配置；如需更换，请在列表中将其他配置设为「主配置」。
            </template>
            <template v-else>
              开启后将替换现有主配置并自动启用（主配置仅可保存设置一个），下次生成周报时立即生效。
            </template>
          </div>
        </div>
        <el-switch
          v-model="form.isPrimary"
          class="shrink-0"
          aria-label="设为当前主配置"
          :disabled="Boolean(editingItem?.isPrimary) || form.clearKey"
        />
      </div>

      <div v-if="testResult" class="diag-banner mt-4" :class="testResult.ok ? 'is-ok' : 'is-fail'">
        <el-icon :size="16" class="mt-0.5 shrink-0">
          <CircleCheck v-if="testResult.ok" />
          <CircleClose v-else />
        </el-icon>
        <div class="min-w-0">{{ testResult.message }}</div>
      </div>
    </el-form>

    <template #footer>
      <div class="dialog-foot">
        <el-button
          :icon="Connection"
          :loading="testing"
          :disabled="form.clearKey || saving"
          @click="handleTest"
        >
          测试连接
        </el-button>
        <div class="flex items-center gap-2 ml-auto">
          <el-button @click="visible = false">取消</el-button>
          <el-button type="primary" :loading="saving" @click="handleSave">
            {{ editingItem ? '保存更改' : '创建配置' }}
          </el-button>
        </div>
      </div>
    </template>
  </AppDrawer>
</template>

<style scoped>
.form-section-title {
  font-size: 12px;
  font-weight: 700;
  color: var(--text-secondary);
  padding-top: 12px;
  margin: 4px 0 12px;
  border-top: 1px dashed var(--border-default);
}

.url-preview-strip {
  display: flex;
  align-items: baseline;
  gap: 10px;
  padding: 8px 12px;
  border-radius: 8px;
  background: var(--surface-hover);
  border: 1px solid var(--border-subtle);
}

.url-preview-val {
  overflow-wrap: anywhere;
  line-height: 1.45;
}

.field-hint {
  margin: 5px 0 0;
  font-size: 11.5px;
  color: var(--text-muted);
  line-height: 1.6;
}

.model-select {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 10px;
  width: 100%;
}

.env-info-box {
  padding: 12px 14px;
  border-radius: 10px;
  background: var(--surface-hover);
  border: 1px solid var(--border-subtle);
}

.primary-switch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 12px 14px;
  border-radius: 10px;
  background: var(--surface-hover);
  border: 1px solid var(--border-subtle);
}

.diag-banner {
  padding: 10px 12px;
  border-radius: 9px;
  border: 1px solid transparent;
  font-size: 12px;
  line-height: 1.5;
  display: flex;
  align-items: flex-start;
  gap: 8px;
}

.diag-banner.is-ok {
  background: var(--status-success-bg);
  border-color: var(--status-success-border);
  color: var(--status-success-fg);
}

.diag-banner.is-fail {
  background: var(--status-danger-bg);
  border-color: var(--status-danger-border);
  color: var(--status-danger-fg);
}

.dialog-foot {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.model-config-form :deep(.el-form-item) {
  margin-bottom: 12px;
}
</style>

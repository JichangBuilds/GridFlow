<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  Check,
  CopyDocument,
  DocumentCopy,
  Link,
  Plus,
  Refresh
} from '@element-plus/icons-vue'
import type {
  YunxiaoCreatePipelineResultDTO,
  YunxiaoHostGroupDTO,
  YunxiaoPipelineDetailDTO,
  YunxiaoPipelineDTO,
  YunxiaoPipelineGroupDTO,
  YunxiaoRepoDTO,
  YunxiaoServiceConnectionDTO
} from '@proj-manager/shared'
import { yunxiaoApi } from '@/api'
import { copyText } from '@/utils/clipboard'
import {
  buildCopiedPipelineName,
  buildFallbackYamlFromSources,
  buildFlowYamlFromWizard,
  createDefaultWizardConfig,
  FLOW_PIPELINE_TEMPLATES,
  FLOW_RUN_CLUSTERS,
  getFlowTemplateOption,
  JDK_VERSION_OPTIONS,
  MAVEN_VERSION_OPTIONS,
  NODE_VERSION_OPTIONS,
  type FlowTemplateKey
} from '@/utils/flow-yaml-templates'
import AppDrawer from '@/components/common/AppDrawer.vue'

const WIZARD_STEPS = [
  { key: 0, title: '基础信息', desc: '名称、分组与场景' },
  { key: 1, title: '代码源', desc: '仓库、分支与服务连接' },
  { key: 2, title: '构建与部署', desc: '构建参数与主机部署' },
  { key: 3, title: '确认创建', desc: '预览拓扑与 YAML' }
] as const

const NODE_SCRIPT_PRESETS = [
  { label: 'npm', script: 'npm install\nnpm run build' },
  { label: 'pnpm', script: 'npm install -g pnpm\npnpm install --frozen-lockfile\npnpm run build' },
  { label: 'yarn', script: 'yarn install\nyarn build' }
] as const

const props = defineProps<{
  modelValue: boolean
  mode: 'create' | 'copy'
  sourcePipeline?: YunxiaoPipelineDTO | null
  pipelineGroups: YunxiaoPipelineGroupDTO[]
  defaultGroupId?: number | null
}>()

const emit = defineEmits<{
  (e: 'update:modelValue', value: boolean): void
  (e: 'created', result: YunxiaoCreatePipelineResultDTO): void
}>()

const visible = computed({
  get: () => props.modelValue,
  set: (v: boolean) => emit('update:modelValue', v)
})

const drawerTitle = computed(() =>
  props.mode === 'copy'
    ? `复制流水线 · ${props.sourcePipeline?.name || ''}`
    : '新建部署流水线'
)

const drawerSubtitle = computed(() =>
  props.mode === 'copy'
    ? '读取源流水线配置并修改名称、分组与 YAML 后创建副本'
    : '按向导填写基础信息、代码源与构建部署步骤，自动生成云效 Flow YAML'
)

// ==================== Shared Submit State ====================
const submitting = ref(false)
const form = reactive({
  name: '',
  groupId: null as number | null,
  content: ''
})

// ==================== Create Mode: 4-Step Visual Wizard ====================
const currentStep = ref(0)
const wizard = reactive(createDefaultWizardConfig('nodejs'))
const selectedRepoId = ref('')
const yamlPanelExpanded = ref(false)
const yamlManuallyEdited = ref(false)

// Codeup Repos
const codeupRepos = ref<YunxiaoRepoDTO[]>([])
const loadingRepos = ref(false)
const reposLoaded = ref(false)

// Codeup Branches for selected repo
const repoBranches = ref<string[]>([])
const loadingBranches = ref(false)
const branchesError = ref('')
let branchLoadSeq = 0

// Service Connections (Codeup)
const serviceConnections = ref<YunxiaoServiceConnectionDTO[]>([])
const loadingServiceConns = ref(false)
const serviceConnsLoaded = ref(false)
const serviceConnsError = ref('')

// Host Groups (VMDeploy)
const hostGroups = ref<YunxiaoHostGroupDTO[]>([])
const loadingHostGroups = ref(false)
const hostGroupsLoaded = ref(false)
const hostGroupsError = ref('')

// ==================== Copy Mode State ====================
const loadingSource = ref(false)
const sourceLoadError = ref('')
const sourceDetail = ref<YunxiaoPipelineDetailDTO | null>(null)
let copyLoadSeq = 0

const selectedGroupName = computed(() => {
  if (!form.groupId) return '不指定（放入未分组）'
  return props.pipelineGroups.find((g) => g.id === form.groupId)?.name || `分组 #${form.groupId}`
})

const selectedTemplateMeta = computed(() => getFlowTemplateOption(wizard.template))

const selectedRepoObj = computed(
  () => codeupRepos.value.find((r) => r.id === selectedRepoId.value) || null
)

const selectedServiceConnObj = computed(
  () => serviceConnections.value.find((sc) => sc.yamlRef === wizard.serviceConnectionRef) || null
)

const selectedHostGroupObj = computed(
  () => hostGroups.value.find((hg) => hg.yamlRef === wizard.machineGroupRef) || null
)

const generatedWizardYaml = computed(() => buildFlowYamlFromWizard(wizard))

const effectiveYamlContent = computed(() => {
  if (props.mode === 'copy') return form.content
  return yamlManuallyEdited.value ? form.content : generatedWizardYaml.value
})

const yamlLineCount = computed(() => {
  const txt = effectiveYamlContent.value
  return txt ? txt.split('\n').length : 0
})

function validateStep(step: number): string {
  if (step === 0) {
    const name = form.name.trim()
    if (!name) return '请先输入流水线名称'
    if (name.length > 60) return '流水线名称不能超过 60 个字符'
  }
  if (step === 1) {
    if (wizard.enableSource) {
      if (!wizard.repoUrl.trim()) return '请选择 Codeup 代码库（或关闭代码源开关）'
      if (!wizard.branch.trim()) return '请选择或填写默认分支'
    }
  }
  if (step === 2) {
    if (!wizard.buildScript.trim()) return '请填写构建/执行命令脚本'
    if (wizard.enableDeploy) {
      if (!wizard.machineGroupRef.trim()) return '请选择目标主机组（或关闭主机部署开关）'
      if (!wizard.deployScript.trim()) return '请填写主机部署脚本'
    }
  }
  return ''
}

const currentStepError = computed(() => validateStep(currentStep.value))

const canSubmit = computed(() => {
  if (submitting.value || loadingSource.value) return false
  const name = form.name.trim()
  if (name.length < 1 || name.length > 60) return false
  if (props.mode === 'copy') {
    return form.content.trim().length > 0
  }
  return effectiveYamlContent.value.trim().length > 0
})

// ==================== Data Loaders ====================
async function loadCodeupRepos(force = false) {
  if ((reposLoaded.value && !force) || loadingRepos.value) return
  loadingRepos.value = true
  try {
    const res = await yunxiaoApi.listRepos({ archived: false, page: 1, perPage: 100 })
    codeupRepos.value = res.items
    reposLoaded.value = true
  } catch {
    // Best effort: user might lack Codeup read scope
  } finally {
    loadingRepos.value = false
  }
}

async function loadBranchesForRepo(repo: YunxiaoRepoDTO) {
  const seq = ++branchLoadSeq
  loadingBranches.value = true
  branchesError.value = ''
  repoBranches.value = []
  try {
    const list = await yunxiaoApi.listBranches(repo.id, { perPage: 100 })
    if (seq !== branchLoadSeq) return
    const names = list.map((b) => b.name).filter(Boolean)
    repoBranches.value = names
    const defaultBr =
      list.find((b) => b.defaultBranch)?.name ||
      repo.defaultBranch ||
      names[0] ||
      'master'
    if (!wizard.branch || !names.includes(wizard.branch)) {
      wizard.branch = defaultBr
    }
  } catch {
    if (seq !== branchLoadSeq) return
    branchesError.value = '自动拉取分支列表失败，可直接手动输入分支名'
    if (!wizard.branch) wizard.branch = repo.defaultBranch || 'master'
  } finally {
    if (seq === branchLoadSeq) loadingBranches.value = false
  }
}

async function loadServiceConnections(force = false) {
  if ((serviceConnsLoaded.value && !force) || loadingServiceConns.value) return
  loadingServiceConns.value = true
  serviceConnsError.value = ''
  try {
    const items = await yunxiaoApi.listServiceConnections('Codeup', { silentError: true })
    serviceConnections.value = items
    serviceConnsLoaded.value = true
    if (!wizard.serviceConnectionRef && items.length === 1) {
      wizard.serviceConnectionRef = items[0].yamlRef
    }
  } catch (err: unknown) {
    const axiosErr = err as { response?: { data?: { message?: string } }; message?: string }
    serviceConnsError.value =
      axiosErr.response?.data?.message || '拉取云效服务连接失败，请检查 PAT「服务连接只读」权限或手动填写 ID'
  } finally {
    loadingServiceConns.value = false
  }
}

async function loadHostGroups(force = false) {
  if ((hostGroupsLoaded.value && !force) || loadingHostGroups.value) return
  loadingHostGroups.value = true
  hostGroupsError.value = ''
  try {
    const items = await yunxiaoApi.listHostGroups(undefined, { silentError: true })
    hostGroups.value = items
    hostGroupsLoaded.value = true
    if (!wizard.machineGroupRef && items.length === 1) {
      wizard.machineGroupRef = items[0].yamlRef
    }
  } catch (err: unknown) {
    const axiosErr = err as { response?: { data?: { message?: string } }; message?: string }
    hostGroupsError.value =
      axiosErr.response?.data?.message || '拉取云效主机组失败，请检查 PAT「主机组只读」权限或手动填写主机组 UUID'
  } finally {
    loadingHostGroups.value = false
  }
}

// ==================== Wizard Actions ====================
function selectTemplate(key: FlowTemplateKey) {
  const prevDefault = getFlowTemplateOption(wizard.template)
  const nextDefault = getFlowTemplateOption(key)
  wizard.template = key
  if (!wizard.stageName || wizard.stageName === prevDefault.defaultStageName) {
    wizard.stageName = nextDefault.defaultStageName
  }
  if (!wizard.jobName || wizard.jobName === prevDefault.defaultJobName) {
    wizard.jobName = nextDefault.defaultJobName
  }
  if (!wizard.buildScript.trim() || wizard.buildScript === prevDefault.defaultBuildScript) {
    wizard.buildScript = nextDefault.defaultBuildScript
  }
  if (!wizard.artifactPaths.trim() || wizard.artifactPaths === prevDefault.defaultArtifactPaths) {
    wizard.artifactPaths = nextDefault.defaultArtifactPaths
  }
  if (!selectedRepoId.value) {
    wizard.enableSource = nextDefault.defaultEnableSource
  }
}

function handleRepoSelect(repoId: string) {
  selectedRepoId.value = repoId || ''
  const repo = codeupRepos.value.find((r) => r.id === repoId)
  if (!repo) {
    wizard.repoUrl = ''
    wizard.repoName = ''
    repoBranches.value = []
    branchesError.value = ''
    return
  }
  wizard.repoUrl = repo.httpUrlToRepo || repo.webUrl
  wizard.repoName = repo.name
  wizard.branch = repo.defaultBranch || 'master'
  void loadBranchesForRepo(repo)
}

function applyNodeScriptPreset(script: string) {
  wizard.buildScript = script
}

function goToStep(targetStep: number) {
  if (targetStep === currentStep.value) return
  if (targetStep > currentStep.value) {
    for (let s = currentStep.value; s < targetStep; s++) {
      const err = validateStep(s)
      if (err) {
        ElMessage.warning(err)
        currentStep.value = s
        return
      }
    }
  }
  currentStep.value = targetStep
  if (targetStep === 1 && wizard.enableSource) {
    void loadCodeupRepos()
    void loadServiceConnections()
  } else if (targetStep === 2 && wizard.enableDeploy) {
    void loadHostGroups()
  } else if (targetStep === 3 && !yamlManuallyEdited.value) {
    form.content = generatedWizardYaml.value
  }
}

function handleNextStep() {
  goToStep(Math.min(3, currentStep.value + 1))
}

function handlePrevStep() {
  currentStep.value = Math.max(0, currentStep.value - 1)
}

function handleWizardYamlInput(e: Event) {
  const val = (e.target as HTMLTextAreaElement).value
  form.content = val
  yamlManuallyEdited.value = true
}

function handleResetWizardYaml() {
  yamlManuallyEdited.value = false
  form.content = generatedWizardYaml.value
  ElMessage.success('已按向导表单重新生成 YAML')
}

watch(
  () => wizard.enableSource,
  (enabled) => {
    if (enabled && visible.value && props.mode === 'create') {
      void loadCodeupRepos()
      void loadServiceConnections()
    }
  }
)

watch(
  () => wizard.enableDeploy,
  (enabled) => {
    if (enabled && visible.value && props.mode === 'create') {
      void loadHostGroups()
    }
  }
)

// ==================== Copy Mode Loader ====================
function handleReplaceWithStandardSkeleton() {
  form.content = buildFallbackYamlFromSources(sourceDetail.value?.sources || [])
  ElMessage.info('已切换为标准 Flow YAML 骨架，请按需补充构建与部署步骤')
}

async function loadCopySource() {
  if (!props.sourcePipeline) return
  const seq = ++copyLoadSeq
  loadingSource.value = true
  sourceLoadError.value = ''
  sourceDetail.value = null
  try {
    const detail = await yunxiaoApi.getPipeline(props.sourcePipeline.id, { silentError: true })
    if (seq !== copyLoadSeq || !visible.value) return
    sourceDetail.value = detail
    if (detail.groupId && detail.groupId > 0) {
      form.groupId = detail.groupId
    }
    if (detail.content && detail.content.trim()) {
      form.content = detail.content
    } else {
      form.content = buildFallbackYamlFromSources(detail.sources)
    }
  } catch (err: unknown) {
    if (seq !== copyLoadSeq) return
    const axiosErr = err as { response?: { data?: { message?: string } }; message?: string }
    sourceLoadError.value =
      axiosErr.response?.data?.message || axiosErr.message || '读取源流水线 YAML 配置失败，请重试'
  } finally {
    if (seq === copyLoadSeq) {
      loadingSource.value = false
    }
  }
}

watch(
  () => [props.modelValue, props.mode, props.sourcePipeline?.id] as const,
  ([open, mode]) => {
    if (!open) return
    copyLoadSeq++
    branchLoadSeq++
    sourceLoadError.value = ''
    sourceDetail.value = null
    loadingSource.value = false

    if (mode === 'copy' && props.sourcePipeline) {
      form.name = buildCopiedPipelineName(props.sourcePipeline.name)
      form.groupId =
        props.sourcePipeline.groupId && props.sourcePipeline.groupId > 0
          ? props.sourcePipeline.groupId
          : props.defaultGroupId && props.defaultGroupId > 0
            ? props.defaultGroupId
            : null
      form.content = ''
      void loadCopySource()
    } else {
      currentStep.value = 0
      Object.assign(wizard, createDefaultWizardConfig('nodejs'))
      selectedRepoId.value = ''
      repoBranches.value = []
      branchesError.value = ''
      yamlPanelExpanded.value = false
      yamlManuallyEdited.value = false
      form.name = ''
      form.groupId =
        props.defaultGroupId && props.defaultGroupId > 0 ? props.defaultGroupId : null
      form.content = ''
      // Preload Codeup repos & service connections quietly in the background
      void loadCodeupRepos()
      void loadServiceConnections()
    }
  }
)

function handleYamlKeydown(e: KeyboardEvent) {
  if (e.key !== 'Tab') return
  e.preventDefault()
  const el = e.target as HTMLTextAreaElement | null
  if (!el) return
  const start = el.selectionStart
  const end = el.selectionEnd
  const val = effectiveYamlContent.value
  const next = `${val.slice(0, start)}  ${val.slice(end)}`
  form.content = next
  if (props.mode === 'create') yamlManuallyEdited.value = true
  requestAnimationFrame(() => {
    el.selectionStart = el.selectionEnd = start + 2
  })
}

async function handleCopyYaml() {
  const txt = effectiveYamlContent.value
  if (!txt.trim()) return
  try {
    await copyText(txt)
    ElMessage.success('已复制 YAML 配置')
  } catch {
    ElMessage.warning('复制失败')
  }
}

async function handleSubmit() {
  if (!canSubmit.value) return
  if (props.mode === 'create') {
    for (let s = 0; s <= 2; s++) {
      const err = validateStep(s)
      if (err) {
        currentStep.value = s
        ElMessage.warning(err)
        return
      }
    }
  }

  submitting.value = true
  try {
    const result = await yunxiaoApi.createPipeline({
      name: form.name.trim(),
      content: effectiveYamlContent.value,
      groupId: form.groupId ?? undefined
    })

    if (result.groupId && !result.groupJoined && result.groupWarning) {
      ElMessage.warning(
        `流水线「${result.name}」(#${result.pipelineId}) 已创建，但归入分组失败：${result.groupWarning}`
      )
    } else {
      ElMessage.success(
        `${props.mode === 'copy' ? '已复制并创建' : '已创建'}流水线「${result.name}」(#${result.pipelineId})`
      )
    }

    visible.value = false
    emit('created', result)
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <AppDrawer
    v-model="visible"
    :title="drawerTitle"
    :subtitle="drawerSubtitle"
    size="lg"
    mode="form"
  >
    <!-- ==================== CREATE MODE: 4-STEP VISUAL WIZARD ==================== -->
    <template v-if="mode === 'create'">
      <nav class="wizard-stepper" aria-label="创建流水线步骤">
        <button
          v-for="step in WIZARD_STEPS"
          :key="step.key"
          type="button"
          class="wizard-step-btn"
          :class="{
            'is-active': currentStep === step.key,
            'is-done': currentStep > step.key
          }"
          @click="goToStep(step.key)"
        >
          <span class="wizard-step-num font-mono-code">
            <el-icon v-if="currentStep > step.key" :size="12"><Check /></el-icon>
            <template v-else>{{ step.key + 1 }}</template>
          </span>
          <span class="wizard-step-meta">
            <span class="wizard-step-title">{{ step.title }}</span>
            <span class="wizard-step-desc">{{ step.desc }}</span>
          </span>
        </button>
      </nav>

      <!-- Step 1: Basic Info & Template -->
      <div v-show="currentStep === 0" class="wizard-panel">
        <el-form label-position="top">
          <div class="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            <el-form-item label="流水线名称（最多 60 字符）" required>
              <el-input
                v-model="form.name"
                maxlength="60"
                show-word-limit
                placeholder="例如：frontend-app-prod / backend-api-test"
              />
            </el-form-item>

            <el-form-item label="归属流水线分组（可选）">
              <el-select
                v-model="form.groupId"
                clearable
                filterable
                class="w-full"
                placeholder="不指定（放入未分组）"
              >
                <el-option
                  v-for="g in pipelineGroups"
                  :key="g.id"
                  :label="g.name"
                  :value="g.id"
                />
              </el-select>
            </el-form-item>
          </div>

          <div class="section-label-row mt-2">
            <span class="section-label">选择流水线场景模板</span>
            <span class="section-hint">将为您预置对应的构建环境、默认命令与部署骨架</span>
          </div>

          <div class="template-grid">
            <button
              v-for="tpl in FLOW_PIPELINE_TEMPLATES"
              :key="tpl.key"
              type="button"
              class="tpl-card"
              :class="{ 'is-active': wizard.template === tpl.key }"
              @click="selectTemplate(tpl.key)"
            >
              <div class="tpl-card-head">
                <span class="tpl-card-title">{{ tpl.label }}</span>
                <span class="tpl-card-tag">{{ tpl.tag }}</span>
              </div>
              <div class="tpl-card-desc">{{ tpl.description }}</div>
            </button>
          </div>
        </el-form>
      </div>

      <!-- Step 2: Code Source & Service Connection -->
      <div v-show="currentStep === 1" class="wizard-panel">
        <div class="wizard-card">
          <div class="wizard-card-head">
            <div>
              <div class="wizard-card-title">绑定云效 Codeup 代码源</div>
              <div class="wizard-card-sub">
                选择代码库后将自动拉取分支列表与企业服务连接；纯脚本任务可关闭此开关直接跳过
              </div>
            </div>
            <el-switch v-model="wizard.enableSource" />
          </div>

          <div v-if="wizard.enableSource" class="wizard-card-body">
            <el-form label-position="top">
              <el-form-item label="Codeup 代码库" required>
                <div class="flex items-center gap-2 w-full">
                  <el-select
                    :model-value="selectedRepoId"
                    filterable
                    clearable
                    :loading="loadingRepos"
                    class="flex-1 min-w-0"
                    placeholder="搜索并选择 Codeup 代码库"
                    @change="handleRepoSelect"
                  >
                    <el-option
                      v-for="repo in codeupRepos"
                      :key="repo.id"
                      :label="`${repo.name} (${repo.groupName})`"
                      :value="repo.id"
                    >
                      <div class="flex items-center justify-between gap-2">
                        <span class="font-medium truncate">{{ repo.name }}</span>
                        <span class="text-xs text-slate-400 shrink-0">{{ repo.groupName }}</span>
                      </div>
                    </el-option>
                  </el-select>
                  <el-button
                    :icon="Refresh"
                    :loading="loadingRepos"
                    plain
                    title="刷新代码库列表"
                    @click="loadCodeupRepos(true)"
                  />
                </div>
                <div v-if="wizard.repoUrl" class="field-preview font-mono-code">
                  {{ wizard.repoUrl }}
                </div>
              </el-form-item>

              <div class="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                <el-form-item label="默认分支" required>
                  <div class="flex items-center gap-2 w-full">
                    <el-select
                      v-model="wizard.branch"
                      filterable
                      allow-create
                      default-first-option
                      :loading="loadingBranches"
                      class="flex-1 min-w-0"
                      :placeholder="loadingBranches ? '正在拉取分支列表...' : '选择或输入分支名'"
                    >
                      <el-option
                        v-for="br in repoBranches"
                        :key="br"
                        :label="br"
                        :value="br"
                      />
                    </el-select>
                    <el-button
                      v-if="selectedRepoObj"
                      :icon="Refresh"
                      :loading="loadingBranches"
                      plain
                      title="重新拉取分支"
                      @click="loadBranchesForRepo(selectedRepoObj)"
                    />
                  </div>
                  <div v-if="branchesError" class="field-warn">{{ branchesError }}</div>
                </el-form-item>

                <el-form-item label="云效服务连接（Codeup 授权，推荐选择）">
                  <div class="flex items-center gap-2 w-full">
                    <el-select
                      v-model="wizard.serviceConnectionRef"
                      filterable
                      allow-create
                      clearable
                      default-first-option
                      :loading="loadingServiceConns"
                      class="flex-1 min-w-0"
                      :placeholder="
                        loadingServiceConns
                          ? '正在拉取云效服务连接...'
                          : '自动拉取服务连接下拉选择（或手动输入 ID）'
                      "
                    >
                      <el-option
                        v-for="sc in serviceConnections"
                        :key="sc.yamlRef"
                        :label="sc.name"
                        :value="sc.yamlRef"
                      >
                        <div class="flex items-center justify-between gap-2">
                          <span class="truncate">{{ sc.name }}</span>
                          <span class="font-mono-code text-[11px] text-slate-400 shrink-0">
                            {{ sc.yamlRef }}
                          </span>
                        </div>
                      </el-option>
                    </el-select>
                    <el-button
                      :icon="Refresh"
                      :loading="loadingServiceConns"
                      plain
                      title="刷新服务连接列表"
                      @click="loadServiceConnections(true)"
                    />
                  </div>
                  <div v-if="serviceConnsError" class="field-warn">{{ serviceConnsError }}</div>
                  <div v-else-if="serviceConnsLoaded && serviceConnections.length === 0" class="field-hint">
                    当前组织暂无 Codeup 服务连接，可留空或前往
                    <a
                      href="https://flow.aliyun.com/setting/service-connections"
                      target="_blank"
                      rel="noopener noreferrer"
                      class="inline-link"
                    >
                      云效服务连接管理
                    </a>
                    新建后刷新。
                  </div>
                </el-form-item>
              </div>

              <el-form-item label="代码推送自动触发（可选，不勾选则仅手动运行）" class="mb-0">
                <el-checkbox-group v-model="wizard.triggerEvents">
                  <el-checkbox value="push">分支代码推送 (push)</el-checkbox>
                  <el-checkbox value="tagPush">新建标签推送 (tagPush)</el-checkbox>
                </el-checkbox-group>
              </el-form-item>
            </el-form>
          </div>

          <div v-else class="wizard-card-muted-note">
            当前未关联代码源，流水线将直接进入下一步的构建 / 脚本执行阶段。
          </div>
        </div>
      </div>

      <!-- Step 3: Build & Optional Deploy Config -->
      <div v-show="currentStep === 2" class="wizard-panel flex flex-col gap-3.5">
        <!-- Build Stage Card -->
        <div class="wizard-card">
          <div class="wizard-card-head">
            <div>
              <div class="wizard-card-title">阶段 1 · 构建 / 执行配置（{{ selectedTemplateMeta.label }}）</div>
              <div class="wizard-card-sub">配置构建运行环境与执行脚本，无需手写 YAML 缩进</div>
            </div>
          </div>

          <div class="wizard-card-body">
            <el-form label-position="top">
              <div class="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                <el-form-item label="阶段名称">
                  <el-input v-model="wizard.stageName" maxlength="40" placeholder="例如：前端构建" />
                </el-form-item>

                <el-form-item label="运行构建集群">
                  <el-select
                    v-model="wizard.runsOn"
                    filterable
                    allow-create
                    default-first-option
                    class="w-full"
                  >
                    <el-option
                      v-for="c in FLOW_RUN_CLUSTERS"
                      :key="c.value"
                      :label="c.label"
                      :value="c.value"
                    />
                  </el-select>
                </el-form-item>
              </div>

              <div v-if="wizard.template === 'nodejs'" class="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                <el-form-item label="Node.js 版本">
                  <el-select
                    v-model="wizard.nodeVersion"
                    filterable
                    allow-create
                    default-first-option
                    class="w-full"
                  >
                    <el-option v-for="v in NODE_VERSION_OPTIONS" :key="v" :label="`Node ${v}`" :value="v" />
                  </el-select>
                </el-form-item>

                <el-form-item label="常用构建命令预设">
                  <div class="flex items-center gap-1.5 flex-wrap">
                    <el-button
                      v-for="preset in NODE_SCRIPT_PRESETS"
                      :key="preset.label"
                      size="small"
                      plain
                      @click="applyNodeScriptPreset(preset.script)"
                    >
                      套用 {{ preset.label }}
                    </el-button>
                  </div>
                </el-form-item>
              </div>

              <div v-else-if="wizard.template === 'java'" class="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                <el-form-item label="JDK 版本">
                  <el-select
                    v-model="wizard.jdkVersion"
                    filterable
                    allow-create
                    default-first-option
                    class="w-full"
                  >
                    <el-option v-for="v in JDK_VERSION_OPTIONS" :key="v" :label="`JDK ${v}`" :value="v" />
                  </el-select>
                </el-form-item>

                <el-form-item label="Maven 版本">
                  <el-select
                    v-model="wizard.mavenVersion"
                    filterable
                    allow-create
                    default-first-option
                    class="w-full"
                  >
                    <el-option v-for="v in MAVEN_VERSION_OPTIONS" :key="v" :label="`Maven ${v}`" :value="v" />
                  </el-select>
                </el-form-item>
              </div>

              <el-form-item label="构建 / 执行命令脚本" required class="mb-0">
                <el-input
                  v-model="wizard.buildScript"
                  type="textarea"
                  :rows="5"
                  class="script-textarea"
                  placeholder="每行一条 Shell 命令"
                />
              </el-form-item>
            </el-form>
          </div>
        </div>

        <!-- Optional Host Deploy Stage Card -->
        <div class="wizard-card">
          <div class="wizard-card-head">
            <div>
              <div class="wizard-card-title">阶段 2 · 产物上传与主机组部署（可选）</div>
              <div class="wizard-card-sub">
                开启后将自动追加构建物上传（ArtifactUpload）和云效主机组部署（VMDeploy）阶段
              </div>
            </div>
            <el-switch v-model="wizard.enableDeploy" />
          </div>

          <div v-if="wizard.enableDeploy" class="wizard-card-body">
            <el-form label-position="top">
              <div class="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                <el-form-item label="目标主机组（machineGroup）" required>
                  <div class="flex items-center gap-2 w-full">
                    <el-select
                      v-model="wizard.machineGroupRef"
                      filterable
                      allow-create
                      clearable
                      default-first-option
                      :loading="loadingHostGroups"
                      class="flex-1 min-w-0"
                      :placeholder="loadingHostGroups ? '正在拉取主机组...' : '选择云效主机组（或输入 UUID）'"
                    >
                      <el-option
                        v-for="hg in hostGroups"
                        :key="hg.yamlRef"
                        :label="`${hg.name} (${hg.hostNum} 台)`"
                        :value="hg.yamlRef"
                      >
                        <div class="flex items-center justify-between gap-2">
                          <span class="truncate">{{ hg.name }}</span>
                          <span class="font-mono-code text-[11px] text-slate-400 shrink-0">
                            {{ hg.hostNum }} 台 · {{ hg.yamlRef }}
                          </span>
                        </div>
                      </el-option>
                    </el-select>
                    <el-button
                      :icon="Refresh"
                      :loading="loadingHostGroups"
                      plain
                      title="刷新主机组列表"
                      @click="loadHostGroups(true)"
                    />
                  </div>
                  <div v-if="hostGroupsError" class="field-warn">{{ hostGroupsError }}</div>
                </el-form-item>

                <el-form-item label="构建产物打包路径（多个用逗号或换行分隔）">
                  <el-input
                    v-model="wizard.artifactPaths"
                    class="font-mono-code"
                    placeholder="例如：dist/ 或 target/*.jar"
                  />
                </el-form-item>
              </div>

              <div class="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                <el-form-item label="制品下载到主机路径">
                  <el-input
                    v-model="wizard.artifactDownloadPath"
                    class="font-mono-code"
                    placeholder="/home/admin/app/package.tgz"
                  />
                </el-form-item>

                <el-form-item label="主机执行用户">
                  <el-input v-model="wizard.executeUser" class="font-mono-code" placeholder="root" />
                </el-form-item>
              </div>

              <el-form-item label="主机部署脚本" required class="mb-0">
                <el-input
                  v-model="wizard.deployScript"
                  type="textarea"
                  :rows="4"
                  class="script-textarea"
                  placeholder="目标主机收到产物压缩包后执行的解压与重启脚本"
                />
              </el-form-item>
            </el-form>
          </div>
        </div>
      </div>

      <!-- Step 4: Visual Review & Collapsible YAML -->
      <div v-show="currentStep === 3" class="wizard-panel flex flex-col gap-3.5">
        <!-- Pipeline Flow Preview -->
        <div class="review-box">
          <div class="review-box-head">
            <div>
              <div class="text-sm font-bold text-slate-800">{{ form.name.trim() || '未命名流水线' }}</div>
              <div class="text-xs text-slate-500 mt-0.5">
                分组：{{ selectedGroupName }} · 模板：{{ selectedTemplateMeta.label }}
                <template v-if="wizard.enableSource && wizard.triggerEvents.length > 0">
                  · 自动触发：{{ wizard.triggerEvents.join(', ') }}
                </template>
              </div>
            </div>
            <el-tag v-if="yamlManuallyEdited" size="small" type="warning" effect="light">
              已手动微调 YAML
            </el-tag>
            <el-tag v-else size="small" type="success" effect="light">
              由表单向导自动生成
            </el-tag>
          </div>

          <div class="topology-preview">
            <div v-if="wizard.enableSource && wizard.repoUrl" class="topo-node">
              <div class="topo-kicker">代码源 · Codeup</div>
              <div class="topo-title">{{ wizard.repoName || 'Codeup 代码库' }}</div>
              <div class="topo-meta font-mono-code">
                分支: {{ wizard.branch }}
                <template v-if="wizard.serviceConnectionRef">
                  · 连接: {{ selectedServiceConnObj?.name || wizard.serviceConnectionRef }}
                </template>
              </div>
            </div>

            <span v-if="wizard.enableSource && wizard.repoUrl" class="topo-arrow">→</span>

            <div class="topo-node is-primary">
              <div class="topo-kicker">阶段 1 · {{ wizard.runsOn }}</div>
              <div class="topo-title">{{ wizard.stageName || selectedTemplateMeta.defaultStageName }}</div>
              <div class="topo-meta font-mono-code">
                <template v-if="wizard.template === 'nodejs'">Node {{ wizard.nodeVersion }}</template>
                <template v-else-if="wizard.template === 'java'">
                  JDK {{ wizard.jdkVersion }} · Maven {{ wizard.mavenVersion }}
                </template>
                <template v-else>{{ selectedTemplateMeta.tag }}</template>
                <template v-if="wizard.enableDeploy"> · 上传产物</template>
              </div>
            </div>

            <template v-if="wizard.enableDeploy">
              <span class="topo-arrow">→</span>
              <div class="topo-node is-deploy">
                <div class="topo-kicker">阶段 2 · VMDeploy</div>
                <div class="topo-title">主机组部署</div>
                <div class="topo-meta font-mono-code">
                  {{ selectedHostGroupObj?.name || wizard.machineGroupRef }} · {{ wizard.executeUser }}
                </div>
              </div>
            </template>
          </div>
        </div>

        <!-- Collapsible Advanced YAML Source Viewer/Editor -->
        <div class="yaml-collapse-card">
          <div class="yaml-collapse-head" @click="yamlPanelExpanded = !yamlPanelExpanded">
            <div class="flex items-center gap-2">
              <el-icon
                :size="13"
                class="yaml-chevron"
                :class="{ 'is-open': yamlPanelExpanded }"
              >
                <ArrowDown />
              </el-icon>
              <span class="text-xs font-semibold text-slate-700">高级：查看 / 微调生成的 Flow YAML 源码</span>
              <span class="font-mono-code text-[11px] text-slate-400">{{ yamlLineCount }} 行</span>
            </div>
            <div class="flex items-center gap-2" @click.stop>
              <el-button
                v-if="yamlManuallyEdited"
                link
                type="warning"
                size="small"
                @click="handleResetWizardYaml"
              >
                按表单重新生成
              </el-button>
              <el-button link type="primary" size="small" :icon="CopyDocument" @click="handleCopyYaml">
                复制 YAML
              </el-button>
            </div>
          </div>

          <div v-show="yamlPanelExpanded" class="yaml-editor-shell is-embedded">
            <div class="yaml-editor-subbar">
              <span class="text-[11px] text-slate-400">
                可直接在此微调任何字段（支持 Tab 缩进），微调后将以当前 YAML 为准提交创建
              </span>
              <a
                href="https://help.aliyun.com/zh/yunxiao/user-guide/yaml-pipeline-syntax"
                target="_blank"
                rel="noopener noreferrer"
                class="yaml-doc-link"
              >
                <el-icon :size="11" class="mr-0.5"><Link /></el-icon>
                YAML 语法文档
              </a>
            </div>
            <textarea
              :value="effectiveYamlContent"
              class="yaml-textarea font-mono-code"
              spellcheck="false"
              @input="handleWizardYamlInput"
              @keydown="handleYamlKeydown"
            />
          </div>
        </div>
      </div>
    </template>

    <!-- ==================== COPY MODE ==================== -->
    <div v-else v-loading="loadingSource">
      <div v-if="sourcePipeline" class="source-summary-bar">
        <div class="flex items-center gap-2 min-w-0 flex-wrap">
          <span class="text-xs text-slate-500">源流水线：</span>
          <span class="text-xs font-semibold text-slate-800">{{ sourcePipeline.name }}</span>
          <span class="font-mono-code text-[11px] text-slate-400">#{{ sourcePipeline.id }}</span>
          <el-tag
            v-if="sourceDetail?.pipelineType"
            size="small"
            type="info"
            effect="plain"
          >
            {{ sourceDetail.pipelineType }}
          </el-tag>
        </div>
        <el-button
          v-if="!loadingSource"
          link
          type="primary"
          size="small"
          :icon="Refresh"
          @click="loadCopySource"
        >
          重新拉取源配置
        </el-button>
      </div>

      <el-alert
        v-if="sourceLoadError"
        type="error"
        show-icon
        :closable="false"
        class="mb-3"
        :title="sourceLoadError"
      />

      <el-alert
        v-if="sourceDetail?.isLegacyFlowSchema"
        type="warning"
        show-icon
        :closable="false"
        class="mb-3"
      >
        <template #title>
          <div class="flex items-center justify-between gap-2 flex-wrap">
            <span class="text-xs">
              源流水线返回了云效旧版可视化编排格式（<code>schema: tb</code>）。若云效 OpenAPI 拒绝直接创建，可点击右侧切换标准 Flow YAML 骨架后补充步骤。
            </span>
            <el-button
              size="small"
              plain
              type="warning"
              @click="handleReplaceWithStandardSkeleton"
            >
              转为标准 YAML 骨架
            </el-button>
          </div>
        </template>
      </el-alert>

      <el-alert
        v-else-if="sourceDetail && !sourceDetail.content"
        type="info"
        show-icon
        :closable="false"
        class="mb-3"
        title="源流水线未返回可直接复用的 YAML 内容，已根据源流水线代码源自动生成基础 Flow YAML 骨架，请按需补充步骤后创建。"
      />

      <el-form label-position="top">
        <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
          <el-form-item label="新流水线名称（最多 60 字符）" required>
            <el-input
              v-model="form.name"
              maxlength="60"
              show-word-limit
              placeholder="例如：frontend-app-prod-copy"
            />
          </el-form-item>

          <el-form-item label="目标流水线分组（可选）">
            <el-select
              v-model="form.groupId"
              clearable
              filterable
              class="w-full"
              placeholder="不指定（放入未分组）"
            >
              <el-option
                v-for="g in pipelineGroups"
                :key="g.id"
                :label="g.name"
                :value="g.id"
              />
            </el-select>
          </el-form-item>
        </div>

        <div class="yaml-editor-shell">
          <div class="yaml-editor-head">
            <div class="flex items-center gap-2">
              <span class="text-xs font-semibold text-slate-200">流水线 YAML 定义（content）</span>
              <span class="font-mono-code text-[11px] text-slate-400">{{ yamlLineCount }} 行</span>
            </div>
            <div class="flex items-center gap-2">
              <button
                type="button"
                class="yaml-head-btn"
                :disabled="!form.content.trim()"
                @click="handleCopyYaml"
              >
                <el-icon :size="12"><CopyDocument /></el-icon>
                <span>复制 YAML</span>
              </button>
              <a
                href="https://help.aliyun.com/zh/yunxiao/user-guide/yaml-pipeline-syntax"
                target="_blank"
                rel="noopener noreferrer"
                class="yaml-doc-link"
              >
                YAML 语法文档
              </a>
            </div>
          </div>
          <textarea
            v-model="form.content"
            class="yaml-textarea font-mono-code"
            spellcheck="false"
            placeholder="请输入云效 Flow YAML 配置（至少包含 stages 定义）..."
            @keydown="handleYamlKeydown"
          />
        </div>
      </el-form>
    </div>

    <template #footer>
      <div class="wizard-footer-bar">
        <el-button @click="visible = false">取消</el-button>

        <div class="flex items-center gap-2">
          <template v-if="mode === 'create'">
            <el-button
              v-if="currentStep > 0"
              :icon="ArrowLeft"
              @click="handlePrevStep"
            >
              上一步
            </el-button>
            <el-tooltip
              v-if="currentStep < 3"
              :disabled="!currentStepError"
              :content="currentStepError"
              placement="top"
            >
              <span class="inline-block">
                <el-button
                  type="primary"
                  :disabled="!!currentStepError"
                  @click="handleNextStep"
                >
                  下一步
                  <el-icon class="ml-1"><ArrowRight /></el-icon>
                </el-button>
              </span>
            </el-tooltip>
            <el-button
              v-else
              type="primary"
              :icon="Plus"
              :loading="submitting"
              :disabled="!canSubmit"
              @click="handleSubmit"
            >
              确认创建流水线
            </el-button>
          </template>

          <el-button
            v-else
            type="primary"
            :icon="DocumentCopy"
            :loading="submitting"
            :disabled="!canSubmit"
            @click="handleSubmit"
          >
            确认复制并创建
          </el-button>
        </div>
      </div>
    </template>
  </AppDrawer>
</template>

<style scoped>
.wizard-stepper {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
  margin-bottom: 18px;
}

.wizard-step-btn {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 9px 11px;
  border-radius: 10px;
  border: 1px solid var(--border-subtle);
  background: oklch(0.985 0.004 250);
  text-align: left;
  cursor: pointer;
  font-family: inherit;
  transition:
    border-color 140ms var(--ease-out-expo),
    background-color 140ms var(--ease-out-expo);
}

.wizard-step-btn:hover {
  border-color: oklch(0.78 0.1 256);
}

.wizard-step-btn.is-active {
  border-color: var(--brand-primary);
  background: oklch(0.96 0.025 256);
}

.wizard-step-btn.is-done {
  border-color: oklch(0.84 0.06 152);
  background: oklch(0.982 0.012 152);
}

.wizard-step-num {
  width: 22px;
  height: 22px;
  border-radius: 999px;
  background: oklch(0.92 0.008 250);
  color: var(--text-secondary);
  font-size: 11.5px;
  font-weight: 700;
  display: inline-grid;
  place-items: center;
  flex-shrink: 0;
}

.wizard-step-btn.is-active .wizard-step-num {
  background: var(--brand-primary);
  color: #ffffff;
}

.wizard-step-btn.is-done .wizard-step-num {
  background: #16a34a;
  color: #ffffff;
}

.wizard-step-meta {
  min-width: 0;
  display: flex;
  flex-direction: column;
  line-height: 1.25;
}

.wizard-step-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.wizard-step-btn.is-active .wizard-step-title {
  color: var(--brand-primary);
}

.wizard-step-desc {
  font-size: 11px;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  margin-top: 2px;
}

.wizard-panel {
  min-height: 260px;
}

.section-label-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 10px;
}

.section-label {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.section-hint {
  font-size: 11.5px;
  color: var(--text-muted);
}

.template-grid {
  display: grid;
  grid-template-columns: repeat(1, minmax(0, 1fr));
  gap: 10px;
}

@media (min-width: 640px) {
  .template-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

.tpl-card {
  padding: 12px 14px;
  border-radius: 10px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-card);
  text-align: left;
  cursor: pointer;
  font-family: inherit;
  transition:
    border-color 120ms var(--ease-out-expo),
    background-color 120ms var(--ease-out-expo),
    box-shadow 120ms var(--ease-out-expo);
}

.tpl-card:hover {
  border-color: oklch(0.75 0.12 256);
}

.tpl-card.is-active {
  border-color: var(--brand-primary);
  background: oklch(0.968 0.022 256);
  box-shadow: 0 0 0 1px var(--brand-primary);
}

.tpl-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 5px;
}

.tpl-card-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.tpl-card.is-active .tpl-card-title {
  color: var(--brand-primary);
}

.tpl-card-tag {
  padding: 1px 7px;
  border-radius: 999px;
  background: oklch(0.95 0.008 250);
  color: var(--text-secondary);
  font-size: 10.5px;
  font-weight: 500;
}

.tpl-card.is-active .tpl-card-tag {
  background: #ffffff;
  color: var(--brand-primary);
}

.tpl-card-desc {
  font-size: 12px;
  color: var(--text-muted);
  line-height: 1.45;
}

.wizard-card {
  border-radius: 10px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-card);
  overflow: hidden;
}

.wizard-card-head {
  padding: 12px 14px;
  background: oklch(0.982 0.005 250);
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.wizard-card-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.wizard-card-sub {
  font-size: 11.5px;
  color: var(--text-muted);
  margin-top: 2px;
}

.wizard-card-body {
  padding: 14px;
}

.wizard-card-muted-note {
  padding: 16px 14px;
  font-size: 12.5px;
  color: var(--text-muted);
}

.field-preview {
  width: 100%;
  margin-top: 5px;
  padding: 5px 9px;
  border-radius: 6px;
  background: oklch(0.972 0.006 250);
  border: 1px solid var(--border-subtle);
  font-size: 11.5px;
  color: var(--text-secondary);
  word-break: break-all;
}

.field-warn {
  margin-top: 4px;
  font-size: 11.5px;
  color: var(--status-warning-fg);
  line-height: 1.4;
}

.field-hint {
  margin-top: 4px;
  font-size: 11.5px;
  color: var(--text-muted);
  line-height: 1.4;
}

.inline-link {
  color: var(--brand-primary);
  text-decoration: none;
}

.inline-link:hover {
  text-decoration: underline;
}

.script-textarea :deep(.el-textarea__inner) {
  font-family: var(--font-mono);
  font-size: 12.5px;
  line-height: 1.55;
}

.review-box {
  border-radius: 10px;
  border: 1px solid var(--border-subtle);
  background: oklch(0.985 0.004 250);
  padding: 14px;
}

.review-box-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
}

.topology-preview {
  display: flex;
  align-items: stretch;
  gap: 10px;
  overflow-x: auto;
  padding-bottom: 2px;
}

.topo-node {
  min-width: 195px;
  flex: 1;
  padding: 10px 12px;
  border-radius: 8px;
  background: var(--surface-card);
  border: 1px solid var(--border-subtle);
  border-top: 2.5px solid #94a3b8;
}

.topo-node.is-primary {
  border-top-color: var(--brand-primary);
}

.topo-node.is-deploy {
  border-top-color: #16a34a;
}

.topo-kicker {
  font-size: 10.5px;
  font-weight: 600;
  color: var(--text-muted);
}

.topo-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  margin-top: 3px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.topo-meta {
  font-size: 11px;
  color: var(--text-secondary);
  margin-top: 4px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.topo-arrow {
  align-self: center;
  font-size: 15px;
  font-weight: 600;
  color: var(--text-muted);
  flex-shrink: 0;
}

.yaml-collapse-card {
  border-radius: 10px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-card);
  overflow: hidden;
}

.yaml-collapse-head {
  padding: 10px 14px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  cursor: pointer;
  user-select: none;
  background: oklch(0.982 0.005 250);
}

.yaml-collapse-head:hover {
  background: oklch(0.968 0.008 250);
}

.yaml-chevron {
  color: var(--text-muted);
  transform: rotate(-90deg);
  transition: transform 150ms var(--ease-out-expo);
}

.yaml-chevron.is-open {
  transform: rotate(0deg);
}

.source-summary-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 9px 12px;
  border-radius: 8px;
  background: oklch(0.978 0.006 250);
  border: 1px solid var(--border-subtle);
  margin-bottom: 12px;
}

.yaml-editor-shell {
  border-radius: 10px;
  overflow: hidden;
  border: 1px solid var(--terminal-border);
  background: var(--terminal-bg);
  display: flex;
  flex-direction: column;
}

.yaml-editor-shell.is-embedded {
  border-radius: 0;
  border: none;
  border-top: 1px solid var(--terminal-border);
}

.yaml-editor-head {
  padding: 8px 12px;
  background: var(--terminal-header);
  border-bottom: 1px solid var(--terminal-border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.yaml-editor-subbar {
  padding: 6px 12px;
  background: var(--terminal-header);
  border-bottom: 1px solid var(--terminal-border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.yaml-head-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 8px;
  border-radius: 5px;
  border: 1px solid #475569;
  background: #1e293b;
  color: #e2e8f0;
  font-size: 11px;
  font-family: inherit;
  cursor: pointer;
  transition: background-color 120ms, border-color 120ms;
}

.yaml-head-btn:hover:not(:disabled) {
  background: #334155;
  border-color: #64748b;
}

.yaml-head-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.yaml-doc-link {
  display: inline-flex;
  align-items: center;
  font-size: 11px;
  color: #93c5fd;
  text-decoration: none;
}

.yaml-doc-link:hover {
  text-decoration: underline;
}

.yaml-textarea {
  width: 100%;
  min-height: 320px;
  padding: 12px 14px;
  border: none;
  outline: none;
  resize: vertical;
  background: var(--terminal-bg);
  color: #e2e8f0;
  font-size: 12.5px;
  line-height: 1.6;
  tab-size: 2;
}

.yaml-textarea::placeholder {
  color: #64748b;
}

.wizard-footer-bar {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
</style>

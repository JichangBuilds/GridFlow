import type { YunxiaoPipelineSourceDTO } from '@proj-manager/shared'

export type FlowTemplateKey = 'nodejs' | 'java' | 'docker' | 'command'

export interface FlowTemplateOption {
  key: FlowTemplateKey
  label: string
  tag: string
  description: string
  defaultStageName: string
  defaultJobName: string
  defaultBuildScript: string
  defaultArtifactPaths: string
  defaultEnableSource: boolean
}

export const FLOW_PIPELINE_TEMPLATES: FlowTemplateOption[] = [
  {
    key: 'nodejs',
    label: '前端 Node.js / Vite',
    tag: '前端构建',
    description: '适用于 Vue / React / Vite 等前端工程，支持 npm / pnpm 构建与静态产物部署',
    defaultStageName: '前端构建',
    defaultJobName: 'Node.js 打包构建',
    defaultBuildScript: 'npm install\nnpm run build',
    defaultArtifactPaths: 'dist/',
    defaultEnableSource: true
  },
  {
    key: 'java',
    label: 'Java Maven 后端',
    tag: '后端构建',
    description: '适用于 Spring Boot / Maven 后端工程，内置 JDK 与 Maven 版本选择及打包',
    defaultStageName: 'Java 构建',
    defaultJobName: 'Maven 编译打包',
    defaultBuildScript: 'mvn -B clean package -Dmaven.test.skip=true',
    defaultArtifactPaths: 'target/',
    defaultEnableSource: true
  },
  {
    key: 'docker',
    label: 'Docker 镜像构建',
    tag: '容器镜像',
    description: '检出代码后执行自定义 Docker 构建与镜像推送脚本',
    defaultStageName: '镜像构建',
    defaultJobName: 'Docker 构建任务',
    defaultBuildScript: 'echo "开始构建 Docker 镜像..."\ndocker --version',
    defaultArtifactPaths: 'dist/',
    defaultEnableSource: true
  },
  {
    key: 'command',
    label: '通用命令脚本 (Shell)',
    tag: '自定义脚本',
    description: '最小可执行 Shell 流水线，无需绑定代码源也可直接运行自定义命令',
    defaultStageName: '执行命令',
    defaultJobName: '执行 Shell 脚本',
    defaultBuildScript: 'echo "hello yunxiao flow"',
    defaultArtifactPaths: 'dist/',
    defaultEnableSource: false
  }
]

export const FLOW_RUN_CLUSTERS = [
  { label: '北京公共构建集群 (public/cn-beijing)', value: 'public/cn-beijing' },
  { label: '上海公共构建集群 (public/cn-shanghai)', value: 'public/cn-shanghai' },
  { label: '香港公共构建集群 (public/cn-hongkong)', value: 'public/cn-hongkong' }
] as const

export const NODE_VERSION_OPTIONS = ['22.11', '20.11', '18.18', '16.20'] as const
export const JDK_VERSION_OPTIONS = ['17', '1.8', '11', '21'] as const
export const MAVEN_VERSION_OPTIONS = ['3.8.6', '3.9.6', '3.6.3', '3.5.2'] as const

export interface FlowWizardConfig {
  template: FlowTemplateKey
  // Step 2: Source
  enableSource: boolean
  repoUrl: string
  repoName: string
  branch: string
  serviceConnectionRef: string
  triggerEvents: Array<'push' | 'tagPush'>
  // Step 3: Build
  stageName: string
  jobName: string
  runsOn: string
  nodeVersion: string
  jdkVersion: string
  mavenVersion: string
  buildScript: string
  // Step 3: Optional VM Deploy
  enableDeploy: boolean
  artifactPaths: string
  machineGroupRef: string
  artifactDownloadPath: string
  executeUser: string
  deployScript: string
}

export interface FlowTemplateSourceInput {
  repoUrl?: string | null
  branch?: string | null
  repoName?: string | null
  serviceConnectionId?: string | null
}

function yamlQuote(val: string): string {
  return JSON.stringify(val)
}

function indentBlock(raw: string, spaces: number): string {
  const pad = ' '.repeat(spaces)
  const normalized = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trimEnd()
  const lines = normalized ? normalized.split('\n') : ['echo "ok"']
  return lines.map((line) => (line.length > 0 ? `${pad}${line}` : '')).join('\n')
}

export function getFlowTemplateOption(key: FlowTemplateKey): FlowTemplateOption {
  return FLOW_PIPELINE_TEMPLATES.find((t) => t.key === key) || FLOW_PIPELINE_TEMPLATES[0]
}

export function createDefaultWizardConfig(template: FlowTemplateKey = 'nodejs'): FlowWizardConfig {
  const opt = getFlowTemplateOption(template)
  return {
    template,
    enableSource: opt.defaultEnableSource,
    repoUrl: '',
    repoName: '',
    branch: 'master',
    serviceConnectionRef: '',
    triggerEvents: [],
    stageName: opt.defaultStageName,
    jobName: opt.defaultJobName,
    runsOn: 'public/cn-beijing',
    nodeVersion: '20.11',
    jdkVersion: '17',
    mavenVersion: '3.8.6',
    buildScript: opt.defaultBuildScript,
    enableDeploy: false,
    artifactPaths: opt.defaultArtifactPaths,
    machineGroupRef: '',
    artifactDownloadPath: '/home/admin/app/package.tgz',
    executeUser: 'root',
    deployScript:
      'mkdir -p /home/admin/application\ntar zxvf /home/admin/app/package.tgz -C /home/admin/application\necho "部署完成"'
  }
}

export function buildFlowYamlFromWizard(cfg: FlowWizardConfig): string {
  const lines: string[] = []

  // 1. Optional Codeup source block
  const repoUrl = cfg.enableSource ? cfg.repoUrl.trim() : ''
  if (repoUrl) {
    const branch = cfg.branch.replace(/^refs\/heads\//, '').trim() || 'master'
    const repoName = cfg.repoName.trim() || '代码源'
    const svcConn = cfg.serviceConnectionRef.trim()

    lines.push('sources:')
    lines.push('  repo_source:')
    lines.push('    type: codeup')
    lines.push(`    name: ${yamlQuote(repoName)}`)
    lines.push(`    endpoint: ${repoUrl}`)
    lines.push(`    branch: ${branch}`)
    if (cfg.triggerEvents.length > 0) {
      lines.push('    triggerEvents:')
      for (const ev of cfg.triggerEvents) {
        lines.push(`      - ${ev}`)
      }
    }
    if (svcConn) {
      lines.push('    certificate:')
      lines.push('      type: serviceConnection')
      lines.push(`      serviceConnection: ${svcConn}`)
    }
    lines.push('')
  }

  // 2. Stages
  const stageName = cfg.stageName.trim() || getFlowTemplateOption(cfg.template).defaultStageName
  const jobName = cfg.jobName.trim() || getFlowTemplateOption(cfg.template).defaultJobName
  const runsOn = cfg.runsOn.trim() || 'public/cn-beijing'

  lines.push('stages:')
  lines.push('  build_stage:')
  lines.push(`    name: ${yamlQuote(stageName)}`)
  lines.push('    jobs:')
  lines.push('      build_job:')
  lines.push(`        name: ${yamlQuote(jobName)}`)
  if (cfg.template === 'command' && !cfg.enableSource && !cfg.enableDeploy) {
    lines.push('        runsOn:')
    lines.push(`          group: ${runsOn}`)
    lines.push(
      '          container: build-steps-public-registry.cn-beijing.cr.aliyuncs.com/build-steps/alinux3:latest'
    )
  } else {
    lines.push(`        runsOn: ${runsOn}`)
  }
  lines.push('        steps:')

  if (cfg.template === 'nodejs') {
    lines.push('          build_step:')
    lines.push('            name: "Node.js 构建"')
    lines.push('            step: NodeBuild')
    lines.push('            with:')
    if (cfg.nodeVersion.trim()) {
      lines.push(`              nodeVersion: ${yamlQuote(cfg.nodeVersion.trim())}`)
    }
    lines.push('              run: |')
    lines.push(indentBlock(cfg.buildScript, 16))
  } else if (cfg.template === 'java') {
    lines.push('          build_step:')
    lines.push('            name: "Maven 构建"')
    lines.push('            step: JavaBuild')
    lines.push('            with:')
    if (cfg.jdkVersion.trim()) {
      lines.push(`              jdkVersion: ${yamlQuote(cfg.jdkVersion.trim())}`)
    }
    if (cfg.mavenVersion.trim()) {
      lines.push(`              mavenVersion: ${yamlQuote(cfg.mavenVersion.trim())}`)
    }
    lines.push('              run: |')
    lines.push(indentBlock(cfg.buildScript, 16))
  } else {
    lines.push('          build_step:')
    lines.push(`            name: ${yamlQuote(cfg.template === 'docker' ? '执行镜像构建脚本' : '执行命令')}`)
    lines.push('            step: "Command"')
    lines.push('            with:')
    lines.push('              run: |')
    lines.push(indentBlock(cfg.buildScript, 16))
  }

  // Optional ArtifactUpload + VMDeploy stage
  if (cfg.enableDeploy) {
    const paths = cfg.artifactPaths
      .split(/[\n,]+/)
      .map((s) => s.trim())
      .filter(Boolean)
    const resolvedPaths = paths.length > 0 ? paths : ['dist/']

    lines.push('          upload_step:')
    lines.push('            name: "构建物上传"')
    lines.push('            step: ArtifactUpload')
    lines.push('            with:')
    lines.push('              uploadType: flowPublic')
    lines.push('              artifact: default')
    lines.push('              filePath:')
    for (const p of resolvedPaths) {
      lines.push(`                - ${p}`)
    }

    lines.push('')
    lines.push('  deploy_stage:')
    lines.push('    name: "主机部署"')
    lines.push('    jobs:')
    lines.push('      deploy_job:')
    lines.push('        name: "主机组部署"')
    lines.push('        component: VMDeploy')
    lines.push('        with:')
    lines.push('          artifact: $[stages.build_stage.build_job.upload_step.artifacts.default]')
    if (cfg.machineGroupRef.trim()) {
      lines.push(`          machineGroup: ${cfg.machineGroupRef.trim()}`)
    }
    lines.push(
      `          artifactDownloadPath: ${cfg.artifactDownloadPath.trim() || '/home/admin/app/package.tgz'}`
    )
    lines.push(`          executeUser: ${cfg.executeUser.trim() || 'root'}`)
    lines.push('          run: |')
    lines.push(indentBlock(cfg.deployScript, 12))
  }

  return `${lines.join('\n')}\n`
}

export function buildFlowYamlTemplate(
  key: FlowTemplateKey,
  source?: FlowTemplateSourceInput
): string {
  const cfg = createDefaultWizardConfig(key)
  if (source?.repoUrl?.trim()) {
    cfg.enableSource = true
    cfg.repoUrl = source.repoUrl.trim()
    cfg.branch = source.branch?.trim() || 'master'
    cfg.repoName = source.repoName?.trim() || '代码源'
    cfg.serviceConnectionRef = source.serviceConnectionId?.trim() || ''
  } else {
    cfg.enableSource = false
  }
  return buildFlowYamlFromWizard(cfg)
}

export function buildCopiedPipelineName(sourceName: string): string {
  const base = sourceName.trim() || 'pipeline'
  const suffix = '-copy'
  const maxBase = 60 - suffix.length
  return `${base.slice(0, maxBase)}${suffix}`
}

export function buildFallbackYamlFromSources(sources: YunxiaoPipelineSourceDTO[]): string {
  const primary = sources.find((s) => Boolean(s.repo))
  return buildFlowYamlTemplate(
    'command',
    primary
      ? {
          repoUrl: primary.repo,
          branch: primary.branch,
          repoName: primary.name
        }
      : undefined
  )
}

import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  CODEUP_PATH_REGEX,
  extractRepoNameFromGitUrl,
  suggestCodeupPath
} from '../src/utils/codeup-slug.ts'
import {
  buildCopiedPipelineName,
  buildFallbackYamlFromSources,
  buildFlowYamlFromWizard,
  buildFlowYamlTemplate,
  createDefaultWizardConfig
} from '../src/utils/flow-yaml-templates.ts'

test('suggestCodeupPath 将中文和混合名称转为合法 Codeup URL Path', () => {
  const zh = suggestCodeupPath('示例业务交付')
  assert.equal(zh, 'shi-li-ye-wu-jiao-fu')
  assert.match(zh, CODEUP_PATH_REGEX)

  const mixed = suggestCodeupPath('  示例客户 Portal Web 2.0  ')
  assert.match(mixed, CODEUP_PATH_REGEX)
  assert.ok(mixed.includes('portal-web-2.0'))

  assert.equal(suggestCodeupPath('---___'), '')
})

test('extractRepoNameFromGitUrl 正确提取仓库名', () => {
  assert.equal(extractRepoNameFromGitUrl('https://github.com/org/gridflow-web.git'), 'gridflow-web')
  assert.equal(extractRepoNameFromGitUrl('https://codeup.aliyun.com/org/grp/api/'), 'api')
  assert.equal(extractRepoNameFromGitUrl(''), '')
})

test('Flow YAML 模板与复制命名工具行为符合约束', () => {
  const cmdYaml = buildFlowYamlTemplate('command')
  assert.match(cmdYaml, /stages:/)
  assert.match(cmdYaml, /step: "Command"/)

  const nodeYaml = buildFlowYamlTemplate('nodejs', {
    repoUrl: 'https://codeup.aliyun.com/org/web.git',
    branch: 'refs/heads/main',
    repoName: 'web',
    serviceConnectionId: 'conn-123'
  })
  assert.match(nodeYaml, /endpoint: https:\/\/codeup\.aliyun\.com\/org\/web\.git/)
  assert.match(nodeYaml, /branch: main/)
  assert.match(nodeYaml, /serviceConnection: conn-123/)
  assert.match(nodeYaml, /step: NodeBuild/)

  const longName = 'a'.repeat(58)
  const copied = buildCopiedPipelineName(longName)
  assert.equal(copied.length, 60)
  assert.ok(copied.endsWith('-copy'))

  const fallback = buildFallbackYamlFromSources([
    {
      sign: 's1',
      name: 'demo-server',
      type: 'Codeup',
      repo: 'https://codeup.aliyun.com/org/demo-server.git',
      branch: 'master',
      isBranchMode: false,
      label: null
    }
  ])
  assert.match(fallback, /endpoint: https:\/\/codeup\.aliyun\.com\/org\/demo-server\.git/)
})

test('buildFlowYamlFromWizard 完整生成包含代码源、服务连接、构建与主机部署的 Flow YAML', () => {
  const cfg = createDefaultWizardConfig('java')
  cfg.enableSource = true
  cfg.repoUrl = 'https://codeup.aliyun.com/org/demo-server.git'
  cfg.repoName = 'demo-server'
  cfg.branch = 'main'
  cfg.serviceConnectionRef = 'sc-uuid-888'
  cfg.triggerEvents = ['push', 'tagPush']
  cfg.jdkVersion = '17'
  cfg.mavenVersion = '3.8.6'
  cfg.enableDeploy = true
  cfg.artifactPaths = 'target/*.jar, deploy.sh'
  cfg.machineGroupRef = 'hg-uuid-999'
  cfg.executeUser = 'admin'

  const yaml = buildFlowYamlFromWizard(cfg)
  assert.match(yaml, /serviceConnection: sc-uuid-888/)
  assert.match(yaml, /- push\n\s+- tagPush/)
  assert.match(yaml, /step: JavaBuild/)
  assert.match(yaml, /jdkVersion: "17"/)
  assert.match(yaml, /step: ArtifactUpload/)
  assert.match(yaml, /- target\/\*\.jar/)
  assert.match(yaml, /- deploy\.sh/)
  assert.match(yaml, /component: VMDeploy/)
  assert.match(yaml, /machineGroup: hg-uuid-999/)
  assert.match(yaml, /executeUser: admin/)
})

<script setup lang="ts">
import { computed } from 'vue'
import { TopRight } from '@element-plus/icons-vue'
import AppDrawer from '@/components/common/AppDrawer.vue'

const props = defineProps<{
  modelValue: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
}>()

const visible = computed({
  get: () => props.modelValue,
  set: (v: boolean) => emit('update:modelValue', v)
})
</script>

<template>
  <AppDrawer v-model="visible" title="大模型接入与使用说明" size="sm">
    <div class="guide-body">
      <section class="guide-card">
        <h3>主配置生效规则</h3>
        <p>
          系统支持保存多套大模型配置（如不同地域、业务空间或模型档位），但全局仅允许指定
          <strong>一套主配置</strong>。生成研发团队周报时仅调用当前启用中的主配置；若主配置停用或未设置，将自动回退为本地规则归纳。
        </p>
      </section>

      <section class="guide-card">
        <h3>接入阿里云百炼（DashScope）</h3>
        <ol>
          <li>
            点击「新增模型配置」，在「业务空间 ID 或 Base URL」粘贴按量付费的 OpenAI Base
            URL，系统将自动识别地域与业务空间。
          </li>
          <li>
            填写按量付费完整 API Key（支持带句点的 <code>sk-ws-</code>
            密钥，勿复制列表中的脱敏值），拉取并选择模型。
          </li>
          <li>点击「测试连接」验证调用权限与非流式 JSON 输出能力，开启启用与主配置后保存。</li>
        </ol>
        <a
          href="https://help.aliyun.com/zh/model-studio/compatibility-of-openai-with-dashscope/"
          target="_blank"
          rel="noopener noreferrer"
          class="guide-link"
        >
          百炼 OpenAI 兼容接入文档
          <el-icon><TopRight /></el-icon>
        </a>
      </section>

      <section class="guide-card">
        <h3>数据边界与费用提示</h3>
        <p>
          连通性测试仅发送固定测试语句，可能产生极少量 Token 费用。启用后，生成周报仅发送工作项
          ID、模块、清理后的需求描述与补充事项，不会发送附件、负责人或登录凭据。
        </p>
        <p>若模型不可用或输出未通过结构校验，系统会自动回退到本地规则归纳并提示核对。</p>
      </section>
    </div>
  </AppDrawer>
</template>

<style scoped>
.guide-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.guide-card {
  padding: 14px;
  border-radius: 10px;
  background: var(--surface-hover);
  border: 1px solid var(--border-subtle);
}

.guide-card h3 {
  margin: 0;
  font-size: 13px;
  font-weight: 700;
  color: var(--text-primary);
}

.guide-card p,
.guide-card ol {
  margin: 8px 0 0;
  font-size: 12px;
  color: var(--text-secondary);
  line-height: 1.7;
}

.guide-card ol {
  padding-left: 18px;
}

.guide-card li {
  margin: 4px 0;
}

.guide-card code {
  font-family: var(--font-mono);
  font-size: 11.5px;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--surface-card);
  border: 1px solid var(--border-subtle);
}

.guide-link {
  margin-top: 10px;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--brand-primary);
  text-decoration: none;
}

.guide-link:hover {
  text-decoration: underline;
}
</style>

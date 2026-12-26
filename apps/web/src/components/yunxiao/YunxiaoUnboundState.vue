<script setup lang="ts">
import { Key, Link } from '@element-plus/icons-vue'

defineProps<{
  moduleTitle: string
  description: string
  defaultOrgId?: string
}>()

const emit = defineEmits<{
  (e: 'open-bind'): void
}>()
</script>

<template>
  <div class="unbound-wrap">
    <div class="unbound-card pm-card">
      <div class="unbound-icon">
        <el-icon :size="26"><Key /></el-icon>
      </div>
      <h2 class="unbound-title">绑定您的云效账号，开启{{ moduleTitle }}</h2>
      <p class="unbound-desc">{{ description }}</p>

      <div class="unbound-meta" v-if="defaultOrgId">
        当前企业组织 ID：<span class="font-mono-code font-semibold text-slate-700">{{ defaultOrgId }}</span>
      </div>

      <div class="unbound-tips">
        <div class="tip-row">
          <span class="tip-num">1</span>
          <span>用公司 RAM 子账号登录阿里云效，打开右上角「个人设置 → 个人访问令牌」新建 PAT。</span>
        </div>
        <div class="tip-row">
          <span class="tip-num">2</span>
          <span>勾选 <strong>组织管理（只读）</strong>、<strong>代码管理 Codeup</strong>、<strong>流水线 Flow（读写）</strong> 权限。</span>
        </div>
        <div class="tip-row">
          <span class="tip-num">3</span>
          <span>点击下方按钮粘贴令牌并验证，此后在「代码管理」与「服务部署」均以您本人权限直连云效，无需重复登录。</span>
        </div>
      </div>

      <div class="unbound-actions">
        <el-button type="primary" size="large" :icon="Key" @click="emit('open-bind')">
          立即绑定云效 PAT 令牌
        </el-button>
        <a
          href="https://account-devops.aliyun.com/settings/personalAccessToken"
          target="_blank"
          rel="noopener noreferrer"
          class="el-button el-button--large is-plain"
          style="text-decoration: none"
        >
          <el-icon class="mr-1"><Link /></el-icon>
          前往云效生成令牌
        </a>
      </div>
    </div>
  </div>
</template>

<style scoped>
.unbound-wrap {
  flex: 1;
  display: grid;
  place-items: center;
  padding: 28px;
  overflow-y: auto;
}

.unbound-card {
  width: 100%;
  max-width: 560px;
  padding: 32px 32px 28px;
  text-align: center;
}

.unbound-icon {
  width: 52px;
  height: 52px;
  margin: 0 auto 16px;
  border-radius: 14px;
  background: var(--brand-soft);
  color: var(--brand-primary);
  display: grid;
  place-items: center;
}

.unbound-title {
  margin: 0;
  font-size: 18px;
  font-weight: 700;
  color: var(--text-primary);
}

.unbound-desc {
  margin: 8px 0 0;
  font-size: 13.5px;
  line-height: 1.6;
  color: var(--text-secondary);
}

.unbound-meta {
  margin-top: 14px;
  display: inline-block;
  padding: 4px 12px;
  border-radius: 999px;
  background: var(--surface-track);
  font-size: 12px;
  color: var(--text-secondary);
}

.unbound-tips {
  margin: 20px 0 24px;
  padding: 14px 16px;
  border-radius: 10px;
  background: var(--surface-subtle);
  border: 1px solid var(--border-subtle);
  text-align: left;
  display: flex;
  flex-direction: column;
  gap: 10px;
  font-size: 13px;
  color: var(--text-secondary);
}

.tip-row {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  line-height: 1.5;
}

.tip-num {
  width: 20px;
  height: 20px;
  border-radius: 999px;
  background: var(--brand-soft);
  color: var(--brand-primary);
  font-size: 11.5px;
  font-weight: 700;
  display: grid;
  place-items: center;
  flex-shrink: 0;
  margin-top: 1px;
}

.unbound-actions {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  flex-wrap: wrap;
}
</style>

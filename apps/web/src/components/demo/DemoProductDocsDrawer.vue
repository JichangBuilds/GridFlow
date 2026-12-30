<script setup lang="ts">
import { ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import type { DemoPortalProductDTO } from '@proj-manager/shared'
import { demoPortalApi } from '@/api/demo-portal'
import AppDrawer from '@/components/common/AppDrawer.vue'
import DemoProductDocsEditor, { type DemoProductDocDraft } from './DemoProductDocsEditor.vue'

const props = defineProps<{
  modelValue: boolean
  product: DemoPortalProductDTO | null
  canManage: boolean
  maxUploadMb: number
}>()

const emit = defineEmits<{
  (e: 'update:modelValue', value: boolean): void
  (e: 'saved'): void
  (e: 'open-upload-settings'): void
}>()

const drafts = ref<DemoProductDocDraft[]>([])
const saving = ref(false)
const editorRef = ref<InstanceType<typeof DemoProductDocsEditor> | null>(null)

watch(
  () => [props.modelValue, props.product] as const,
  ([open, prod]) => {
    if (!open || !prod) return
    drafts.value = (prod.documents || []).map((doc) => ({
      _uid: `saved-${doc.id}`,
      id: doc.id,
      title: doc.title,
      fileName: doc.fileName,
      fileExt: doc.fileExt,
      fileSize: doc.fileSize,
      contentType: doc.contentType,
      obsConfigId: doc.obsConfigId,
      obsKey: doc.obsKey,
      sortOrder: doc.sortOrder
    }))
  },
  { immediate: true }
)

async function handleSave() {
  if (!props.product || !props.canManage) return
  if (editorRef.value?.hasUploading) {
    ElMessage.warning('仍有附件正在上传中，请稍候完成再保存')
    return
  }

  for (let i = 0; i < drafts.value.length; i++) {
    const item = drafts.value[i]
    if (!item.title.trim()) {
      ElMessage.warning(`第 ${i + 1} 份文档尚未填写自定义名称`)
      return
    }
    if (!item.obsKey || !item.fileName) {
      ElMessage.warning(`文档「${item.title.trim()}」尚未上传对应的附件`)
      return
    }
  }

  saving.value = true
  try {
    const payload = drafts.value.map((item, idx) => ({
      ...(item.id ? { id: item.id } : {}),
      title: item.title.trim(),
      fileName: item.fileName,
      fileExt: item.fileExt,
      fileSize: item.fileSize,
      contentType: item.contentType,
      obsConfigId: item.obsConfigId ?? null,
      obsKey: item.obsKey,
      sortOrder: idx * 10
    }))
    await demoPortalApi.updateProductDocuments(props.product.code, payload)
    ElMessage.success(`已保存「${props.product.productName}」的产品文档（共 ${payload.length} 份）`)
    emit('update:modelValue', false)
    emit('saved')
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <AppDrawer
    :model-value="modelValue"
    :title="product ? `产品文档资料 · ${product.productName}` : '产品文档资料'"
    :subtitle="
      product
        ? `产线编码：${product.code} · 门户端需输入内部访问口令解锁后方可查看与下载`
        : ''
    "
    size="md"
    mode="form"
    @update:model-value="(val: boolean) => emit('update:modelValue', val)"
  >
    <DemoProductDocsEditor
      ref="editorRef"
      v-model="drafts"
      :disabled="!canManage"
      :max-upload-mb="maxUploadMb"
      :can-manage-settings="canManage"
      @open-upload-settings="emit('open-upload-settings')"
    />

    <template #footer>
      <el-button size="small" @click="emit('update:modelValue', false)">
        {{ canManage ? '取消' : '关闭' }}
      </el-button>
      <el-button
        v-if="canManage"
        size="small"
        type="primary"
        :loading="saving"
        @click="handleSave"
      >
        保存产品资料
      </el-button>
    </template>
  </AppDrawer>
</template>

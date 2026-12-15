import { ref } from 'vue'
import { buildAttachmentDownloadUrl, type EmbeddedAttachment } from '@proj-manager/shared'

const previewVisible = ref(false)
const activeAttachment = ref<EmbeddedAttachment | null>(null)

export function openAttachmentPreview(attachment: EmbeddedAttachment) {
  activeAttachment.value = { ...attachment }
  previewVisible.value = true
}

export function closeAttachmentPreview() {
  previewVisible.value = false
}

export function triggerAttachmentDownload(attachment: Pick<EmbeddedAttachment, 'url' | 'name'>) {
  const downloadUrl = buildAttachmentDownloadUrl(attachment.url)
  if (!downloadUrl) return
  const link = document.createElement('a')
  link.href = downloadUrl
  link.download = attachment.name || 'attachment'
  link.rel = 'noopener noreferrer'
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
}

export function useAttachmentPreviewState() {
  return {
    previewVisible,
    activeAttachment,
    openAttachmentPreview,
    closeAttachmentPreview,
    triggerAttachmentDownload
  }
}

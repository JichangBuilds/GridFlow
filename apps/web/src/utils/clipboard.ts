/**
 * 剪贴板写入工具：优先使用现代 Clipboard API，
 * 在非 HTTPS 内网 IP 访问或受限环境下自动降级到 textarea + execCommand('copy')。
 */
export async function copyText(text: string): Promise<void> {
  const value = String(text)
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value)
      return
    } catch {
      // fall back to legacy execCommand below
    }
  }

  if (typeof document === 'undefined') {
    throw new Error('当前环境不支持剪贴板写入')
  }

  const textarea = document.createElement('textarea')
  textarea.value = value
  textarea.setAttribute('readonly', '')
  textarea.style.position = 'fixed'
  textarea.style.top = '-9999px'
  textarea.style.left = '-9999px'
  textarea.style.opacity = '0'
  document.body.appendChild(textarea)

  const selection = document.getSelection()
  const prevRange = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null
  textarea.select()
  textarea.setSelectionRange(0, value.length)

  let ok = false
  try {
    ok = document.execCommand('copy')
  } finally {
    document.body.removeChild(textarea)
    if (prevRange && selection) {
      selection.removeAllRanges()
      selection.addRange(prevRange)
    }
  }

  if (!ok) {
    throw new Error('浏览器未允许访问剪贴板')
  }
}

import { z } from 'zod'
import { HttpError } from '../../lib/errors.js'
import { modelNameSchema } from './settings.js'

const pageSchema = z.object({
  success: z.literal(true).optional(),
  output: z.object({
    total: z.number().int().nonnegative(),
    page_no: z.number().int().positive().optional(),
    models: z.array(z.object({ model: z.string() }))
  })
})
const compatibleSchema = z.object({ data: z.array(z.object({ id: z.string() })) })

function rejected(status: number) {
  const hints: Record<number, string> = {
    401: '请核对 API Key 和所属地域',
    403: '请检查业务空间及密钥的模型查询权限',
    404: '请粘贴百炼控制台提供的业务空间 OpenAI Base URL',
    429: '请求过于频繁，请稍后重试'
  }
  return new HttpError(
    400,
    'CATALOG_REJECTED',
    '拉取模型列表失败（' + status + '），' + (hints[status] || '请核对业务空间或稍后重试')
  )
}

export async function listBailianModels({ origin, key }: { origin: string; key: string }) {
  const signal = AbortSignal.timeout(20000)
  const models = new Set<string>()
  const add = (id: string) => {
    const parsed = modelNameSchema.safeParse(id)
    if (parsed.success && !parsed.data.includes(key)) models.add(parsed.data)
  }
  const get = async (path: string) => {
    const res = await fetch(origin + path, {
      method: 'GET',
      redirect: 'error',
      signal,
      headers: { Authorization: 'Bearer ' + key }
    })
    if (!res.ok) await res.body?.cancel()
    return res
  }
  try {
    let received = 0
    for (let page = 1; page <= 30; page++) {
      const res = await get('/api/v1/models?capabilities=TG&page_size=100&page_no=' + page)
      // 部分公共接入点只提供 OpenAI 兼容列表，始终在同一个域名下查询。
      if (page === 1 && (res.status === 404 || res.status === 405)) {
        const compatible = await get('/compatible-mode/v1/models')
        if (!compatible.ok) throw rejected(compatible.status)
        for (const item of compatibleSchema.parse(await compatible.json()).data) add(item.id)
        return [...models]
      }
      if (!res.ok) throw rejected(res.status)
      const { output } = pageSchema.parse(await res.json())
      if (output.page_no !== undefined && output.page_no !== page) break
      for (const item of output.models) add(item.model)
      received += output.models.length
      if (received >= output.total) return [...models]
      if (!output.models.length) break
    }
    throw new HttpError(400, 'CATALOG_INCOMPLETE', '模型列表分页未完成，请重新拉取或手动输入模型名')
  } catch (error) {
    if (error instanceof HttpError) throw error
    if (error instanceof z.ZodError || error instanceof SyntaxError)
      throw new HttpError(400, 'CATALOG_FORMAT', '百炼返回的模型列表格式异常，请稍后重试或手动输入模型名')
    throw new HttpError(
      400,
      'CATALOG_UNAVAILABLE',
      signal.aborted ? '拉取模型列表超时，请重试' : '无法连接百炼，请检查网络及业务空间 ID'
    )
  }
}

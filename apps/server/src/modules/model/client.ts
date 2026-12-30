import { z } from 'zod'
import { HttpError } from '../../lib/errors.js'

export interface ModelConnection {
  url: string
  model: string
  key?: string
  bailian?: boolean
}

export function environmentConnection(): ModelConnection | null {
  const { WEEKLY_AI_URL: url, WEEKLY_AI_MODEL: model, WEEKLY_AI_KEY: key } = process.env
  return url && model ? { url, model, key } : null
}

const responseSchema = z.object({
  choices: z
    .array(
      z.object({ finish_reason: z.string().nullish(), message: z.object({ content: z.string().nullable() }) })
    )
    .min(1)
})

export async function chatJson(
  { url, model, key, bailian }: ModelConnection,
  instructions: string,
  content: string,
  timeout = 55000
): Promise<unknown> {
  const signal = AbortSignal.timeout(timeout)
  try {
    const res = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      signal,
      headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: 'Bearer ' + key } : {}) },
      body: JSON.stringify({
        model,
        temperature: 0.1,
        ...(bailian
          ? { stream: false, enable_thinking: false, response_format: { type: 'json_object' } }
          : {}),
        messages: [
          { role: 'system', content: instructions },
          { role: 'user', content }
        ]
      })
    })
    if (!res.ok) {
      const hints: Record<number, string> = {
        400: '请确认模型支持非流式对话和 JSON 输出',
        401: '请核对 API Key 和所属地域',
        403: '请核对业务空间及模型调用权限',
        404: '请核对模型名称和接入地址',
        429: '调用受限，请检查配额或稍后重试'
      }
      await res.body?.cancel()
      throw new HttpError(
        400,
        'MODEL_REJECTED',
        '模型服务返回 ' + res.status + '，' + (hints[res.status] || '请检查服务状态')
      )
    }
    const data = responseSchema.parse(await res.json())
    const choice = data.choices[0]
    if (choice.finish_reason === 'length')
      throw new HttpError(400, 'MODEL_TRUNCATED', '模型输出达到长度上限，请缩小汇报范围或更换模型')
    if (!choice.message.content) throw new HttpError(400, 'MODEL_FORMAT', '模型未返回正文')
    const json = choice.message.content.trim().replace(/^```(?:json)?|```$/g, '')
    return JSON.parse(json)
  } catch (error) {
    if (error instanceof HttpError) throw error
    if (error instanceof z.ZodError || error instanceof SyntaxError)
      throw new HttpError(400, 'MODEL_FORMAT', '模型响应格式不符合要求，请选择支持 JSON 输出的对话模型')
    throw new HttpError(
      400,
      'MODEL_UNAVAILABLE',
      signal.aborted ? '模型响应超时，请稍后重试' : '连接模型服务失败，请检查网络和业务空间 ID'
    )
  }
}

import crypto from 'node:crypto'
import dayjs from 'dayjs'
import { getCodePrefix, type WorkItemType } from '@proj-manager/shared'
import { prisma } from './prisma.js'

export function buildWorkItemCode(type: WorkItemType, date = new Date()): string {
  const prefix = getCodePrefix(type)
  const datePart = dayjs(date).format('YYYYMMDD')
  const rand = crypto.randomInt(0, 1_000_000).toString().padStart(6, '0')
  return `${prefix}-${datePart}-${rand}`
}

export async function generateUniqueWorkItemCode(
  type: WorkItemType,
  reservedCodes?: Set<string>
): Promise<string> {
  for (let attempt = 0; attempt < 15; attempt++) {
    const candidate = buildWorkItemCode(type)
    if (reservedCodes?.has(candidate)) continue
    const exists = await prisma.workItem.findUnique({
      where: { code: candidate },
      select: { id: true }
    })
    if (!exists) {
      reservedCodes?.add(candidate)
      return candidate
    }
  }
  const fallback = `${getCodePrefix(type)}-${dayjs().format('YYYYMMDD')}-${Date.now().toString().slice(-6)}`
  reservedCodes?.add(fallback)
  return fallback
}

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const compiledSeed = path.resolve(__dirname, '../dist/prisma/seed.js')

if (process.env.NODE_ENV === 'production' && fs.existsSync(compiledSeed)) {
  await import(pathToFileURL(compiledSeed).href)
} else {
  const res = spawnSync(
    process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm',
    ['exec', 'tsx', 'prisma/seed.ts'],
    {
      cwd: path.resolve(__dirname, '..'),
      stdio: 'inherit'
    }
  )
  if (res.error) {
    if (fs.existsSync(compiledSeed)) {
      await import(pathToFileURL(compiledSeed).href)
    } else {
      throw res.error
    }
  } else {
    process.exit(res.status ?? 0)
  }
}

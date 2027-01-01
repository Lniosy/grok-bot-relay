// Orca 插件 worker：面板在沙箱里不能联网，所有工具调用都经这里转发。
import { randomUUID } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { publicScanLocalAgents, toggleAgentIntegration, toggleAllDetectedAgents } from '../lib/agents.js'
import { createToolRegistry } from '../lib/tools.js'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const RUNTIME_ENTRIES = ['package.json', 'bin', 'lib', 'ui', 'locale', 'skills', 'icon.png', 'cordis.patch.yml']
// Orca 单次请求上限 1 MiB（UTF-8）。按字符切，给多字节和 JSON 转义留足余量。
const PART_CHARS = 160_000
const TRANSFER_TTL_MS = 5 * 60_000
const MAX_TRANSFER_CHARS = 16 * 1024 * 1024

const readVersion = (root) => {
  try {
    return JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version || ''
  } catch {
    return ''
  }
}

/** 插件目录会随升级变化，而 MCP 启动命令里的路径必须固定，所以另存一份。 */
export function syncStableRuntime({ source = ROOT, target = join(homedir(), '.grok-bot', 'relay') } = {}) {
  if (readVersion(target) === readVersion(source)) return target
  const staging = `${target}.tmp-${process.pid}`
  rmSync(staging, { recursive: true, force: true })
  mkdirSync(staging, { recursive: true })
  for (const entry of RUNTIME_ENTRIES) {
    if (existsSync(join(source, entry))) cpSync(join(source, entry), join(staging, entry), { recursive: true })
  }
  rmSync(target, { recursive: true, force: true })
  renameSync(staging, target)
  return target
}

/** Orca 插件清单还不能声明技能，由 worker 装到各 Agent 读取的技能目录。 */
export function syncSkills({ source = ROOT, home = homedir() } = {}) {
  const file = join('skills', 'grok-bot', 'SKILL.md')
  const content = readFileSync(join(source, file), 'utf8')
  // ~/.agents 是 Codex、Cursor、Gemini、OpenCode 等共用的目录；其余只认自己的目录，装了才写。
  const roots = ['.agents', ...['.claude', '.zcode', '.kiro'].filter((dir) => existsSync(join(home, dir)))]
  for (const dir of roots) {
    const target = join(home, dir, file)
    if (existsSync(target) && readFileSync(target, 'utf8') === content) continue
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, content)
  }
}

export function createBridge(registry) {
  const uploads = new Map()
  const downloads = new Map()
  const prune = () => {
    for (const store of [uploads, downloads]) {
      for (const [id, item] of store) if (Date.now() - item.at > TRANSFER_TTL_MS) store.delete(id)
    }
  }
  return {
    /** 大参数先分片传入，最后一次调用用 transferId 取出。 */
    'args.put': ({ transferId, part }) => {
      prune()
      const item = uploads.get(transferId) || { text: '', at: 0 }
      item.text += String(part)
      item.at = Date.now()
      if (item.text.length > MAX_TRANSFER_CHARS) {
        uploads.delete(transferId)
        throw new Error('文件超过 10 MiB 上限')
      }
      uploads.set(transferId, item)
      return { ok: true }
    },
    /** 业务错误用 { error } 返回，保证面板能拿到原始中文说明。 */
    'tool.call': async ({ tool, args, transferId }) => {
      prune()
      try {
        let input = args || {}
        if (transferId) {
          const item = uploads.get(transferId)
          uploads.delete(transferId)
          if (!item) throw new Error('上传已过期，请重试')
          input = JSON.parse(item.text)
        }
        const text = JSON.stringify(await registry.callTool(tool, input) ?? null)
        if (text.length <= PART_CHARS) return { text }
        const id = randomUUID()
        downloads.set(id, { text, at: Date.now() })
        return { resultId: id, parts: Math.ceil(text.length / PART_CHARS) }
      } catch (err) {
        return { error: err?.message || String(err) }
      }
    },
    'result.get': ({ resultId, index, last }) => {
      const item = downloads.get(resultId)
      if (!item) return { error: '结果已过期，请重试' }
      if (last) downloads.delete(resultId)
      return { text: item.text.slice(index * PART_CHARS, (index + 1) * PART_CHARS) }
    },
  }
}

export default function activate(orca) {
  // 清单里有状态栏项，所以插件启用时 Orca 就会启动 worker，这两步随之完成。
  for (const [label, run] of [['运行文件', syncStableRuntime], ['技能', syncSkills]]) {
    try {
      run()
    } catch (err) {
      orca.log(`同步${label}失败：${err.message}`)
    }
  }
  const registry = createToolRegistry({
    scanLocalAgents: () => publicScanLocalAgents(),
    toggleAgentIntegration: (id, enabled, opts) =>
      toggleAgentIntegration(id, enabled, { ...opts, rootDir: opts?.dryRun ? ROOT : syncStableRuntime() }),
    toggleAllDetectedAgents: (enabled, opts) =>
      toggleAllDetectedAgents(enabled, { ...opts, rootDir: opts?.dryRun ? ROOT : syncStableRuntime() }),
  })
  for (const [name, handler] of Object.entries(createBridge(registry))) orca.panels.handle(name, handler)
}

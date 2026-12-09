// _util.mjs — 三个小工具（see / wait-for / human-click）共用的一点点地基。
// 只做四件事：解析参数、找二进制、同步睡眠、跑子进程。别在这里塞业务逻辑。
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const HERE = path.dirname(fileURLToPath(import.meta.url))

export function arg(name, fallback = undefined) {
  const i = process.argv.indexOf(`--${name}`)
  if (i === -1) return fallback
  const v = process.argv[i + 1]
  return v === undefined || v.startsWith('--') ? true : v
}

export function hasFlag(name) {
  return process.argv.includes(`--${name}`)
}

export function num(v, d) {
  return v === undefined || v === true ? d : Number(v)
}

export function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

export function run(bin, args, opts = {}) {
  const r = spawnSync(bin, args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, ...opts })
  return {
    status: r.status,
    stdout: r.stdout || '',
    stderr: r.stderr || '',
    error: r.error ? String(r.error.message || r.error) : null,
  }
}

// agent-desktop：优先用插件自带的 vendor 目录（免装），否则走 PATH
export function resolveAD() {
  if (process.env.AGENT_DESKTOP_BIN) return process.env.AGENT_DESKTOP_BIN
  const a = process.arch
  const names = {
    darwin: a === 'arm64' ? 'agent-desktop-darwin-arm64' : 'agent-desktop-darwin-x64',
    linux: a === 'arm64' ? 'agent-desktop-linux-arm64' : 'agent-desktop-linux-x64',
    win32: a === 'arm64' ? 'agent-desktop-win32-arm64.exe' : 'agent-desktop-win32-x64.exe',
  }
  const vendor = path.join(HERE, '..', 'vendor-agent-desktop', 'bin', names[process.platform] || names.darwin)
  if (fs.existsSync(vendor)) return vendor
  return 'agent-desktop'
}

// cliclick：只用于「物理」鼠标动作（macOS）
export function resolveCliclick() {
  if (process.env.CLICLICK_BIN) return process.env.CLICLICK_BIN
  for (const p of ['/opt/homebrew/bin/cliclick', '/usr/local/bin/cliclick']) {
    if (fs.existsSync(p)) return p
  }
  const w = run('which', ['cliclick'])
  const p = (w.stdout || '').trim()
  return p || null
}

export function emit(obj) {
  console.log(JSON.stringify(obj, null, 2))
}

export function fail(obj) {
  emit({ ok: false, ...obj })
  process.exit(1)
}

// 从 agent-desktop 的 JSON 输出里取 data；解析失败就把原文带出来（便于排查，别吞错误）
export function parseAD(stdout) {
  try {
    return JSON.parse(stdout)
  } catch {
    return { ok: false, error: { code: 'BAD_JSON', message: (stdout || '').slice(0, 300) } }
  }
}

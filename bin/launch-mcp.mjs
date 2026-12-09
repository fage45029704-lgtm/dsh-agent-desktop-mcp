// agent-desktop MCP 启动器
//
// 为什么需要这一层：
//   vendor-agent-desktop/bin/ 里是和平台相关的**原生二进制**（Mach-O / ELF / PE），
//   不能直接当 JS 交给 node 跑。dsh-mcp-client 用 `command: process.execPath`
//   拉起子进程时，必须给 node 一个真正的 .mjs/.cjs 入口，再由它 spawn 原生二进制、
//   把 stdio 原样接过去。
//
// 链路：dsh-mcp-client --stdio--> 本文件 --stdio--> agent-desktop mcp
import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const binDir = path.join(here, '..', 'vendor-agent-desktop', 'bin')

function binaryName() {
  const p = process.platform
  const a = process.arch
  if (p === 'darwin') return a === 'arm64' ? 'agent-desktop-darwin-arm64' : 'agent-desktop-darwin-x64'
  if (p === 'linux') return a === 'arm64' ? 'agent-desktop-linux-arm64' : 'agent-desktop-linux-x64'
  if (p === 'win32') return a === 'arm64' ? 'agent-desktop-win32-arm64.exe' : 'agent-desktop-win32-x64.exe'
  throw new Error(`unsupported platform: ${p}/${a}`)
}

const target = path.join(binDir, binaryName())
const args = process.argv.slice(2)

const child = spawn(target, args, {
  stdio: 'inherit',
  env: process.env,
})

child.on('error', (err) => {
  process.stderr.write(`[agent-desktop-mcp] cannot start ${target}: ${err.message}\n`)
  process.exit(1)
})

child.on('exit', (code, signal) => {
  process.exit(code ?? (signal ? 1 : 0))
})

for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
  process.on(sig, () => {
    try {
      child.kill('SIGTERM')
    } catch {
      /* ignore */
    }
  })
}

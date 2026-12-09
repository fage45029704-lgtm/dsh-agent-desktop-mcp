#!/usr/bin/env node
// mcp-proxy.mjs — 在 agent-desktop 自己的 MCP server 前面加一层，补上它没暴露的能力。
//
// 为什么需要：agent-desktop 的 CLI 其实有 `--wait-for`，但它的 MCP 工具表里**没有**
// wait_for / highlight / 截图兜底，模型在会话里只能干等到死。这一层把子进程的 MCP
// 原样代理出去（工具、通知、错误都不改），只在三处动手：
//   1. tools/list 的响应里追加我们自己的工具；
//   2. tools/call 命中我们自己的工具时，本地处理，不下发；
//   3. 其它一切照抄，双向直通。
//
// 设计上刻意「薄」：不缓存工具表、不改 id、不重排消息，避免代理层自己成为 bug 源。
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import path from 'node:path'
import { HERE, run, resolveAD } from './_util.mjs'

const AD = resolveAD()
const session = (() => {
  const i = process.argv.indexOf('--session')
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : 'dsh-desktop'
})()

// ---- 我们自己补的工具 ----
const EXTRA_TOOLS = [
  {
    name: 'desktop_wait_for',
    description:
      '等条件成立再往下走：轮询无障碍树，直到角色/名字匹配的元素出现（或消失）。' +
      '比 sleep 可靠——它证明界面上真的发生了变化。默认走交互元素快照，找不到会自动退到全量树。',
    inputSchema: {
      type: 'object',
      properties: {
        window_id: { type: 'string', description: '目标窗口 id（与 app 二选一）' },
        app: { type: 'string', description: '按应用名过滤（与 window_id 二选一）' },
        role: { type: 'string', description: '元素角色，例如 button / textfield / menuitem' },
        name: { type: 'string', description: '元素名字（子串匹配）' },
        selector: { type: 'string', description: '也可以直接给 "role:text" 选择器' },
        gone: { type: 'boolean', description: 'true = 等它消失' },
        timeout_ms: { type: 'number', description: '最长等待，默认 15000' },
        click: { type: 'boolean', description: '等到之后顺手点它（默认语义点击）' },
      },
    },
  },
  {
    name: 'desktop_see',
    description:
      '截一张图并把文件路径交回来（动作之后用来验证「界面真的变了」）。' +
      '优先窗口级截图；没有屏幕录制权限时明确报原因，不会假装成功。',
    inputSchema: {
      type: 'object',
      properties: {
        window_id: { type: 'string' },
        app: { type: 'string' },
        rect: { type: 'string', description: 'x,y,w,h（像素）' },
        output_path: { type: 'string', description: '不填就写到系统临时目录' },
        width: { type: 'number', description: '等比缩放宽（省 token）' },
      },
    },
  },
  {
    name: 'desktop_highlight',
    description: '在屏幕上画一个发光框，标出「agent 正在看/要点的地方」，2 秒后自动消失。给人看的。',
    inputSchema: {
      type: 'object',
      properties: {
        window_id: { type: 'string' },
        app: { type: 'string' },
        rect: { type: 'string', description: 'x,y,w,h' },
        x: { type: 'number' },
        y: { type: 'number' },
        w: { type: 'number' },
        h: { type: 'number' },
        seconds: { type: 'number', description: '默认 2.5' },
        color: { type: 'string', description: '十六进制，默认 FF9500' },
        label: { type: 'string' },
      },
    },
  },
  {
    name: 'desktop_click_human',
    description:
      '像人一样移过去再点：贝塞尔弧线 + 过冲回调 + 抖动 + 每步时间随机，不瞬移。' +
      '适合会被「机械瞬移」触发的界面（悬浮菜单、拖拽起手、Canvas 应用）。',
    inputSchema: {
      type: 'object',
      properties: {
        x: { type: 'number', description: '绝对屏幕坐标' },
        y: { type: 'number' },
        speed: { type: 'number', description: '节奏倍数，默认 1（越大越慢）' },
        jitter: { type: 'number', description: '路径抖动像素，默认 1.2' },
        clicks: { type: 'number', description: '1 单击 / 2 双击' },
        shot: { type: 'string', description: '点完截图存到这个路径' },
      },
      required: ['x', 'y'],
    },
  },
]

const EXTRA_NAMES = new Set(EXTRA_TOOLS.map((t) => t.name))

// ---- 把本地脚本的一次调用包装成 MCP 结果 ----
function runScript(script, argv) {
  const r = run(process.execPath, [path.join(HERE, script), ...argv])
  const text = (r.stdout || r.stderr || '').trim()
  return okResult(text || `（无输出，退出码 ${r.status}）`, r.status !== 0)
}

// MCP 2026-07-28 起，tools/call 的 result 必须显式声明 resultType。
// 老 revision 有「缺省即 complete」的桥接，新 revision 没有 —— 少这一个字段，
// 客户端会把整条结果判成非法（"missing required resultType"）。原生工具之所以没事，
// 是因为 agent-desktop 自己声明的协议版本比较老。
function okResult(text, isError = false) {
  return { resultType: 'complete', content: [{ type: 'text', text }], isError }
}

function callExtra(name, a) {
  const s = (v) => (v === undefined || v === null ? null : String(v))
  const push = (arr, flag, v) => {
    if (v !== null && v !== undefined && v !== '') arr.push(flag, String(v))
  }
  if (name === 'desktop_wait_for') {
    const argv = []
    push(argv, '--window-id', s(a.window_id))
    push(argv, '--app', s(a.app))
    push(argv, '--for', s(a.selector))
    push(argv, '--role', s(a.role))
    push(argv, '--name', s(a.name))
    if (a.gone) argv.push('--gone')
    if (a.click) argv.push('--click')
    push(argv, '--timeout', a.timeout_ms ? String(a.timeout_ms) : null)
    return runScript('wait-for.mjs', argv)
  }
  if (name === 'desktop_see') {
    const argv = []
    push(argv, '--window-id', s(a.window_id))
    push(argv, '--app', s(a.app))
    push(argv, '--rect', s(a.rect))
    push(argv, '--out', s(a.output_path))
    push(argv, '--width', a.width ? String(a.width) : null)
    return runScript('see.mjs', argv)
  }
  if (name === 'desktop_highlight') {
    const argv = []
    push(argv, '--window-id', s(a.window_id))
    push(argv, '--app', s(a.app))
    push(argv, '--rect', s(a.rect))
    if (a.x !== undefined) push(argv, '--x', String(a.x))
    if (a.y !== undefined) push(argv, '--y', String(a.y))
    if (a.w !== undefined) push(argv, '--w', String(a.w))
    if (a.h !== undefined) push(argv, '--h', String(a.h))
    push(argv, '--seconds', a.seconds ? String(a.seconds) : null)
    push(argv, '--color', s(a.color))
    push(argv, '--label', s(a.label))
    return runScript('highlight.mjs', argv)
  }
  if (name === 'desktop_click_human') {
    const argv = ['--x', String(a.x), '--y', String(a.y)]
    push(argv, '--speed', a.speed ? String(a.speed) : null)
    push(argv, '--jitter', a.jitter !== undefined ? String(a.jitter) : null)
    push(argv, '--clicks', a.clicks ? String(a.clicks) : null)
    push(argv, '--shot', s(a.shot))
    return runScript('human-click.mjs', argv)
  }
  return okResult(`未知工具 ${name}`, true)
}

// ---- 拉起子进程（agent-desktop 自带 MCP server）----
const child = spawn(AD, ['mcp', '--session', session], { stdio: ['pipe', 'pipe', 'pipe'], env: process.env })

child.on('error', (e) => {
  process.stderr.write(`[mcp-proxy] 无法启动 ${AD}: ${e.message}\n`)
  process.exit(1)
})
child.on('exit', (code) => process.exit(code ?? 0))

// 子进程 stderr 原样透传（agent-desktop 的诊断信息都在这里）
child.stderr.on('data', (c) => process.stderr.write(c))

// 我们主动发起的请求（tools/list 的应答要改写）；只记 id，不做并发限制
const pendingListIds = new Set()
let nextLocalId = 900000

function writeOut(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n')
}

// 子进程 → 父进程
const crl = createInterface({ input: child.stdout })
crl.on('line', (line) => {
  const t = line.trim()
  if (!t) return
  let m
  try {
    m = JSON.parse(t)
  } catch {
    // 不是 JSON 就原样透传（协议上不该有，但别吞）
    process.stdout.write(line + '\n')
    return
  }
  if (m.id !== undefined && pendingListIds.has(m.id) && Array.isArray(m.result?.tools)) {
    pendingListIds.delete(m.id)
    m.result.tools = [...m.result.tools, ...EXTRA_TOOLS]
  }
  writeOut(m)
})

// 父进程 → 子进程
const prl = createInterface({ input: process.stdin })
prl.on('line', (line) => {
  const t = line.trim()
  if (!t) return
  let m
  try {
    m = JSON.parse(t)
  } catch {
    child.stdin.write(line + '\n')
    return
  }
  if (m.method === 'tools/list') {
    if (m.id !== undefined) pendingListIds.add(m.id)
    child.stdin.write(JSON.stringify(m) + '\n')
    return
  }
  if (m.method === 'tools/call' && m.params && EXTRA_NAMES.has(m.params.name)) {
    let result
    try {
      result = callExtra(m.params.name, m.params.arguments || {})
    } catch (e) {
      result = okResult(`本地工具执行失败: ${e.message}`, true)
    }
    writeOut({ jsonrpc: '2.0', id: m.id ?? nextLocalId++, result })
    return
  }
  child.stdin.write(JSON.stringify(m) + '\n')
})

prl.on('close', () => {
  try {
    child.stdin.end()
  } catch {
    /* ignore */
  }
})

for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
  process.on(sig, () => {
    try {
      child.kill('SIGTERM')
    } catch {
      /* ignore */
    }
    process.exit(0)
  })
}

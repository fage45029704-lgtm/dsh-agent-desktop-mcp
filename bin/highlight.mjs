#!/usr/bin/env node
// highlight.mjs — 把「agent 正在看/要点的位置」画给用户看，2 秒后自己消失。
//
// 这是 Desktop-MCP 里唯一真属于「给人看」的能力：机器不需要它，人需要。
// 实现走 bin/highlight.swift（AppKit 无依赖小窗，点透 + 不抢焦点），首次调用编译一次并缓存。
//
// 用法：
//   node bin/highlight.mjs --rect 100,200,300,80
//   node bin/highlight.mjs --window-id w-120
//   node bin/highlight.mjs --x 900 --y 400 --w 200 --h 60 --seconds 3 --color FF3B30 --label 点这里
//
// 输出：{ ok, rect, ms, bin, compiled? }
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { HERE, arg, num, hasFlag, run, resolveAD, emit, fail, parseAD } from './_util.mjs'

const AD = resolveAD()
const cacheDir = path.join(HERE, '..', '.cache')
const binPath = path.join(cacheDir, 'highlight')
const srcPath = path.join(HERE, 'highlight.swift')

function ensureBinary() {
  const needBuild = !fs.existsSync(binPath) ||
    (fs.existsSync(srcPath) && fs.statSync(srcPath).mtimeMs > fs.statSync(binPath).mtimeMs)
  if (!needBuild) return { compiled: false }
  if (process.platform !== 'darwin') {
    fail({ error: 'highlight 只实现了 macOS（AppKit）版本' })
  }
  fs.mkdirSync(cacheDir, { recursive: true })
  const r = run('/usr/bin/swiftc', ['-O', '-o', binPath, srcPath])
  if (r.status !== 0 || !fs.existsSync(binPath)) {
    fail({
      error: '编译 highlight.swift 失败',
      stderr: (r.stderr || '').slice(0, 600),
      hint: '需要 Xcode Command Line Tools：xcode-select --install',
    })
  }
  return { compiled: true }
}

// ---- 目标矩形 ----
let rect = null
const rectArg = arg('rect', null)
if (typeof rectArg === 'string') {
  const [x, y, w, h] = rectArg.split(',').map(Number)
  if ([x, y, w, h].some((n) => !Number.isFinite(n))) fail({ error: '--rect 格式应为 x,y,w,h' })
  rect = { x, y, w, h }
} else if (typeof arg('x') !== 'undefined' && typeof arg('y') !== 'undefined') {
  rect = { x: num(arg('x'), 0), y: num(arg('y'), 0), w: num(arg('w'), 120), h: num(arg('h'), 60) }
} else {
  const wid = arg('window-id', null)
  const app = arg('app', null)
  if (!wid && !app) fail({ error: '要给 --rect，或 --x/--y/--w/--h，或 --window-id/--app' })
  const args = ['list-windows']
  if (app) args.push('--app', String(app))
  const d = parseAD(run(AD, args).stdout)
  const ws = ((d.data || d).constructor === Array ? d.data : d.data && d.data.windows) || []
  if (d.ok === false || !ws.length) fail({ error: '没找到窗口', detail: d.error })
  const w0 = wid ? ws.find((z) => z.id === wid) : ws[0]
  if (!w0) fail({ error: `没有窗口 ${wid}` })
  const b = w0.bounds || {}
  rect = { x: b.x, y: b.y, w: b.width, h: b.height }
}

const seconds = Math.max(0.3, num(arg('seconds'), 2.5))
const color = String(arg('color', 'FF9500')).replace(/^#/, '')
const label = typeof arg('label', null) === 'string' ? arg('label') : 'agent'

const built = ensureBinary()

const child = spawn(binPath, [
  String(Math.round(rect.x)), String(Math.round(rect.y)),
  String(Math.round(rect.w)), String(Math.round(rect.h)),
  String(seconds), color, label,
], { detached: true, stdio: 'ignore' })
child.unref()

if (hasFlag('wait')) {
  child.on('exit', () => {})
}

emit({ ok: true, rect, seconds, ms: Math.round(seconds * 1000), bin: binPath, compiled: built.compiled, pid: child.pid })

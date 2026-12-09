#!/usr/bin/env node
// see.mjs — 动作做完「看一眼」，把那一眼做成文件交给模型。
//
// 为什么需要它：agent-desktop 的 AX 只能证明「我按了」，证明不了「界面上真的变了」。
// 截图是唯一能闭环的验证手段（Desktop-MCP 每次点击后都回传截图，就是这个道理）。
//
// macOS 权限现实：
//   - agent-desktop screenshot 走屏幕录制权限（kTCCServiceScreenCapture），未授权直接 PERM_DENIED；
//   - 系统自带 screencapture 同样要屏幕录制权限，只是按「谁调用」判 —— Terminal 有，DSH 没有。
// 所以这里**不给假成功**：拿不到就明确说缺什么、怎么补，并给出可以立刻执行的命令。
//
// 用法：
//   node bin/see.mjs                                  # 整个主屏
//   node bin/see.mjs --window-id w-120                # 某个窗口（推荐，干净）
//   node bin/see.mjs --app 微信 --out /tmp/a.png
//   node bin/see.mjs --rect 0,0,800,600               # 一块区域
//   node bin/see.mjs --width 900                      # 缩到 900 宽（省 token）
//   node bin/see.mjs --list-displays                  # 只是看看屏幕环境
// 输出：{ ok, path, bytes, width, height, via, hint? }
import fs from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { arg, num, hasFlag, run, resolveAD, emit, fail, parseAD } from './_util.mjs'

const AD = resolveAD()

if (hasFlag('list-displays')) {
  const r = run(AD, ['list-displays'])
  const d = parseAD(r.stdout)
  emit(d.ok === false ? { ok: false, error: d.error } : { ok: true, displays: d.data })
  process.exit(0)
}

function pngSize(file) {
  try {
    const b = fs.readFileSync(file)
    if (b.length < 24 || b[1] !== 0x50 || b[2] !== 0x4e || b[3] !== 0x47) return null
    return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) }
  } catch {
    return null
  }
}

function finish(via, extra = {}) {
  if (targetWidth > 0) {
    run('/usr/bin/sips', ['--resampleWidth', String(Math.round(targetWidth)), out, '--out', out])
  }
  const size = pngSize(out)
  emit({
    ok: true,
    path: out,
    bytes: fs.statSync(out).size,
    ...(size || {}),
    via,
    ...(targetWidth > 0 ? { resizedTo: Math.round(targetWidth) } : {}),
    ...extra,
  })
  process.exit(0)
}

const outArg = arg('out', null)
const out = typeof outArg === 'string'
  ? path.resolve(outArg)
  : path.join(tmpdir(), `agent-see-${Date.now()}.png`)

if (fs.existsSync(out) && !hasFlag('force')) {
  fail({ error: `输出文件已存在，拒绝覆盖：${out}（要覆盖加 --force）` })
}

const windowId = arg('window-id', null)
const app = arg('app', null)
const rect = arg('rect', null)
const targetWidth = num(arg('width'), 0)

fs.mkdirSync(path.dirname(out), { recursive: true })

const tried = []

// 1) 首选 agent-desktop screenshot（窗口级，最干净）
if (windowId || app) {
  const args = ['screenshot']
  if (windowId) args.push('--window-id', String(windowId))
  if (app) args.push('--app', String(app))
  args.push(out)
  const r = run(AD, args)
  const d = parseAD(r.stdout)
  tried.push({ via: 'agent-desktop', ok: d.ok !== false, code: d.error && d.error.code })
  if (d.ok !== false && fs.existsSync(out)) finish('agent-desktop')
}

// 2) 退到系统 screencapture：先试窗口（-l <CGWindowID>），再试区域/整屏
const attempts = []
const cgId = windowId && /^\d+$/.test(String(windowId)) ? String(windowId) : null
if (cgId) attempts.push({ via: 'screencapture -l', args: ['-x', '-l', cgId, out] })
if (rect && typeof rect === 'string') {
  const [rx, ry, rw, rh] = rect.split(',').map(Number)
  if ([rx, ry, rw, rh].some((n) => !Number.isFinite(n))) fail({ error: '--rect 格式应为 x,y,w,h（像素）' })
  attempts.push({ via: 'screencapture -R', args: ['-x', '-R', `${rx},${ry},${rw},${rh}`, out] })
} else if (!cgId) {
  attempts.push({ via: 'screencapture 全屏', args: ['-x', out] })
}

let scOk = false
for (const at of attempts) {
  const sc = run('/usr/sbin/screencapture', at.args)
  const ok = sc.status === 0 && fs.existsSync(out) && fs.statSync(out).size > 0
  tried.push({ via: at.via, ok, stderr: (sc.stderr || '').trim().slice(0, 140) || undefined })
  if (ok) { scOk = true; break }
}

if (!scOk) {
  const hint = [
    '拿不到屏幕内容（截图权限未授予本进程）。两条路：',
    '① 授权给「启动 agent-desktop 的那个 App」：系统设置 → 隐私与安全性 → 录屏与系统录音，把 DSH/Electron（或直接跑命令的 Terminal）勾上，然后重启该 App；',
    '   也可以用 `agent-desktop permissions --guide` 让它自己把面板和指引弹出来；',
    '② 不要截图：改用 AX 校验（`node bin/wait-for.mjs --for "role:text"` 等条件出现，或用 `agent-desktop is visible/enabled` 读状态）。',
    '注意：DSH 的 bash 由 launchd 拉起，默认没有屏幕录制权限；Terminal 通常有。',
  ]
  fail({ error: '截图失败：没有屏幕录制权限，或目标窗口不可截', tried, hint })
}

finish('screencapture')

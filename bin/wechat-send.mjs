#!/usr/bin/env node
// wechat-send.mjs — 给微信发一条消息：只做「塞剪贴板 + ⌘V + ⏎」。
//
// 用法（先用鼠标点开目标会话、把光标放进输入框）：
//   node bin/wechat-send.mjs --text "早点睡，小红"
//   node bin/wechat-send.mjs --text "..." --dry-run     # 只贴进输入框，不发
//   node bin/wechat-send.mjs --text "..." --no-verify   # 不生成验收截图
//
// 为什么只保留这一档（重要，别再加回去）：
//   微信 Mac 版主窗口在无障碍树里几乎是空的 —— snapshot 只能拿到 3 个 ref
//   （关闭 / 全屏 / 最小化），聊天列表和输入框都不暴露。于是「自动打开某个会话」
//   和「点进输入框」都只能退回坐标点击，而微信窗口尺寸一变（宽窗 / 窄窗 / 工具栏
//   行高都不同），按比例算出来的坐标就会点到消息区、工具栏甚至弹出「发送文件」
//   对话框。实测过 `--current`（点输入框）与 `--to`（菜单栏搜索 → ⏎ 打开会话）
//   两个模式都不稳定，所以删掉，只留这条确定的路径。
//
// 已知可用的部分（2026-12 实测）：
//   · 菜单栏是有无障碍树的（174 refs，含「搜索」），但搜索框里按 ⏎ 不会打开会话
//   · ⌘V 与 ⏎ 都能送达微信输入框（前提：输入框本身要有焦点）
//
// 所以本脚本刻意**不激活窗口、不抢前台、不点任何坐标** —— 一旦它去 activate
// 微信，反而会把焦点从你已经点好的输入框上带走。
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

function arg(name, fallback = undefined) {
  const i = process.argv.indexOf(`--${name}`)
  if (i === -1) return fallback
  const v = process.argv[i + 1]
  return v === undefined || v.startsWith('--') ? true : v
}

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

const text = arg('text')
const dryRun = Boolean(arg('dry-run', false))
const wantVerify = !Boolean(arg('no-verify', false))

if (typeof text !== 'string' || !text.length) {
  console.log(JSON.stringify({ ok: false, error: '用法: --text "内容" [--dry-run] [--no-verify]' }))
  process.exit(2)
}

function resolveCliclick() {
  if (process.env.CLICLICK_BIN) return process.env.CLICLICK_BIN
  for (const p of ['/opt/homebrew/bin/cliclick', '/usr/local/bin/cliclick']) {
    if (fs.existsSync(p)) return p
  }
  const which = spawnSync('which', ['cliclick'], { encoding: 'utf8' })
  const p = (which.stdout || '').trim()
  if (p) return p
  throw new Error('找不到 cliclick，请先安装：brew install cliclick')
}

const steps = []
const step = (name, detail = {}) => steps.push({ step: name, ...detail })

try {
  const CL = resolveCliclick()

  const copy = spawnSync('pbcopy', [], { input: text })
  if (copy.status !== 0) throw new Error('pbcopy 失败')
  step('clipboard', { chars: text.length })

  const paste = spawnSync(CL, ['kd:cmd', 't:v', 'ku:cmd'], { encoding: 'utf8' })
  if (paste.status !== 0) throw new Error(`cliclick 粘贴失败: ${paste.stderr}`)
  sleep(600)
  step('paste')

  if (!dryRun) {
    const ret = spawnSync(CL, ['kp:return'], { encoding: 'utf8' })
    if (ret.status !== 0) throw new Error(`cliclick 回车失败: ${ret.stderr}`)
    sleep(400)
    step('send', { ok: true })
  } else {
    step('send', { ok: false, reason: 'dry-run' })
  }

  // 验收截图：DSH 本体没有屏幕录制权限，只有从 Terminal 跑才有图
  let shot = null
  if (wantVerify) {
    const p = path.join(os.tmpdir(), `wechat-send-${Date.now()}.png`)
    const r = spawnSync('screencapture', ['-x', p], { encoding: 'utf8' })
    if (r.status === 0 && fs.existsSync(p)) {
      shot = p
      step('verify-shot', { path: p })
    } else {
      step('verify-shot', { skipped: '当前进程没有屏幕录制权限（用 Terminal 跑才有图）' })
    }
  }

  console.log(JSON.stringify({ ok: true, dryRun, shot, steps }, null, 2))
} catch (err) {
  console.log(JSON.stringify({ ok: false, error: String(err?.message || err), steps }, null, 2))
  process.exit(1)
}

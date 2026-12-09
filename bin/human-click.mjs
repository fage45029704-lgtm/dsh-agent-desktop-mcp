import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { HERE, arg, num, hasFlag, run, sleep, resolveAD, resolveCliclick, emit } from './_util.mjs'

const CL = resolveCliclick()
if (!CL) {
  emit({ ok: false, error: '找不到 cliclick，请先安装：brew install cliclick' })
  process.exit(2)
}
const AD = resolveAD()

const tx = Number(arg('x'))
const ty = Number(arg('y'))
if (!Number.isFinite(tx) || !Number.isFinite(ty)) {
  console.log(JSON.stringify({ ok: false, error: '用法: --x <像素> --y <像素> [--speed 2] [--jitter 1.2] [--clicks 1]' }))
  process.exit(2)
}
const speed = Math.max(0.2, num(arg('speed'), 1))
const jitter = Math.max(0, num(arg('jitter'), 1.2))
const clicks = String(Math.min(3, Math.max(1, num(arg('clicks'), 1))))
const button = String(arg('button', 'left'))
const overshootK = Math.max(0, num(arg('overshoot'), 1))
const dryRun = hasFlag('dry-run')
const shot = arg('shot', null)

function rand(min, max) {
  return min + Math.random() * (max - min)
}

// 屏幕边界：拿到所有显示器，把点夹在范围内，避免点到屏幕外（cliclick 会失败或卡住）
let bounds = null
try {
  const r = spawnSync(AD, ['list-displays'], { encoding: 'utf8' })
  const d = JSON.parse(r.stdout)
  const ds = (d.data && (d.data.displays || d.data)) || []
  if (Array.isArray(ds) && ds.length) {
    bounds = ds.reduce((acc, x) => {
      const b = x.bounds || x
      return {
        x1: Math.min(acc.x1, b.x), y1: Math.min(acc.y1, b.y),
        x2: Math.max(acc.x2, b.x + (b.width || 0)), y2: Math.max(acc.y2, b.y + (b.height || 0)),
      }
    }, { x1: Infinity, y1: Infinity, x2: -Infinity, y2: -Infinity })
  }
} catch {
  bounds = null
}

if (bounds && (tx < bounds.x1 || tx > bounds.x2 || ty < bounds.y1 || ty > bounds.y2)) {
  console.log(JSON.stringify({
    ok: false,
    error: `目标 (${tx},${ty}) 落在所有显示器之外`,
    displays: bounds,
  }))
  process.exit(1)
}

// 光标当前位置
let start = { x: tx, y: ty }
const p = spawnSync(CL, ['p'], { encoding: 'utf8' })
const m = /(-?\d+),(-?\d+)/.exec(p.stdout || '')
if (m) start = { x: Number(m[1]), y: Number(m[2]) }

const dx = tx - start.x
const dy = ty - start.y
const dist = Math.hypot(dx, dy)

// 距离很短就别演戏了，直接点
const steps = Math.max(6, Math.min(64, Math.round(dist / 11)))

// 过冲：沿方向多走一点再回来（真人靠视觉反馈修正）
const ov = overshootK * Math.min(18, Math.max(0, dist * 0.06))
const over = { x: tx + (dist > 0 ? (dx / dist) * ov : 0), y: ty + (dist > 0 ? (dy / dist) * ov : 0) }

// 垂直方向：控制点往一侧偏，形成弧线而不是直线
const perp = dist > 0 ? { x: -dy / dist, y: dx / dist } : { x: 0, y: 0 }
const bow = rand(-1, 1) * Math.min(38, dist * 0.16)
const c1 = { x: start.x + dx * 0.3 + perp.x * bow, y: start.y + dy * 0.3 + perp.y * bow }
const c2 = { x: start.x + dx * 0.72 + perp.x * bow * 0.45, y: start.y + dy * 0.72 + perp.y * bow * 0.45 }

function bezier(t, a, b, c, d) {
  const u = 1 - t
  return u * u * u * a + 3 * u * u * t * b + 3 * u * t * t * c + t * t * t * d
}

// 非对称加减速：起步快一点、接近目标明显减速（overshoot 段再补一次回摆）
function ease(t) {
  if (t < 0.72) {
    const k = t / 0.72
    return 0.82 * (k * k * (3 - 2 * k)) // smoothstep，走到 82%
  }
  const k = (t - 0.72) / 0.28
  return 0.82 + 0.18 * (1 - Math.pow(1 - k, 2.2)) // 尾段缓慢收敛
}

const points = []
for (let i = 0; i <= steps; i += 1) {
  const t = i / steps
  const e = ease(t)
  const base = { x: bezier(e, start.x, c1.x, c2.x, over.x), y: bezier(e, start.y, c1.y, c2.y, over.y) }
  const jx = i === 0 || i === steps ? 0 : rand(-jitter, jitter)
  const jy = i === 0 || i === steps ? 0 : rand(-jitter, jitter)
  points.push({ x: Math.round(base.x + jx), y: Math.round(base.y + jy) })
}
// 收尾：从过冲点被“拉回”目标（这一下最像人）
for (let i = 1; i <= 3; i += 1) {
  const k = i / 3
  points.push({
    x: Math.round(over.x + (tx - over.x) * k),
    y: Math.round(over.y + (ty - over.y) * k),
  })
}

// 真人 300px 大约 350-500ms；太快会像机械瞬移，太慢会让人以为卡住
const total = Math.min(900, Math.max(220, dist * 0.9 + 120)) * speed
const per = total / points.length

const cmd = []
for (let i = 0; i < points.length; i += 1) {
  cmd.push(`m:${points[i].x},${points[i].y}`)
  if (i < points.length - 1) cmd.push(`w:${Math.max(3, Math.round(per * rand(0.65, 1.45)))}`)
}
const clickCmd = button === 'right' ? 'rc' : button === 'middle' ? 'mc' : clicks === '2' ? 'dc' : 'c'
cmd.push(`${clickCmd}:${tx},${ty}`)

if (dryRun) {
  console.log(JSON.stringify({
    ok: true, dryRun: true,
    from: start, to: { x: tx, y: ty },
    distance: Math.round(dist), steps: points.length,
    durationMs: Math.round(total), speed, jitter, overshoot: Math.round(ov),
    points,
    cliclick: cmd.join(' ').slice(0, 400) + (cmd.join(' ').length > 400 ? ' …' : ''),
  }, null, 2))
  process.exit(0)
}

const r = run(CL, cmd)
if (r.status !== 0) {
  console.log(JSON.stringify({ ok: false, error: `cliclick 失败: ${(r.stderr || r.stdout || '').slice(0, 200)}` }))
  process.exit(1)
}

const out = {
  ok: true,
  from: start, to: { x: tx, y: ty },
  distance: Math.round(dist), steps: points.length, durationMs: Math.round(total),
  clicks: Number(clicks), button,
}

if (shot && typeof shot === 'string') {
  sleep(180)
  // 用 fileURLToPath 得到的 HERE：路径里有中文时 URL.pathname 是百分号编码的，spawn 会找不到文件
  const see = path.join(HERE, 'see.mjs')
  const s = run(process.execPath, [see, '--out', shot])
  let parsed = null
  try {
    parsed = JSON.parse(s.stdout || '')
  } catch {
    parsed = null
  }
  if (parsed && parsed.ok && parsed.path) {
    out.shot = parsed.path
  } else {
    out.shot = null
    // 别让「截图失败」消失成一个空字段：把能拿到的原因都带上
    out.shotError = (parsed && parsed.error) ||
      (s.stderr || '').trim().slice(0, 200) ||
      (s.stdout || '').trim().slice(0, 200) ||
      `see.mjs 退出码 ${s.status}`
  }
}

console.log(JSON.stringify(out, null, 2))

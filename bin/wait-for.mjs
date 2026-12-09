#!/usr/bin/env node
// wait-for.mjs — 别 sleep，等「条件成立」。
//
// Desktop-MCP 的 desktop_wait_for 之所以好用，不是因为等，而是因为它把
// 「等到什么」说清楚了：等到某个 role/name 的元素出现（或不出现）才往下走。
// 这边直接把它接到 agent-desktop 的 --wait-for 轮询上，再自己把命中的 ref 找出来。
//
// 用法：
//   node bin/wait-for.mjs --app 微信 --role menuitem --name 搜索 --timeout 8000
//   node bin/wait-for.mjs --window-id w-120 --for "webarea:" --timeout 5000
//   node bin/wait-for.mjs --window-id w-120 --name 确定 --gone          # 等它消失
//   node bin/wait-for.mjs --window-id w-120 --name 确定 --click         # 等到了就点
//
// 输出：{ ok, found:{ref,role,name}|null, matches:[...], refs, elapsedMs, timedOut? }
import { arg, num, hasFlag, run, resolveAD, emit, fail, parseAD, sleep } from './_util.mjs'

const AD = resolveAD()

const windowId = arg('window-id', null)
const app = arg('app', null)
const rawFor = arg('for', null)
const role = arg('role', null)
const name = arg('name', null)
const gone = hasFlag('gone')
const timeout = Math.max(200, num(arg('timeout'), 15000))
const interactiveOnly = !hasFlag('all')
const maxDepth = Math.max(1, num(arg('max-depth'), 8))
const wantTree = hasFlag('tree')
const doClick = hasFlag('click')
// 默认走语义点击（AXPress）：稳定、不需要窗口归属校验；
// 只有显式 --headed 才用物理输入（要窗口在前、要鼠标，容易因遮挡失败）。
const headed = hasFlag('headed')

const sel = typeof rawFor === 'string'
  ? rawFor
  : `${typeof role === 'string' ? role : ''}:${typeof name === 'string' ? name : ''}`

if (!sel || sel === ':') {
  fail({ error: '要给条件：--for "role:text"，或 --role + --name' })
}
if (!windowId && !app) {
  fail({ error: '要给 --window-id 或 --app（不然不知道等哪个窗口）' })
}

// ---- 展开树，收集带 ref_id 的元素 ----
// 注意：ref 只发给「可操作」的节点，webarea / statictext 这类没有 ref。
// 所以这里收**所有**节点，命中结果里 ref 可能为 null —— 那表示「看得见但点不了」，
// 不能假装找到了可点的东西（这是最容易埋出假成功的地方）。
function flatten(node, acc = []) {
  if (!node || typeof node !== 'object') return acc
  if (node.role) acc.push(node)
  for (const c of node.children || []) flatten(c, acc)
  return acc
}

function pick(el) {
  const o = { role: el.role, clickable: Boolean(el.ref_id) }
  if (el.ref_id) o.ref = el.ref_id
  if (el.name !== undefined) o.name = el.name
  if (el.value !== undefined) o.value = el.value
  if (el.states) o.states = el.states
  if (el.bounds) o.bounds = el.bounds
  return o
}

// 只给了 --for "role:text" 时，也按它过滤 —— 否则 found 会变成树里第一个 ref，
// 报出来的角色和条件对不上（这是很容易埋进去的假成功）。
const selRole = typeof role === 'string' ? role : (sel.includes(':') ? sel.split(':')[0] : '')
const selName = typeof name === 'string' ? name : (sel.includes(':') ? sel.split(':').slice(1).join(':') : '')

function matches(el) {
  if (selRole && (el.role || '') !== selRole) return false
  if (selName) {
    const n = String(el.name || el.value || '')
    if (!n.includes(selName)) return false
  }
  return true
}

const started = Date.now()
const args = ['snapshot']
if (windowId) args.push('--window-id', String(windowId))
if (app) args.push('--app', String(app))
if (interactiveOnly) args.push('--interactive-only')
args.push('--max-depth', String(maxDepth))
args.push(gone ? '--wait-for-gone' : '--wait-for', sel)
args.push('--wait-timeout', String(timeout))

const r = run(AD, args)
const d = parseAD(r.stdout)
const elapsedMs = Date.now() - started

if (d.ok === false) {
  const code = d.error && d.error.code
  const timedOut = code === 'WAIT_TIMEOUT' || code === 'TIMEOUT' || /timeout/i.test(String(code || ''))
  emit({
    ok: false,
    timedOut,
    selector: sel,
    gone,
    elapsedMs,
    error: d.error,
    hint: timedOut
      ? `等了 ${timeout}ms 没等到「${sel}」。先 ` +
        `\`node bin/see.mjs --window-id ${windowId || '<id>'} --out /tmp/look.png\` 看一眼，` +
        '或放宽 --timeout；元素确实不在就说明上一步没生效。'
      : '调用失败，先确认窗口 id 有效（agent-desktop list-windows）',
  })
  process.exit(timedOut ? 3 : 1)
}

const refs = flatten(d.data && d.data.tree)
const hits = refs.filter(matches)

if (gone) {
  emit({ ok: true, selector: sel, gone: true, stillPresent: hits.length, elapsedMs, refs: refs.length })
  process.exit(0)
}

if (!hits.length) {
  // 轮询判定「出现了」，但我们按 role/name 过滤不到 —— 最常见的原因是
  // --interactive-only 把非交互元素（webarea / group / staticText）剪掉了，
  // 于是 ref 里根本没有那个 role。自动补一次全量树再找，别让人自己去猜。
  const fullArgs = ['snapshot']
  if (windowId) fullArgs.push('--window-id', String(windowId))
  if (app) fullArgs.push('--app', String(app))
  fullArgs.push('--max-depth', String(Math.max(maxDepth, 14)))
  const fr = run(AD, fullArgs)
  const fd = parseAD(fr.stdout)
  if (fd.ok !== false) {
    const fullRefs = flatten(fd.data && fd.data.tree)
    const fullHits = fullRefs.filter(matches)
    if (fullHits.length) {
      emit({
        ok: true,
        selector: sel,
        elapsedMs: Date.now() - started,
        refs: fullRefs.length,
        note: 'interactive-only 把该角色剪掉了，已用全量树命中（ref 仍可直接用于 click）',
        found: pick(fullHits[0]),
        matches: fullHits.slice(0, 10).map(pick),
      })
      process.exit(0)
    }
  }
  emit({
    ok: false,
    selector: sel,
    elapsedMs,
    refs: refs.length,
    error: `轮询说出现了，但按 role/name 过滤后没命中（selector 与实际树不一致）`,
    hint: '去掉 --role/--name 只留 --for，或加 --tree 看完整树；role 名以快照里的实际值为准',
  })
  process.exit(1)
}

const out = {
  ok: true,
  selector: sel,
  elapsedMs,
  refs: refs.length,
  found: pick(hits[0]),
  matches: hits.slice(0, 10).map(pick),
}

if (wantTree) out.tree = d.data.tree

if (doClick) {
  if (!hits[0].ref_id) {
    out.click = {
      ok: false,
      error: `命中的是「${hits[0].role}」，它没有 ref（不可操作），点不了`,
      hint: '换一个可操作的 target：--role button/textfield 之类，或直接用坐标点（human-click.mjs）',
    }
    emit(out)
    process.exit(1)
  }
  // click 只吃 ref（ref 全局唯一，给 --window-id/--app 会直接被判 INVALID_ARGS）
  const cargs = ['click', hits[0].ref_id]
  if (headed) cargs.push('--headed')
  cargs.push('--timeout-ms', String(Math.min(8000, Math.max(500, timeout))))
  const cr = run(AD, cargs)
  const cd = parseAD(cr.stdout)
  sleep(120)
  out.click = cd.ok === false
    ? { ok: false, error: cd.error }
    : { ok: true, effect: cd.data && cd.data.effect, delivery: cd.data && cd.data.disposition }
}

emit(out)

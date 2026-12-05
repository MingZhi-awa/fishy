import { Chess } from './vendor/chess.mjs'

const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'
const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']
const GLYPH = { k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟' }
const SVG_NS = 'http://www.w3.org/2000/svg'
const ARROW_COLORS = ['#ff9dc4', '#8fd3ff', '#c9a7ff']

// 1-10 级：skill 越低越会犯迷糊，movetime 是每步思考时间
const MATCH_LEVELS = [
  { skill: 0, movetime: 60 },
  { skill: 1, movetime: 100 },
  { skill: 3, movetime: 150 },
  { skill: 5, movetime: 220 },
  { skill: 8, movetime: 300 },
  { skill: 11, movetime: 420 },
  { skill: 14, movetime: 600 },
  { skill: 17, movetime: 800 },
  { skill: 19, movetime: 1100 },
  { skill: 20, movetime: 1600 },
]

function loadOpts() {
  try {
    const raw = localStorage.getItem('fishy.opts')
    if (raw) {
      const o = JSON.parse(raw)
      return { arrows: o.arrows !== false, eval: o.eval !== false }
    }
  } catch (err) {
    /* 读不到就用默认 */
  }
  return { arrows: true, eval: true }
}

function saveOpts() {
  try {
    localStorage.setItem(
      'fishy.opts',
      JSON.stringify({ arrows: state.showArrows, eval: state.showEval })
    )
  } catch (err) {
    /* 无所谓 */
  }
}

const OPTS = loadOpts()

const state = {
  game: new Chess(),
  flipped: false,
  selected: null,
  lastMove: null,
  squares: {},
  phrases: [],
  phrase: null,
  thinking: false,
  editing: false,
  lines: [],
  pendingPromo: null,
  showArrows: OPTS.arrows,
  showEval: OPTS.eval,
  currentEval: null,
  pendingJudge: null,
  judgement: null,
  evalCache: {},
  animateMove: null,
  match: null,
  engineBusy: false,
  setupSide: 'w',
  setupMode: 'time',
  setupTimeLevel: 6,
  setupDepth: 12,
}

const $ = (id) => document.getElementById(id)

/* ------------------------------------------------------------ 棋盘 */

function buildBoard() {
  const board = $('board')
  board.innerHTML = ''
  state.squares = {}
  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      const fileIdx = state.flipped ? 7 - col : col
      const rankIdx = state.flipped ? row : 7 - row
      const name = FILES[fileIdx] + (rankIdx + 1)
      const el = document.createElement('div')
      el.className = 'sq ' + ((fileIdx + rankIdx) % 2 === 0 ? 'dark' : 'light')
      el.dataset.sq = name
      el.addEventListener('click', () => onSquare(name))
      board.appendChild(el)
      state.squares[name] = el
    }
  }
  renderCoords()
}

function renderCoords() {
  const ranks = $('ranks')
  const files = $('files')
  ranks.innerHTML = ''
  files.innerHTML = ''
  for (let i = 0; i < 8; i++) {
    const r = document.createElement('span')
    r.textContent = String(state.flipped ? i + 1 : 8 - i)
    ranks.appendChild(r)
    const f = document.createElement('span')
    f.textContent = FILES[state.flipped ? 7 - i : i]
    files.appendChild(f)
  }
}

function render() {
  for (const name in state.squares) {
    state.squares[name].innerHTML = ''
    state.squares[name].classList.remove('sel', 'last')
  }

  const rows = state.game.board()
  for (let r = 0; r < 8; r++) {
    for (let f = 0; f < 8; f++) {
      const piece = rows[r][f]
      if (!piece) continue
      const name = FILES[f] + (8 - r)
      const span = document.createElement('span')
      span.className = 'piece ' + piece.color
      span.textContent = GLYPH[piece.type]
      state.squares[name].appendChild(span)
    }
  }

  if (state.lastMove) {
    for (const n of [state.lastMove.from, state.lastMove.to]) {
      if (state.squares[n]) state.squares[n].classList.add('last')
    }
  }

  if (state.selected) {
    const sq = state.squares[state.selected]
    if (sq) sq.classList.add('sel')
    for (const mv of legalFrom(state.selected)) {
      const target = state.squares[mv.to]
      if (!target) continue
      const mark = document.createElement('span')
      mark.className = rows[8 - Number(mv.to[1])][FILES.indexOf(mv.to[0])] ? 'ring' : 'dot'
      target.appendChild(mark)
    }
  }

  $('fenInput').value = state.game.fen()
  drawArrows()
  renderJudgeBadge()
  animateLastMove()
}

/* ------------------------------ 引擎箭头 ------------------------------ */

function squareCenter(name) {
  const f = FILES.indexOf(name[0])
  const r = Number(name[1]) - 1
  if (f < 0 || Number.isNaN(r)) return null
  const x = state.flipped ? 8 - f - 0.5 : f + 0.5
  const y = state.flipped ? r + 0.5 : 8 - r - 0.5
  return [x, y]
}

function animateLastMove() {
  const mv = state.animateMove
  state.animateMove = null
  if (!mv) return
  const fromSq = state.squares[mv.from]
  const toSq = state.squares[mv.to]
  if (!fromSq || !toSq) return
  const el = toSq.querySelector('.piece')
  if (!el) return

  const a = fromSq.getBoundingClientRect()
  const b = toSq.getBoundingClientRect()
  const dx = a.left - b.left
  const dy = a.top - b.top
  if (!dx && !dy) return

  el.style.transition = 'none'
  el.style.transform = 'translate(' + dx.toFixed(1) + 'px,' + dy.toFixed(1) + 'px)'

  const raf = (fn) =>
    window.requestAnimationFrame ? window.requestAnimationFrame(fn) : window.setTimeout(fn, 16)
  const clear = () => {
    el.style.transition = ''
  }

  raf(() => {
    raf(() => {
      el.style.transition = 'transform .19s cubic-bezier(.22, .9, .28, 1)'
      el.style.transform = ''
      el.addEventListener('transitionend', clear, { once: true })
      window.setTimeout(clear, 400)
    })
  })
}

function drawArrows() {
  const svg = $('arrows')
  while (svg.firstChild) svg.removeChild(svg.firstChild)
  if (!state.showArrows || !state.lines.length) return

  state.lines.forEach((line, i) => {
    const uci = (line.pv && line.pv[0]) || ''
    if (uci.length < 4) return
    const a = squareCenter(uci.slice(0, 2))
    const b = squareCenter(uci.slice(2, 4))
    if (!a || !b) return

    const dx = b[0] - a[0]
    const dy = b[1] - a[1]
    const len = Math.hypot(dx, dy)
    if (!len) return

    const ux = dx / len
    const uy = dy / len
    const head = Math.min(0.3, len * 0.38)
    const halfW = head * 0.6
    const pad = Math.min(0.26, len * 0.26)

    const sx = a[0] + ux * pad
    const sy = a[1] + uy * pad
    const tipX = b[0] - ux * 0.07
    const tipY = b[1] - uy * 0.07
    const baseX = tipX - ux * head
    const baseY = tipY - uy * head

    const color = ARROW_COLORS[i % ARROW_COLORS.length]
    const g = document.createElementNS(SVG_NS, 'g')
    g.setAttribute('opacity', i === 0 ? '0.92' : i === 1 ? '0.58' : '0.42')

    const shaft = document.createElementNS(SVG_NS, 'line')
    shaft.setAttribute('x1', sx.toFixed(3))
    shaft.setAttribute('y1', sy.toFixed(3))
    shaft.setAttribute('x2', baseX.toFixed(3))
    shaft.setAttribute('y2', baseY.toFixed(3))
    shaft.setAttribute('stroke', color)
    shaft.setAttribute('stroke-width', i === 0 ? '0.15' : '0.11')
    shaft.setAttribute('stroke-linecap', 'round')

    const headEl = document.createElementNS(SVG_NS, 'polygon')
    const px = -uy * halfW
    const py = ux * halfW
    headEl.setAttribute(
      'points',
      [
        [tipX, tipY],
        [baseX + px, baseY + py],
        [baseX - px, baseY - py],
      ]
        .map((pt) => pt[0].toFixed(3) + ',' + pt[1].toFixed(3))
        .join(' ')
    )
    headEl.setAttribute('fill', color)

    g.appendChild(shaft)
    g.appendChild(headEl)
    svg.appendChild(g)
  })
}

function legalFrom(square) {
  try {
    return state.game.moves({ square, verbose: true }) || []
  } catch (err) {
    return []
  }
}

function onSquare(name) {
  if (state.pendingPromo || state.engineBusy) return
  if (state.match && state.game.isGameOver()) return
  const game = state.game
  const piece = game.get(name)

  if (state.selected) {
    const candidates = legalFrom(state.selected).filter((m) => m.to === name)
    if (candidates.length) {
      if (candidates.some((m) => m.promotion)) {
        askPromotion(state.selected, name)
      } else {
        playMove(state.selected, name)
      }
      return
    }
    if (piece && piece.color === game.turn()) {
      state.selected = name
      render()
      return
    }
    state.selected = null
    render()
    return
  }

  if (piece && piece.color === game.turn()) {
    state.selected = name
    render()
  }
}

function playMove(from, to, promotion) {
  const turnBefore = state.game.turn()
  const fenBefore = state.game.fen()
  const before = cachedEval(fenBefore)
  let mv = null
  try {
    mv = state.game.move({ from, to, promotion: promotion || 'q' })
  } catch (err) {
    mv = null
  }
  if (!mv) {
    state.selected = null
    render()
    return
  }
  state.lastMove = { from: mv.from, to: mv.to }
  state.animateMove = { from: mv.from, to: mv.to }
  state.selected = null
  state.judgement = null
  if (!state.match) state.pendingJudge = {
    turn: turnBefore,
    before,
    san: mv.san,
    from: mv.from,
    to: mv.to,
    uci: mv.from + mv.to + (mv.promotion || ''),
  }
  state.lines = []
  render()
  renderLines()
  if (state.match) {
    updateMatchBar()
    setTimeout(() => engineTurn(), 220)
  } else if (state.phrase) {
    setTimeout(() => analyze(state.phrase), 140)
  }
}

function askPromotion(from, to) {
  state.pendingPromo = { from, to }
  const row = $('promoRow')
  row.innerHTML = ''
  for (const t of ['q', 'r', 'b', 'n']) {
    const btn = document.createElement('button')
    btn.textContent = GLYPH[t]
    btn.addEventListener('click', () => {
      $('promo').hidden = true
      state.pendingPromo = null
      playMove(from, to, t)
    })
    row.appendChild(btn)
  }
  $('promo').hidden = false
}

/* ------------------------------------------------------------ 分析 */

function toWhitePov(score, turn) {
  if (!score) return { type: 'cp', value: 0 }
  const v = turn === 'w' ? score.value : -score.value
  return { type: score.type, value: v }
}

function scoreText(s) {
  if (s.type === 'mate') {
    if (s.value === 0) return '#'
    return (s.value > 0 ? '+' : '-') + 'M' + Math.abs(s.value)
  }
  const p = s.value / 100
  return (p > 0 ? '+' : '') + p.toFixed(2)
}

function cpOf(white) {
  if (!white) return 0
  if (white.type === 'mate') {
    if (white.value === 0) return 0
    const d = Math.abs(white.value)
    return white.value > 0 ? 10000 - d * 10 : -10000 + d * 10
  }
  return white.value
}

function judgeMove(loss, isBest) {
  if (isBest && loss <= 60) return { symbol: '★', label: '引擎首选', cls: 'best' }
  if (loss <= 25) return { symbol: '✓', label: '好棋', cls: 'good' }
  if (loss <= 50) return { symbol: '·', label: '正常', cls: 'fine' }
  if (loss <= 100) return { symbol: '?!', label: '不准确', cls: 'inaccuracy' }
  if (loss <= 250) return { symbol: '?', label: '失误', cls: 'mistake' }
  return { symbol: '??', label: '漏着', cls: 'blunder' }
}

function updateJudgeBar() {
  const bar = $('judgeBar')
  if (!bar) return
  const j = state.judgement
  if (!j || !state.showEval) {
    bar.hidden = true
    return
  }
  bar.hidden = false
  bar.className = 'judge-bar ' + j.cls
  $('jbSym').textContent = j.symbol
  $('jbMove').textContent = j.san
  const cost =
    j.cls === 'best' || j.cls === 'none' || j.loss <= 0 ? '' : ' · 少了 ' + (j.loss / 100).toFixed(2)
  $('jbText').textContent =
    j.cls === 'none' ? j.label + '：走子前这个局面还没算过' : j.label + cost
}

function renderJudgeBadge() {
  document.querySelectorAll('.sq .judge').forEach((el) => el.remove())
  const j = state.judgement
  if (!j || !state.showEval) return
  const sq = state.squares[j.to]
  if (!sq) return
  const b = document.createElement('span')
  b.className = 'judge ' + j.cls
  b.textContent = j.symbol
  b.title = j.label
  sq.appendChild(b)
}

function cacheEval(fen, entry) {
  const prev = state.evalCache[fen]
  if (!prev || entry.depth >= prev.depth) state.evalCache[fen] = entry
}

function cachedEval(fen) {
  return state.evalCache[fen] || null
}

function finalizeJudge(top) {
  const pj = state.pendingJudge
  state.pendingJudge = null
  if (!pj) return
  if (!pj.before) {
    state.judgement = {
      san: pj.san,
      symbol: '–',
      label: '这步没基准',
      cls: 'none',
      loss: 0,
      to: pj.to,
    }
    updateJudgeBar()
    renderJudgeBadge()
    return
  }
  const s1 = cpOf(pj.before.white)
  const s2 = cpOf(top.white)
  const raw = pj.turn === 'w' ? s1 - s2 : s2 - s1
  const loss = Math.max(0, Math.round(raw))
  const isBest = !!pj.before.best && pj.before.best === pj.uci
  state.judgement = Object.assign({}, pj, { loss }, judgeMove(loss, isBest))
  updateJudgeBar()
  renderJudgeBadge()
}

function verdict(white) {
  if (white.type === 'mate') {
    if (white.value > 0) return '白方杀棋'
    if (white.value < 0) return '黑方杀棋'
    return '即成杀'
  }
  const cp = white.value
  const a = Math.abs(cp)
  if (a < 30) return '均势'
  const who = cp > 0 ? '白方' : '黑方'
  if (a < 90) return who + '稍优'
  if (a < 200) return who + '优势'
  if (a < 450) return who + '大优'
  return who + '胜势'
}

function updateEvalTag() {
  const box = $('lines')
  if (box) box.classList.toggle('hide-tags', !state.showEval)
}

function evalRatio(s) {
  if (s.type === 'mate') return s.value > 0 ? 1 : 0
  const r = 2 / (1 + Math.exp(-s.value / 320)) - 1
  return (r + 1) / 2
}

function pvToSan(fen, pv, limit = 12) {
  const g = new Chess(fen)
  const out = []
  for (const uci of pv.slice(0, limit)) {
    const mv = (() => {
      try {
        return g.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] })
      } catch (err) {
        return null
      }
    })()
    if (!mv) break
    out.push(mv.san)
  }
  return out
}

function autoAnalyze(delay = 350) {
  if (!state.phrase) return
  setTimeout(() => {
    if (!state.thinking && !state.match) analyze(state.phrase)
  }, delay)
}

async function analyze(phrase) {
  if (state.thinking) return
  const fen = state.game.fen()
  const turn = fen.split(' ')[1]
  state.thinking = true
  document.querySelectorAll('.chip').forEach((c) => {
    if (c.dataset.id === phrase.id) c.classList.add('busy')
  })
  $('anaMeta').textContent = '鱼在想…'

  const started = performance.now()
  try {
    const res = await fetch('/api/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fen, depth: phrase.depth, multipv: phrase.multipv }),
    })
    const data = await res.json()
    if (!res.ok) throw new Error(data.error || '分析失败')

    if (state.game.fen() !== fen) {
      $('anaMeta').textContent = '局面变了，已作废'
      return
    }

    state.lines = (data.lines || []).map((l) => ({
      ...l,
      white: toWhitePov(l.score, turn),
      san: pvToSan(fen, l.pv || []),
    }))
    renderLines()
    const top = state.lines[0]
    if (top) {
      setBar(evalRatio(top.white))
      state.currentEval = { fen, white: top.white, best: top.pv && top.pv[0] }
      cacheEval(fen, {
        fen,
        white: top.white,
        best: top.pv && top.pv[0],
        depth: data.depth || 0,
      })
      finalizeJudge(top)
    }
    const secs = ((performance.now() - started) / 1000).toFixed(1)
    if (!state.match) {
      $('anaMeta').textContent = `${state.lines.length} 条 · ${data.depth} 层 · ${secs}s`
    }
  } catch (err) {
    $('anaMeta').textContent = '出错了'
    const box = $('lines')
    box.innerHTML = ''
    const p = document.createElement('p')
    p.className = 'empty'
    p.textContent = String(err.message || err)
    box.appendChild(p)
  } finally {
    state.thinking = false
    document.querySelectorAll('.chip').forEach((c) => c.classList.remove('busy'))
  }
}

function setBar(ratio) {
  const el = $('evalWhite')
  el.style.height = Math.round(Math.max(0.02, Math.min(0.98, ratio)) * 100) + '%'
}

function renderLines() {
  const box = $('lines')
  box.innerHTML = ''
  if (!state.lines.length) {
    const p = document.createElement('p')
    p.className = 'empty'
    p.textContent = '点一条短语，让鱼想一想喵'
    box.appendChild(p)
    updateEvalTag()
    return
  }
  state.lines.forEach((line, i) => {
    const row = document.createElement('div')
    row.className = 'line' + (i === 0 ? ' top' : '')
    row.style.animationDelay = (i * 40) + 'ms'

    const sc = document.createElement('span')
    sc.className = 'sc'
    sc.textContent = scoreText(line.white)

    const tag = document.createElement('span')
    tag.className = 'tag'
    tag.textContent = verdict(line.white)

    const pv = document.createElement('span')
    pv.className = 'pv'
    pv.textContent = line.san.length ? line.san.join(' ') : '—'

    row.appendChild(sc)
    row.appendChild(tag)
    row.appendChild(pv)
    box.appendChild(row)
  })
  updateEvalTag()
  drawArrows()
}

/* ------------------------------------------------------------ 短语 */

function renderChips() {
  const box = $('chips')
  box.innerHTML = ''
  if (!state.phrases.length) {
    const p = document.createElement('p')
    p.className = 'empty'
    p.textContent = '还没有短语，点右上角编辑加一条'
    box.appendChild(p)
    return
  }
  for (const p of state.phrases) {
    const chip = document.createElement('button')
    chip.className = 'chip' + (state.phrase && state.phrase.id === p.id ? ' on' : '')
    chip.dataset.id = p.id
    const label = document.createElement('span')
    label.textContent = p.label
    const d = document.createElement('span')
    d.className = 'd'
    d.textContent = `${p.depth}层${p.multipv > 1 ? '·' + p.multipv + '线' : ''}`
    chip.appendChild(label)
    chip.appendChild(d)
    chip.addEventListener('click', () => {
      state.phrase = p
      renderChips()
      analyze(p)
    })
    box.appendChild(chip)
  }
}

function openEditor() {
  state.editing = true
  $('chips').hidden = true
  $('phraseForm').hidden = false
  $('btnEdit').textContent = '收起'
  renderRows()
}

function closeEditor() {
  state.editing = false
  $('chips').hidden = false
  $('phraseForm').hidden = true
  $('btnEdit').textContent = '编辑'
  renderChips()
}

function renderRows() {
  const box = $('phraseRows')
  box.innerHTML = ''
  for (const p of state.phrases) box.appendChild(makeRow(p))
}

function makeRow(p) {
  const row = document.createElement('div')
  row.className = 'prow'

  const label = document.createElement('input')
  label.value = p.label
  label.placeholder = '短语文字'
  label.maxLength = 20

  const depth = document.createElement('input')
  depth.className = 'num'
  depth.type = 'number'
  depth.min = 1
  depth.max = 40
  depth.value = p.depth
  depth.title = '搜索深度'

  const multi = document.createElement('input')
  multi.className = 'num'
  multi.type = 'number'
  multi.min = 1
  multi.max = 5
  multi.value = p.multipv
  multi.title = '候选线数'

  const del = document.createElement('button')
  del.type = 'button'
  del.className = 'del'
  del.textContent = '×'
  del.title = '删掉这条'
  del.addEventListener('click', () => {
    row.remove()
  })

  row.dataset.id = p.id
  row.append(label, depth, multi, del)
  return row
}

async function savePhrases() {
  const items = []
  document.querySelectorAll('#phraseRows .prow').forEach((row, i) => {
    const inputs = row.querySelectorAll('input')
    const label = inputs[0].value.trim()
    if (!label) return
    items.push({
      id: row.dataset.id || 'p_' + Date.now() + '_' + i,
      label,
      depth: Number(inputs[1].value) || 18,
      multipv: Number(inputs[2].value) || 1,
    })
  })
  try {
    const res = await fetch('/api/phrases', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phrases: items }),
    })
    const data = await res.json()
    if (!res.ok) throw new Error(data.error || '保存失败')
    state.phrases = data.phrases
    if (state.phrase && !state.phrases.some((p) => p.id === state.phrase.id)) {
      state.phrase = null
    }
    closeEditor()
  } catch (err) {
    $('anaMeta').textContent = '短语没存上：' + String(err.message || err)
  }
}

/* ------------------------------------------------------------ 初始化 */

async function loadStatus() {
  try {
    const res = await fetch('/api/status')
    const data = await res.json()
    if (data.ready) {
      $('pip').className = 'pip ok'
      $('statusText').textContent = data.engine || '引擎就绪'
    } else {
      $('pip').className = 'pip bad'
      $('statusText').textContent = data.error || '引擎还在启动…'
      if (!data.error) setTimeout(loadStatus, 1200)
    }
  } catch (err) {
    $('pip').className = 'pip bad'
    $('statusText').textContent = '连不上后端'
  }
}

async function loadPhrases() {
  try {
    const res = await fetch('/api/phrases')
    const data = await res.json()
    state.phrases = data.phrases || []
  } catch (err) {
    state.phrases = []
  }
  renderChips()
}

async function copyText(text) {
  if (navigator.clipboard && window.isSecureContext) {
    await navigator.clipboard.writeText(text)
    return
  }
  const box = document.createElement('textarea')
  box.value = text
  box.style.position = 'fixed'
  box.style.opacity = '0'
  document.body.appendChild(box)
  box.select()
  const ok = document.execCommand('copy')
  document.body.removeChild(box)
  if (!ok) throw new Error('copy failed')
}

/* ------------------------------ 和引擎下棋 ------------------------------ */

function updateLevelHint() {
  const v = Number($('lvRange').value)
  $('lvText').textContent = v
  if (state.setupMode === 'depth') {
    $('lvHint').textContent = `算到第 ${v} 层就走，强弱不受设备快慢影响`
  } else {
    const cfg = MATCH_LEVELS[v - 1]
    $('lvHint').textContent = `${v} 级 · 每步思考 ${(cfg.movetime / 1000).toFixed(2)} 秒`
  }
}

function syncModeButtons() {
  $('btnModeTime').classList.toggle('on', state.setupMode === 'time')
  $('btnModeDepth').classList.toggle('on', state.setupMode === 'depth')
}

function applyModeToSlider() {
  const range = $('lvRange')
  if (state.setupMode === 'depth') {
    range.min = 1
    range.max = 20
    range.value = state.setupDepth
  } else {
    range.min = 1
    range.max = 10
    range.value = state.setupTimeLevel
  }
  syncModeButtons()
  updateLevelHint()
}

function syncSideButtons() {
  $('btnSideW').classList.toggle('on', state.setupSide === 'w')
  $('btnSideB').classList.toggle('on', state.setupSide === 'b')
}

function openSetup() {
  $('setup').hidden = false
  applyModeToSlider()
  syncSideButtons()
}

function closeSetup() {
  $('setup').hidden = true
}

function gameOverText() {
  const g = state.game
  if (g.isCheckmate()) {
    return g.turn() === 'w' ? '将死，黑方赢' : '将死，白方赢'
  }
  if (g.isStalemate()) return '逼和，平局'
  if (g.isThreefoldRepetition()) return '三次重复，平局'
  if (g.isInsufficientMaterial()) return '子力不足，平局'
  return '和棋'
}

function updateMatchBar() {
  const bar = $('matchBar')
  if (!state.match) {
    bar.hidden = true
    return
  }
  bar.hidden = false
  const turn = state.game.turn()
  let text
  if (state.game.isGameOver()) {
    text = gameOverText()
  } else if (state.engineBusy) {
    text = '鱼在想…'
  } else {
    const tag =
      state.match.mode === 'depth' ? `${state.match.depth} 层` : `限时 ${state.match.level} 级`
    if (turn === state.match.side) {
      text = `轮到你了 · ${tag}`
    } else {
      text = `轮到鱼了 · ${tag}`
    }
  }
  $('mbText').textContent = text
  $('mbDot').classList.toggle('busy', state.engineBusy)
}

function startMatch() {
  const v = Number($('lvRange').value)
  state.match = {
    mode: state.setupMode,
    level: state.setupMode === 'time' ? v : state.setupTimeLevel,
    depth: state.setupMode === 'depth' ? v : state.setupDepth,
    side: state.setupSide,
  }
  closeSetup()

  state.game = new Chess(START_FEN)
  state.selected = null
  state.lastMove = null
  state.lines = []
  state.judgement = null
  state.pendingJudge = null
  state.currentEval = cachedEval(START_FEN)
  state.flipped = state.match.side === 'b'

  buildBoard()
  render()
  renderLines()
  updateJudgeBar()
  updateMatchBar()
  $('btnMatch').classList.add('on')
  $('anaMeta').textContent =
    state.match.mode === 'depth' ? `限层 ${state.match.depth}` : `限时 ${state.match.level} 级`

  if (state.match.side === 'b') setTimeout(() => engineTurn(), 260)
}

function quitMatch() {
  state.match = null
  state.engineBusy = false
  state.pendingJudge = null
  $('btnMatch').classList.remove('on')
  updateMatchBar()
}

async function engineTurn() {
  if (!state.match || state.engineBusy) return
  if (state.game.isGameOver()) {
    updateMatchBar()
    return
  }
  if (state.game.turn() === state.match.side) {
    updateMatchBar()
    return
  }

  const fen = state.game.fen()
  const payload = { fen }
  if (state.match.mode === 'depth') {
    payload.skill = 20
    payload.depth = state.match.depth
  } else {
    const cfg = MATCH_LEVELS[state.match.level - 1]
    payload.skill = cfg.skill
    payload.movetime = cfg.movetime
  }
  state.engineBusy = true
  updateMatchBar()

  try {
    const res = await fetch('/api/move', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    const data = await res.json()
    if (!res.ok) throw new Error(data.error || '引擎没应招')
    if (!state.match || state.game.fen() !== fen) return

    const uci = data.bestmove
    if (!uci || uci === '(none)') return
    let mv = null
    try {
      mv = state.game.move({
        from: uci.slice(0, 2),
        to: uci.slice(2, 4),
        promotion: uci.slice(4, 5) || 'q',
      })
    } catch (err) {
      mv = null
    }
    if (mv) {
      state.lastMove = { from: mv.from, to: mv.to }
      state.animateMove = { from: mv.from, to: mv.to }
      state.selected = null
      render()
    }
  } catch (err) {
    $('anaMeta').textContent = String(err.message || err)
  } finally {
    state.engineBusy = false
    updateMatchBar()
  }
}

function syncToggles() {
  $('btnArrows').classList.toggle('on', state.showArrows)
  $('btnEval').classList.toggle('on', state.showEval)
}

function bind() {
  $('btnArrows').addEventListener('click', () => {
    state.showArrows = !state.showArrows
    saveOpts()
    syncToggles()
    drawArrows()
  })
  $('btnEval').addEventListener('click', () => {
    state.showEval = !state.showEval
    saveOpts()
    syncToggles()
    updateEvalTag()
    updateJudgeBar()
    renderJudgeBadge()
  })

  $('promo').addEventListener('click', (e) => {
    if (e.target.id !== 'promo') return
    $('promo').hidden = true
    state.pendingPromo = null
    render()
  })
  $('btnUndo').addEventListener('click', () => {
    const steps = state.match ? 2 : 1
    for (let i = 0; i < steps; i++) state.game.undo()
    state.selected = null
    state.lastMove = null
    state.lines = []
    state.judgement = null
    state.pendingJudge = null
    state.currentEval = cachedEval(state.game.fen())
    render()
    renderLines()
    updateJudgeBar()
    if (state.match) {
      updateMatchBar()
      if (!state.game.isGameOver() && state.game.turn() !== state.match.side) {
        setTimeout(() => engineTurn(), 260)
      }
    } else {
      autoAnalyze()
    }
  })
  $('btnFlip').addEventListener('click', () => {
    state.flipped = !state.flipped
    buildBoard()
    render()
  })
  $('btnReset').addEventListener('click', () => {
    state.game = new Chess(START_FEN)
    state.selected = null
    state.lastMove = null
    state.lines = []
    state.judgement = null
    state.pendingJudge = null
    state.currentEval = cachedEval(state.game.fen())
    updateJudgeBar()
    $('lines').innerHTML = '<p class="empty">点一条短语，让鱼想一想喵</p>'
    $('anaMeta').textContent = '待命'
    setBar(0.5)
    render()
    autoAnalyze()
  })
  $('btnCopy').addEventListener('click', async () => {
    try {
      await copyText(state.game.fen())
      $('anaMeta').textContent = 'FEN 已复制'
    } catch (err) {
      $('anaMeta').textContent = '复制失败，请手动选取输入框'
    }
  })
  $('btnEdit').addEventListener('click', () => {
    state.editing ? closeEditor() : openEditor()
  })
  $('btnAddRow').addEventListener('click', () => {
    $('phraseRows').appendChild(makeRow({ id: '', label: '', depth: 18, multipv: 1 }))
  })
  $('btnCancelEdit').addEventListener('click', closeEditor)
  $('btnMatch').addEventListener('click', () => {
    if (state.match) {
      quitMatch()
    } else {
      openSetup()
    }
  })
  $('btnQuitMatch').addEventListener('click', quitMatch)
  $('btnCloseSetup').addEventListener('click', closeSetup)
  $('btnStartMatch').addEventListener('click', startMatch)
  $('btnSideW').addEventListener('click', () => {
    state.setupSide = 'w'
    syncSideButtons()
  })
  $('btnSideB').addEventListener('click', () => {
    state.setupSide = 'b'
    syncSideButtons()
  })
  $('lvRange').addEventListener('input', () => {
    const v = Number($('lvRange').value)
    if (state.setupMode === 'depth') {
      state.setupDepth = v
    } else {
      state.setupTimeLevel = v
    }
    updateLevelHint()
  })
  $('btnModeTime').addEventListener('click', () => {
    state.setupMode = 'time'
    applyModeToSlider()
  })
  $('btnModeDepth').addEventListener('click', () => {
    state.setupMode = 'depth'
    applyModeToSlider()
  })
  $('setup').addEventListener('click', (e) => {
    if (e.target.id === 'setup') closeSetup()
  })
  $('phraseForm').addEventListener('submit', (e) => {
    e.preventDefault()
    savePhrases()
  })
  $('btnLoad').addEventListener('click', () => {
    const fen = $('fenInput').value.trim()
    try {
      const g = new Chess(fen)
      state.game = g
      state.selected = null
      state.lastMove = null
      state.judgement = null
      state.pendingJudge = null
      state.currentEval = cachedEval(g.fen())
      updateJudgeBar()
      render()
      $('anaMeta').textContent = '局面已载入'
      autoAnalyze()
    } catch (err) {
      $('anaMeta').textContent = 'FEN 读不懂'
    }
  })
  $('fenInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') $('btnLoad').click()
  })
}

async function main() {
  buildBoard()
  render()
  bind()
  syncToggles()
  loadStatus()
  await loadPhrases()
  if (state.phrases.length) {
    state.phrase = state.phrases[0]
    renderChips()
    autoAnalyze(600)
  }
}

main()

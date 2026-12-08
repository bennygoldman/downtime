import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { MeanwhileBook, MeanwhilePage, MeanwhilePhase, MeanwhileView } from '../types'
import { parseOpf, parseToc, rootfilePath, tocPath, type Spine } from './lib/epub'
import { MOVES } from './lib/movement'
import { parseFeed } from './lib/opds'
import { base64, pageLength, previousPageStart, xhtmlToBlocks } from './lib/text'

type $ = EngineInterface

const PANE = 'meanwhile'
/** Words after /meanwhile that open the book picker; the rest is the search. */
const PICK = /\b(books?|library|pick|choose)\b/i
const TITLE = 'Meanwhile'

const view = atom({ plugin: 'meanwhile', key: 'view' } as const, 'book' as MeanwhileView)
const phase = atom({ plugin: 'meanwhile', key: 'phase' } as const, 'idle' as MeanwhilePhase)
const page = atom({ plugin: 'meanwhile', key: 'page' } as const, null as MeanwhilePage | null)
const move = atom({ plugin: 'meanwhile', key: 'move' } as const, MOVES[0] ?? '')
const notice = atom({ plugin: 'meanwhile', key: 'notice' } as const, '')
const results = atom({ plugin: 'meanwhile', key: 'results' } as const, [] as MeanwhileBook[])
const query = atom({ plugin: 'meanwhile', key: 'query' } as const, '')

/** Where the reader is: chapter (spine index) and block within it. */
type Position = { spine: number; block: number }

const cfg = {
  serverUrl: '',
  username: '',
  password: '',
  delayMs: 3000,
  movementEvery: 4,
  pageChars: 1400,
}

// Module memory: rebuilt after a reload, which is fine for caches.
let pending: { cancel: () => void } | undefined
let mainTurn: string | undefined
let placement: string | undefined
/** Set when this mod reopened the pane as a widget and no docked draw has come since. */
let askedWidget = false
/** Set once the desktop draws the pane: only there can it shrink to a widget. */
let surface: string | undefined
let cacheDir: string | undefined
const spines = new Map<string, Spine>()
const chapters = new Map<string, string[]>()
const downloads = new Map<string, Promise<string>>()

// ---------- Calibre-Web ----------

const authHeaders = (): Record<string, string> =>
  cfg.username ? { Authorization: `Basic ${base64(`${cfg.username}:${cfg.password}`)}` } : {}

async function searchLibrary($: $, q: string): Promise<void> {
  if (!cfg.serverUrl) {
    await update($, notice, () => 'Set your Calibre-Web URL in /config → meanwhile first.')
    return
  }
  await update($, notice, () => q ? `Searching for “${q}”…` : 'Loading recent books…')
  const url = q
    ? `${cfg.serverUrl}/opds/search/${encodeURIComponent(q)}`
    : `${cfg.serverUrl}/opds/new`
  try {
    const res = await $.http.fetch(url, { headers: authHeaders() })
    if (!res.ok) {
      await update($, notice, () => res.status === 401
        ? 'Calibre-Web refused the login (401). Check the username and password in /config → meanwhile.'
        : `Calibre-Web answered ${res.status} for ${url}`)
      return
    }
    const books = parseFeed(res.text, url)
    await update($, results, () => books.slice(0, 25))
    await update($, notice, () => books.length ? '' : 'No EPUBs found.')
  } catch (err) {
    await update($, notice, () => `Couldn't reach Calibre-Web: ${String(err)}`)
  }
}

async function dir($: $): Promise<string> {
  if (cacheDir) return cacheDir
  const r = await $.process.run([
    'sh', '-c',
    'd="${XDG_CACHE_HOME:-$HOME/.cache}/meanwhile"; mkdir -p "$d" && printf %s "$d"',
  ])
  if (r.exitCode !== 0 || !r.stdout) throw new Error(`cache dir: ${r.stderr}`)
  cacheDir = r.stdout
  return cacheDir
}

async function ensureEpub($: $, book: MeanwhileBook): Promise<string> {
  const path = `${await dir($)}/${book.id.replace(/[^\w.-]/g, '_')}.epub`
  if (await $.fs.exists(path)) return path
  // A page turn and the turn timer can both ask at once: share one download.
  const inflight = downloads.get(path)
  if (inflight) return inflight
  const job = download($, book, path).finally(() => downloads.delete(path))
  downloads.set(path, job)
  return job
}

async function download($: $, book: MeanwhileBook, path: string): Promise<string> {
  const q = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
  // Credentials go over stdin, never argv, so `ps` can't see them.
  const config = cfg.username ? `user = "${q(cfg.username)}:${q(cfg.password)}"\n` : ''
  const r = await $.process.run(
    ['curl', '-fsSL', '--config', '-', '-o', `${path}.part`, book.epubUrl],
    { stdin: config, timeoutMs: 120_000 },
  )
  if (r.exitCode !== 0) throw new Error(`download failed: ${r.stderr.trim() || r.exitCode}`)
  const mv = await $.process.run(['mv', `${path}.part`, path])
  if (mv.exitCode !== 0) throw new Error(mv.stderr)
  return path
}

// unzip treats [ ] * ? as wildcards in member names.
const member = (name: string) => name.replace(/([[\]*?\\])/g, '\\$1')

async function unzipText($: $, epub: string, name: string): Promise<string> {
  const r = await $.process.run(['unzip', '-p', epub, member(name)])
  if (r.exitCode !== 0) throw new Error(`unzip ${name}: ${r.stderr.trim()}`)
  return r.stdout
}

async function spineOf($: $, epub: string): Promise<Spine> {
  const cached = spines.get(epub)
  if (cached) return cached
  const opfPath = rootfilePath(await unzipText($, epub, 'META-INF/container.xml'))
  if (!opfPath) throw new Error('not an EPUB (no rootfile)')
  const opf = await unzipText($, epub, opfPath)
  const spine = parseOpf(opf, opfPath)
  const toc = tocPath(opf, opfPath)
  if (toc) {
    try {
      spine.labels = parseToc(await unzipText($, epub, toc.path), toc.path, toc.kind)
    } catch { /* labels are a nicety */ }
  }
  spines.set(epub, spine)
  return spine
}

async function blocksOf($: $, epub: string, item: string): Promise<string[]> {
  const key = `${epub}#${item}`
  const cached = chapters.get(key)
  if (cached) return cached
  const blocks = xhtmlToBlocks(await unzipText($, epub, item))
  chapters.set(key, blocks)
  return blocks
}

// ---------- Reading ----------

async function currentBook($: $): Promise<MeanwhileBook | undefined> {
  return (await $.store.get('book')) as MeanwhileBook | undefined
}

async function position($: $): Promise<Position> {
  const p = (await $.store.get('position')) as Position | undefined
  return p ?? { spine: 0, block: 0 }
}

/**
 * The nearest chapter past `from`, stepping by `step`, that has any text.
 * A chapter that can't be read counts as empty, so one damaged entry
 * doesn't stop the pages around it.
 */
async function seek(
  $: $, epub: string, spine: Spine, from: number, step: 1 | -1,
): Promise<{ pos: Position; blocks: string[] } | undefined> {
  for (let i = from + step; i >= 0 && i < spine.items.length; i += step) {
    let blocks: string[]
    try {
      blocks = await blocksOf($, epub, spine.items[i] ?? '')
    } catch {
      continue
    }
    if (blocks.length === 0) continue
    const block = step < 0 ? previousPageStart(blocks, blocks.length, cfg.pageChars) : 0
    return { pos: { spine: i, block }, blocks }
  }
  return undefined
}

/**
 * Renders the page at the stored position. An empty chapter (a cover, a
 * title page) is skipped in `direction`; when nothing readable lies that
 * way, the reader stays on the nearest page the other way.
 */
async function loadPage($: $, direction: 1 | -1 = 1): Promise<void> {
  const book = await currentBook($)
  if (!book) {
    await update($, view, () => 'library')
    await update($, notice, () => 'Pick a book to read while Claude works.')
    if ((await read($, results)).length === 0) await searchLibrary($, '')
    return
  }
  try {
    if (!(await read($, page))) await update($, notice, () => `Opening ${book.title}…`)
    const epub = await ensureEpub($, book)
    const spine = await spineOf($, epub)
    if (spine.items.length === 0) throw new Error(`${book.title} has no readable chapters.`)
    const stored = await position($)
    let pos: Position = {
      spine: Math.min(Math.max(stored.spine, 0), spine.items.length - 1),
      block: Math.max(0, stored.block),
    }
    let blocks = await blocksOf($, epub, spine.items[pos.spine] ?? '')
    if (blocks.length > 0 && pos.block >= blocks.length) {
      // Kept from an earlier parse with more blocks: the chapter's last page.
      pos.block = previousPageStart(blocks, blocks.length, cfg.pageChars)
    } else if (blocks.length === 0) {
      const found = (await seek($, epub, spine, pos.spine, direction)) ??
        (await seek($, epub, spine, pos.spine, direction > 0 ? -1 : 1))
      if (found) ({ pos, blocks } = found)
    }
    if (blocks.length === 0) throw new Error(`${book.title} has no text this reader can show.`)
    pos.block = Math.min(pos.block, blocks.length - 1)
    await $.store.set('position', pos)
    const n = pageLength(blocks, pos.block, cfg.pageChars)
    const item = spine.items[pos.spine] ?? ''
    const chapterFraction = pos.block / blocks.length
    const isAtStart = pos.block === 0 && !(await seek($, epub, spine, pos.spine, -1))
    const isAtEnd = pos.block + n >= blocks.length && !(await seek($, epub, spine, pos.spine, 1))
    await update($, page, () => ({
      bookTitle: book.title || spine.title,
      author: book.author,
      chapter: spine.labels[item] ?? `Section ${pos.spine + 1} of ${spine.items.length}`,
      text: blocks.slice(pos.block, pos.block + n).join('\n\n'),
      percent: isAtEnd ? 100 : Math.round(((pos.spine + chapterFraction) / spine.items.length) * 100),
      isAtStart,
      isAtEnd,
    }))
    await update($, notice, () => '')
  } catch (err) {
    await update($, notice, () => message(err))
  }
}

const message = (err: unknown) => String(err instanceof Error ? err.message : err)

async function turnPage($: $, direction: 1 | -1): Promise<void> {
  const book = await currentBook($)
  if (!book) return
  try {
    const epub = await ensureEpub($, book)
    const spine = await spineOf($, epub)
    const pos = await position($)
    const blocks = await blocksOf($, epub, spine.items[pos.spine] ?? '')
    if (direction > 0) {
      const end = pos.block + pageLength(blocks, pos.block, cfg.pageChars)
      const next = end < blocks.length ? { spine: pos.spine, block: end } : { spine: pos.spine + 1, block: 0 }
      if (next.spine >= spine.items.length) return
      await $.store.set('position', next)
    } else if (pos.block > 0) {
      await $.store.set('position', { spine: pos.spine, block: previousPageStart(blocks, pos.block, cfg.pageChars) })
    } else if (pos.spine > 0) {
      const prev = await blocksOf($, epub, spine.items[pos.spine - 1] ?? '')
      await $.store.set('position', { spine: pos.spine - 1, block: previousPageStart(prev, prev.length, cfg.pageChars) })
    }
  } catch (err) {
    await update($, notice, () => message(err))
    return
  }
  await loadPage($, direction)
}

async function chooseBook($: $, book: MeanwhileBook): Promise<void> {
  const positions = ((await $.store.get('positions')) ?? {}) as Record<string, Position>
  const prev = await currentBook($)
  if (prev) positions[prev.id] = await position($)
  await $.store.set('positions', positions)
  await $.store.set('book', book)
  await $.store.set('position', positions[book.id] ?? { spine: 0, block: 0 })
  await update($, page, () => null)
  await update($, view, () => 'book')
  await loadPage($)
}

async function nextMove($: $): Promise<void> {
  const i = Number((await $.store.get('moveIndex')) ?? Math.floor(Math.random() * MOVES.length))
  await $.store.set('moveIndex', (i + 1) % MOVES.length)
  await update($, move, () => MOVES[i % MOVES.length] ?? '')
}

// ---------- Pane lifecycle ----------

async function isOpen($: $): Promise<boolean> {
  return (await $.ui.panes()).some((p) => p.id === PANE)
}

async function showFull($: $): Promise<void> {
  // A widget can't be enlarged by a call; reopening seats it docked. The
  // widget may not have drawn yet, so trust our own request as well.
  if ((placement === 'widget' || askedWidget) && (await isOpen($))) await $.ui.close({ id: PANE })
  askedWidget = false
  await $.ui.open({ id: PANE, title: TITLE })
}

async function shrink($: $): Promise<void> {
  if (surface !== 'desktop' || placement === 'widget' || askedWidget || !(await isOpen($))) return
  await $.ui.close({ id: PANE })
  askedWidget = true
  await $.ui.open({ id: PANE, title: TITLE, placement: 'widget' })
}

async function prepare($: $): Promise<void> {
  const count = Number((await $.store.get('count')) ?? 0) + 1
  await $.store.set('count', count)
  const current = await read($, view)
  if (current === 'library') return
  if (cfg.movementEvery > 0 && count % cfg.movementEvery === 0) {
    await nextMove($)
    await update($, view, () => 'move')
  } else {
    await update($, view, () => 'book')
    await loadPage($)
  }
}

export const register: Register = (on, options) => {
  cfg.serverUrl = String(options.serverUrl ?? '').replace(/\/+$/, '')
  cfg.username = String(options.username ?? '')
  cfg.password = String(options.password ?? '')
  cfg.delayMs = Math.max(0, Number(options.delaySeconds ?? 3)) * 1000
  cfg.movementEvery = Math.max(0, Math.floor(Number(options.movementEvery ?? 4)))
  cfg.pageChars = Math.max(300, Number(options.pageChars ?? 1400))
  pending = undefined
  askedWidget = false
  spines.clear()
  chapters.clear()

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'meanwhile',
      description: 'Something to do while Claude works (add "book" to pick a different book)',
    })
    return next(e)
  })

  on('command.run', { command: 'meanwhile' }, async ($, e) => {
    if (PICK.test(e.args)) {
      await update($, view, () => 'library')
      await searchLibrary($, e.args.replace(new RegExp(PICK.source, 'gi'), '').trim())
    } else {
      await update($, view, () => 'book')
      await loadPage($)
    }
    await showFull($)
    return { text: 'Meanwhile opened.' }
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    mainTurn = e.turnId
    pending?.cancel()
    await update($, phase, () => 'working')
    pending = $.clock.after(cfg.delayMs, () => {
      pending = undefined
      void (async () => {
        if ((await read($, phase)) !== 'working') return
        await prepare($)
        await showFull($)
      })().catch((err) => $.ui.log(`meanwhile: ${String(err)}`, { to: 'debug' }))
    })
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId !== undefined || e.turnId !== mainTurn) return next(e)
    pending?.cancel()
    pending = undefined
    await update($, phase, () => 'done')
    await shrink($).catch(() => undefined)
    return next(e)
  })

  on('ui.close', { id: PANE }, async ($, e, next) => {
    if (e.origin.kind === 'person') await update($, phase, () => 'idle')
    return next(e)
  }).catch(($, e, next) => next(e))

  // ---------- Drawing ----------

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Markdown, Input } = $.ui.resolve(e)
    // Only the desktop shrinks the pane to a widget: other surfaces' draws
    // say nothing about it.
    if (e.surface === 'desktop') {
      surface = 'desktop'
      placement = e.props.placement
      if (placement !== 'widget') askedWidget = false
    }
    const [v, ph, pg, mv, note, found, q] = await Promise.all([
      read($, view), read($, phase), read($, page), read($, move),
      read($, notice), read($, results), read($, query),
    ])

    if (e.props.placement === 'widget') {
      const glance = v === 'move' ? mv.replace(/\*\*/g, '').split('.')[0] : pg ? `${pg.bookTitle} · ${pg.percent}%` : 'Meanwhile'
      return (
        <Box flexDirection="column">
          <Text bold>{ph === 'done' ? '✓ Claude is done' : 'Claude is working…'}</Text>
          <Text dimColor>{glance ?? ''}</Text>
        </Box>
      )
    }

    const banner = ph === 'done' && (
      <Box flexDirection="row" gap={1}>
        <Text color="success">✓ Claude is done.</Text>
        <Button key="finish" plain onPress={() => $.ui.close({ id: PANE })}>Back to Claude</Button>
      </Box>
    )
    const status = note ? <Text dimColor>{note}</Text> : null

    if (v === 'move') {
      return (
        <Box flexDirection="column" gap={1}>
          {banner}
          <Text bold>Movement break</Text>
          <Markdown text={mv} />
          <Box flexDirection="row" gap={1}>
            <Button key="move-done" variant="primary"
              onPress={async () => { await update($, view, () => 'book'); await loadPage($) }}>
              Done — back to my book
            </Button>
            <Button key="move-another" onPress={() => nextMove($)}>Another</Button>
          </Box>
        </Box>
      )
    }

    if (v === 'library') {
      return (
        <Box flexDirection="column" gap={1}>
          {banner}
          <Text bold>Pick a book</Text>
          <Input key="search" placeholder="Search your library" value={q} submitLabel="Search"
            onSubmit={async (value) => { await update($, query, () => value); await searchLibrary($, value) }} />
          {status}
          {found.map((b) => (
            <Button key={`book:${b.id}`} plain onPress={() => chooseBook($, b)}>
              {b.title} <Text dimColor>{b.author}</Text>
            </Button>
          ))}
          {pg && <Button key="cancel" plain onPress={() => update($, view, () => 'book')}>‹ Back to {pg.bookTitle}</Button>}
        </Box>
      )
    }

    return (
      <Box flexDirection="column" gap={1}>
        {banner}
        {pg && (
          <Box flexDirection="column">
            <Text bold>{pg.bookTitle}</Text>
            <Text dimColor>{pg.chapter} · {pg.percent}%</Text>
          </Box>
        )}
        {status}
        {pg && <Markdown text={pg.text} />}
        <Box flexDirection="row" gap={1}>
          {pg && !pg.isAtStart && <Button key="prev" onPress={() => turnPage($, -1)}>‹ Back</Button>}
          {pg && !pg.isAtEnd && <Button key="next" variant="primary" onPress={() => turnPage($, 1)}>Next page ›</Button>}
          {pg?.isAtEnd && <Text dimColor>The end.</Text>}
          {!pg && <Button key="retry" onPress={() => loadPage($)}>Try again</Button>}
          <Button key="stand" plain onPress={async () => { await nextMove($); await update($, view, () => 'move') }}>
            Stand up instead
          </Button>
          <Button key="library" plain
            onPress={async () => { await update($, view, () => 'library'); await searchLibrary($, await read($, query)) }}>
            Change book
          </Button>
        </Box>
      </Box>
    )
  })
}

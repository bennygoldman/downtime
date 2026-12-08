import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

const PANE = {
  plugin: 'meanwhile',
  component: 'Pane',
  requestId: 'meanwhile',
  props: {
    title: 'Meanwhile',
    isFocused: false,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 30 },
    view: {},
  },
} as const

type Opened = { id: string; placement?: string }

/** Stands in for the engine's pane calls and records what the mod asked. */
function panes(on: On) {
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  const opened: Opened[] = []
  const closed: string[] = []
  let open = new Set<string>()
  on('ui.open', (_, e) => {
    opened.push({ id: e.id, placement: e.placement })
    open.add(e.id)
    return { value: { isPlaced: true } }
  })
  on('ui.close', (_, e) => {
    closed.push(e.id)
    open.delete(e.id)
    return { value: undefined }
  })
  on('ui.panes', () => ({
    value: [...open].map((id) => ({ id, title: 'Meanwhile', isShown: true, isFocused: false, isPlaced: true })),
  }))
  return { opened, closed, reset: () => { open = new Set() } }
}

test('a quick turn never opens the pane', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  const ui = panes(on)

  await $.turn.start({ text: 'hi', turnId: 't1' })
  await clock.advance(1000)
  await $.turn.complete({ answer: 'ok', durationMs: 1000, isAborted: false, turnId: 't1', reason: 'answer' })
  await clock.advance(10_000)

  expect(ui.opened.length).toBe(0)
})

test('a long turn opens the pane, and its end shrinks it to a widget on desktop', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on, { count: 0 })
  const ui = panes(on)

  await $.turn.start({ text: 'refactor everything', turnId: 't2' })
  await clock.advance(3500)
  expect(ui.opened).toEqual([{ id: 'meanwhile', placement: undefined }])

  // The desktop draws it docked; with no book chosen it offers the library.
  const drawn = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await drawn.find({ type: 'Text', text: 'Pick a book' })).toBeDefined()
  expect(await drawn.find({ type: 'Text', text: /Calibre-Web URL/ })).toBeDefined()
  await drawn.unmount()

  await $.turn.complete({ answer: 'done', durationMs: 60_000, isAborted: false, turnId: 't2', reason: 'answer' })
  expect(ui.closed).toEqual(['meanwhile'])
  expect(ui.opened.at(-1)).toEqual({ id: 'meanwhile', placement: 'widget' })

  const widget = await $.ui.mount({ ...PANE, surface: 'desktop', props: { ...PANE.props, placement: 'widget' } })
  expect(await widget.find({ type: 'Text', text: '✓ Claude is done' })).toBeDefined()
  await widget.unmount()
})

test('every Nth pane is a movement break, and "done" goes back to the book', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on, { count: 3, moveIndex: 2, book: undefined })
  panes(on)

  await $.turn.start({ text: 'go', turnId: 't3' })
  await clock.advance(3500)

  for (const surface of ['terminal', 'desktop'] as const) {
    const drawn = await $.ui.mount({ ...PANE, surface })
    expect(await drawn.find({ type: 'Text', text: 'Movement break' })).toBeDefined()
    await drawn.unmount()
  }

  const drawn = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await drawn.press({ key: 'move-another' })
  await drawn.press({ key: 'move-done' })
  // No book chosen yet, so "back to my book" lands in the library.
  expect(await drawn.find({ type: 'Text', text: 'Pick a book' })).toBeDefined()
  await drawn.unmount()
})

test('a subagent turn does not open the pane', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  const ui = panes(on)

  await $.turn.start({ text: 'sub', turnId: 's1', agentId: 'a1' })
  await clock.advance(10_000)

  expect(ui.opened.length).toBe(0)
})

// A small book as unzip would hand it back, member by member.
const FILES: Record<string, string> = {
  'META-INF/container.xml': '<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>',
  'OEBPS/content.opf': `<package><metadata><dc:title>Test Book</dc:title></metadata><manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="cover" href="cover.xhtml" media-type="application/xhtml+xml"/>
    <item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/>
    <item id="c2" href="c2.xhtml" media-type="application/xhtml+xml"/></manifest>
    <spine><itemref idref="cover"/><itemref idref="c1"/><itemref idref="c2"/></spine></package>`,
  'OEBPS/nav.xhtml': '<nav><a href="c1.xhtml">One</a><a href="c2.xhtml">Two</a></nav>',
  'OEBPS/cover.xhtml': '<body><img src="c.jpg"/></body>',
  'OEBPS/c1.xhtml': `<body><h1>One</h1>${'<p>First chapter words. </p>'.repeat(3)}</body>`,
  'OEBPS/c2.xhtml': '<body><p>Second chapter begins.</p></body>',
}

test('reading: the page skips the cover, Next moves on and the place is kept', async ($, on) => {
  const clock = mock.clock(on)
  // A store of our own, so the test can read back what the mod kept.
  const saved: Record<string, unknown> = {
    count: 0,
    book: { id: '7', title: 'Test Book', author: 'A. Writer', epubUrl: 'https://books.test/opds/download/7/epub/' },
  }
  on('store.get', (_, e) => ({ value: saved[e.key] }))
  on('store.set', (_, e) => { saved[e.key] = e.value; return { value: undefined } })
  panes(on)
  on('fs.exists', () => ({ value: true }))
  on('process.run', (_, e) => {
    const ran = (exitCode: number, stdout: string, stderr = '') =>
      ({ value: { exitCode, stdout, stderr, isStdoutTruncated: false, isStderrTruncated: false } })
    if (e.argv[0] === 'sh') return ran(0, '/cache/meanwhile')
    const name = e.argv[3] ?? ''
    const text = FILES[name]
    return text === undefined ? ran(11, '', `no ${name}`) : ran(0, text)
  })

  await $.turn.start({ text: 'go', turnId: 't4' })
  await clock.advance(3500)

  const drawn = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await drawn.find({ type: 'Text', text: 'Test Book' })).toBeDefined()
  expect(await drawn.find({ type: 'Text', text: /^One · / })).toBeDefined()
  expect((await drawn.find({ type: 'Markdown' }))?.text).toContain('First chapter words.')

  await drawn.press({ key: 'next' })
  expect((await drawn.find({ type: 'Markdown' }))?.text).toContain('Second chapter begins.')
  expect(saved.position).toEqual({ spine: 2, block: 0 })

  await drawn.press({ key: 'prev' })
  expect((await drawn.find({ type: 'Markdown' }))?.text).toContain('First chapter words.')
  await drawn.unmount()
})

/** Serves FILES through a mocked unzip, and a store the test can read back. */
function book(
  on: On, saved: Record<string, unknown>, cached: () => boolean = () => true,
  files: Record<string, string> = FILES,
) {
  on('store.get', (_, e) => ({ value: saved[e.key] }))
  on('store.set', (_, e) => { saved[e.key] = e.value; return { value: undefined } })
  on('fs.exists', () => ({ value: cached() }))
  on('process.run', (_, e) => {
    const ran = (exitCode: number, stdout: string, stderr = '') =>
      ({ value: { exitCode, stdout, stderr, isStdoutTruncated: false, isStderrTruncated: false } })
    if (e.argv[0] === 'sh') return ran(0, '/cache/meanwhile')
    if (e.argv[0] === 'curl') return ran(22, '', 'curl: (22) The requested URL returned error: 404')
    const name = e.argv[3] ?? ''
    const text = files[name]
    return text === undefined ? ran(11, '', `no ${name}`) : ran(0, text)
  })
}

const TEST_BOOK = { id: '7', title: 'Test Book', author: 'A. Writer', epubUrl: 'https://books.test/opds/download/7/epub/' }

test('Back from the first page stays on it instead of opening the empty cover', async ($, on) => {
  const clock = mock.clock(on)
  const saved: Record<string, unknown> = { count: 0, book: TEST_BOOK, position: { spine: 2, block: 0 } }
  book(on, saved)
  panes(on)

  await $.turn.start({ text: 'go', turnId: 't5' })
  await clock.advance(3500)

  const drawn = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await drawn.find({ type: 'Markdown' }))?.text).toContain('Second chapter begins.')
  // The last page: no Next, and the book says so.
  expect(await drawn.find({ key: 'next' })).toBeUndefined()
  expect(await drawn.find({ type: 'Text', text: 'The end.' })).toBeDefined()

  await drawn.press({ key: 'prev' })
  expect((await drawn.find({ type: 'Markdown' }))?.text).toContain('First chapter words.')
  expect(saved.position).toEqual({ spine: 1, block: 0 })
  // The first page with text: no Back, since the cover before it is empty.
  expect(await drawn.find({ key: 'prev' })).toBeUndefined()
  expect(await drawn.find({ key: 'next' })).toBeDefined()
  await drawn.unmount()
})

test('a stored position on the empty cover opens the first page with text', async ($, on) => {
  const clock = mock.clock(on)
  const saved: Record<string, unknown> = { count: 0, book: TEST_BOOK, position: { spine: 0, block: 0 } }
  book(on, saved)
  panes(on)

  await $.turn.start({ text: 'go', turnId: 't6' })
  await clock.advance(3500)

  const drawn = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await drawn.find({ type: 'Markdown' }))?.text).toContain('First chapter words.')
  expect(saved.position).toEqual({ spine: 1, block: 0 })
  await drawn.unmount()
})

test('a page turn that fails says why in the pane', async ($, on) => {
  const clock = mock.clock(on)
  const saved: Record<string, unknown> = { count: 0, book: TEST_BOOK, position: { spine: 1, block: 0 } }
  let cached = true
  book(on, saved, () => cached)
  panes(on)

  await $.turn.start({ text: 'go', turnId: 't7' })
  await clock.advance(3500)

  const drawn = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await drawn.find({ type: 'Markdown' }))?.text).toContain('First chapter words.')
  // The cached EPUB is cleared, and downloading it again fails.
  cached = false
  await drawn.press({ key: 'next' })
  expect(await drawn.find({ type: 'Text', text: /download failed: curl: \(22\)/ })).toBeDefined()
  expect((await drawn.find({ type: 'Markdown' }))?.text).toContain('First chapter words.')
  await drawn.unmount()
})

test('/meanwhile opens the book picker only for whole words', async ($, on) => {
  const saved: Record<string, unknown> = { count: 0, book: TEST_BOOK, position: { spine: 1, block: 0 } }
  book(on, saved)
  panes(on)

  const cases = [
    ['pickles', 'book'], ['bookish', 'book'], ['book le guin', 'library'], ['books', 'library'], ['', 'book'],
  ] as const
  for (const [args, expected] of cases) {
    await $.command.run({ command: 'meanwhile', args, origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 160 } })
    const drawn = await $.ui.mount({ ...PANE, surface: 'desktop' })
    const picker = await drawn.find({ type: 'Text', text: 'Pick a book' })
    if (expected === 'library') expect(picker).toBeDefined()
    else expect(picker).toBeUndefined()
    await drawn.unmount()
  }
})

test('/meanwhile right after Claude finishes enlarges the widget even before it draws', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on, { count: 0 })
  const ui = panes(on)

  await $.turn.start({ text: 'go', turnId: 't8' })
  await clock.advance(3500)
  const drawn = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await drawn.unmount()
  await $.turn.complete({ answer: 'done', durationMs: 60_000, isAborted: false, turnId: 't8', reason: 'answer' })
  expect(ui.opened.at(-1)).toEqual({ id: 'meanwhile', placement: 'widget' })

  // No widget draw yet: the mod last saw the pane docked.
  await $.command.run({ command: 'meanwhile', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 160 } })
  expect(ui.closed).toEqual(['meanwhile', 'meanwhile'])
  expect(ui.opened.at(-1)).toEqual({ id: 'meanwhile', placement: undefined })
})

test('a chapter missing from the archive does not stop the page before it', async ($, on) => {
  const clock = mock.clock(on)
  const saved: Record<string, unknown> = { count: 0, book: TEST_BOOK, position: { spine: 2, block: 0 } }
  const files = {
    ...FILES,
    'OEBPS/content.opf': (FILES['OEBPS/content.opf'] ?? '')
      .replace('</manifest>', '<item id="c3" href="c3.xhtml" media-type="application/xhtml+xml"/></manifest>')
      .replace('</spine>', '<itemref idref="c3"/></spine>'),
  }
  book(on, saved, () => true, files)
  panes(on)

  await $.turn.start({ text: 'go', turnId: 't9' })
  await clock.advance(3500)

  const drawn = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await drawn.find({ type: 'Markdown' }))?.text).toContain('Second chapter begins.')
  expect(await drawn.find({ type: 'Text', text: /unzip/ })).toBeUndefined()
  await drawn.unmount()
})

test('a book that failed to open can be tried again', async ($, on) => {
  const clock = mock.clock(on)
  const saved: Record<string, unknown> = { count: 0, book: TEST_BOOK, position: { spine: 1, block: 0 } }
  let cached = false
  book(on, saved, () => cached)
  panes(on)

  await $.turn.start({ text: 'go', turnId: 't10' })
  await clock.advance(3500)

  const drawn = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await drawn.find({ type: 'Text', text: /download failed/ })).toBeDefined()
  cached = true
  await drawn.press({ key: 'retry' })
  expect((await drawn.find({ type: 'Markdown' }))?.text).toContain('First chapter words.')
  expect(await drawn.find({ key: 'retry' })).toBeUndefined()
  await drawn.unmount()
})

test('a saved place past the end of its chapter opens that chapter\'s last page', async ($, on) => {
  const clock = mock.clock(on)
  const saved: Record<string, unknown> = { count: 0, book: TEST_BOOK, position: { spine: 1, block: 99 } }
  book(on, saved)
  panes(on)

  await $.turn.start({ text: 'go', turnId: 't11' })
  await clock.advance(3500)

  const drawn = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await drawn.find({ type: 'Markdown' }))?.text).toContain('First chapter words.')
  expect((saved.position as { spine: number }).spine).toBe(1)
  await drawn.unmount()
})

test('a second turn ending before the widget draws does not reopen it', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on, { count: 0 })
  const ui = panes(on)

  await $.turn.start({ text: 'go', turnId: 't12' })
  await clock.advance(3500)
  const drawn = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await drawn.unmount()
  await $.turn.complete({ answer: 'a', durationMs: 9000, isAborted: false, turnId: 't12', reason: 'answer' })

  await $.turn.start({ text: 'quick', turnId: 't13' })
  await clock.advance(500)
  await $.turn.complete({ answer: 'b', durationMs: 500, isAborted: false, turnId: 't13', reason: 'answer' })

  expect(ui.opened.filter((o) => o.placement === 'widget').length).toBe(1)
  expect(ui.closed).toEqual(['meanwhile'])
})

test('a terminal draw does not hide the desktop widget from /meanwhile', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on, { count: 0 })
  const ui = panes(on)

  await $.turn.start({ text: 'go', turnId: 't14' })
  await clock.advance(3500)
  const desk = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await desk.unmount()
  await $.turn.complete({ answer: 'a', durationMs: 9000, isAborted: false, turnId: 't14', reason: 'answer' })
  const widget = await $.ui.mount({ ...PANE, surface: 'desktop', props: { ...PANE.props, placement: 'widget' } })
  await widget.unmount()

  const term = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await term.unmount()

  await $.command.run({ command: 'meanwhile', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 160 } })
  expect(ui.closed).toEqual(['meanwhile', 'meanwhile'])
  expect(ui.opened.at(-1)).toEqual({ id: 'meanwhile', placement: undefined })
})

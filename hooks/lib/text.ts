// Pure text helpers: XML/XHTML scraping without a DOM, and paging.

const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'",
  nbsp: ' ', ensp: ' ', emsp: ' ', thinsp: ' ',
  shy: '', zwnj: '', zwj: '', lrm: '', rlm: '',
  mdash: '—', ndash: '–', minus: '−', hellip: '…', bull: '•', middot: '·',
  lsquo: '‘', rsquo: '’', sbquo: '‚', ldquo: '“', rdquo: '”', bdquo: '„',
  laquo: '«', raquo: '»', lsaquo: '‹', rsaquo: '›', prime: '′', Prime: '″',
  dagger: '†', Dagger: '‡', sect: '§', para: '¶', deg: '°', times: '×', divide: '÷',
  copy: '©', reg: '®', trade: '™', cent: '¢', pound: '£', euro: '€', yen: '¥',
  frac14: '¼', frac12: '½', frac34: '¾', sup1: '¹', sup2: '²', sup3: '³',
  iexcl: '¡', iquest: '¿', szlig: 'ß', aelig: 'æ', AElig: 'Æ', oelig: 'œ', OElig: 'Œ',
  oslash: 'ø', Oslash: 'Ø', eth: 'ð', ETH: 'Ð', thorn: 'þ', THORN: 'Þ',
}

// Accented letters (&eacute; &Ouml; &ccedil; …) built from letter + mark.
const MARKS: Record<string, string> = {
  acute: '\u0301', grave: '\u0300', circ: '\u0302', uml: '\u0308',
  tilde: '\u0303', ring: '\u030a', cedil: '\u0327', caron: '\u030c',
}

function named(name: string): string | undefined {
  const known = ENTITIES[name] ?? ENTITIES[name.toLowerCase()]
  if (known !== undefined) return known
  const m = /^([a-z])(acute|grave|circ|uml|tilde|ring|cedil|caron)$/i.exec(name)
  const mark = m && MARKS[(m[2] ?? '').toLowerCase()]
  return m && mark ? `${m[1]}${mark}`.normalize('NFC') : undefined
}

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (whole, code: string) => {
    if (code[0] === '#') {
      const n = code[1] === 'x' || code[1] === 'X'
        ? parseInt(code.slice(2), 16)
        : parseInt(code.slice(1), 10)
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ''
    }
    return named(code) ?? whole
  })
}

/** The attribute `name` of the first tag in `tag`, decoded. */
export function attr(tag: string, name: string): string | undefined {
  const m = new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i').exec(tag)
  const v = m?.[2] ?? m?.[3]
  return v === undefined ? undefined : decodeEntities(v)
}

/** Every opening tag named `name` (namespace prefix ignored). */
export function tags(xml: string, name: string): string[] {
  return xml.match(new RegExp(`<(?:[\\w-]+:)?${name}\\b[^>]*>`, 'gi')) ?? []
}

/** The inner text of the first element named `name`, tags stripped. */
export function inner(xml: string, name: string): string | undefined {
  const m = new RegExp(
    `<(?:[\\w-]+:)?${name}\\b[^>]*>([\\s\\S]*?)</(?:[\\w-]+:)?${name}>`, 'i',
  ).exec(xml)
  return m?.[1] === undefined ? undefined : clean(m[1])
}

function clean(s: string): string {
  return decodeEntities(s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]+>/g, ''))
    .replace(/\s+/g, ' ')
    .trim()
}

/** Inline XHTML → Markdown: emphasis kept, everything else flattened. */
function inline(html: string): string {
  return decodeEntities(
    html
      .replace(/<br\s*\/?>/gi, '  \n')
      .replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, __, t: string) => wrap(t, '*'))
      .replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, __, t: string) => wrap(t, '**'))
      .replace(/<[^>]+>/g, ''),
  )
    .replace(/[ \t\r\n]+/g, (ws) => (ws.includes('  \n') ? '  \n' : ' '))
    .trim()
}

function wrap(t: string, mark: string): string {
  const s = t.replace(/<[^>]+>/g, '').trim()
  return s ? `${mark}${s}${mark}` : ''
}

/**
 * A chapter's XHTML as Markdown blocks (headings, paragraphs, quotes),
 * one string per block, empty ones dropped.
 */
export function xhtmlToBlocks(xhtml: string): string[] {
  const body = /<body\b[^>]*>([\s\S]*)<\/body>/i.exec(xhtml)?.[1] ?? xhtml
  const stripped = body
    .replace(/<(script|style|svg|head)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
  const blocks: string[] = []
  const re = /<(h[1-6]|p|blockquote|li|pre|div)\b[^>]*>([\s\S]*?)<\/\1>/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(stripped)) !== null) {
    const name = (m[1] ?? '').toLowerCase()
    let content = m[2] ?? ''
    // A div that holds paragraphs is a wrapper: descend into it.
    if (name === 'div' && /<(p|h[1-6]|div|blockquote)\b/i.test(content)) {
      re.lastIndex = m.index + m[0].indexOf('>') + 1
      continue
    }
    if (name === 'blockquote' && /<p\b/i.test(content)) {
      content = content.replace(/<\/p>\s*<p\b[^>]*>/gi, '<br/>')
    }
    const text = inline(content)
    if (!text) continue
    if (name[0] === 'h') blocks.push(`### ${text.replace(/\*+/g, '').replace(/\s*\n\s*/g, ' ')}`)
    else if (name === 'blockquote') blocks.push(text.split('\n').map((l) => `> ${l}`).join('\n'))
    else if (name === 'li') blocks.push(`- ${text}`)
    else blocks.push(text)
  }
  if (blocks.length === 0) {
    const flat = inline(stripped)
    if (flat) blocks.push(flat)
  }
  return blocks
}

/** How many blocks from `start` fit in `budget` characters (at least one). */
export function pageLength(blocks: readonly string[], start: number, budget: number): number {
  let used = 0
  let n = 0
  for (let i = start; i < blocks.length; i++) {
    const len = (blocks[i] ?? '').length
    if (n > 0 && used + len > budget) break
    used += len
    n++
  }
  return Math.max(1, n)
}

/** The start of the page before the one starting at `start`. */
export function previousPageStart(blocks: readonly string[], start: number, budget: number): number {
  let used = 0
  let i = start
  while (i > 0) {
    const len = (blocks[i - 1] ?? '').length
    if (i < start && used + len > budget) break
    used += len
    i--
  }
  return i
}

/** RFC 4648 base64 of a UTF-8 string, for a Basic auth header. */
export function base64(s: string): string {
  const bytes = new TextEncoder().encode(s)
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] ?? 0
    const b = bytes[i + 1]
    const c = bytes[i + 2]
    out += A[a >> 2]
    out += A[((a & 3) << 4) | ((b ?? 0) >> 4)]
    out += b === undefined ? '=' : A[((b & 15) << 2) | ((c ?? 0) >> 6)]
    out += c === undefined ? '=' : A[c & 63]
  }
  return out
}

/** Joins a relative href onto the directory of `base` (a zip path). */
export function resolvePath(baseDir: string, href: string): string {
  const parts = (baseDir ? `${baseDir}/${href}` : href).split('/')
  const out: string[] = []
  for (const p of parts) {
    if (p === '..') out.pop()
    else if (p !== '.' && p !== '') out.push(p)
  }
  return out.join('/')
}

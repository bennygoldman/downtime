// Calibre-Web's OPDS feed: pure parsing of an Atom feed into book refs.
import type { MeanwhileBook as BookRef } from '../../types'
import { attr, inner, tags } from './text'

export type { BookRef }

/** Parses an OPDS acquisition feed; entries without an EPUB are dropped. */
export function parseFeed(xml: string, baseUrl: string): BookRef[] {
  const entries = xml.match(/<entry\b[\s\S]*?<\/entry>/gi) ?? []
  const books: BookRef[] = []
  for (const entry of entries) {
    const links = tags(entry, 'link')
    const epub = links.find(
      (l) => (attr(l, 'type') ?? '').includes('epub') &&
        (attr(l, 'rel') ?? '').includes('acquisition'),
    ) ?? links.find((l) => /\/download\/\d+\/epub/i.test(attr(l, 'href') ?? ''))
    const href = epub && attr(epub, 'href')
    if (!href) continue
    const id = /\/download\/(\d+)\//.exec(href)?.[1] ??
      inner(entry, 'id')?.replace(/^.*[:/]/, '') ?? href
    books.push({
      id,
      title: inner(entry, 'title') ?? 'Untitled',
      author: inner(/<author\b[\s\S]*?<\/author>/i.exec(entry)?.[0] ?? '', 'name') ?? '',
      epubUrl: new URL(href, baseUrl).toString(),
    })
  }
  return books
}

// EPUB structure, parsed from the text unzip hands back. Pure.
import { attr, inner, resolvePath, tags } from './text'

export type Spine = {
  title: string
  /** Zip paths of the reading order's documents. */
  items: string[]
  /** A label per item where the table of contents names one. */
  labels: Record<string, string>
}

/** The OPF's zip path from META-INF/container.xml. */
export function rootfilePath(containerXml: string): string | undefined {
  const tag = tags(containerXml, 'rootfile')[0]
  return tag ? attr(tag, 'full-path') : undefined
}

/** Reading order from the OPF; `opfPath` places relative hrefs. */
export function parseOpf(opf: string, opfPath: string): Spine {
  const dir = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/')) : ''
  const manifest = new Map<string, { href: string; type: string }>()
  for (const item of tags(opf, 'item')) {
    const id = attr(item, 'id')
    const href = attr(item, 'href')
    if (id && href) {
      manifest.set(id, {
        href: resolvePath(dir, decodeURIComponent(href)),
        type: attr(item, 'media-type') ?? '',
      })
    }
  }
  const items: string[] = []
  for (const ref of tags(opf, 'itemref')) {
    if (attr(ref, 'linear') === 'no') continue
    const entry = manifest.get(attr(ref, 'idref') ?? '')
    if (entry && /html/.test(entry.type)) items.push(entry.href)
  }
  return { title: inner(opf, 'title') ?? 'Untitled', items, labels: {} }
}

/** The manifest path of the table of contents (EPUB 3 nav, else NCX). */
export function tocPath(opf: string, opfPath: string): { path: string; kind: 'nav' | 'ncx' } | undefined {
  const dir = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/')) : ''
  for (const item of tags(opf, 'item')) {
    const href = attr(item, 'href')
    if (!href) continue
    if ((attr(item, 'properties') ?? '').split(/\s+/).includes('nav')) {
      return { path: resolvePath(dir, decodeURIComponent(href)), kind: 'nav' }
    }
  }
  for (const item of tags(opf, 'item')) {
    const href = attr(item, 'href')
    if (href && attr(item, 'media-type') === 'application/x-dtbncx+xml') {
      return { path: resolvePath(dir, decodeURIComponent(href)), kind: 'ncx' }
    }
  }
  return undefined
}

/** Chapter labels keyed by zip path, from a nav document or an NCX. */
export function parseToc(toc: string, tocZipPath: string, kind: 'nav' | 'ncx'): Record<string, string> {
  const dir = tocZipPath.includes('/') ? tocZipPath.slice(0, tocZipPath.lastIndexOf('/')) : ''
  const labels: Record<string, string> = {}
  if (kind === 'ncx') {
    const points = toc.match(/<navPoint\b[\s\S]*?<content\b[^>]*>/gi) ?? []
    for (const p of points) {
      const label = inner(p, 'text')
      const src = attr(tags(p, 'content')[0] ?? '', 'src')
      if (label && src) {
        const path = resolvePath(dir, decodeURIComponent(src.split('#')[0] ?? ''))
        labels[path] ??= label
      }
    }
  } else {
    const anchors = toc.match(/<a\b[^>]*>[\s\S]*?<\/a>/gi) ?? []
    for (const a of anchors) {
      const href = attr(a, 'href')
      const label = inner(a, 'a')
      if (href && label) {
        const path = resolvePath(dir, decodeURIComponent(href.split('#')[0] ?? ''))
        labels[path] ??= label
      }
    }
  }
  return labels
}

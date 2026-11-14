export type DowntimeBook = {
  id: string
  title: string
  author: string
  /** Absolute URL of the EPUB download. */
  epubUrl: string
}

/** One page of the current book, ready to draw. */
export type DowntimePage = {
  bookTitle: string
  author: string
  chapter: string
  text: string
  /** Percent through the book, by chapter and block. */
  percent: number
  isAtStart: boolean
  isAtEnd: boolean
}

export type DowntimeView = 'book' | 'move' | 'library'
export type DowntimePhase = 'idle' | 'working' | 'done'

declare module 'claude-code' {
  interface PluginState {
    downtime: {
      view: DowntimeView
      phase: DowntimePhase
      page: DowntimePage | null
      move: string
      notice: string
      results: DowntimeBook[]
      query: string
    }
  }
}

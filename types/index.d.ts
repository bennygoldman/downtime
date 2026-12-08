export type MeanwhileBook = {
  id: string
  title: string
  author: string
  /** Absolute URL of the EPUB download. */
  epubUrl: string
}

/** One page of the current book, ready to draw. */
export type MeanwhilePage = {
  bookTitle: string
  author: string
  chapter: string
  text: string
  /** Percent through the book, by chapter and block. */
  percent: number
  isAtStart: boolean
  isAtEnd: boolean
}

export type MeanwhileView = 'book' | 'move' | 'library'
export type MeanwhilePhase = 'idle' | 'working' | 'done'

declare module 'claude-code' {
  interface PluginState {
    meanwhile: {
      view: MeanwhileView
      phase: MeanwhilePhase
      page: MeanwhilePage | null
      move: string
      notice: string
      results: MeanwhileBook[]
      query: string
    }
  }
}

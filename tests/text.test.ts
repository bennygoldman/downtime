import { expect, test } from 'claude-code/testing'

import { decodeEntities } from '../hooks/lib/text'

test('entities: named, accented, invisible and numeric', async () => {
  expect(decodeEntities('caf&eacute; &Ouml;l &ccedil;a')).toBe('café Öl ça')
  expect(decodeEntities('co&shy;operate')).toBe('cooperate')
  expect(decodeEntities('&laquo;oui&raquo; &frac12; &#8212; &#x2019;')).toBe('«oui» ½ — ’')
  expect(decodeEntities('&AElig;&aelig; &amp;amp;')).toBe('Ææ &amp;')
  expect(decodeEntities('&bogus; stays')).toBe('&bogus; stays')
})

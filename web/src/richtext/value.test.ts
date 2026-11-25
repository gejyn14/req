import { describe, expect, it } from 'vitest'
import { allowedHref, allowedSchemeless, attachmentIdOf, docOf, EMPTY_DOC, fromPlain, replaceInDoc, richValue, sameDoc, textOf, type RichNode } from './value'

const t = (text: string, marks?: RichNode['marks']): RichNode => (marks ? { type: 'text', text, marks } : { type: 'text', text })
const p = (...content: RichNode[]): RichNode => ({ type: 'paragraph', content })
const doc = (...content: RichNode[]): RichNode => ({ type: 'doc', content })

describe('rich values', () => {
  it('the text of a rich value, of plain text, of nothing', () => {
    expect(textOf(richValue(doc(p(t('본문')))))).toBe('본문')
    expect(textOf('붙여넣은 글')).toBe('붙여넣은 글')
    expect(textOf(null)).toBe('')
    expect(textOf({ doc: 1 })).toBe('')
  })

  it('plain text becomes a paragraph per line, and back', () => {
    expect(fromPlain('첫 줄\n\n셋째 줄')).toEqual(doc(p(t('첫 줄')), { type: 'paragraph' }, p(t('셋째 줄'))))
    expect(richValue(fromPlain('첫 줄\n\n셋째 줄')).text).toBe('첫 줄\n\n셋째 줄')
    expect(docOf('한 줄')).toEqual(doc(p(t('한 줄'))))
    expect(docOf('')).toBeNull()
  })

  it('a replace changes the text inside each text node and keeps marks and the rest', () => {
    const bold = [{ type: 'bold' }]
    const before = doc(p(t('증거금 '), t('증거금', bold), t(' 한도')), { type: 'image', attrs: { src: 'attachment:7' } })
    const after = replaceInDoc(before, /증거금/g, '위탁증거금')
    expect(after).toEqual(doc(p(t('위탁증거금 '), t('위탁증거금', bold), t(' 한도')), { type: 'image', attrs: { src: 'attachment:7' } }))
    expect(replaceInDoc(before, /없는 말/g, 'x')).toBe(before)
  })

  it('a replace that empties a text node drops the node', () => {
    expect(replaceInDoc(doc(p(t('지울 말'), t('남김', [{ type: 'italic' }]))), /지울 말/g, '')).toEqual(doc(p(t('남김', [{ type: 'italic' }]))))
  })

  it('documents are the same whatever order their keys come in, and no body is an empty one', () => {
    expect(sameDoc({ type: 'heading', attrs: { level: 2 } }, { attrs: { level: 2 }, type: 'heading' })).toBe(true)
    expect(sameDoc(doc(p(t('a'))), doc(p(t('b'))))).toBe(false)
    expect(sameDoc(null, EMPTY_DOC)).toBe(true)
  })

  it('an image source names an attachment', () => {
    expect(attachmentIdOf('attachment:42')).toBe(42)
    expect(attachmentIdOf('/api/attachments/42')).toBeNull()
    expect(attachmentIdOf('attachment:0')).toBeNull()
  })

  it('an address without a scheme links when https:// in front of it would', () => {
    const samples = ['example.com', 'intra.local/a?b=1', '', 'ftp://x', 'file:/etc', 'mailto:a@b', 'a\u2028b', 'a\u0007b', 'x'.repeat(2040), 'x'.repeat(2041)]
    for (const s of samples) {
      expect(allowedSchemeless(s), JSON.stringify(s).slice(0, 20)).toBe(!/^[a-z][a-z0-9+.-]*:/i.test(s) && allowedHref(`https://${s}`))
    }
  })
})

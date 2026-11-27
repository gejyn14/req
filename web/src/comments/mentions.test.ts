import { describe, expect, it } from 'vitest'
import { insertMention, itemToken, mentionQuery, mentionToken, segments, toBody, toShown } from './mentions'

describe('mentions', () => {
  it('splits a body into text and mention segments, by user id only', () => {
    expect(segments('@[김민준](user:12) 확인 부탁')).toEqual([{ userId: 12 }, { text: ' 확인 부탁' }])
    expect(segments('앞 @[옛 이름](user:3)와 @[x](user:4)')).toEqual([{ text: '앞 ' }, { userId: 3 }, { text: '와 ' }, { userId: 4 }])
    expect(segments('토큰 아님 @[a](user:) [b](user:5) <b>굵게</b>')).toEqual([{ text: '토큰 아님 @[a](user:) [b](user:5) <b>굵게</b>' }])
    expect(segments('')).toEqual([])
  })

  it('an item token is a segment of its own, with what the writer saw', () => {
    expect(segments('#[SCR-1 로그인 화면](item:5) 확인 @[김](user:3)')).toEqual([
      { itemId: 5, label: 'SCR-1 로그인 화면' }, { text: ' 확인 ' }, { userId: 3 },
    ])
    expect(itemToken(5, 'SCR-1 [로그인] (화면)\n')).toBe('#[SCR-1 로그인 화면](item:5)')
    expect(segments('#[a](item:) #[b](user:2)')).toEqual([{ text: '#[a](item:) #[b](user:2)' }])
  })

  it('a token carries a cleaned name, so brackets or line breaks in a name cannot break it', () => {
    expect(mentionToken(7, '김민준')).toBe('@[김민준](user:7)')
    expect(mentionToken(8, 'a]b[c(d)\ne')).toBe('@[abcde](user:8)')
    expect(segments(mentionToken(8, 'a]b[c(d)\ne'))).toEqual([{ userId: 8 }])
  })

  it('finds the @word being typed at the caret, not an email, a token or text after a space', () => {
    expect(mentionQuery('확인 @김', 5)).toEqual({ start: 3, query: '김', char: '@' })
    expect(mentionQuery('@', 1)).toEqual({ start: 0, query: '', char: '@' })
    expect(mentionQuery('a@b', 3)).toBeNull()
    expect(mentionQuery('@김 민', 4)).toBeNull()
    expect(mentionQuery('@[김민준](user:1)', 14)).toBeNull()
    expect(mentionQuery('@김민준 더', 4)).toEqual({ start: 0, query: '김민준', char: '@' })
  })

  it('finds the #word being typed the same way', () => {
    expect(mentionQuery('화면 #로그', 6)).toEqual({ start: 3, query: '로그', char: '#' })
    expect(mentionQuery('a#b', 3)).toBeNull()
    expect(mentionQuery('#[SCR-1](item:1)', 16)).toBeNull()
    expect(mentionQuery('@김 #로', 5)).toEqual({ start: 3, query: '로', char: '#' })
  })

  it('a pick replaces the @word with the token and a space, caret after it', () => {
    expect(insertMention('확인 @김 끝', { start: 3, query: '김', char: '@' }, 5, mentionToken(3, '김민준'))).toEqual({
      text: '확인 @[김민준](user:3)  끝', caret: 18,
    })
    expect(insertMention('#로', { start: 0, query: '로', char: '#' }, 2, itemToken(9, 'SCR-9 로그인'))).toEqual({
      text: '#[SCR-9 로그인](item:9) ', caret: 21,
    })
  })

  it('a box shows each token as it reads and gives the tokens back, a longer name never cut by a shorter one', () => {
    const body = `${mentionToken(3, '김민')}과 ${mentionToken(4, '김민준')} 확인 ${itemToken(9, 'SCR-9 로그인')} [메모](user:x)`
    const { text, picks } = toShown(body)
    expect(text).toBe('@김민과 @김민준 확인 #SCR-9 로그인 [메모](user:x)')
    expect(toBody(text, picks)).toBe(body)
    expect(toBody('그대로', [])).toBe('그대로')
  })
})

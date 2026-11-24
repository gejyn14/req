import { describe, expect, it } from 'vitest'
import { insertMention, mentionQuery, mentionToken, segments } from './mentions'

describe('mentions', () => {
  it('splits a body into text and mention segments, by user id only', () => {
    expect(segments('@[김민준](user:12) 확인 부탁')).toEqual([{ userId: 12 }, { text: ' 확인 부탁' }])
    expect(segments('앞 @[옛 이름](user:3)와 @[x](user:4)')).toEqual([{ text: '앞 ' }, { userId: 3 }, { text: '와 ' }, { userId: 4 }])
    expect(segments('토큰 아님 @[a](user:) [b](user:5) <b>굵게</b>')).toEqual([{ text: '토큰 아님 @[a](user:) [b](user:5) <b>굵게</b>' }])
    expect(segments('')).toEqual([])
  })

  it('a token carries a cleaned name, so brackets or line breaks in a name cannot break it', () => {
    expect(mentionToken(7, '김민준')).toBe('@[김민준](user:7)')
    expect(mentionToken(8, 'a]b[c(d)\ne')).toBe('@[abcde](user:8)')
    expect(segments(mentionToken(8, 'a]b[c(d)\ne'))).toEqual([{ userId: 8 }])
  })

  it('finds the @word being typed at the caret, not an email, a token or text after a space', () => {
    expect(mentionQuery('확인 @김', 5)).toEqual({ start: 3, query: '김' })
    expect(mentionQuery('@', 1)).toEqual({ start: 0, query: '' })
    expect(mentionQuery('a@b', 3)).toBeNull()
    expect(mentionQuery('@김 민', 4)).toBeNull()
    expect(mentionQuery('@[김민준](user:1)', 14)).toBeNull()
    expect(mentionQuery('@김민준 더', 4)).toEqual({ start: 0, query: '김민준' })
  })

  it('a pick replaces the @word with the token and a space, caret after it', () => {
    expect(insertMention('확인 @김 끝', { start: 3, query: '김' }, 5, { id: 3, displayName: '김민준' })).toEqual({
      text: '확인 @[김민준](user:3)  끝', caret: 18,
    })
  })
})

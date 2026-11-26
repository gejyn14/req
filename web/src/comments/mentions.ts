/**
 * Mentions in a comment body, as the server reads them (req.comment.Mentions): a person is the token
 * `@[표시이름](user:<id>)`, an item `#[코드 이름](item:<id>)`. The text inside is only what the writer saw; a chip shows
 * the current name, looked up by id. Only the people are told; an item token is a chip and nothing more.
 */

const TOKEN = /([@#])\[([^[\]\r\n]*)\]\((user|item):(\d{1,18})\)/g

/** A run of plain text, one person, or one item with what the writer saw. */
export type Segment = { text: string } | { userId: number } | { itemId: number; label: string }

/** The body as text and mentions, in order; never HTML. */
export function segments(body: string): Segment[] {
  const out: Segment[] = []
  let at = 0
  for (const m of body.matchAll(TOKEN)) {
    const user = m[3] === 'user'
    if ((m[1] === '@') !== user) continue // `@[..](item:..)` and `#[..](user:..)` are text
    if (m.index > at) out.push({ text: body.slice(at, m.index) })
    out.push(user ? { userId: Number(m[4]) } : { itemId: Number(m[4]), label: m[2] })
    at = m.index + m[0].length
  }
  if (at < body.length) out.push({ text: body.slice(at) })
  return out
}

const clean = (s: string) => s.replace(/[[\]()\r\n]/g, '')

/** The token for a user; brackets, parentheses and line breaks leave the name so the token stays whole. */
export function mentionToken(id: number, name: string): string {
  return `@[${clean(name)}](user:${id})`
}

/** The token for an item, the same way. */
export function itemToken(id: number, label: string): string {
  return `#[${clean(label)}](item:${id})`
}

/**
 * The @word or #word being typed: from an '@' or '#' at the start or after whitespace up to the caret, with no space or
 * bracket in it.
 */
export interface MentionQuery {
  start: number
  query: string
  char: '@' | '#'
}

const MAX_QUERY = 30

export function mentionQuery(text: string, caret: number): MentionQuery | null {
  const before = text.slice(0, caret)
  const at = Math.max(before.lastIndexOf('@'), before.lastIndexOf('#'))
  if (at < 0 || (at > 0 && !/\s/.test(before[at - 1]))) return null
  const query = before.slice(at + 1)
  if (query.length > MAX_QUERY || /[\s[\]()]/.test(query)) return null
  return { start: at, query, char: before[at] as '@' | '#' }
}

/** The text with the @word or #word replaced by `token` and a space; the caret goes after them. */
export function insertMention(text: string, q: MentionQuery, caret: number, token: string): { text: string; caret: number } {
  const put = `${token} `
  return { text: text.slice(0, q.start) + put + text.slice(caret), caret: q.start + put.length }
}

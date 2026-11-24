/**
 * @-mentions in a comment body, as the server reads them (req.comment.Mentions): the token `@[표시이름](user:<id>)`.
 * The name inside is only what the writer saw; a chip shows the user's current name, looked up by id.
 */

const TOKEN = /@\[([^[\]\r\n]*)\]\(user:(\d{1,18})\)/g

/** A run of plain text, or one mention. */
export type Segment = { text: string } | { userId: number }

/** The body as text and mentions, in order; never HTML. */
export function segments(body: string): Segment[] {
  const out: Segment[] = []
  let at = 0
  for (const m of body.matchAll(TOKEN)) {
    if (m.index > at) out.push({ text: body.slice(at, m.index) })
    out.push({ userId: Number(m[2]) })
    at = m.index + m[0].length
  }
  if (at < body.length) out.push({ text: body.slice(at) })
  return out
}

/** The token for a user; brackets, parentheses and line breaks leave the name so the token stays whole. */
export function mentionToken(id: number, name: string): string {
  return `@[${name.replace(/[[\]()\r\n]/g, '')}](user:${id})`
}

/** The @word being typed: from an '@' at the start or after whitespace up to the caret, with no space or bracket in it. */
export interface MentionQuery {
  start: number
  query: string
}

const MAX_QUERY = 30

export function mentionQuery(text: string, caret: number): MentionQuery | null {
  const before = text.slice(0, caret)
  const at = before.lastIndexOf('@')
  if (at < 0 || (at > 0 && !/\s/.test(before[at - 1]))) return null
  const query = before.slice(at + 1)
  if (query.length > MAX_QUERY || /[\s[\]()]/.test(query)) return null
  return { start: at, query }
}

/** The text with the @word replaced by the user's token and a space; the caret goes after them. */
export function insertMention(text: string, q: MentionQuery, caret: number, user: { id: number; displayName: string }): {
  text: string
  caret: number
} {
  const token = `${mentionToken(user.id, user.displayName)} `
  return { text: text.slice(0, q.start) + token + text.slice(caret), caret: q.start + token.length }
}

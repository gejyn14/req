const SHORT_CODE = /^(.+-)(\d{1,7})$/

/**
 * Whether a typed code names this code as the search at the top finds it (req.search.SearchService.padded): the same
 * code in any case, or the code typed without its zeros (tbl-153 for TBL-0153), up to the 8 digits a code is numbered in.
 */
export function namesCode(typed: string, code: string): boolean {
  const t = typed.trim().toLowerCase()
  const c = code.toLowerCase()
  if (t === c) return true
  const m = SHORT_CODE.exec(t)
  if (!m || !c.startsWith(m[1])) return false
  const digits = m[2]
  const number = c.slice(m[1].length)
  return number.length > digits.length && number.length <= 8 && number === digits.padStart(number.length, '0')
}

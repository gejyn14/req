const parts = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})

function seoulParts(d: Date): Record<string, string> {
  const out: Record<string, string> = {}
  for (const p of parts.formatToParts(d)) out[p.type] = p.value
  return out
}

/** A stored instant (UTC) as the UI shows times: `yyyy-MM-dd HH:mm` in Asia/Seoul; '' when it is not a time. */
export function seoulText(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const p = seoulParts(d)
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`
}

/** A stored instant as a day people say: `11/20` in Asia/Seoul; '' when it is not a time. */
export function seoulMonthDay(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const p = seoulParts(d)
  return `${Number(p.month)}/${Number(p.day)}`
}

/** A `<input type="datetime-local">` value read as Seoul time (UTC+9, no daylight saving), as an ISO instant. */
export function fromSeoulLocal(local: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(local)) return null
  const d = new Date(`${local.length === 16 ? `${local}:00` : local}+09:00`)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

/** An instant as a datetime-local value in Seoul time. */
export function toSeoulLocal(d: Date): string {
  const p = seoulParts(d)
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`
}

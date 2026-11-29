/**
 * The login page that comes back to `here` afterwards: the address goes along as ?next=. 내 할 일 needs none, and the
 * login page keeps its own (a second redirect there must not drop it).
 */
export function loginPath(here: string): string {
  if (here.startsWith('/login')) return here
  if (here === '' || here === '/') return '/login'
  return `/login?next=${encodeURIComponent(here)}`
}

/**
 * A ?next= that is safe to go to after logging in: a path on this site, else null. `//host`, `/\host` and anything the
 * browser would read as another site (a tab or a newline inside) are refused, as is the login page itself.
 */
export function safeNext(raw: string | null, origin = window.location.origin): string | null {
  if (!raw || !raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/\\')) return null
  let url: URL
  try {
    url = new URL(raw, origin)
  } catch {
    return null
  }
  if (url.origin !== origin || url.pathname.startsWith('/login')) return null
  return url.pathname + url.search + url.hash
}

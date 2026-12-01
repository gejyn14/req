export class ApiError extends Error {
  status: number
  code: string
  extra: Record<string, unknown>

  constructor(status: number, code: string, message: string, extra: Record<string, unknown> = {}) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.extra = extra
  }
}

type Redirect = (path: string) => void

let redirect: Redirect = (path) => {
  window.location.assign(path)
}

/** The router installs its navigate function here, so a forced password change moves the SPA. */
export function setRedirect(fn: Redirect): void {
  redirect = fn
}

/**
 * What a 401 does: resolves true once the person has logged in again (the AuthProvider asks over the page, so what they
 * were writing stays on screen), false when they did not. Without an AuthProvider: the login page.
 */
type SignInAgain = () => Promise<boolean>

let signInAgainHandler: SignInAgain = async () => {
  redirect('/login')
  return false
}
let asking: Promise<boolean> | null = null
const signedInAgain = new Set<() => void>()

export function setSignInAgain(fn: SignInAgain): void {
  signInAgainHandler = fn
}

/** Runs fn each time the person logs in again over the page: the sync socket reconnects then. */
export function onSignedInAgain(fn: () => void): () => void {
  signedInAgain.add(fn)
  return () => void signedInAgain.delete(fn)
}

/** One question however many requests find the session ended at once; each goes again once it is answered yes. */
function signInAgain(): Promise<boolean> {
  asking ??= signInAgainHandler().then(
    (ok) => {
      asking = null
      if (ok) signedInAgain.forEach((fn) => fn())
      return ok
    },
    () => {
      asking = null
      return false
    },
  )
  return asking
}

/** The session ended outside a request (the sync socket was closed with 4401): ask to log in again. */
export function sessionEnded(): void {
  void signInAgain()
}

function xsrfToken(): string | undefined {
  const m = document.cookie.match(/(?:^|;\s*)XSRF-TOKEN=([^;]*)/)
  return m ? decodeURIComponent(m[1]) : undefined
}

/** What to do after a failure the server did not explain: a read is shown again, anything else is done again. */
const nextStep = (method: string) => (method === 'GET' ? '새로 고쳐 보세요.' : '잠시 뒤 다시 해 보세요.')

async function toError(res: Response, method: string): Promise<ApiError> {
  let body: Record<string, unknown> = {}
  try {
    body = await res.json()
  } catch {
    // not JSON
  }
  const { code, message, ...extra } = body
  return new ApiError(
    res.status,
    typeof code === 'string' ? code : `HTTP_${res.status}`,
    typeof message === 'string' ? message : `요청을 처리하지 못했습니다. ${nextStep(method)}`,
    extra,
  )
}

/** Paths whose 401 is an answer, not an ended session: logging out of a session that is already gone. */
const NO_SIGN_IN_AGAIN = new Set(['/api/auth/logout'])

async function send(method: string, path: string, body?: unknown, form?: FormData | Blob, ask = true): Promise<Response> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  const token = xsrfToken()
  if (token) headers['X-XSRF-TOKEN'] = token
  let payload: BodyInit | undefined
  if (form instanceof Blob) {
    headers['Content-Type'] = form.type || 'application/octet-stream'
    payload = form
  } else if (form) {
    payload = form
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json'
    payload = JSON.stringify(body)
  }
  let res: Response
  try {
    res = await fetch(path, { method, headers, body: payload, credentials: 'same-origin' })
  } catch {
    throw new ApiError(0, 'NETWORK', `서버에 연결할 수 없습니다. ${nextStep(method)}`)
  }
  if (!res.ok) {
    const err = await toError(res, method)
    // The server turned the request away before running it, so it is safe to send again once the person is back.
    if (err.status === 401 && err.code !== 'BAD_CREDENTIALS' && ask && !NO_SIGN_IN_AGAIN.has(path) && (await signInAgain())) {
      return send(method, path, body, form)
    }
    if (err.code === 'PASSWORD_CHANGE_REQUIRED') redirect('/password')
    throw err
  }
  return res
}

async function request<T>(method: string, path: string, body?: unknown, form?: FormData | Blob): Promise<T> {
  const res = await send(method, path, body, form)
  const type = res.headers.get('content-type') ?? ''
  if (res.status === 204) return undefined as T
  if (type.includes('application/json')) return (await res.json()) as T
  return (await res.blob()) as T
}

/** GET /api/auth/me without asking anyone to log in: rejects with the ApiError 401 when the session has ended. */
export async function checkSession(): Promise<void> {
  await send('GET', '/api/auth/me', undefined, undefined, false)
}

export const api = {
  get: <T>(path: string) => request<T>('GET', path),
  post: <T>(path: string, body?: unknown) => request<T>('POST', path, body ?? {}),
  put: <T>(path: string, body: unknown) => request<T>('PUT', path, body),
  patch: <T>(path: string, body: unknown) => request<T>('PATCH', path, body),
  del: <T>(path: string) => request<T>('DELETE', path),
  /** POST whose answer is a file: the bytes and the response's Content-Disposition (null when there is none). */
  postFile: async (path: string, body: unknown): Promise<{ blob: Blob; disposition: string | null }> => {
    const res = await send('POST', path, body)
    try {
      return { blob: await res.blob(), disposition: res.headers.get('content-disposition') }
    } catch {
      // the server aborts a file it could not finish: the body ends early instead of ending as a file
      throw new ApiError(0, 'NETWORK', '내보내기 중 연결이 끊겼습니다. 다시 시도하세요.')
    }
  },
  /** POST of raw bytes (a gzip file the page made) as the body; resolves to the parsed JSON. */
  postBlob: <T>(path: string, body: Blob) => request<T>('POST', path, undefined, body),
  /** Multipart upload of a form the caller filled (several files, fields beside them). */
  uploadForm: <T>(path: string, form: FormData) => request<T>('POST', path, undefined, form),
  /** Multipart upload of one file; resolves to the parsed JSON, or a Blob when the response is a file. */
  upload: <T>(path: string, file: File, field = 'file') => {
    const form = new FormData()
    form.append(field, file)
    return request<T>('POST', path, undefined, form)
  },
}

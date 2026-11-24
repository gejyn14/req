import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError } from '../api/http'
import { tooLarge } from './api'

/** staged: waiting to be sent (a comment not yet saved); failed: `error` says why, and `retry` whether sending again may help. */
export interface Upload {
  key: number
  file: File
  state: 'staged' | 'uploading' | 'failed'
  error: string | null
  retry: boolean
}

let nextKey = 1

/**
 * Files on their way up, each with its state, for the 첨부 tab and the comment composer. A file over `limit` fails at
 * once (sending it again cannot help); a saved one leaves the list.
 */
export function useUploads(limit: number | null) {
  const [uploads, setUploads] = useState<Upload[]>([])
  const ref = useRef(uploads)
  const live = useRef(true)
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])
  const update = useCallback((fn: (list: Upload[]) => Upload[]) => {
    ref.current = fn(ref.current)
    if (live.current) setUploads(ref.current)
  }, [])

  /** Adds files as staged; their keys. */
  const stage = useCallback((files: File[]): number[] => {
    const added = files.map((file): Upload => {
      const over = limit !== null && file.size > limit
      return { key: nextKey++, file, state: over ? 'failed' : 'staged', error: over ? tooLarge(limit).message : null, retry: !over }
    })
    update((list) => [...list, ...added])
    return added.filter((u) => u.state === 'staged').map((u) => u.key)
  }, [limit, update])

  const remove = useCallback((key: number) => update((list) => list.filter((u) => u.key !== key)), [update])

  /**
   * Sends the uploads `keys` names (default: every staged one and every failed one that may be retried) through `to`, all
   * at once; resolves true when every one was saved.
   */
  const send = useCallback(async (to: (file: File) => Promise<unknown>, keys?: number[]): Promise<boolean> => {
    const go = ref.current.filter((u) => (keys ? keys.includes(u.key) : u.state === 'staged' || (u.state === 'failed' && u.retry)))
    const ids = new Set(go.map((u) => u.key))
    update((list) => list.map((u) => (ids.has(u.key) ? { ...u, state: 'uploading', error: null } : u)))
    const done = await Promise.all(go.map(async (u) => {
      try {
        await to(u.file)
        update((list) => list.filter((x) => x.key !== u.key))
        return true
      } catch (e) {
        const error = e instanceof ApiError ? e.message : '파일을 올리지 못했습니다.'
        const retry = !(e instanceof ApiError && (e.code === 'FILE_TOO_LARGE' || e.status === 403))
        update((list) => list.map((x) => (x.key === u.key ? { ...x, state: 'failed', error, retry } : x)))
        return false
      }
    }))
    return done.every(Boolean)
  }, [update])

  /** Stages files and sends them at once (the 첨부 tab). */
  const add = useCallback((files: File[], to: (file: File) => Promise<unknown>) => send(to, stage(files)), [send, stage])

  return { uploads, stage, remove, send, add }
}

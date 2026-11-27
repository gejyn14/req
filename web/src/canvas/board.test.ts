import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DiagramNode } from '../api/types'
import { Board, DRAG_SETTLE_MS, DRAG_SILENT_MS } from './board'
import { FakeBoardSocket } from './testing'

const node = (itemId: number, x: number, y: number, version: number, hidden = false): DiagramNode => ({ itemId, x, y, hidden, version })

function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('Board', () => {
  afterEach(() => vi.useRealTimers())

  it('keeps the newest copy of each node, whichever arrives first', () => {
    const socket = new FakeBoardSocket()
    const board = new Board({ id: 5, socket, api: { put: vi.fn() } })
    board.load([node(1, 0, 0, 3), node(2, 10, 10, 1)])
    socket.emit({ t: 'diagram', diagram: 5, by: 9, nodes: [node(1, 50, 50, 2), node(2, 20, 20, 4)] })
    socket.emit({ t: 'diagram', diagram: 6, by: 9, nodes: [node(1, 99, 99, 9)] })
    const nodes = board.getSnapshot().nodes
    expect(nodes.get(1)).toEqual({ itemId: 1, x: 0, y: 0, hidden: false })
    expect(nodes.get(2)).toEqual({ itemId: 2, x: 20, y: 20, hidden: false })
  })

  it('shows a move at once and stores moves one PUT at a time, later ones merged', async () => {
    const socket = new FakeBoardSocket()
    const first = deferred<{ nodes: DiagramNode[] }>()
    const put = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue({ nodes: [node(1, 30, 30, 3), node(2, 5, 5, 3)] })
    const board = new Board({ id: 5, socket, api: { put } })
    board.load([node(1, 0, 0, 1)])
    board.place([{ itemId: 1, x: 10, y: 10, hidden: false }])
    expect(board.getSnapshot().nodes.get(1)).toMatchObject({ x: 10, y: 10 })
    board.place([{ itemId: 1, x: 20, y: 20, hidden: false }])
    board.place([{ itemId: 1, x: 30, y: 30, hidden: false }, { itemId: 2, x: 5, y: 5, hidden: false }])
    expect(put).toHaveBeenCalledTimes(1)
    expect(board.getSnapshot().nodes.get(1)).toMatchObject({ x: 30, y: 30 })
    first.resolve({ nodes: [node(1, 10, 10, 2)] })
    await vi.waitFor(() => expect(put).toHaveBeenCalledTimes(2))
    expect(put.mock.calls[1]).toEqual(['/api/diagrams/5/nodes', { nodes: [{ itemId: 1, x: 30, y: 30, hidden: false }, { itemId: 2, x: 5, y: 5, hidden: false }] }])
    // the first answer is older than the move still out: the move keeps showing
    expect(board.getSnapshot().nodes.get(1)).toMatchObject({ x: 30, y: 30 })
    await vi.waitFor(() => expect(board.getSnapshot().nodes.get(2)).toMatchObject({ x: 5, y: 5 }))
  })

  it('a refused move goes back to the stored place and says why', async () => {
    const socket = new FakeBoardSocket()
    const onError = vi.fn()
    const board = new Board({ id: 5, socket, api: { put: vi.fn().mockRejectedValue(new Error('x')) }, onError })
    board.load([node(1, 0, 0, 1)])
    board.place([{ itemId: 1, x: 10, y: 10, hidden: false }])
    await vi.waitFor(() => expect(onError).toHaveBeenCalledWith('위치를 저장하지 못했습니다. 잠시 뒤 다시 해 보세요.'))
    expect(board.getSnapshot().nodes.get(1)).toMatchObject({ x: 0, y: 0 })
  })

  it('shows another user dragging a box until their stored place arrives, and forgets a drag gone silent', () => {
    vi.useFakeTimers()
    let now = 1000
    const socket = new FakeBoardSocket()
    const board = new Board({ id: 5, socket, api: { put: vi.fn() }, now: () => now })
    board.load([node(1, 0, 0, 1), node(2, 0, 0, 1)])
    socket.emit({ t: 'drag', diagram: 5, by: 9, name: '김BA', color: '#123456', nodes: [{ item: 1, x: 40, y: 40 }], end: false })
    expect(board.getSnapshot().remote.get(1)).toMatchObject({ x: 40, y: 40, name: '김BA', ended: false })
    socket.emit({ t: 'drag', diagram: 5, by: 9, name: '김BA', color: '#123456', nodes: [{ item: 1, x: 60, y: 60 }], end: true })
    socket.emit({ t: 'diagram', diagram: 5, by: 9, nodes: [node(1, 60, 60, 2)] })
    expect(board.getSnapshot().remote.has(1)).toBe(false)
    expect(board.getSnapshot().nodes.get(1)).toMatchObject({ x: 60, y: 60 })

    socket.emit({ t: 'drag', diagram: 5, by: 9, name: '김BA', color: '#123456', nodes: [{ item: 2, x: 70, y: 70 }], end: false })
    now += DRAG_SILENT_MS - 500
    vi.advanceTimersByTime(1000)
    expect(board.getSnapshot().remote.has(2)).toBe(true)
    now += 1000
    vi.advanceTimersByTime(1000)
    expect(board.getSnapshot().remote.has(2)).toBe(false)
    expect(DRAG_SETTLE_MS).toBeLessThan(DRAG_SILENT_MS)
  })

  it('sends this user\'s drag to the others, and leaves the diagram when disposed', () => {
    const socket = new FakeBoardSocket()
    const board = new Board({ id: 5, socket, api: { put: vi.fn() } })
    expect(board.resubscribe()).toBe(true)
    board.drag([{ itemId: 1, x: 3, y: 4 }], false)
    board.dispose()
    expect(socket.sent).toEqual([
      { t: 'dsub', diagram: 5 },
      { t: 'drag', diagram: 5, nodes: [{ item: 1, x: 3, y: 4 }], end: false },
      { t: 'dunsub', diagram: 5 },
    ])
  })
})

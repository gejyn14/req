import type { ClientMsg, MsgOf, OutboxEntry, ServerMsg, SocketLike, SocketState } from '../sync/SyncSocket'

/** An in-memory socket for boards, diagram stores and list stores: records what is sent and delivers server messages on demand. */
export class FakeBoardSocket implements SocketLike {
  state: SocketState = 'open'
  sent: ClientMsg[] = []
  private handlers = new Map<string, Set<(m: ServerMsg) => void>>()
  private stateHandlers = new Set<(s: SocketState) => void>()

  send(msg: ClientMsg): boolean {
    if (this.state !== 'open') return false
    this.sent.push(structuredClone(msg))
    return true
  }

  on<T extends ServerMsg['t']>(t: T, h: (m: MsgOf<T>) => void): () => void {
    let set = this.handlers.get(t)
    if (!set) this.handlers.set(t, (set = new Set()))
    const fn = h as (m: ServerMsg) => void
    set.add(fn)
    return () => void set.delete(fn)
  }

  onState(h: (s: SocketState) => void): () => void {
    this.stateHandlers.add(h)
    return () => void this.stateHandlers.delete(h)
  }

  barrier(): Promise<void> {
    if (this.state !== 'open') return Promise.reject(new Error('closed'))
    this.sent.push({ t: 'ping' })
    return Promise.resolve()
  }

  track(): void {}
  untrack(): void {}
  adopt(): void {}
  pendingFor(): OutboxEntry[] {
    return []
  }

  emit(m: ServerMsg): void {
    this.handlers.get(m.t)?.forEach((h) => h(m))
  }

  drop(): void {
    this.state = 'closed'
    this.stateHandlers.forEach((h) => h('closed'))
  }

  reopen(): void {
    this.state = 'open'
    this.stateHandlers.forEach((h) => h('open'))
  }

  of<T extends ClientMsg['t']>(t: T): Extract<ClientMsg, { t: T }>[] {
    return this.sent.filter((m): m is Extract<ClientMsg, { t: T }> => m.t === t)
  }
}

let flowDom = false

/**
 * What React Flow needs from the DOM that jsdom lacks: a ResizeObserver that reports at once, DOMMatrixReadOnly for the
 * zoom, and element sizes (taken from inline width and height, else 1), so boxes are measured and lines drawn in tests.
 */
export function mockFlowDom(): void {
  if (flowDom) return
  flowDom = true
  class ResizeObserverStub {
    private readonly cb: ResizeObserverCallback
    constructor(cb: ResizeObserverCallback) {
      this.cb = cb
    }
    observe(target: Element) {
      this.cb([{ target } as ResizeObserverEntry], this as unknown as ResizeObserver)
    }
    unobserve() {}
    disconnect() {}
  }
  class DOMMatrixStub {
    m22: number
    constructor(transform?: string) {
      const scale = transform?.match(/scale\(([\d.]+)\)/)?.[1]
      this.m22 = scale !== undefined ? Number(scale) : 1
    }
  }
  const g = globalThis as Record<string, unknown>
  g.ResizeObserver = ResizeObserverStub
  g.DOMMatrixReadOnly = DOMMatrixStub
  Object.defineProperties(HTMLElement.prototype, {
    offsetHeight: { configurable: true, get(this: HTMLElement) { return parseFloat(this.style.height) || 1 } },
    offsetWidth: { configurable: true, get(this: HTMLElement) { return parseFloat(this.style.width) || 1 } },
  })
  ;(SVGElement.prototype as unknown as { getBBox: () => DOMRect }).getBBox = () => ({ x: 0, y: 0, width: 0, height: 0 }) as DOMRect
}

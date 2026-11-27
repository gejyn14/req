import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reloadGate } from './reloadGate'

describe('reloadGate', () => {
  let hidden = false
  const run = vi.fn()
  beforeEach(() => {
    vi.useFakeTimers()
    hidden = false
    run.mockReset()
  })
  afterEach(() => vi.useRealTimers())

  it('a push reads again 0.3 s after it, so 내 할 일 says what the bell says (D1); its burst joins it', () => {
    const gate = reloadGate(run, { hidden: () => hidden })
    gate.push()
    vi.advanceTimersByTime(100)
    gate.push()
    vi.advanceTimersByTime(199)
    expect(run).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(run).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(10_000)
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('20 pushes in 1 s give two reloads: 0.3 s after the first, then 2 s after that', () => {
    const gate = reloadGate(run, { hidden: () => hidden })
    for (let i = 0; i < 20; i++) {
      gate.push()
      vi.advanceTimersByTime(50)
    }
    expect(run).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1299)
    expect(run).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1)
    expect(run).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(10_000)
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('reloads at most once per 2 s while pushes keep coming', () => {
    const gate = reloadGate(run, { hidden: () => hidden })
    for (let t = 0; t < 10_000; t += 100) {
      gate.push()
      vi.advanceTimersByTime(100)
    }
    vi.advanceTimersByTime(2000)
    expect(run, 'at 0.3, 2.3, 4.3, 6.3, 8.3 and 10.3 s').toHaveBeenCalledTimes(6)
  })

  it('does not reload while the page is hidden, and reloads once when it shows again', () => {
    const gate = reloadGate(run, { hidden: () => hidden })
    hidden = true
    for (let i = 0; i < 5; i++) gate.push()
    vi.advanceTimersByTime(10_000)
    expect(run).not.toHaveBeenCalled()
    hidden = false
    gate.visible()
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('a push that came just before the page hid waits for it to show', () => {
    const gate = reloadGate(run, { hidden: () => hidden })
    gate.push()
    hidden = true
    vi.advanceTimersByTime(5000)
    expect(run).not.toHaveBeenCalled()
    hidden = false
    gate.visible()
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('showing again within 2 s of a reload waits out the 2 s; a push meanwhile joins it', () => {
    const gate = reloadGate(run, { hidden: () => hidden })
    gate.visible()
    expect(run).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(500)
    gate.visible()
    gate.push()
    expect(run).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1500)
    expect(run).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(10_000)
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('stops: nothing pending runs after', () => {
    const gate = reloadGate(run, { hidden: () => hidden })
    gate.push()
    gate.stop()
    vi.advanceTimersByTime(5000)
    gate.visible()
    expect(run).not.toHaveBeenCalled()
  })
})

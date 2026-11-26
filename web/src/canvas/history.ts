import type { XY } from './geometry'

/** A box moved from one place to another. */
export interface Move {
  id: number
  from: XY
  to: XY
}

const LIMIT = 100

/** This user's moves, each a step [undo] takes back and [redo] makes again; a new step drops what was undone. */
export class MoveHistory {
  private done: Move[][] = []
  private undone: Move[][] = []

  record(moves: readonly Move[]): void {
    if (moves.length === 0) return
    this.done.push([...moves])
    if (this.done.length > LIMIT) this.done.shift()
    this.undone = []
  }

  /** The moves that take the last step back, or null when there is none. */
  undo(): Move[] | null {
    const step = this.done.pop()
    if (!step) return null
    this.undone.push(step)
    return step.map((m) => ({ id: m.id, from: m.to, to: m.from }))
  }

  redo(): Move[] | null {
    const step = this.undone.pop()
    if (!step) return null
    this.done.push(step)
    return step
  }

  get canUndo(): boolean {
    return this.done.length > 0
  }

  get canRedo(): boolean {
    return this.undone.length > 0
  }
}

import type { ResolvedLink } from '../api/links'
import type { ItemDto, ItemLabel } from '../api/types'
import type { BizItem } from '../biz/BizContext'
import type { GridStore } from '../grid/actions'
import { makeCellContext, type CellContext } from '../grid/cells'
import type { ColumnDef } from '../grid/columns'
import type { ItemKind, Meta } from '../meta'
import type { ListRights } from '../permissions'
import { fieldValue } from '../sync/ListStore'
import type { BaselineList, FrozenNames } from './api'

const noop = () => () => {}

/** GridStore over a baseline list: every write refused (applyBatch and the link requests return null), nothing pending. */
export function frozenStore(items: ItemDto[]): GridStore {
  const snapshot = { byId: new Map(items.map((i) => [i.id, i])) }
  return {
    applyBatch: () => null,
    getSnapshot: () => snapshot,
    tempIdsOf: () => [],
    realIdOf: (id) => id,
    serverValue: (itemId, field) => {
      const it = snapshot.byId.get(itemId)
      return it ? fieldValue(it, field) : undefined
    },
    onTempMapped: noop,
    onSettled: noop,
    applyLinkCells: () => Promise.resolve(null),
    restoreLinks: () => Promise.resolve(null),
  }
}

/** A frozen list changes nothing: no cell is edited, no row added, sent to the 휴지통 or brought back. */
export const FROZEN_RIGHTS: ListRights = { cell: () => false, create: () => false, remove: () => false, restore: () => false }

/** The columns of a list as of a baseline: read only, and without the comment and file counts a baseline does not hold. */
export function frozenColumns(columns: ColumnDef[]): ColumnDef[] {
  return columns.filter((c) => c.kind !== 'count').map((c) => ({ ...c, readOnly: true }))
}

const byId = (names: Record<string, string>) => new Map(Object.entries(names).map(([id, name]) => [Number(id), name]))

/**
 * CellContext labels from a baseline instead of the live lookups: its 업무, system and user names, its codes, and the link
 * ends it holds only by their label (`outside`, absent where none are drawn).
 */
export function frozenContext(meta: Meta, kind: ItemKind, frozen: {
  names: FrozenNames; links: readonly ResolvedLink[]; refs: ItemLabel[]; outside?: BaselineList['outside']
}): CellContext {
  const bizList: BizItem[] = Object.entries(frozen.names.biz).map(([id, name]) => ({ id: Number(id), code: '', name, active: true }))
  return makeCellContext({
    kind, meta, links: frozen.links, bizList, users: byId(frozen.names.users), systems: byId(frozen.names.systems),
    refs: new Map(frozen.refs.map((r) => [r.id, r])),
    outside: frozen.outside?.length ? new Map(frozen.outside.map((o) => [o.id, o.live])) : undefined,
  })
}

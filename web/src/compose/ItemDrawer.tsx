import { useEffect, useState } from 'react'
import { api } from '../api/http'
import type { Meta } from '../meta'
import { DetailPanel, type DetailTab } from '../panels/DetailPanel'
import { platform } from '../platform'
import { ListStore } from '../sync/ListStore'
import { useSync } from '../sync/SyncContext'
import { Loading } from '../ui/State'

/**
 * One item's 상세 as a drawer beside the composer, live from a store of that item alone (as /items/:id). What it opens
 * in turn goes to a new window, so the requirement being written stays where it is.
 */
export function ItemDrawer({ projectId, itemId, type, meta, onClose }: {
  projectId: number
  itemId: number
  type: string
  meta: Meta
  onClose: () => void
}) {
  const socket = useSync()
  const [store, setStore] = useState<ListStore | null>(null)
  const [tab, setTab] = useState<DetailTab | null>(null)
  useEffect(() => {
    if (!socket) return
    const s = new ListStore({ project: projectId, type, itemId, socket, api })
    setStore(s)
    void s.load()
    return () => {
      s.dispose()
      setStore(null)
    }
  }, [socket, projectId, type, itemId])
  if (!store) return <Loading />
  return (
    <DetailPanel mode="drawer" store={store} itemId={itemId} meta={meta} projectId={projectId} tab={tab} onTab={setTab}
      onOpen={(ref) => platform.openWindow(`/items/${ref.id}`)} onClose={onClose} />
  )
}

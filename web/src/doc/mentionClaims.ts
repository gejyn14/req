import { Extension } from '@tiptap/core'
import type { Slice } from '@tiptap/pm/model'
import { Plugin } from '@tiptap/pm/state'
import { ySyncPluginKey } from '@tiptap/y-tiptap'

export interface MentionClaimsOptions {
  /** The people whose @chips a change of this editor's own put in. */
  claim: ((users: number[]) => void) | null
}

/**
 * Tells who put an @chip in: the people named by the chips a local change inserts (typed, pasted, imported) go to
 * `claim` before the change leaves as a Yjs update. A change that came from the room (y-sync's own transactions, and
 * Yjs undo) is not this writer's, so its chips are not claimed.
 */
export const MentionClaims = Extension.create<MentionClaimsOptions>({
  name: 'mentionClaims',
  addOptions() {
    return { claim: null }
  },
  addProseMirrorPlugins() {
    const claim = this.options.claim
    if (!claim) return []
    return [new Plugin({
      appendTransaction: (transactions) => {
        const users = new Set<number>()
        for (const tr of transactions) {
          if (!tr.docChanged || tr.getMeta(ySyncPluginKey)) continue
          for (const step of tr.steps) {
            ;(step as { slice?: Slice }).slice?.content.descendants((n) => {
              if (n.type.name === 'userMention' && typeof n.attrs.id === 'number') users.add(n.attrs.id)
            })
          }
        }
        if (users.size) claim([...users])
        return null
      },
    })]
  },
})

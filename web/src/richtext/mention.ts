import type { Editor, Range } from '@tiptap/core'
import Mention, { type MentionOptions } from '@tiptap/extension-mention'
import type { Node as PmNode } from '@tiptap/pm/model'
import type { SuggestionOptions, SuggestionProps } from '@tiptap/suggestion'
import type { ItemLabel } from '../api/types'
import { askLabels, knownLabel, loadUsers, onLabels, type UserRef } from '../lookups'
import type { ItemHit } from '../search/api'
import { GONE_ITEM } from './value'

/** The server keeps a label to this length (req.template.RichText). */
const MAX_LABEL = 200

/** What the writer sees in a chip, kept as its `label`: one line, at most MAX_LABEL long. */
function chipLabel(text: string): string {
  return text.replace(/\p{Cc}+/gu, ' ').trim().slice(0, MAX_LABEL)
}

const itemChipLabel = (l: Pick<ItemLabel, 'code' | 'name'>) => chipLabel(`${l.code} ${l.name ?? ''}`)

export type PickerKind = 'item' | 'user'

/** The open picker: what is typed after `#` or `@`, what was found for it, and where it sits. */
export interface PickerState {
  kind: PickerKind
  query: string
  hits: ItemHit[] | UserRef[]
  loading: boolean
  rect: DOMRect | null
  /** Puts the chip of `hit` in place of what was typed. */
  choose: (hit: ItemHit | UserRef) => void
}

/** How the chips and pickers of one editor reach the page around them. */
export interface MentionHooks {
  /** The project whose items the chips name; null: not known (yet), a chip shows what the writer saw. */
  projectId: () => number | null
  /** A click on an item chip. */
  open: (itemId: number) => void
  /** The picker opened, changed or closed (null). */
  picker: (state: PickerState | null) => void
  /** A key while a picker is open; true: the picker took it. */
  key: (event: KeyboardEvent) => boolean
  items: (query: string, signal: AbortSignal) => Promise<ItemHit[]>
  users: (query: string, signal: AbortSignal) => Promise<UserRef[]>
  /** A hit was picked: its label is known from then on. */
  picked?: (hit: ItemHit) => void
}

type ChipAttrs = { id: number; label: string }
type ChipOptions = MentionOptions & { hooks: MentionHooks | null }

const idOf = (el: HTMLElement): number | null => {
  const n = Number(el.getAttribute('data-id'))
  return Number.isSafeInteger(n) && n > 0 ? n : null
}

function chipNode(name: 'itemMention' | 'userMention', char: '#' | '@') {
  return Mention.extend<ChipOptions>({
    name,
    addOptions() {
      return {
        ...(this.parent?.() as MentionOptions),
        hooks: null,
        renderText: ({ node }) => char + (node.attrs.label ?? ''),
        renderHTML: ({ options, node }) => ['span', options.HTMLAttributes, char + (node.attrs.label ?? '')],
      }
    },
    // Only an id and what the writer saw: the server refuses anything else on a chip.
    addAttributes() {
      return {
        id: { default: null, parseHTML: idOf, renderHTML: (a: { id?: unknown }) => (a.id == null ? {} : { 'data-id': String(a.id) }) },
        label: {
          default: null,
          parseHTML: (el: HTMLElement) => {
            const l = el.getAttribute('data-label')
            return l === null ? null : chipLabel(l)
          },
          renderHTML: (a: { label?: unknown }) => (typeof a.label === 'string' ? { 'data-label': a.label } : {}),
        },
      }
    },
    parseHTML() {
      return [{ tag: `span[data-type="${name}"]`, getAttrs: (el: HTMLElement) => (idOf(el) === null ? false : null) }]
    },
    addNodeView() {
      const hooks = this.options.hooks
      if (!hooks) return null
      return ({ node }) => (name === 'itemMention' ? itemChip(node, hooks) : userChip(node))
    },
    addProseMirrorPlugins() {
      return this.options.hooks ? (this.parent?.() ?? []) : []
    },
  })
}

const ItemMention = chipNode('itemMention', '#')
const UserMention = chipNode('userMention', '@')

/** Puts a chip with these attributes, then a space, where the trigger and the query were. */
function insertChip(type: string) {
  return ({ editor, range, props }: { editor: Editor; range: Range; props: { id: number; label: string } }) => {
    const after = editor.state.selection.$to.nodeAfter
    const to = after?.text?.startsWith(' ') ? range.to + 1 : range.to
    editor.chain().focus().insertContentAt({ from: range.from, to }, [{ type, attrs: props }, { type: 'text', text: ' ' }]).run()
  }
}

function suggestion(kind: PickerKind, hooks: MentionHooks): Omit<SuggestionOptions<ItemHit | UserRef, ChipAttrs>, 'editor'> {
  const attrsOf = (hit: ItemHit | UserRef): ChipAttrs => ('item' in hit
    ? { id: hit.item.id, label: itemChipLabel(hit.item) }
    : { id: hit.id, label: chipLabel(hit.displayName) })
  const state = (p: SuggestionProps<ItemHit | UserRef, ChipAttrs>): PickerState => ({
    kind,
    query: p.query,
    hits: p.items as ItemHit[] | UserRef[],
    loading: p.loading,
    rect: p.clientRect?.() ?? null,
    choose: (hit) => {
      if ('item' in hit) hooks.picked?.(hit)
      p.command(attrsOf(hit))
    },
  })
  return {
    char: kind === 'item' ? '#' : '@',
    command: insertChip(kind === 'item' ? 'itemMention' : 'userMention'),
    debounce: 150,
    items: ({ query, signal }) => {
      const q = query.trim()
      // `##` is a heading being typed, not an item
      if (!q || q.startsWith('#')) return []
      return kind === 'item' ? hooks.items(q, signal) : hooks.users(q, signal)
    },
    render: () => ({
      onStart: (p) => hooks.picker(state(p)),
      onUpdate: (p) => hooks.picker(state(p)),
      onExit: () => hooks.picker(null),
      onKeyDown: ({ event }) => hooks.key(event),
    }),
  }
}

/** `#` items and `@` people as chips; with `hooks`, they draw live and the pickers open. */
export function mentionExtensions(hooks?: MentionHooks) {
  if (!hooks) return [ItemMention, UserMention]
  // the mention extension types its suggestion for string ids; these chips carry numbers
  const of = (kind: PickerKind) => suggestion(kind, hooks) as unknown as ChipOptions['suggestion']
  return [ItemMention.configure({ hooks, suggestion: of('item') }), UserMention.configure({ hooks, suggestion: of('user') })]
}

/**
 * An item chip: the item's live code, name and status by id (never the label, which shows only until they are known),
 * `삭제된 항목` once there is no live item. A click opens the item.
 */
function itemChip(initial: PmNode, hooks: MentionHooks) {
  let node = initial
  const dom = document.createElement('a')
  dom.dataset.type = 'itemMention'
  let shown: ItemLabel | null | undefined | 'none' = 'none'
  const draw = () => {
    const p = hooks.projectId()
    const l = p === null ? undefined : knownLabel(p, node.attrs.id)
    if (l === shown) return
    shown = l
    if (l === null) {
      dom.className = 'mchip gone'
      dom.removeAttribute('href')
      dom.textContent = GONE_ITEM
      return
    }
    dom.href = `/items/${node.attrs.id}`
    if (l === undefined) {
      dom.className = 'mchip wait'
      dom.textContent = `#${node.attrs.label ?? ''}`
      return
    }
    dom.className = 'mchip'
    const code = document.createElement('span')
    code.className = 'tcode'
    code.textContent = l.code
    const parts: Node[] = [code]
    if (l.name) parts.push(document.createTextNode(` ${l.name}`))
    if (l.status) {
      const status = document.createElement('span')
      status.className = 'tstatus'
      status.textContent = l.status
      parts.push(document.createTextNode(' '), status)
    }
    dom.replaceChildren(...parts)
  }
  const ask = () => {
    const p = hooks.projectId()
    if (p !== null) askLabels(p, [node.attrs.id])
  }
  dom.addEventListener('click', (e) => {
    if (!dom.hasAttribute('href') || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return
    e.preventDefault()
    hooks.open(node.attrs.id)
  })
  const off = onLabels(draw)
  draw()
  ask()
  return {
    dom,
    update: (next: PmNode) => {
      if (next.type !== node.type || next.attrs.id !== node.attrs.id) return false
      node = next
      shown = 'none'
      draw()
      return true
    },
    destroy: off,
  }
}

/** A person's chip: `@` and their current name (what the writer saw until the users are known, or if none has the id). */
function userChip(initial: PmNode) {
  let node = initial
  let alive = true
  const dom = document.createElement('span')
  dom.className = 'mchip user'
  dom.dataset.type = 'userMention'
  const draw = (users?: readonly UserRef[]) => {
    const name = users?.find((u) => u.id === node.attrs.id)?.displayName ?? node.attrs.label ?? String(node.attrs.id)
    dom.textContent = `@${name}`
  }
  const load = () => {
    loadUsers().then((list) => alive && draw(list), () => {})
  }
  draw()
  load()
  return {
    dom,
    update: (next: PmNode) => {
      if (next.type !== node.type || next.attrs.id !== node.attrs.id) return false
      node = next
      draw()
      load()
      return true
    },
    destroy: () => {
      alive = false
    },
  }
}

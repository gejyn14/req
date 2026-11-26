import { fileUrl } from '../attachments/api'
import type { BoundElement, FreeElement, Shown } from './model'

const TABLE_ROWS = 3

/** How an element looks: the same on the canvas and in the 화면설계서. A bound one says only what its row says. */
export function Widget({ el, row }: Shown) {
  return 'item' in el ? <Bound el={el} name={row?.name ?? ''} fields={row?.fields ?? {}} /> : <Free el={el} />
}

function Bound({ el, name, fields }: { el: BoundElement; name: string; fields: Record<string, unknown> }) {
  const out = fields.io === '출력'
  const label = (
    <span className="dw-name">
      <span className="dw-label">{name || '이름 없음'}</span>
      {fields.mandatory === true && <span className="dw-must" title="필수">*</span>}
    </span>
  )
  if (el.kind === 'check') {
    return <div className={`dw dw-check${out ? ' out' : ''}`} data-kind={el.kind} data-item={el.item}><span className="dw-tick" />{label}</div>
  }
  return (
    <div className={`dw dw-field-row${out ? ' out' : ''}`} data-kind={el.kind} data-item={el.item}>
      {label}
      <span className={`dw-field dw-${el.kind}`}>{el.kind === 'select' ? '▾' : el.kind === 'date' ? 'YYYY-MM-DD' : ''}</span>
    </div>
  )
}

function Free({ el }: { el: FreeElement }) {
  switch (el.kind) {
    case 'button':
      return <div className="dw dw-button" data-kind={el.kind}><span className="dw-text">{el.text}</span></div>
    case 'text':
      return <div className="dw dw-plain" data-kind={el.kind}><span className="dw-text">{el.text}</span></div>
    case 'box':
      return <div className="dw dw-box" data-kind={el.kind}>{el.text && <span className="dw-title">{el.text}</span>}</div>
    case 'table': {
      const heads = el.text.split(',').map((h) => h.trim()).filter(Boolean)
      return (
        <div className="dw dw-table" data-kind={el.kind}>
          <table>
            <thead><tr>{heads.map((h, i) => <th key={i}>{h}</th>)}</tr></thead>
            <tbody>{Array.from({ length: TABLE_ROWS }, (_, r) => <tr key={r}>{heads.map((_, i) => <td key={i} />)}</tr>)}</tbody>
          </table>
        </div>
      )
    }
    case 'image':
      return (
        <div className="dw dw-image" data-kind={el.kind}>
          {el.picture !== null ? <img src={fileUrl(el.picture)} alt={el.text} draggable={false} /> : <span className="dw-text">그림</span>}
        </div>
      )
  }
}

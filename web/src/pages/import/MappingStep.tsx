import { useState } from 'react'
import type { BizItem } from '../../biz/BizContext'
import { josa } from '../../josa'
import type { SystemRef } from '../../lookups'
import type { ItemKind } from '../../meta'
import { PRESETS, type ImportRequest, type PresetName, type SavedMapping, type SheetInfo } from './api'
import { columnCount, columnLetter, columnOf, headerCells, withColumn, type ImportTarget } from './model'

interface Props {
  type: string
  kind: ItemKind
  sheets: readonly SheetInfo[]
  request: ImportRequest
  targets: readonly ImportTarget[]
  /** The 업무 the user may add to (the 기본 업무 choices). */
  bizChoices: readonly BizItem[]
  systems: readonly SystemRef[]
  saved: readonly SavedMapping[]
  /** The saved mapping the upload's header row matched, if one did. */
  suggestedName: string | null
  /** What applying a saved mapping left out (a 기본 업무 the user may not use, a 시스템 gone). */
  notices: readonly string[]
  /** What runs now, as a sentence ("형식을 맞추는 중입니다."); null when nothing does. */
  busy: string | null
  onChange: (r: ImportRequest) => void
  onPickSaved: (m: SavedMapping) => void
  onPreset: (preset: PresetName) => void
  onSave: (name: string) => void
  onBack: () => void
  onPreview: () => void
}

/** Sets or (with '') removes one default. */
function withDefault(r: ImportRequest, key: string, value: unknown): ImportRequest {
  const defaults = { ...r.defaults }
  if (value === '' || value === null || value === undefined) delete defaults[key]
  else defaults[key] = value
  return { ...r, defaults }
}

/**
 * 열 매핑: for each target of the list, the column it is read from (by letter and header); the WINGS presets; whether a
 * code already in the list is updated and a code not in it added; the defaults new rows get; saved mappings.
 */
export function MappingStep(p: Props) {
  const { request: r, onChange } = p
  const [name, setName] = useState(p.suggestedName ?? '')
  const header = headerCells(p.sheets, r)
  const count = columnCount(p.sheets, r)
  const columns = Array.from({ length: count }, (_, c) => ({ col: c, text: header[c] ? `${columnLetter(c)} · ${header[c]}` : columnLetter(c) }))
  const preset = PRESETS.find((x) => x.name === r.preset)
  const child = p.kind === 'CHILD'
  const mapped = r.mapping.length > 0
  // While busy a 형식's answer may be on its way, and it replaces the whole request: an edit made meanwhile would go.
  const off = p.busy !== null

  return (
    <div className="istep">
      {p.busy && <p className="meta" role="status">{p.busy} 끝날 때까지 매핑은 바꿀 수 없습니다.</p>}
      {p.type === 'SCREEN' && (
        <div className="ipresets" role="group" aria-label="WINGS 형식">
          {PRESETS.map((x) => (
            <button key={x.name} type="button" className="btn" aria-pressed={r.preset === x.name} disabled={off}
              onClick={() => p.onPreset(x.name)}>{x.label}</button>
          ))}
          {preset && (
            <span className="meta">
              {preset.name === 'WINGS_SCREEN_INFO'
                ? '모든 시트를 읽고, 목록에 있는 화면만 갱신합니다. 화면ID는 공백과 대소문자를 무시하고 맞춥니다. 판정 열은 가져오지 않습니다.'
                : '예시 행은 건너뛰고, 새 화면은 현행으로 추가합니다. 판정 열은 가져오지 않습니다.'}
            </span>
          )}
        </div>
      )}
      {p.saved.length > 0 && (
        <label className="field">
          <span>저장된 매핑</span>
          <select className="sel" value="" disabled={off} onChange={(e) => {
            const m = p.saved.find((x) => x.name === e.target.value)
            if (!m) return
            setName(m.name)
            p.onPickSaved(m)
          }}>
            <option value="">고르세요</option>
            {p.saved.map((m) => <option key={m.name} value={m.name}>{m.name}</option>)}
          </select>
        </label>
      )}
      {p.suggestedName && <p className="meta">머리글이 같은 저장된 매핑 '{p.suggestedName}'{josa(p.suggestedName, '을/를')} 적용했습니다.</p>}
      {p.notices.map((n) => <p key={n} className="inotice" role="status">{n}</p>)}

      <table className="tbl imapping" aria-label="열 매핑">
        <thead><tr><th>항목</th><th>엑셀 열</th></tr></thead>
        <tbody>
          {p.targets.map((t) => {
            const col = columnOf(r.mapping, t.target)
            return (
              <tr key={t.target} className={t.mark ? 'imark' : undefined}>
                <td>{t.label}{(t.target === 'parent' || t.required) && <span className="meta"> (필수)</span>}</td>
                <td>
                  <select className="sel sm" aria-label={`${t.label} 열`} value={col ?? ''} disabled={off}
                    onChange={(e) => onChange({ ...r, mapping: withColumn(r.mapping, t.target, e.target.value === '' ? null : Number(e.target.value)) })}>
                    <option value="">가져오지 않음</option>
                    {columns.map((c) => <option key={c.col} value={c.col}>{c.text}</option>)}
                  </select>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      <p className="meta">빈 칸은 바꾸지 않습니다. (표시)가 붙은 항목은 칸에 O, V, ● 같은 표시가 있으면 그 값을 넣습니다.</p>
      {p.targets.some((t) => t.link) && (
        <p className="meta">연결 열의 칸은 그 항목의 연결 전체입니다. 칸에 없는 코드는 연결이 끊깁니다.</p>
      )}

      <div className="inline-form">
        <label className="check">
          <input type="checkbox" checked={r.matchOnCode} disabled={off} onChange={(e) => onChange({ ...r, matchOnCode: e.target.checked })} />
          <span>코드가 같은 항목은 갱신</span>
        </label>
        <label className="check">
          <input type="checkbox" checked={r.createMissing} disabled={off} onChange={(e) => onChange({ ...r, createMissing: e.target.checked })} />
          <span>목록에 없는 코드는 새로 추가</span>
        </label>
        <label className="field">
          <span>이 글자가 있는 행은 건너뜀</span>
          <input className="inp" value={r.skipIfContains ?? ''} placeholder="예: 예시" disabled={off}
            onChange={(e) => onChange({ ...r, skipIfContains: e.target.value === '' ? null : e.target.value })} />
        </label>
      </div>

      <div className="inline-form">
        {!child && (
          <label className="field">
            <span>기본 업무</span>
            <select className="sel" value={typeof r.defaults.biz === 'number' ? r.defaults.biz : ''} disabled={off}
              onChange={(e) => onChange(withDefault(r, 'biz', e.target.value === '' ? '' : Number(e.target.value)))}>
              <option value="">내 업무</option>
              {p.bizChoices.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              {typeof r.defaults.biz === 'number' && !p.bizChoices.some((b) => b.id === r.defaults.biz) && (
                <option value={r.defaults.biz}>사용할 수 없는 업무</option>
              )}
            </select>
          </label>
        )}
        {!child && (
          <label className="field">
            <span>기본 현행 시스템</span>
            <select className="sel" value={typeof r.defaults.system === 'number' ? r.defaults.system : ''} disabled={off}
              onChange={(e) => onChange(withDefault(r, 'system', e.target.value === '' ? '' : Number(e.target.value)))}>
              <option value="">없음</option>
              {p.systems.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              {typeof r.defaults.system === 'number' && !p.systems.some((s) => s.id === r.defaults.system) && (
                <option value={r.defaults.system}>없는 시스템</option>
              )}
            </select>
          </label>
        )}
        {p.kind !== 'REQUIREMENT' && (
          <label className="field">
            <span>기본 구분</span>
            <select className="sel" value={typeof r.defaults.origin === 'string' ? r.defaults.origin : ''} disabled={off}
              onChange={(e) => onChange(withDefault(r, 'origin', e.target.value))}>
              <option value="">현행 (지정 안 함)</option>
              <option value="CURRENT">현행</option>
              <option value="NEW">신규</option>
            </select>
          </label>
        )}
      </div>
      <p className="meta">기본값은 새로 추가하는 행에서 그 열이 비었을 때만 씁니다.</p>

      <form className="inline-form" onSubmit={(e) => {
        e.preventDefault()
        if (name.trim()) p.onSave(name.trim())
      }}>
        <label className="field">
          <span>매핑 이름</span>
          <input className="inp" value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
        </label>
        <button type="submit" className="btn" disabled={!name.trim() || !mapped || off}>이 매핑 저장</button>
      </form>

      <div className="iactions">
        <button type="button" className="btn" disabled={off} onClick={p.onBack}>이전</button>
        <button type="button" className="btn primary" disabled={!mapped || off} onClick={p.onPreview}>미리보기</button>
      </div>
    </div>
  )
}

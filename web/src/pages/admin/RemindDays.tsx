import { useEffect, useState } from 'react'
import { ApiError, api } from '../../api/http'
import { useBiz } from '../../biz/BizContext'

/** The most days the server takes (ProjectService.MAX_REMIND_DAYS). */
const MAX_DAYS = 90

/**
 * 다시 알림: after how many days a 확인요청 or 영향확인 left waiting is told again in the bell, and every that many days
 * after. 0 turns it off. The server writes the notes each morning.
 */
export function RemindDays() {
  const { project, reload } = useBiz()
  const kept = String(project?.remindDays ?? 3)
  const [text, setText] = useState(kept)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  useEffect(() => setText(kept), [kept])
  if (!project) return null
  const save = async () => {
    const days = Number(text)
    if (text.trim() === '' || !Number.isInteger(days) || days < 0 || days > MAX_DAYS) {
      setError(`0에서 ${MAX_DAYS} 사이의 정수로 입력하세요.`)
      return
    }
    if (String(days) === kept) return
    setError('')
    setSaved(false)
    try {
      await api.put(`/api/admin/projects/${project.id}/remind-days`, { days })
      await reload()
      setSaved(true)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '저장하지 못했습니다. 다시 해 보세요.')
    }
  }
  return (
    <>
      <h3>다시 알림</h3>
      <p className="meta">답이 없는 확인요청과 확인하지 않은 영향확인은 정한 일수가 지나면 받는 사람의 알림에 다시 뜹니다. 그 뒤로도 같은 일수마다 한 번씩 뜹니다. 0이면 알리지 않습니다.</p>
      {error && <p className="err" role="alert">{error}</p>}
      <label className="field">
        <span>며칠 뒤에 알릴까요</span>
        <input className="inp sm" type="number" min={0} max={MAX_DAYS} aria-label="다시 알림 일수" value={text}
          onChange={(e) => { setText(e.target.value); setSaved(false) }} onBlur={() => void save()}
          onKeyDown={(e) => { if (e.key === 'Enter') void save() }} />
      </label>
      {saved && <span className="meta" role="status">저장됨</span>}
    </>
  )
}

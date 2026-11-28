import { useEffect, useState } from 'react'
import { ApiError, api } from '../../api/http'
import { useBiz } from '../../biz/BizContext'
import { loadMeta, type Meta } from '../../meta'

/** The lists the flow runs on: always shown (the server refuses to hide them too). */
const ALWAYS = ['BIZ_REQ', 'BA_REQ']

/** 쓰는 목록: the lists of the project's menu. A pilot leaves out what it does not use; nothing in them is deleted. */
export function HiddenLists() {
  const { project, reload } = useBiz()
  const [meta, setMeta] = useState<Meta | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    loadMeta().then(setMeta, () => setError('목록을 불러오지 못했습니다. 새로 고쳐 보세요.'))
  }, [])
  if (!project) return null
  const hidden = project.hiddenTypes ?? []
  const toggle = async (code: string, shown: boolean) => {
    setError('')
    const next = shown ? hidden.filter((c) => c !== code) : [...hidden, code]
    try {
      await api.put(`/api/admin/projects/${project.id}/hidden-types`, { types: next })
      await reload()
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '저장하지 못했습니다. 다시 해 보세요.')
    }
  }
  return (
    <>
      <h3>쓰는 목록</h3>
      <p className="meta">끈 목록은 왼쪽 메뉴에서 빠집니다. 안의 내용은 그대로 남고, 다시 켜면 돌아옵니다.</p>
      {error && <p className="err" role="alert">{error}</p>}
      <div className="listtoggles" role="group" aria-label="쓰는 목록">
        {meta?.itemTypes.filter((t) => t.kind !== 'CHILD').map((t) => (
          <label key={t.code} className="check">
            <input type="checkbox" checked={!hidden.includes(t.code)} disabled={ALWAYS.includes(t.code)}
              onChange={(e) => void toggle(t.code, e.target.checked)} />
            {t.label}
          </label>
        ))}
      </div>
    </>
  )
}

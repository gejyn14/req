import { FilePlus } from 'lucide-react'
import { useState } from 'react'

/** For a list whose items are documents: a name, then Enter or the button makes one. The list opens it on 문서. */
export function NewDocumentItem({ label, onCreate }: { label: string; onCreate: (name: string) => void }) {
  const [name, setName] = useState('')
  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    const n = name.trim()
    if (!n) return
    onCreate(n)
    setName('')
  }
  return (
    <form className="newdoc" onSubmit={submit}>
      <input type="text" className="inp sm" aria-label={`새 ${label} 이름`} placeholder={`새 ${label} 이름`} value={name} onChange={(e) => setName(e.target.value)} />
      <button type="submit" className="btn"><FilePlus />새 {label}</button>
    </form>
  )
}

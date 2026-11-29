import { Link, useLocation } from 'react-router'
import { useBiz } from '../biz/BizContext'
import { SearchBox } from '../search/SearchBox'
import { useDocumentTitle } from './title'

/**
 * 없는 화면: an address with nothing at it (a mistyped or cut link, an item gone for good, a list that is not there).
 * It says so, with the address, and offers the search and 내 할 일, rather than a page that looks like another.
 */
export function NotFound() {
  const { pathname, search } = useLocation()
  const { project } = useBiz()
  useDocumentTitle('없는 화면')
  return (
    <section className="page notfound" aria-labelledby="nf-title">
      <h2 id="nf-title">이 주소에는 화면이 없습니다</h2>
      <p className="meta">
        <span className="mono">{pathname + search}</span> · 주소가 잘렸거나 항목이 완전히 지워졌을 수 있습니다. 코드나 이름으로 찾아보세요.
      </p>
      <div className="nfacts">
        <SearchBox projectId={project?.id} label="코드나 이름으로 찾기" shortcut={false} />
        <Link className="btn" to="/">내 할 일로</Link>
      </div>
    </section>
  )
}

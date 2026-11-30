const call = (action, id) => window.__TAURI_INTERNALS__.invoke('strip', { action, id })
const box = document.getElementById('tabs')
let noticeTimer

/** Called by the app with the whole state: tabs in order, the active one, and whether a server is set. */
window.render = (state) => {
  box.replaceChildren(
    ...state.tabs.map((t) => {
      // The page's title ends with the app's name (· 요구사항 관리, or · req from an older server): a tab needs only the page.
      const name = t.title.replace(/ · (요구사항 관리|req)$/, '').trim() || t.path
      const tab = document.createElement('div')
      tab.className = 'tab'
      tab.setAttribute('role', 'tab')
      tab.setAttribute('aria-selected', String(t.id === state.active))
      tab.title = name
      tab.onclick = () => call('select', t.id)
      tab.onauxclick = (e) => e.button === 1 && call('close', t.id)
      const label = document.createElement('span')
      label.className = 'title'
      label.textContent = name
      const close = document.createElement('button')
      close.type = 'button'
      close.className = 'close'
      close.title = '탭 닫기 (Ctrl+W)'
      close.setAttribute('aria-label', `${name} 탭 닫기`)
      close.textContent = '×'
      close.onclick = (e) => {
        e.stopPropagation()
        call('close', t.id)
      }
      tab.append(label, close)
      return tab
    }),
  )
  for (const id of ['new', 'side', 'back', 'forward']) document.getElementById(id).disabled = !state.server
  document.body.classList.toggle('maximized', !!state.max)
  const max = document.getElementById('maximize')
  max.title = state.max ? '이전 크기로' : '최대화'
  max.setAttribute('aria-label', max.title)
  box.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}

/** A short message at the right end of the strip, such as where a download went. */
window.notice = (text, reveal) => {
  const el = document.getElementById('notice')
  document.getElementById('notice-text').textContent = text
  document.getElementById('reveal').hidden = !reveal
  el.hidden = false
  clearTimeout(noticeTimer)
  noticeTimer = setTimeout(() => (el.hidden = true), 10000)
}

// On macOS the system's window buttons sit at the strip's left end (main.rs TRAFFIC_X). Elsewhere the window has no
// frame and the strip draws them at its right end, as Windows does.
if (/Mac/.test(navigator.platform)) document.body.classList.add('mac')
else {
  document.body.classList.add('win')
  document.getElementById('winctl').hidden = false
}
document.getElementById('minimize').onclick = () => call('minimize')
document.getElementById('maximize').onclick = () => call('maximize')
document.getElementById('quit').onclick = () => call('quit')
document.getElementById('side').onclick = () => call('side')
document.getElementById('back').onclick = () => call('back')
document.getElementById('forward').onclick = () => call('forward')
document.getElementById('new').onclick = () => call('new')
document.getElementById('server').onclick = () => call('server')
document.getElementById('reveal').onclick = () => call('reveal')
document.addEventListener('contextmenu', (e) => e.preventDefault())
call('ready')

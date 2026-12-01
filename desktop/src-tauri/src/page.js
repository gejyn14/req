// Runs at the start of every page in the app, the server's pages included. The server's origin may call only the
// tab_key, print_page, badge and os_notify commands, so this is all it can do through the app.
(function () {
  if (window.top !== window) return
  var mac = /Mac/.test(navigator.platform)

  // The strip has the menu button beside the window buttons, as in Notion; the page then hides its own.
  function markShell() {
    document.documentElement.setAttribute('data-shell', 'desktop')
  }
  if (document.documentElement) markShell()
  else document.addEventListener('DOMContentLoaded', markShell)

  // WKWebView ignores window.print(); the app opens the print dialog instead.
  if (mac) {
    window.print = function () {
      var tauri = window.__TAURI_INTERNALS__
      if (tauri) tauri.invoke('print_page').catch(function () {})
    }
  }

  function tabKey(key, n) {
    var tauri = window.__TAURI_INTERNALS__
    if (tauri) tauri.invoke('tab_key', { key: key, n: n }).catch(function () {})
  }

  // By e.code, so the keys still work while the Korean IME is on (e.key is then 'ㅅ', 'ㅈ').
  window.addEventListener('keydown', function (e) {
    var mod = e.ctrlKey || (mac && e.metaKey)
    if (!mod || e.altKey) return
    var key = null
    var n
    if (e.code === 'Tab' && e.ctrlKey) key = e.shiftKey ? 'prev' : 'next'
    else if (e.shiftKey) return
    else if (e.code === 'KeyT') key = 'new'
    else if (e.code === 'KeyW') key = 'close'
    else if (/^Digit[1-9]$/.test(e.code)) {
      key = 'nth'
      n = Number(e.code.slice(5))
    } else if (e.code === 'KeyR') {
      e.preventDefault()
      location.reload()
      return
    }
    if (!key) return
    e.preventDefault()
    e.stopImmediatePropagation()
    tabKey(key, n)
  }, true)

  // A link opened with Ctrl (⌘ on a Mac) or the middle button goes to a new tab: window.open reaches the app's
  // new-window handler, as target=_blank links do. The page's own handlers come first (bubble phase, defaultPrevented).
  function onLink(e) {
    if (e.defaultPrevented) return
    if (!(e.button === 1 || (e.button === 0 && (e.ctrlKey || e.metaKey)))) return
    var a = e.target instanceof Element ? e.target.closest('a[href]') : null
    if (!a || a.hasAttribute('download')) return
    var url = new URL(a.href, location.href)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return
    e.preventDefault()
    window.open(url.href, '_blank')
  }
  window.addEventListener('click', onLink)
  window.addEventListener('auxclick', onLink)
})()

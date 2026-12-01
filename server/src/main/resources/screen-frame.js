// Put into every page of a screen's HTML (ScreenHtmlController). The page runs sandboxed in the screen page's frame,
// so the screen page cannot look inside it; this tells it, by message, which page of the version is showing.
(function () {
  if (window.parent === window) return
  var base = location.pathname.replace(/^(.*\/screen-html\/[0-9a-f]{32}\/).*$/, '$1')
  function post(m) {
    m.req = 'screen-html'
    window.parent.postMessage(m, '*')
  }
  function page() {
    try {
      return decodeURIComponent(location.pathname.slice(base.length))
    } catch (e) {
      return location.pathname.slice(base.length)
    }
  }
  document.addEventListener('DOMContentLoaded', function () {
    post({ type: 'page', page: page(), title: document.title })
  })
})()

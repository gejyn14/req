// Put into every page of a screen's HTML (ScreenHtmlController). The page runs sandboxed in the screen page's frame,
// so the screen page cannot look inside it; this tells it, by message, which page of the version is showing and
// when files are dragged over it.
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
  // Files dragged over the frame: the screen page puts its drop area over it (a new version).
  document.addEventListener('dragenter', function (e) {
    var types = (e.dataTransfer && e.dataTransfer.types) || []
    if (Array.prototype.indexOf.call(types, 'Files') >= 0) post({ type: 'drag' })
  })
})()

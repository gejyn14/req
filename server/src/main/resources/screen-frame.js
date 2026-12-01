// Put into every page of a screen's HTML (ScreenHtmlController). The page runs sandboxed in the screen page's frame,
// so the screen page cannot look inside it. By message this tells it which page is showing, when files are dragged
// over it, the spot clicked while it picks one, and a pin hovered or clicked; it draws the pins the screen page sends.
// It never receives what a pin holds, only its number and color, since the page's own scripts can read anything here.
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

  var pins = []
  var active = null
  var picking = false
  var hovered = null
  var host = null
  var root = null
  var marks = {}
  var outline = null

  // A closed shadow root, so the page's styles do not reach the pins and its scripts cannot easily reach in.
  function layer() {
    if (host && host.isConnected) return root
    host = document.createElement('req-pins')
    host.style.cssText = 'position:absolute;left:0;top:0;width:0;height:0;z-index:2147483647;pointer-events:none'
    root = host.attachShadow({ mode: 'closed' })
    root.innerHTML = '<style>' +
      '.p{position:absolute;box-sizing:border-box;min-width:22px;height:22px;margin:-11px 0 0 -11px;padding:0 6px;border:2px solid #fff;' +
      'border-radius:11px;color:#fff;font:600 12px/18px system-ui,sans-serif;text-align:center;cursor:pointer;pointer-events:auto;' +
      'box-shadow:0 1px 4px rgba(0,0,0,.35);user-select:none}' +
      '.p.old{opacity:.6;border-style:dashed}' +
      '.p.on{transform:scale(1.25);box-shadow:0 0 0 3px #fff,0 0 0 6px var(--c)}' +
      '.o{position:absolute;box-sizing:border-box;border:2px solid #1971c2;background:rgba(25,113,194,.08);pointer-events:none}' +
      '</style>'
    outline = document.createElement('div')
    outline.className = 'o'
    outline.hidden = true
    root.appendChild(outline)
    marks = {}
    document.documentElement.appendChild(host)
    return root
  }

  function find(selector) {
    if (!selector) return null
    try {
      return document.querySelector(selector)
    } catch (e) {
      return null
    }
  }

  // Where a pin goes now: on its element as the page lays out today, or where it was clicked when that element is gone.
  // An element there but not shown (a closed popup) hides the pin.
  function where(p) {
    var el = find(p.selector)
    if (el) {
      var r = el.getBoundingClientRect()
      if (r.width === 0 && r.height === 0) return null
      return { x: r.left + scrollX + (p.fx == null ? 0.5 : p.fx) * r.width, y: r.top + scrollY + (p.fy == null ? 0.5 : p.fy) * r.height }
    }
    return { x: p.x, y: p.y }
  }

  function draw() {
    if (!pins.length && !picking && !host) return
    var r = layer()
    var seen = {}
    pins.forEach(function (p) {
      var at = where(p)
      var m = marks[p.id]
      if (!m) {
        m = marks[p.id] = document.createElement('div')
        m.className = 'p'
        m.addEventListener('mouseenter', function () { post({ type: 'pin', act: 'hover', id: p.id }) })
        m.addEventListener('mouseleave', function () { post({ type: 'pin', act: 'hover', id: null }) })
        m.addEventListener('click', function (e) {
          e.preventDefault()
          e.stopPropagation()
          post({ type: 'pin', act: 'click', id: p.id })
        })
        r.appendChild(m)
      }
      seen[p.id] = true
      m.textContent = p.n
      m.style.background = p.color
      m.style.setProperty('--c', p.color)
      m.className = 'p' + (p.old ? ' old' : '') + (p.id === active ? ' on' : '')
      m.hidden = !at
      if (at) {
        m.style.left = at.x + 'px'
        m.style.top = at.y + 'px'
      }
    })
    Object.keys(marks).forEach(function (id) {
      if (!seen[id]) {
        marks[id].remove()
        delete marks[id]
      }
    })
    if (outline) {
      var box = picking && hovered && hovered.isConnected ? hovered.getBoundingClientRect() : null
      outline.hidden = !box
      if (box) {
        outline.style.left = box.left + scrollX + 'px'
        outline.style.top = box.top + scrollY + 'px'
        outline.style.width = box.width + 'px'
        outline.style.height = box.height + 'px'
      }
    }
  }

  var queued = false
  function schedule() {
    if (queued) return
    queued = true
    requestAnimationFrame(function () {
      queued = false
      draw()
    })
  }
  addEventListener('scroll', schedule, { capture: true, passive: true })
  addEventListener('resize', schedule)
  addEventListener('transitionend', schedule, true)
  setInterval(schedule, 400)
  document.addEventListener('DOMContentLoaded', function () {
    new MutationObserver(schedule).observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true })
  })

  // A selector for the element: its id where that is unique, else the steps down from the nearest such ancestor.
  function selectorOf(el) {
    var steps = []
    while (el && el.nodeType === 1 && el !== document.documentElement && steps.length < 16) {
      if (el.id && document.querySelectorAll('#' + CSS.escape(el.id)).length === 1) {
        steps.unshift('#' + CSS.escape(el.id))
        return steps.join(' > ')
      }
      var tag = el.localName
      var n = 1
      for (var s = el.previousElementSibling; s; s = s.previousElementSibling) if (s.localName === tag) n++
      steps.unshift(tag + ':nth-of-type(' + n + ')')
      el = el.parentElement
    }
    var path = steps.join(' > ')
    return path.length > 1900 ? null : path
  }

  function inLayer(e) {
    return host && e.composedPath && e.composedPath().indexOf(host) >= 0
  }

  // While picking, the page's own clicks are held back: the click marks the spot instead.
  function swallow(e) {
    if (!picking || inLayer(e)) return
    e.preventDefault()
    e.stopImmediatePropagation()
  }
  ;['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'dblclick', 'submit', 'contextmenu'].forEach(function (t) {
    addEventListener(t, swallow, true)
  })
  addEventListener('click', function (e) {
    if (!picking || inLayer(e)) return
    e.preventDefault()
    e.stopImmediatePropagation()
    var el = e.target && e.target.nodeType === 1 ? e.target : null
    var selector = el && el !== document.body && el !== document.documentElement ? selectorOf(el) : null
    var r = el ? el.getBoundingClientRect() : null
    var fx = selector && r && r.width ? (e.clientX - r.left) / r.width : null
    var fy = selector && r && r.height ? (e.clientY - r.top) / r.height : null
    post({ type: 'spot', page: page(), selector: selector, fx: fx, fy: fy, x: e.pageX, y: e.pageY })
  }, true)
  addEventListener('mousemove', function (e) {
    if (!picking) return
    hovered = inLayer(e) ? null : e.target
    schedule()
  }, true)
  addEventListener('keydown', function (e) {
    if (picking && e.key === 'Escape') post({ type: 'cancel' })
  }, true)

  addEventListener('message', function (e) {
    if (e.source !== window.parent) return
    var m = e.data
    if (!m || m.req !== 'screen-html') return
    if (m.type === 'pins') {
      pins = Array.isArray(m.pins) ? m.pins : []
      active = m.active == null ? null : m.active
      schedule()
    } else if (m.type === 'pick') {
      picking = !!m.on
      hovered = null
      document.documentElement.style.cursor = picking ? 'crosshair' : ''
      schedule()
    } else if (m.type === 'focus') {
      active = m.id
      var p = pins.filter(function (q) { return q.id === m.id })[0]
      var at = p && where(p)
      if (at) scrollTo({ left: Math.max(0, at.x - innerWidth / 2), top: Math.max(0, at.y - innerHeight / 2), behavior: 'smooth' })
      schedule()
    }
  })
})()

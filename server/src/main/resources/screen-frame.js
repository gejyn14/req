// Put into every page of a screen's HTML (ScreenHtmlController). The page runs sandboxed in the screen page's frame,
// so the screen page cannot look inside it. By message this tells it which page is showing, when files are dragged
// over it, the spot clicked while it picks one, and a pin hovered or clicked; it draws the pins the screen page sends.
// It never receives what a pin holds, only its number and color, since the page's own scripts can read anything here.

// With no origin the browser refuses the page localStorage, sessionStorage and cookies, and a page that reads them as it
// starts stops there. These stand in. They ride in window.name while the frame moves between the screen's pages, and
// localStorage also goes to the screen page, which keeps it for this screen in this browser and opens the frame with it
// next time (frameStore.ts), as a browser keeps a site's storage.
(function () {
  var NAME = 'req-store:'
  var LIMIT = 1000000
  var kept = { l: Object.create(null), s: Object.create(null), c: Object.create(null) }
  if (String(window.name).indexOf(NAME) === 0) {
    try {
      var got = JSON.parse(window.name.slice(NAME.length))
      Object.keys(kept).forEach(function (w) {
        var from = got && got[w]
        if (from && typeof from === 'object') {
          Object.keys(from).forEach(function (k) {
            if (typeof from[k] === 'string') kept[w][k] = from[k]
          })
        }
      })
    } catch (e) {}
  }

  var sending = null
  function send() {
    clearTimeout(sending)
    sending = null
    if (window.parent !== window) window.parent.postMessage({ req: 'screen-html', type: 'storage', data: JSON.stringify(kept.l) }, '*')
  }
  function changed(w) {
    try {
      window.name = NAME + JSON.stringify(kept)
    } catch (e) {}
    if (w === 'l' && !sending) sending = setTimeout(send, 200)
  }
  addEventListener('pagehide', function () {
    if (sending) send()
  })

  function size(data) {
    var n = 0
    for (var k in data) n += k.length + data[k].length
    return n
  }
  function storage(w) {
    var data = kept[w]
    var api = {
      getItem: function (k) {
        k = String(k)
        return k in data ? data[k] : null
      },
      setItem: function (k, v) {
        k = String(k)
        v = String(v)
        var had = k in data
        var before = data[k]
        data[k] = v
        if (size(data) > LIMIT) {
          if (had) data[k] = before
          else delete data[k]
          throw new DOMException("Failed to execute 'setItem' on 'Storage': the quota has been exceeded.", 'QuotaExceededError')
        }
        changed(w)
      },
      removeItem: function (k) {
        k = String(k)
        if (!(k in data)) return
        delete data[k]
        changed(w)
      },
      clear: function () {
        for (var k in data) delete data[k]
        changed(w)
      },
      key: function (i) {
        var keys = Object.keys(data)
        return i >= 0 && i < keys.length ? keys[i] : null
      },
    }
    // Pages also write storage.key = value and read storage.key.
    return new Proxy(api, {
      get: function (t, p) {
        if (p === 'length') return Object.keys(data).length
        if (typeof p === 'symbol' || p in t) return t[p]
        return p in data ? data[p] : undefined
      },
      set: function (t, p, v) {
        api.setItem(p, v)
        return true
      },
      deleteProperty: function (t, p) {
        api.removeItem(p)
        return true
      },
      has: function (t, p) {
        return p in data || p in t
      },
      ownKeys: function () {
        return Object.keys(data)
      },
      getOwnPropertyDescriptor: function (t, p) {
        return p in data ? { value: data[p], writable: true, enumerable: true, configurable: true } : undefined
      },
    })
  }
  ;[['localStorage', 'l'], ['sessionStorage', 's']].forEach(function (s) {
    try {
      window[s[0]].getItem('')
      return
    } catch (e) {}
    try {
      Object.defineProperty(window, s[0], { value: storage(s[1]), configurable: true, enumerable: true })
    } catch (e) {}
  })

  try {
    void document.cookie
  } catch (e) {
    var jar = kept.c
    try {
      Object.defineProperty(document, 'cookie', {
        configurable: true,
        get: function () {
          return Object.keys(jar).map(function (k) { return k ? k + '=' + jar[k] : jar[k] }).join('; ')
        },
        set: function (v) {
          var parts = String(v).split(';')
          var eq = parts[0].indexOf('=')
          var name = eq < 0 ? '' : parts[0].slice(0, eq).trim()
          var gone = parts.slice(1).some(function (p) {
            var a = p.trim().toLowerCase()
            if (a.indexOf('max-age=') === 0) return Number(a.slice(8)) <= 0
            return a.indexOf('expires=') === 0 && Date.parse(p.trim().slice(8)) <= Date.now()
          })
          if (gone) delete jar[name]
          else jar[name] = parts[0].slice(eq + 1).trim()
          changed('c')
        },
      })
    } catch (e) {}
  }
})()

;(function () {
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

// Claude Desktop talks to an extension over stdio; req answers MCP over HTTPS at /mcp. This passes each message across.
'use strict'
const fs = require('fs')
const http = require('http')
const https = require('https')
const path = require('path')
const tls = require('tls')

const url = new URL((process.env.REQ_URL || '').trim().replace(/\/+$/, '').replace(/(\/mcp)?$/, '/mcp'))
const token = (process.env.REQ_TOKEN || '').trim()
const TIMEOUT_MS = 120000

function trusted() {
  // The server's certificate is often signed by an in-house CA: trust the system's store, the CA file picked, and a
  // ca.crt shipped in the bundle.
  const out = []
  if (typeof tls.getCACertificates === 'function') {
    for (const kind of ['default', 'system']) {
      try {
        out.push(...tls.getCACertificates(kind))
      } catch {}
    }
  } else {
    out.push(...tls.rootCertificates)
  }
  for (const file of [process.env.REQ_CA, path.join(__dirname, '..', 'ca.crt')]) {
    if (file && fs.existsSync(file)) out.push(fs.readFileSync(file, 'utf8'))
  }
  return out
}
const ca = url.protocol === 'https:' ? trusted() : undefined

function post(body) {
  return new Promise((resolve, reject) => {
    const req = (url.protocol === 'https:' ? https : http).request(url, {
      method: 'POST',
      ca,
      timeout: TIMEOUT_MS,
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${token}`,
        'Content-Length': Buffer.byteLength(body),
      },
    }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }))
      res.on('error', reject)
    })
    req.on('timeout', () => req.destroy(new Error(`${TIMEOUT_MS / 1000}초 안에 답이 없습니다.`)))
    req.on('error', reject)
    req.end(body)
  })
}

const send = (m) => process.stdout.write(JSON.stringify(m) + '\n')
const failed = (id, message) => send({ jsonrpc: '2.0', id, error: { code: -32000, message } })

async function pass(line) {
  let msg
  try {
    msg = JSON.parse(line)
  } catch {
    return send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
  }
  const ids = (Array.isArray(msg) ? msg : [msg]).filter((m) => m && m.id !== undefined && m.method).map((m) => m.id)
  let res
  try {
    res = await post(line)
  } catch (e) {
    console.error('req:', e.message)
    return ids.forEach((id) => failed(id, `요구사항 관리 서버(${url.origin})에 연결하지 못했습니다. ${e.message}`))
  }
  if (res.status === 202 || !res.text) return
  let answer
  try {
    answer = JSON.parse(res.text)
  } catch {
    console.error('req:', res.status, res.text.slice(0, 300))
    return ids.forEach((id) => failed(id, `요구사항 관리 서버가 HTTP ${res.status}로 답했습니다.`))
  }
  if (res.status >= 400) {
    const why = (answer && answer.error && answer.error.message) || `HTTP ${res.status}`
    return ids.forEach((id) => failed(id, why))
  }
  for (const m of Array.isArray(answer) ? answer : [answer]) send(m)
}

let buffer = ''
let open = 0
let ended = false
const settle = () => ended && open === 0 && process.exit(0)
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let nl
  while ((nl = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, nl).trim()
    buffer = buffer.slice(nl + 1)
    if (!line) continue
    open++
    pass(line).finally(() => {
      open--
      settle()
    })
  }
})
process.stdin.on('end', () => {
  ended = true
  settle()
})
console.error(`req: ${url.origin}${url.pathname} 에 연결합니다.`)

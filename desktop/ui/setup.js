const { invoke } = window.__TAURI_INTERNALS__
const input = document.getElementById('url')
const save = document.getElementById('save')
const cancel = document.getElementById('cancel')
const error = document.getElementById('error')

invoke('server_get').then((current) => {
  if (current) {
    input.value = current
    cancel.hidden = false
    cancel.onclick = () => invoke('server_set', { url: current })
  }
  input.focus()
  input.select()
})

document.getElementById('form').onsubmit = async (e) => {
  e.preventDefault()
  save.disabled = true
  error.textContent = ''
  try {
    await invoke('server_set', { url: input.value })
  } catch (err) {
    error.textContent = String(err)
  } finally {
    save.disabled = false
  }
}

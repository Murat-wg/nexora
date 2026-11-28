'use strict'

const panel = document.getElementById('panel')

const ICONS = {
  search: `<svg viewBox="0 0 16 16" width="14" height="14"><circle cx="7" cy="7" r="4.4" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M10.3 10.3L14 14" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>`,
  suggest: `<svg viewBox="0 0 16 16" width="14" height="14"><circle cx="7" cy="7" r="4.4" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M10.3 10.3L14 14" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>`,
  history: `<svg viewBox="0 0 16 16" width="14" height="14"><circle cx="8" cy="8" r="5.6" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M8 4.8V8l2.2 1.5" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>`,
  bookmark: `<svg viewBox="0 0 16 16" width="14" height="14"><path d="M8 2.4l1.7 3.5 3.8.55-2.75 2.68.65 3.8L8 11.14l-3.4 1.79.65-3.8L2.5 6.45l3.8-.55z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg>`,
  url: `<svg viewBox="0 0 16 16" width="14" height="14"><circle cx="8" cy="8" r="5.6" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M2.6 8h10.8M8 2.4c1.6 1.6 2.4 3.4 2.4 5.6S9.6 11.9 8 13.6C6.4 11.9 5.6 10.1 5.6 8S6.4 4 8 2.4z" fill="none" stroke="currentColor" stroke-width="1.1"/></svg>`
}

let items = []
let selected = -1

function render() {
  panel.textContent = ''
  items.forEach((item, index) => {
    const row = document.createElement('div')
    row.className = 'row' + (index === selected ? ' selected' : '')
    row.dataset.index = String(index)

    const ico = document.createElement('span')
    ico.className = 'ico' + (item.type === 'search' || item.type === 'url' ? ' accent' : '')
    ico.innerHTML = ICONS[item.type] || ICONS.url

    const body = document.createElement('span')
    body.className = 'body'
    const title = document.createElement('span')
    title.className = 'title'
    title.textContent = item.title || item.url
    body.appendChild(title)
    if (item.host) {
      const host = document.createElement('span')
      host.className = 'host'
      host.textContent = item.host
      body.appendChild(host)
    }

    const enter = document.createElement('span')
    enter.className = 'enter'
    enter.textContent = '↵'

    row.append(ico, body, enter)
    row.addEventListener('mousedown', (e) => {
      e.preventDefault()
      window.suggest.pick(index)
    })
    row.addEventListener('mousemove', () => {
      if (selected !== index) {
        selected = index
        render()
      }
    })
    panel.appendChild(row)
  })
}

window.suggest.onRender((payload) => {
  items = (payload && payload.items) || []
  selected = payload && typeof payload.selected === 'number' ? payload.selected : -1
  render()
})

window.suggest.onSelect((index) => {
  selected = index
  render()
})

render()

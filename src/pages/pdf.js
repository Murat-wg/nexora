'use strict'

/* Nexora PDF görüntüleyici: yerel PDF'yi Chromium PDF motoruyla tek sayfa
   halinde gösterir; ek açıklama (vurgu, altı/üstü çizili, not, metin kutusu,
   serbest çizim) ve form (metin, onay kutusu, imza) katmanını üzerine bindirir.
   Tüm işlemler cihazda kalır; kayıtlar api.pdf üzerinden profile yazılır. */

$('#top').innerHTML = topbar(
  'PDF Görüntüleyici',
  '<span class="pdf-top-name" id="topDocName"></span>'
)

const COLORS = [
  { value: '#fde047', label: 'Sarı' },
  { value: '#fca5a5', label: 'Kırmızı' },
  { value: '#86efac', label: 'Yeşil' },
  { value: '#93c5fd', label: 'Mavi' },
  { value: '#d8b4fe', label: 'Mor' },
  { value: '#f9a8d4', label: 'Pembe' },
  { value: '#fdba74', label: 'Turuncu' },
  { value: '#ffffff', label: 'Beyaz' },
  { value: '#111827', label: 'Siyah' }
]
const ANNOTATION_LABELS = {
  highlight: 'Vurgu',
  underline: 'Altı çizili',
  strikeout: 'Üstü çizili',
  note: 'Not',
  textbox: 'Metin kutusu',
  ink: 'Çizim'
}
const FORM_LABELS = {
  text: 'Metin alanı',
  checkbox: 'Onay kutusu',
  signature: 'İmza alanı'
}
const DETECTED_LABELS = {
  text: 'Metin',
  checkbox: 'Onay kutusu',
  choice: 'Seçim',
  signature: 'İmza'
}
const DETECTED_TO_FORM = {
  text: 'text',
  checkbox: 'checkbox',
  choice: 'text',
  signature: 'signature'
}
const TOOL_KEYS = {
  v: 'select',
  h: 'highlight',
  u: 'underline',
  s: 'strikeout',
  n: 'note',
  t: 'textbox',
  d: 'ink',
  f: 'form',
  x: 'erase'
}

const state = {
  info: null,
  docId: '',
  page: 0,
  pageCount: 1,
  pageWidth: 595.28,
  pageHeight: 841.89,
  zoom: 100,
  tool: 'select',
  formType: 'text',
  color: '#fde047',
  opacity: 0.55,
  annotations: [],
  forms: {},
  formFields: [],
  detected: [],
  selected: null,
  drag: null,
  draft: null,
  dirty: false,
  saveTimer: null,
  saveSeq: 0,
  savePromise: null
}

let idCounter = 0
let frameTimer = null
let statusTimer = null

const layer = $('#pageLayer')
const frame = $('#pdfFrame')
const stage = $('#pageStage')
const stageWrap = $('#stageWrap')

/* ------------------------------ yardımcılar ------------------------------ */

function clamp(value, min, max) {
  const number = Number(value)
  if (!Number.isFinite(number)) return min
  return Math.min(max, Math.max(min, number))
}

function round4(value) {
  return Math.round(clamp(value, 0, 1) * 10000) / 10000
}

function round2(value) {
  return Math.round(Number(value) * 100) / 100
}

function newId(prefix) {
  idCounter += 1
  return (
    prefix +
    Date.now().toString(36) +
    idCounter.toString(36) +
    Math.floor(Math.random() * 46656).toString(36)
  )
}

function pct(value) {
  return (clamp(value, 0, 1) * 100).toFixed(3)
}

function isDarkColor(color) {
  const clean = String(color || '').replace('#', '')
  if (!/^[0-9a-f]{6}$/i.test(clean)) return false
  const r = parseInt(clean.slice(0, 2), 16)
  const g = parseInt(clean.slice(2, 4), 16)
  const b = parseInt(clean.slice(4, 6), 16)
  return (r * 299 + g * 587 + b * 114) / 1000 < 90
}

function currentAnnotation() {
  if (!state.selected || state.selected.kind !== 'annotation') return null
  return state.annotations.find((item) => item.id === state.selected.id) || null
}

function currentField() {
  if (!state.selected || state.selected.kind !== 'field') return null
  return state.formFields.find((item) => item.id === state.selected.id) || null
}

function getItem(selection) {
  if (!selection) return null
  if (selection.kind === 'annotation') {
    return state.annotations.find((item) => item.id === selection.id) || null
  }
  return state.formFields.find((item) => item.id === selection.id) || null
}

function fieldValue(field) {
  if (!field) return ''
  if (Object.prototype.hasOwnProperty.call(state.forms, field.id)) {
    return state.forms[field.id]
  }
  return field.type === 'checkbox' ? false : ''
}

function snapshot() {
  return {
    annotations: state.annotations,
    forms: state.forms,
    formFields: state.formFields
  }
}

/* ------------------------------- durum/UI -------------------------------- */

function showStatus(message, kind = '') {
  const el = $('#status')
  if (!el) return
  el.textContent = message || ''
  el.className = kind ? `pdf-status notice ${kind}` : 'pdf-status notice'
  el.hidden = !message
  clearTimeout(statusTimer)
  if (message) {
    statusTimer = setTimeout(() => {
      el.hidden = true
    }, kind === 'fail' ? 5200 : 3600)
  }
}

function showEmpty(title, text, loading = false) {
  $('#emptyTitle').textContent = title
  $('#emptyText').textContent = text
  const button = $('#pickEmptyBtn')
  button.disabled = !!loading
  button.textContent = loading ? 'Yükleniyor…' : 'PDF dosyası aç'
  $('#emptyWrap').hidden = false
  $('#shell').hidden = true
}

function updateSaveState(text, kind = '') {
  const el = $('#saveState')
  if (!el) return
  el.textContent = text
  el.className = kind ? `save-pill ${kind}` : 'save-pill'
}

function renderDocSummary() {
  const info = state.info
  if (!info) return
  const nameEl = $('#docName')
  nameEl.textContent = info.name || 'PDF belgesi'
  nameEl.title = info.path || ''
  const meta = [fmtBytes(info.size), `${state.pageCount} sayfa`]
  if (info.version) meta.push('PDF ' + info.version)
  if (info.rotation) meta.push(info.rotation + '° döndürülmüş')
  $('#docMeta').textContent = meta.join(' · ')
  $('#docCounts').textContent =
    `${state.annotations.length} ek açıklama · ${state.formFields.length} form alanı`
}

function renderPageControls() {
  const input = $('#pageInput')
  input.max = String(state.pageCount)
  input.value = String(state.page + 1)
  $('#pageTotal').textContent = `/ ${state.pageCount}`
  $('#prevPageBtn').disabled = state.page <= 0
  $('#nextPageBtn').disabled = state.page >= state.pageCount - 1
}

function renderColorButtons() {
  $('#colorButtons').innerHTML = COLORS.map(
    (color) =>
      `<button class="color-dot" type="button" data-color="${color.value}" style="--dot:${color.value}" title="${esc(color.label)}" aria-label="${esc(color.label)}"></button>`
  ).join('')
}

function syncToolbar() {
  $$('.tool-btn').forEach((button) => {
    const active = button.dataset.tool === state.tool
    button.classList.toggle('active', active)
    button.setAttribute('aria-pressed', active ? 'true' : 'false')
  })
  $$('.color-dot').forEach((button) => {
    button.classList.toggle('active', button.dataset.color === state.color)
  })
  const formSelect = $('#formType')
  if (formSelect.value !== state.formType) formSelect.value = state.formType
  const opacityInput = $('#opacityRange')
  if (Number(opacityInput.value) !== Number(state.opacity)) {
    opacityInput.value = String(state.opacity)
  }
  $('#zoomResetBtn').textContent = `${state.zoom}%`
  layer.dataset.tool = state.tool
  layer.classList.toggle('overlay-active', !['select', 'erase'].includes(state.tool))
}

/* ------------------------------- çizim HTML ------------------------------ */

function inkPath(points) {
  if (!Array.isArray(points) || !points.length) return ''
  return points
    .map((point, index) => {
      const x = (clamp(point[0], 0, 1) * 1000).toFixed(2)
      const y = (clamp(point[1], 0, 1) * 1000).toFixed(2)
      return `${index === 0 ? 'M' : 'L'} ${x} ${y}`
    })
    .join(' ')
}

function annotationHTML(annotation, selected) {
  const style = [
    `left:${pct(annotation.x)}%`,
    `top:${pct(annotation.y)}%`,
    `width:${pct(annotation.w)}%`,
    `height:${pct(annotation.h)}%`,
    `--ann-color:${esc(annotation.color)}`
  ]
  const opacity = Number.isFinite(Number(annotation.opacity))
    ? clamp(Number(annotation.opacity), 0.1, 1)
    : 0.55
  let body = ''
  if (annotation.type === 'highlight') {
    style.push(`background:${esc(annotation.color)}`, `opacity:${opacity}`)
  } else if (annotation.type === 'underline' || annotation.type === 'strikeout') {
    style.push(`opacity:${opacity}`)
  } else if (annotation.type === 'note') {
    style.push(
      `background:${esc(annotation.color)}`,
      `opacity:${opacity}`,
      `color:${isDarkColor(annotation.color) ? '#ffffff' : '#111827'}`
    )
    body =
      '<span class="ann-note-dot" aria-hidden="true"></span>' +
      `<span class="ann-text">${esc(annotation.text || 'Not')}</span>`
  } else if (annotation.type === 'textbox') {
    style.push(`opacity:${opacity}`)
    body = `<span class="ann-text">${esc(annotation.text || 'Metin kutusu')}</span>`
  }
  const label = ANNOTATION_LABELS[annotation.type] || 'Ek açıklama'
  const title = annotation.text ? `${label}: ${annotation.text.slice(0, 90)}` : label
  return (
    `<div class="ann ann-${esc(annotation.type)}${selected ? ' selected' : ''}" ` +
    `data-ann-id="${esc(annotation.id)}" style="${style.join(';')}" title="${esc(title)}">${body}</div>`
  )
}

function fieldHTML(field, selected) {
  const value = fieldValue(field)
  const style =
    `left:${pct(field.x)}%;top:${pct(field.y)}%;width:${pct(field.w)}%;height:${pct(field.h)}%;`
  let body = ''
  let extra = ''
  if (field.type === 'checkbox') {
    extra = value ? ' is-checked' : ''
    body =
      `<span class="field-check" aria-hidden="true">${value ? '✓' : ''}</span>` +
      `<span class="field-name">${esc(field.name)}</span>`
  } else {
    const text = String(value == null ? '' : value)
    body = `<span class="field-value${field.type === 'signature' ? ' signature' : ''}${text ? '' : ' is-empty'}">${esc(text || field.name)}</span>`
  }
  const classes =
    `form-field form-${esc(field.type)}${extra}${selected ? ' selected' : ''}`
  return (
    `<div class="${classes}" data-field-id="${esc(field.id)}" style="${style}" title="${esc(field.name)}">` +
    `${body}</div>`
  )
}

function draftRectHTML(draft) {
  const x = Math.min(draft.start.x, draft.cur.x)
  const y = Math.min(draft.start.y, draft.cur.y)
  const w = Math.abs(draft.cur.x - draft.start.x)
  const h = Math.abs(draft.cur.y - draft.start.y)
  const style = `left:${pct(x)}%;top:${pct(y)}%;width:${pct(w)}%;height:${pct(h)}%;`
  const cls = draft.kind === 'form' ? 'draft-form' : 'draft-rect'
  return `<div class="${cls}" style="${style}"></div>`
}

function renderLayer() {
  const selectedAnnotationId =
    state.selected && state.selected.kind === 'annotation' ? state.selected.id : ''
  const selectedFieldId =
    state.selected && state.selected.kind === 'field' ? state.selected.id : ''
  let html = ''
  let ink = ''

  for (const annotation of state.annotations) {
    if (annotation.page !== state.page) continue
    const selected = annotation.id === selectedAnnotationId
    if (annotation.type === 'ink') {
      const d = inkPath(annotation.points)
      if (d) {
        ink +=
          `<path d="${d}" stroke="${esc(annotation.color)}" stroke-width="2.6" ` +
          `opacity="${clamp(Number(annotation.opacity) || 0.75, 0.1, 1)}" />`
      }
      const title = annotation.text ? ` title="${esc('Çizim: ' + annotation.text.slice(0, 90))}"` : ' title="Çizim"'
      html +=
        `<div class="ink-hit${selected ? ' selected' : ''}" data-ann-id="${esc(annotation.id)}" ` +
        `style="left:${pct(annotation.x)}%;top:${pct(annotation.y)}%;width:${pct(annotation.w)}%;height:${pct(annotation.h)}%;"${title}></div>`
    } else {
      html += annotationHTML(annotation, selected)
    }
  }

  if (state.draft && state.draft.kind === 'ink') {
    const d = inkPath(state.draft.points)
    if (d) {
      ink +=
        `<path d="${d}" stroke="${esc(state.color)}" stroke-width="2.6" ` +
        'stroke-dasharray="5 4" opacity="0.85" />'
    }
  }

  html +=
    `<svg class="ink-svg" viewBox="0 0 1000 1000" preserveAspectRatio="none" aria-hidden="true">${ink}</svg>`

  for (const field of state.formFields) {
    if (field.page !== state.page) continue
    html += fieldHTML(field, field.id === selectedFieldId)
  }

  if (state.draft && (state.draft.kind === 'rect' || state.draft.kind === 'form')) {
    html += draftRectHTML(state.draft)
  }

  layer.innerHTML = html
}

/* ------------------------------ yan panel -------------------------------- */

function inspectorEmptyHTML() {
  return (
    '<p class="inspector-empty">Bir ek açıklamaya veya form alanına tıklayarak seçin. ' +
    'Kısayollar: <kbd>V</kbd> seç, <kbd>H</kbd> vurgu, <kbd>U</kbd> altı çizili, ' +
    '<kbd>S</kbd> üstü çizili, <kbd>N</kbd> not, <kbd>T</kbd> metin, <kbd>D</kbd> çizim, ' +
    '<kbd>F</kbd> form, <kbd>X</kbd> sil. Seçili öğeyi <kbd>Delete</kbd> ile kaldırabilir, ' +
    '<kbd>Esc</kbd> ile aracı bırakabilirsiniz.</p>'
  )
}

function fieldEditorHTML(field, value, id) {
  if (field.type === 'checkbox') {
    return (
      `<label class="field-check-row"><input type="checkbox" id="${id}" ` +
      `data-field-value="${esc(field.id)}"${value ? ' checked' : ''} />` +
      '<span>İşaretli</span></label>'
    )
  }
  const signature = field.type === 'signature'
  return (
    `<input class="side-input${signature ? ' signature' : ''}" id="${id}" type="text" ` +
    `maxlength="4000" data-field-value="${esc(field.id)}" value="${esc(value == null ? '' : value)}" ` +
    'placeholder="Değer girin…" autocomplete="off" />'
  )
}

function renderInspector() {
  const box = $('#inspector')
  const title = $('#inspectorTitle')
  const item = getItem(state.selected)
  if (!item) {
    state.selected = null
    title.textContent = 'Seçili öğe'
    box.innerHTML = inspectorEmptyHTML()
    return
  }

  if (state.selected.kind === 'annotation') {
    title.textContent = 'Ek açıklama'
    const isText = item.type === 'note' || item.type === 'textbox'
    const typeLabel = ANNOTATION_LABELS[item.type] || 'Ek açıklama'
    const textField = isText
      ? `<label class="inspector-field"><span>${item.type === 'note' ? 'Not metni' : 'Metin'}</span>` +
        `<textarea class="side-textarea" id="annText" maxlength="4000" ` +
        `placeholder="${item.type === 'note' ? 'Notunuzu yazın…' : 'Metin girin…'}">${esc(item.text || '')}</textarea></label>`
      : '<p class="inspector-empty">Rengi ve opaklığı üstteki araç çubuğundan değiştirebilir, sayfa üzerinde sürükleyerek taşıyabilirsiniz.</p>'
    box.innerHTML =
      `<span class="inspector-type">${esc(typeLabel)} · Sayfa ${item.page + 1}</span>` +
      textField +
      '<div class="inspector-actions">' +
      '<button class="btn" id="deselectBtn" type="button">Seçimi bırak</button>' +
      '<button class="btn danger" id="deleteSelectedBtn" type="button">Sil</button>' +
      '</div>'
    return
  }

  title.textContent = 'Form alanı'
  const value = fieldValue(item)
  const typeLabel = FORM_LABELS[item.type] || item.type
  const typeOptions = Object.entries(FORM_LABELS)
    .map(
      ([key, label]) =>
        `<option value="${key}"${key === item.type ? ' selected' : ''}>${esc(label)}</option>`
    )
    .join('')
  box.innerHTML =
    `<span class="inspector-type">${esc(typeLabel)} · Sayfa ${item.page + 1}</span>` +
    '<label class="inspector-field"><span>Alan adı</span>' +
    `<input class="side-input" id="fieldName" type="text" maxlength="120" value="${esc(item.name)}" autocomplete="off" /></label>` +
    '<label class="inspector-field"><span>Alan türü</span>' +
    `<select class="side-select" id="fieldType">${typeOptions}</select></label>` +
    `<div class="inspector-field"><span>Değer</span>${fieldEditorHTML(item, value, 'fieldValue')}</div>` +
    '<div class="inspector-actions">' +
    '<button class="btn" id="deselectBtn" type="button">Seçimi bırak</button>' +
    '<button class="btn danger" id="deleteSelectedBtn" type="button">Sil</button>' +
    '</div>'
}

function renderFieldList() {
  const list = $('#fieldList')
  $('#fieldCount').textContent = String(state.formFields.length)
  if (!state.formFields.length) {
    list.innerHTML =
      '<div class="side-list-empty">Henüz form alanı yok. Araç çubuğundan <b>Form</b> aracını seçip sayfaya tıklayın veya sürükleyin.</div>'
    return
  }
  const selectedId =
    state.selected && state.selected.kind === 'field' ? state.selected.id : ''
  list.innerHTML = state.formFields
    .map((field) => {
      const value = fieldValue(field)
      const selected = field.id === selectedId
      const editor =
        field.type === 'checkbox'
          ? `<label class="field-check-row"><input type="checkbox" data-field-value="${esc(field.id)}"${value ? ' checked' : ''} /><span>İşaretli</span></label>`
          : `<input class="field-input${field.type === 'signature' ? ' signature' : ''}" type="text" maxlength="4000" data-field-value="${esc(field.id)}" value="${esc(value == null ? '' : value)}" placeholder="Değer girin…" autocomplete="off" />`
      return (
        `<div class="field-row${selected ? ' selected' : ''}" data-field-row="${esc(field.id)}">` +
        '<div class="field-row-head">' +
        `<button class="field-select" type="button" data-field-select="${esc(field.id)}" title="Alanı seç ve sayfasına git">` +
        `<span class="field-label">${esc(field.name)}</span>` +
        `<span class="field-type-badge">${esc(FORM_LABELS[field.type] || field.type)}</span>` +
        `<span class="field-page-badge">s.${field.page + 1}</span>` +
        '</button></div>' +
        editor +
        '</div>'
      )
    })
    .join('')
}

function renderDetected() {
  const card = $('#detectedCard')
  const list = $('#detectedList')
  const detected = state.detected || []
  card.hidden = !detected.length
  $('#detectedCount').textContent = String(detected.length)
  if (!detected.length) {
    list.innerHTML = ''
    return
  }
  const names = new Set(state.formFields.map((field) => field.name))
  list.innerHTML = detected
    .map((field, index) => {
      const added = names.has(field.name)
      const typeLabel = DETECTED_LABELS[field.type] || field.type
      return (
        '<div class="detected-row">' +
        '<div class="detected-info">' +
        `<span class="detected-name" title="${esc(field.name)}">${esc(field.name)}</span>` +
        `<span class="detected-type">${esc(typeLabel)}</span>` +
        '</div>' +
        `<button class="detected-add" type="button" data-detected-index="${index}"${added ? ' disabled' : ''}>` +
        `${added ? 'Eklendi' : 'Ekle'}</button>` +
        '</div>'
      )
    })
    .join('')
}

function renderAll() {
  syncToolbar()
  renderDocSummary()
  renderPageControls()
  renderLayer()
  renderInspector()
  renderFieldList()
  renderDetected()
}

function syncInspectorValue(id) {
  const field = state.formFields.find((item) => item.id === id)
  if (!field) return
  if (!state.selected || state.selected.kind !== 'field' || state.selected.id !== id) return
  const input = document.getElementById('fieldValue')
  if (!input) return
  const value = fieldValue(field)
  if (input.type === 'checkbox') input.checked = !!value
  else if (document.activeElement !== input) input.value = value == null ? '' : String(value)
}

function syncFieldRowValue(id) {
  const field = state.formFields.find((item) => item.id === id)
  if (!field) return
  const row = document.querySelector(`[data-field-row="${id}"]`)
  if (!row) return
  const input = row.querySelector('[data-field-value]')
  if (!input) return
  const value = fieldValue(field)
  if (input.type === 'checkbox') input.checked = !!value
  else if (document.activeElement !== input) input.value = value == null ? '' : String(value)
}

/* ------------------------------ sayfa/çerçeve ----------------------------- */

function layoutStage() {
  if (!state.info || $('#shell').hidden) return
  const width = Math.max(120, stageWrap.clientWidth - 56)
  const height = Math.max(120, stageWrap.clientHeight - 56)
  const fit = Math.min(width / state.pageWidth, height / state.pageHeight)
  const scale = Math.max(0.08, fit * (state.zoom / 100))
  stage.style.width = `${Math.round(state.pageWidth * scale)}px`
  stage.style.height = `${Math.round(state.pageHeight * scale)}px`
}

function scrollStageHome() {
  requestAnimationFrame(() => {
    stageWrap.scrollTop = 0
    stageWrap.scrollLeft = Math.max(0, (stageWrap.scrollWidth - stageWrap.clientWidth) / 2)
  })
}

function loadFrame() {
  if (!state.info || !state.info.url) return
  $('#frameLoading').hidden = false
  clearTimeout(frameTimer)
  const pageNumber = state.page + 1
  frame.src =
    state.info.url +
    `&p=${pageNumber}#page=${pageNumber}&toolbar=0&navpanes=0&scrollbar=0&view=Fit`
  frameTimer = setTimeout(() => {
    $('#frameLoading').hidden = true
  }, 1800)
}

function applyPage(page, opts = {}) {
  const requested = Math.floor(Number(page))
  if (!Number.isFinite(requested)) return false
  const next = clamp(requested, 0, state.pageCount - 1)
  if (next === state.page) return false
  state.page = next
  state.draft = null
  state.drag = null
  if (opts.clearSelection) state.selected = null
  loadFrame()
  if (opts.scroll !== false) scrollStageHome()
  return true
}

function setPage(page) {
  if (applyPage(page, { clearSelection: true })) renderAll()
}

function setZoom(next) {
  const value = clamp(Math.round(Number(next) / 10) * 10, 50, 300)
  if (!Number.isFinite(value) || value === state.zoom) return
  state.zoom = value
  layoutStage()
  syncToolbar()
}

/* --------------------------------- kayıt --------------------------------- */

function scheduleSave() {
  if (!state.info) return
  state.dirty = true
  clearTimeout(state.saveTimer)
  updateSaveState('Kaydediliyor…', 'saving')
  state.saveTimer = setTimeout(() => {
    state.saveTimer = null
    saveNow().catch(() => {})
  }, 250)
}

async function saveNow() {
  if (!state.info) return null
  clearTimeout(state.saveTimer)
  state.saveTimer = null
  if (!state.dirty) return null
  const seq = ++state.saveSeq
  const payload = snapshot()
  state.dirty = false
  updateSaveState('Kaydediliyor…', 'saving')
  const run = (async () => {
    try {
      const result = await api.pdf.save(state.docId, payload)
      if (state.saveSeq === seq) {
        if (result && result.ok) {
          updateSaveState('Kaydedildi')
        } else {
          state.dirty = true
          updateSaveState('Kaydedilemedi', 'error')
        }
      }
      return result
    } catch (err) {
      if (state.saveSeq === seq) {
        state.dirty = true
        updateSaveState('Kaydedilemedi', 'error')
      }
      throw err
    }
  })()
  state.savePromise = run.catch(() => {})
  return run
}

async function flushSave() {
  if (!state.info) return
  clearTimeout(state.saveTimer)
  state.saveTimer = null
  if (state.dirty) {
    try {
      await saveNow()
    } catch {
      /* hata durumu arayüzde gösterildi */
    }
  } else if (state.savePromise) {
    try {
      await state.savePromise
    } catch {
      /* yoksay */
    }
  }
}

/* ------------------------------ belge yükleme ----------------------------- */

async function loadDocument(path) {
  showEmpty('PDF yükleniyor…', 'Belge cihazınızdan okunuyor.', true)
  let info = null
  try {
    info = await api.pdf.info(path)
  } catch (err) {
    info = { error: (err && err.message) || String(err) }
  }
  if (!info || info.error) {
    showEmpty(
      'PDF açılamadı',
      (info && info.error) || 'Dosya bulunamadı veya geçerli bir PDF değil.'
    )
    return
  }

  state.info = info
  state.docId = info.id
  state.pageCount = Math.max(1, Math.floor(Number(info.pageCount) || 1))
  state.pageWidth = Number(info.pageWidth) > 0 ? Number(info.pageWidth) : 595.28
  state.pageHeight = Number(info.pageHeight) > 0 ? Number(info.pageHeight) : 841.89
  state.page = 0
  state.zoom = 100
  state.tool = 'select'
  state.selected = null
  state.drag = null
  state.draft = null
  const record = info.record || {}
  state.annotations = Array.isArray(record.annotations) ? record.annotations : []
  state.forms =
    record.forms && typeof record.forms === 'object' && !Array.isArray(record.forms)
      ? { ...record.forms }
      : {}
  state.formFields = Array.isArray(record.formFields) ? record.formFields : []
  state.detected = Array.isArray(info.formFields) ? info.formFields : []
  state.dirty = false
  state.saveSeq = 0
  state.savePromise = null
  clearTimeout(state.saveTimer)
  state.saveTimer = null

  $('#emptyWrap').hidden = true
  $('#shell').hidden = false
  $('#topDocName').textContent = info.name || ''
  document.title = `${info.name || 'PDF'} — PDF Görüntüleyici`
  updateSaveState('Kaydedildi')
  renderAll()
  layoutStage()
  loadFrame()
  requestAnimationFrame(() => {
    layoutStage()
    scrollStageHome()
  })
}

async function pickPdf() {
  try {
    const picked = await api.pdf.pick()
    if (!picked || picked.canceled) return
    if (picked.error) {
      if (state.info) showStatus(picked.error, 'fail')
      else showEmpty('PDF açılamadı', picked.error)
      return
    }
    if (!picked.path) return
    await flushSave()
    location.href = 'nexora://pdf?path=' + encodeURIComponent(picked.path)
  } catch (err) {
    const message = 'PDF seçilemedi: ' + ((err && err.message) || String(err))
    if (state.info) showStatus(message, 'fail')
    else showEmpty('PDF açılamadı', message)
  }
}

async function exportJSON() {
  if (!state.info) return
  try {
    await flushSave()
    const result = await api.pdf.exportJSON(state.docId, snapshot())
    if (!result || result.cancelled) return
    if (result.error) {
      showStatus('Dışa aktarılamadı: ' + result.error, 'fail')
      return
    }
    showStatus(`Dışa aktarıldı: ${result.path}`, 'done')
  } catch (err) {
    showStatus('Dışa aktarılamadı: ' + ((err && err.message) || String(err)), 'fail')
  }
}

async function clearAll() {
  if (!state.info) return
  if (!state.annotations.length && !state.formFields.length) {
    showStatus('Temizlenecek ek açıklama veya form alanı yok.', '')
    return
  }
  const ok = window.confirm(
    'Bu PDF için tüm ek açıklamalar ve form alanları silinsin mi? Orijinal PDF dosyası değişmez.'
  )
  if (!ok) return
  await flushSave()
  state.annotations = []
  state.formFields = []
  state.forms = {}
  state.selected = null
  state.drag = null
  state.draft = null
  clearTimeout(state.saveTimer)
  state.saveTimer = null
  state.dirty = false
  state.saveSeq += 1
  renderAll()
  updateSaveState('Kaydediliyor…', 'saving')
  try {
    const result = await api.pdf.clear(state.docId)
    if (!result || result.error) throw new Error((result && result.error) || 'Kayıt temizlenemedi')
    updateSaveState('Kaydedildi')
    showStatus('Tüm ek açıklamalar ve form alanları temizlendi.', 'done')
  } catch (err) {
    updateSaveState('Kaydedilemedi', 'error')
    showStatus('Kayıt temizlenemedi: ' + ((err && err.message) || String(err)), 'fail')
    scheduleSave()
  }
}

/* ------------------------------ araç eylemleri ---------------------------- */

function syncSelectionFromItem() {
  if (!state.selected || state.selected.kind !== 'annotation') return
  const annotation = currentAnnotation()
  if (!annotation) return
  if (COLORS.some((color) => color.value === annotation.color)) {
    state.color = annotation.color
  }
  state.opacity = clamp(Number(annotation.opacity) || 0.55, 0.2, 1)
}

const DEFAULT_TOOL_OPACITY = {
  highlight: 0.55,
  underline: 0.9,
  strikeout: 0.9,
  ink: 0.85,
  note: 0.95,
  textbox: 0.95
}

function setTool(tool) {
  if (!['select', 'highlight', 'underline', 'strikeout', 'note', 'textbox', 'ink', 'form', 'erase'].includes(tool)) {
    return
  }
  if (state.tool === tool) {
    state.draft = null
    state.drag = null
    syncToolbar()
    return
  }
  state.tool = tool
  state.draft = null
  state.drag = null
  /* Araç değiştirince önceki seçim ve opaklığı yeni öğeye taşınmasın. */
  state.selected = null
  if (Object.prototype.hasOwnProperty.call(DEFAULT_TOOL_OPACITY, tool)) {
    state.opacity = DEFAULT_TOOL_OPACITY[tool]
  }
  renderAll()
}

function pickColor(color) {
  if (!COLORS.some((item) => item.value === color)) return
  state.color = color
  const annotation = currentAnnotation()
  if (annotation) {
    annotation.color = color
    annotation.updatedAt = Date.now()
    scheduleSave()
    renderLayer()
  }
  syncToolbar()
}

function pickOpacity(value) {
  const opacity = round2(clamp(value, 0.2, 1))
  state.opacity = opacity
  const annotation = currentAnnotation()
  if (annotation) {
    annotation.opacity = opacity
    annotation.updatedAt = Date.now()
    scheduleSave()
    renderLayer()
  }
  syncToolbar()
}

function uniqueFieldName(type) {
  const base = FORM_LABELS[type] || 'Alan'
  const names = new Set(state.formFields.map((field) => field.name))
  for (let index = 1; index < 100000; index++) {
    const candidate = `${base} ${index}`
    if (!names.has(candidate)) return candidate
  }
  return `${base} ${Date.now().toString(36)}`
}

function defaultFieldRectAt(point, type) {
  const width = type === 'checkbox' ? 0.24 : type === 'signature' ? 0.27 : 0.28
  const height = type === 'signature' ? 0.075 : 0.058
  return {
    x: clamp(point.x, 0, 1 - width),
    y: clamp(point.y, 0, 1 - height),
    w: width,
    h: height
  }
}

function createFieldObject(name, type, rect, page) {
  return {
    id: newId('f'),
    name: String(name || '').trim().slice(0, 120) || uniqueFieldName(type),
    type: FORM_LABELS[type] ? type : 'text',
    page,
    x: round4(rect.x),
    y: round4(rect.y),
    w: round4(Math.max(0.06, rect.w)),
    h: round4(Math.max(0.035, rect.h))
  }
}

function addFieldObject(field) {
  state.formFields.push(field)
  state.forms[field.id] = field.type === 'checkbox' ? false : ''
  state.selected = { kind: 'field', id: field.id }
  state.tool = 'select'
  scheduleSave()
  renderAll()
}

function removeAnnotation(id) {
  const index = state.annotations.findIndex((item) => item.id === id)
  if (index < 0) return
  state.annotations.splice(index, 1)
  if (state.selected && state.selected.kind === 'annotation' && state.selected.id === id) {
    state.selected = null
  }
  scheduleSave()
  renderAll()
}

function removeField(id) {
  const index = state.formFields.findIndex((item) => item.id === id)
  if (index < 0) return
  state.formFields.splice(index, 1)
  delete state.forms[id]
  if (state.selected && state.selected.kind === 'field' && state.selected.id === id) {
    state.selected = null
  }
  scheduleSave()
  renderAll()
}

function deleteSelected() {
  if (!state.selected) return
  if (state.selected.kind === 'annotation') removeAnnotation(state.selected.id)
  else removeField(state.selected.id)
}

function addNoteAt(point) {
  const w = 0.12
  const h = 0.065
  const x = clamp(point.x - w / 2, 0, 1 - w)
  const y = clamp(point.y - h / 2, 0, 1 - h)
  const now = Date.now()
  const annotation = {
    id: newId('a'),
    type: 'note',
    page: state.page,
    x: round4(x),
    y: round4(y),
    w,
    h,
    color: state.color,
    opacity: 0.95,
    text: '',
    points: [],
    createdAt: now,
    updatedAt: now
  }
  state.annotations.push(annotation)
  state.selected = { kind: 'annotation', id: annotation.id }
  state.tool = 'select'
  state.opacity = 0.95
  scheduleSave()
  renderAll()
  setTimeout(() => {
    const textarea = $('#annText')
    if (textarea) textarea.focus()
  }, 0)
}

function addTextboxAt(point) {
  const w = 0.28
  const h = 0.065
  const x = clamp(point.x - w / 4, 0, 1 - w)
  const y = clamp(point.y - h / 2, 0, 1 - h)
  const now = Date.now()
  const annotation = {
    id: newId('a'),
    type: 'textbox',
    page: state.page,
    x: round4(x),
    y: round4(y),
    w,
    h,
    color: state.color,
    opacity: 0.95,
    text: '',
    points: [],
    createdAt: now,
    updatedAt: now
  }
  state.annotations.push(annotation)
  state.selected = { kind: 'annotation', id: annotation.id }
  state.tool = 'select'
  state.opacity = 0.95
  scheduleSave()
  renderAll()
  setTimeout(() => {
    const textarea = $('#annText')
    if (textarea) textarea.focus()
  }, 0)
}

function finalizeRectDraft(draft, point) {
  const x1 = Math.min(draft.start.x, point.x)
  const x2 = Math.max(draft.start.x, point.x)
  const y1 = Math.min(draft.start.y, point.y)
  const y2 = Math.max(draft.start.y, point.y)
  let w = x2 - x1
  let h = y2 - y1
  if (w < 0.006 || h < 0.003) {
    renderLayer()
    showStatus('Alan oluşturmak için sayfa üzerinde sürükleyin.', '')
    return
  }
  let x = x1
  let y = y1
  if (w < 0.012) w = Math.min(0.012, 1 - x)
  if (h < 0.012) h = Math.min(0.012, 1 - y)
  if (x + w > 1) x = Math.max(0, 1 - w)
  if (y + h > 1) y = Math.max(0, 1 - h)
  const now = Date.now()
  const annotation = {
    id: newId('a'),
    type: draft.type,
    page: state.page,
    x: round4(x),
    y: round4(y),
    w: round4(w),
    h: round4(h),
    color: state.color,
    opacity: round2(state.opacity),
    text: '',
    points: [],
    createdAt: now,
    updatedAt: now
  }
  state.annotations.push(annotation)
  state.selected = { kind: 'annotation', id: annotation.id }
  scheduleSave()
  renderAll()
}

function finalizeInkDraft(draft) {
  const raw = draft.points.slice(0, 2000).map((point) => [round4(point[0]), round4(point[1])])
  if (raw.length < 2) {
    renderLayer()
    return
  }
  let minX = 1
  let minY = 1
  let maxX = 0
  let maxY = 0
  for (const point of raw) {
    minX = Math.min(minX, point[0])
    minY = Math.min(minY, point[1])
    maxX = Math.max(maxX, point[0])
    maxY = Math.max(maxY, point[1])
  }
  const pad = 0.004
  let x = clamp(minX - pad, 0, 1)
  let y = clamp(minY - pad, 0, 1)
  let w = Math.max(0.01, clamp(maxX + pad, 0, 1) - x)
  let h = Math.max(0.01, clamp(maxY + pad, 0, 1) - y)
  if (x + w > 1) x = Math.max(0, 1 - w)
  if (y + h > 1) y = Math.max(0, 1 - h)
  const now = Date.now()
  const opacity = Math.max(0.75, state.opacity)
  const annotation = {
    id: newId('a'),
    type: 'ink',
    page: state.page,
    x: round4(x),
    y: round4(y),
    w: round4(w),
    h: round4(h),
    color: state.color,
    opacity: round2(opacity),
    text: '',
    points: raw,
    createdAt: now,
    updatedAt: now
  }
  state.annotations.push(annotation)
  state.selected = { kind: 'annotation', id: annotation.id }
  state.opacity = round2(opacity)
  scheduleSave()
  renderAll()
}

function finalizeFormDraft(draft, point) {
  const x1 = Math.min(draft.start.x, point.x)
  const x2 = Math.max(draft.start.x, point.x)
  const y1 = Math.min(draft.start.y, point.y)
  const y2 = Math.max(draft.start.y, point.y)
  let rect
  if (x2 - x1 < 0.01 && y2 - y1 < 0.008) {
    rect = defaultFieldRectAt(draft.start, state.formType)
  } else {
    let w = Math.min(0.95, Math.max(0.06, x2 - x1))
    let h = Math.min(0.5, Math.max(0.035, y2 - y1))
    rect = { x: clamp(x1, 0, 1 - w), y: clamp(y1, 0, 1 - h), w, h }
  }
  const field = createFieldObject(
    uniqueFieldName(state.formType),
    state.formType,
    rect,
    state.page
  )
  addFieldObject(field)
}

function addDetectedField(index) {
  const detected = state.detected[index]
  if (!detected) return
  const name = String(detected.name || '').trim().slice(0, 120)
  if (!name) return
  if (state.formFields.some((field) => field.name === name)) {
    showStatus('Bu alan zaten eklenmiş.', '')
    return
  }
  const type = DETECTED_TO_FORM[detected.type] || 'text'
  const width = type === 'checkbox' ? 0.24 : type === 'signature' ? 0.28 : 0.3
  const height = type === 'signature' ? 0.075 : 0.058
  const count = state.formFields.length
  const x = clamp(0.16 + (count % 5) * 0.025, 0.02, 1 - width - 0.02)
  const y = clamp(0.2 + (count % 9) * 0.05, 0.02, 1 - height - 0.02)
  const field = createFieldObject(name, type, { x, y, w: width, h: height }, state.page)
  addFieldObject(field)
}

function selectField(id) {
  const field = state.formFields.find((item) => item.id === id)
  if (!field) return
  const pageChanged = applyPage(field.page, { clearSelection: false })
  state.selected = { kind: 'field', id }
  state.tool = 'select'
  if (!pageChanged) state.draft = null
  renderAll()
}

function renameField(id, rawName) {
  const field = state.formFields.find((item) => item.id === id)
  if (!field) return false
  const name = String(rawName == null ? '' : rawName).trim().slice(0, 120)
  if (!name) {
    showStatus('Alan adı boş olamaz.', 'fail')
    return false
  }
  if (state.formFields.some((item) => item.id !== id && item.name === name)) {
    showStatus('Bu adla başka bir form alanı zaten var.', 'fail')
    return false
  }
  if (field.name === name) return true
  field.name = name
  scheduleSave()
  renderAll()
  return true
}

function changeFieldType(id, type) {
  const field = state.formFields.find((item) => item.id === id)
  if (!field || !FORM_LABELS[type] || field.type === type) return
  field.type = type
  const previous = state.forms[field.id]
  if (type === 'checkbox') {
    state.forms[field.id] = typeof previous === 'boolean' ? previous : false
  } else {
    state.forms[field.id] = typeof previous === 'boolean' ? '' : String(previous == null ? '' : previous)
  }
  scheduleSave()
  renderAll()
}

function handleFieldValueInput(target) {
  const id = target.getAttribute('data-field-value')
  const field = state.formFields.find((item) => item.id === id)
  if (!field) return
  if (target.type === 'checkbox') {
    state.forms[id] = !!target.checked
  } else {
    state.forms[id] = String(target.value == null ? '' : target.value).slice(0, 4000)
  }
  scheduleSave()
  renderLayer()
  if (target.closest('#fieldList')) syncInspectorValue(id)
  else syncFieldRowValue(id)
}

/* ----------------------------- işaretçi olayları -------------------------- */

function pointFromEvent(event) {
  const rect = layer.getBoundingClientRect()
  return {
    x: clamp((event.clientX - rect.left) / Math.max(1, rect.width), 0, 1),
    y: clamp((event.clientY - rect.top) / Math.max(1, rect.height), 0, 1)
  }
}

function findTarget(event) {
  const element =
    event.target && typeof event.target.closest === 'function'
      ? event.target.closest('[data-ann-id],[data-field-id]')
      : null
  if (!element) return null
  if (element.dataset.annId) return { kind: 'annotation', id: element.dataset.annId }
  if (element.dataset.fieldId) return { kind: 'field', id: element.dataset.fieldId }
  return null
}

function capturePointer(event) {
  try {
    layer.setPointerCapture(event.pointerId)
  } catch {
    /* yoksay */
  }
}

function releasePointer(event) {
  try {
    if (event && layer.hasPointerCapture && layer.hasPointerCapture(event.pointerId)) {
      layer.releasePointerCapture(event.pointerId)
    }
  } catch {
    /* yoksay */
  }
}

function onLayerPointerDown(event) {
  if (!state.info) return
  if (event.button !== undefined && event.button !== 0) return
  const point = pointFromEvent(event)
  const hit = findTarget(event)

  if (state.tool === 'erase') {
    if (!hit) return
    event.preventDefault()
    if (hit.kind === 'annotation') removeAnnotation(hit.id)
    else removeField(hit.id)
    return
  }

  if (state.tool === 'select') {
    if (hit) {
      event.preventDefault()
      const item = getItem(hit)
      if (!item) return
      state.selected = { kind: hit.kind, id: hit.id }
      syncSelectionFromItem()
      state.drag = {
        kind: hit.kind,
        id: hit.id,
        start: point,
        origin: {
          x: item.x,
          y: item.y,
          points: hit.kind === 'annotation' && item.type === 'ink'
            ? item.points.map((pt) => [pt[0], pt[1]])
            : null
        },
        w: item.w,
        h: item.h,
        moved: false
      }
      capturePointer(event)
      renderAll()
    } else {
      state.selected = null
      state.drag = null
      renderAll()
    }
    return
  }

  event.preventDefault()

  if (state.tool === 'note') {
    addNoteAt(point)
    return
  }
  if (state.tool === 'textbox') {
    addTextboxAt(point)
    return
  }

  if (state.tool === 'highlight' || state.tool === 'underline' || state.tool === 'strikeout') {
    state.draft = { kind: 'rect', type: state.tool, start: point, cur: point }
    capturePointer(event)
    renderLayer()
    return
  }
  if (state.tool === 'ink') {
    state.draft = { kind: 'ink', points: [[round4(point.x), round4(point.y)]] }
    capturePointer(event)
    renderLayer()
    return
  }
  if (state.tool === 'form') {
    state.draft = { kind: 'form', start: point, cur: point }
    capturePointer(event)
    renderLayer()
  }
}

function onLayerPointerMove(event) {
  if (!state.info) return
  if (state.drag) {
    const drag = state.drag
    const item = getItem({ kind: drag.kind, id: drag.id })
    if (!item) return
    const point = pointFromEvent(event)
    const dx = point.x - drag.start.x
    const dy = point.y - drag.start.y
    if (!drag.moved && Math.abs(dx) < 0.002 && Math.abs(dy) < 0.002) return
    drag.moved = true
    item.x = round4(clamp(drag.origin.x + dx, 0, Math.max(0, 1 - drag.w)))
    item.y = round4(clamp(drag.origin.y + dy, 0, Math.max(0, 1 - drag.h)))
    if (drag.kind === 'annotation' && item.type === 'ink' && Array.isArray(drag.origin.points)) {
      const realDx = item.x - drag.origin.x
      const realDy = item.y - drag.origin.y
      item.points = drag.origin.points.map((pt) => [
        round4(clamp(pt[0] + realDx, 0, 1)),
        round4(clamp(pt[1] + realDy, 0, 1))
      ])
    }
    item.updatedAt = Date.now()
    renderLayer()
    return
  }

  if (!state.draft) return
  if (state.draft.kind === 'rect' || state.draft.kind === 'form') {
    state.draft.cur = pointFromEvent(event)
    renderLayer()
    return
  }
  if (state.draft.kind === 'ink') {
    const point = pointFromEvent(event)
    const points = state.draft.points
    const last = points[points.length - 1]
    if (!last) return
    if (points.length >= 2000) return
    if (Math.hypot(point.x - last[0], point.y - last[1]) < 0.0015) return
    points.push([round4(point.x), round4(point.y)])
    renderLayer()
  }
}

function onLayerPointerUp(event) {
  if (!state.info) return
  if (state.drag) {
    const drag = state.drag
    state.drag = null
    releasePointer(event)
    if (drag.moved) {
      const annotation = drag.kind === 'annotation' ? currentAnnotation() : null
      if (annotation) annotation.updatedAt = Date.now()
      scheduleSave()
    }
    return
  }
  if (!state.draft) return
  const draft = state.draft
  state.draft = null
  releasePointer(event)
  const point = pointFromEvent(event)
  if (draft.kind === 'rect') finalizeRectDraft(draft, point)
  else if (draft.kind === 'form') finalizeFormDraft(draft, point)
  else if (draft.kind === 'ink') finalizeInkDraft(draft)
}

function onLayerPointerCancel(event) {
  if (state.drag) {
    const drag = state.drag
    state.drag = null
    releasePointer(event)
    if (drag.moved) scheduleSave()
    return
  }
  if (state.draft) {
    state.draft = null
    releasePointer(event)
    renderLayer()
  }
}

function onLayerDoubleClick(event) {
  if (state.tool !== 'select' || !state.info) return
  const hit = findTarget(event)
  if (!hit) return
  state.selected = { kind: hit.kind, id: hit.id }
  syncSelectionFromItem()
  renderAll()
  setTimeout(() => {
    if (hit.kind === 'annotation') {
      const textarea = $('#annText')
      if (textarea) textarea.focus()
    } else {
      const input = $('#fieldValue') || $('#fieldName')
      if (input) {
        input.focus()
        if (typeof input.select === 'function' && input.type !== 'checkbox') input.select()
      }
    }
  }, 0)
}

/* --------------------------------- olaylar -------------------------------- */

function bindEvents() {
  $('#pickEmptyBtn').addEventListener('click', pickPdf)
  $('#openPdfBtn').addEventListener('click', pickPdf)

  $('#prevPageBtn').addEventListener('click', () => setPage(state.page - 1))
  $('#nextPageBtn').addEventListener('click', () => setPage(state.page + 1))
  $('#pageInput').addEventListener('change', (event) => {
    const value = Math.floor(Number(event.target.value))
    if (!Number.isFinite(value)) {
      event.target.value = String(state.page + 1)
      return
    }
    const next = clamp(value, 1, state.pageCount) - 1
    if (next === state.page) {
      event.target.value = String(state.page + 1)
      return
    }
    setPage(next)
  })
  $('#pageInput').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') event.target.blur()
  })

  $('#toolButtons').addEventListener('click', (event) => {
    const button = event.target.closest('.tool-btn')
    if (!button) return
    setTool(button.dataset.tool)
  })

  $('#formType').addEventListener('change', (event) => {
    const value = event.target.value
    if (!FORM_LABELS[value]) return
    state.formType = value
    if (state.tool !== 'form') setTool('form')
  })

  $('#colorButtons').addEventListener('click', (event) => {
    const button = event.target.closest('.color-dot')
    if (!button) return
    pickColor(button.dataset.color)
  })

  $('#opacityRange').addEventListener('input', (event) => {
    pickOpacity(Number(event.target.value))
  })

  $('#zoomOutBtn').addEventListener('click', () => setZoom(state.zoom - 10))
  $('#zoomInBtn').addEventListener('click', () => setZoom(state.zoom + 10))
  $('#zoomResetBtn').addEventListener('click', () => setZoom(100))

  $('#exportBtn').addEventListener('click', exportJSON)
  $('#clearBtn').addEventListener('click', clearAll)

  $('#inspector').addEventListener('input', (event) => {
    const target = event.target
    if (target.id === 'annText') {
      const annotation = currentAnnotation()
      if (!annotation) return
      annotation.text = String(target.value == null ? '' : target.value).slice(0, 4000)
      annotation.updatedAt = Date.now()
      scheduleSave()
      renderLayer()
      return
    }
    if (target.matches('[data-field-value]') && target.type !== 'checkbox') {
      handleFieldValueInput(target)
    }
  })

  $('#inspector').addEventListener('change', (event) => {
    const target = event.target
    if (target.id === 'fieldName') {
      const field = currentField()
      if (!field) return
      const ok = renameField(field.id, target.value)
      if (!ok) target.value = field.name
      return
    }
    if (target.id === 'fieldType') {
      const field = currentField()
      if (field) changeFieldType(field.id, target.value)
      return
    }
    if (target.matches('[data-field-value]') && target.type === 'checkbox') {
      handleFieldValueInput(target)
    }
  })

  $('#inspector').addEventListener('click', (event) => {
    const button = event.target.closest('button')
    if (!button) return
    if (button.id === 'deleteSelectedBtn') {
      deleteSelected()
    } else if (button.id === 'deselectBtn') {
      state.selected = null
      state.tool = 'select'
      renderAll()
    }
  })

  $('#fieldList').addEventListener('click', (event) => {
    const button = event.target.closest('[data-field-select]')
    if (!button) return
    selectField(button.getAttribute('data-field-select'))
  })
  $('#fieldList').addEventListener('input', (event) => {
    const target = event.target
    if (target.matches('[data-field-value]') && target.type !== 'checkbox') {
      handleFieldValueInput(target)
    }
  })
  $('#fieldList').addEventListener('change', (event) => {
    const target = event.target
    if (target.matches('[data-field-value]') && target.type === 'checkbox') {
      handleFieldValueInput(target)
    }
  })

  $('#detectedList').addEventListener('click', (event) => {
    const button = event.target.closest('[data-detected-index]')
    if (!button || button.disabled) return
    addDetectedField(Number(button.getAttribute('data-detected-index')))
  })

  layer.addEventListener('pointerdown', onLayerPointerDown)
  layer.addEventListener('pointermove', onLayerPointerMove)
  layer.addEventListener('pointerup', onLayerPointerUp)
  layer.addEventListener('pointercancel', onLayerPointerCancel)
  layer.addEventListener('dblclick', onLayerDoubleClick)

  frame.addEventListener('load', () => {
    if (!state.info) return
    clearTimeout(frameTimer)
    frameTimer = setTimeout(() => {
      $('#frameLoading').hidden = true
    }, 180)
  })

  document.addEventListener('keydown', (event) => {
    const target = event.target
    const typing =
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable)

    if (event.key === 'Escape') {
      if (typing && typeof target.blur === 'function') target.blur()
      if (state.draft || state.drag) {
        state.draft = null
        state.drag = null
        renderLayer()
        return
      }
      if (state.tool !== 'select') {
        setTool('select')
        return
      }
      if (state.selected) {
        state.selected = null
        renderAll()
      }
      return
    }
    if (typing) return
    if (!state.info || event.ctrlKey || event.metaKey || event.altKey) return

    if (event.key === 'Delete' || event.key === 'Backspace') {
      if (state.selected) {
        event.preventDefault()
        deleteSelected()
      }
      return
    }
    if (event.key === 'PageDown') {
      event.preventDefault()
      setPage(state.page + 1)
      return
    }
    if (event.key === 'PageUp') {
      event.preventDefault()
      setPage(state.page - 1)
      return
    }
    const key = String(event.key || '').toLowerCase()
    if (TOOL_KEYS[key] && !event.shiftKey) {
      event.preventDefault()
      setTool(TOOL_KEYS[key])
    }
  })

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushSave()
  })
  window.addEventListener('pagehide', () => {
    flushSave()
  })
  window.addEventListener('resize', layoutStage)

  if (typeof ResizeObserver === 'function') {
    const observer = new ResizeObserver(() => layoutStage())
    observer.observe(stageWrap)
  }
}

/* --------------------------------- başlatma ------------------------------- */

async function init() {
  renderColorButtons()
  bindEvents()
  syncToolbar()
  const path = new URLSearchParams(location.search).get('path') || ''
  if (!path) {
    showEmpty(
      'PDF görüntüleyici',
      'Yerel bir PDF dosyası açarak ek açıklama ekleyin, form doldurun ve imzalayın.'
    )
    return
  }
  await loadDocument(path)
}

init().catch((err) => {
  showEmpty(
    'PDF görüntüleyici başlatılamadı',
    (err && err.message) || String(err || 'Bilinmeyen hata')
  )
})

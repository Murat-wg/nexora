'use strict'

/**
 * Yer imi klasörleri için saf yardımcılar.
 *
 * Veri modeli:
 *   bookmarkFolders: [{ id, name, parentId, time }]
 *   bookmarks:       [{ id, url, title, time, folderId? }]
 *
 * `parentId` null ise klasör köktedir (yer imi çubuğu). Klasörler tek
 * köklü bir ağaç oluşturur; döngü ve kendine ebeveynlik reddedilir.
 * Modül Electron'a bağlı değildir; IPC ve testler doğrudan kullanır.
 */

const crypto = require('node:crypto')

const MAX_FOLDERS = 500
const MAX_NAME = 80
const MAX_DEPTH = 8

/** Görünen adı tek satıra indirir; kontrol karakterlerini temizler. */
function normalizeName(value) {
  return String(value == null ? '' : value)
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_NAME)
}

function normalizeId(value) {
  if (typeof value !== 'string') return null
  const id = value.trim().slice(0, 80)
  return id || null
}

/**
 * Depodan/senkron paketinden gelen klasörleri doğrular: geçersiz kimlik,
 * boş ad, yinelenen kimlik, eksik ebeveyn ve döngüler ayıklanır.
 */
function sanitizeFolders(input) {
  const list = []
  const seen = new Set()
  for (const raw of Array.isArray(input) ? input : []) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
    const id = normalizeId(raw.id)
    if (!id || seen.has(id)) continue
    const name = normalizeName(raw.name)
    if (!name) continue
    seen.add(id)
    list.push({
      id,
      name,
      parentId: normalizeId(raw.parentId),
      time: Number(raw.time) || 0
    })
    if (list.length >= MAX_FOLDERS) break
  }

  const byId = new Map(list.map((folder) => [folder.id, folder]))
  for (const folder of list) {
    if (folder.parentId && !byId.has(folder.parentId)) folder.parentId = null
  }
  /* Döngü içindeki bağı kopar: her klasörün ebeveyn zinciri kendine dönmemeli. */
  for (const folder of list) {
    if (!folder.parentId) continue
    const chain = new Set([folder.id])
    let cursor = byId.get(folder.parentId)
    while (cursor) {
      if (chain.has(cursor.id)) {
        folder.parentId = null
        break
      }
      chain.add(cursor.id)
      cursor = cursor.parentId ? byId.get(cursor.parentId) : null
    }
  }
  return list
}

function folderById(folders, id) {
  const target = normalizeId(id)
  if (!target) return null
  return (Array.isArray(folders) ? folders : []).find((folder) => folder.id === target) || null
}

/** Kökten hedefe doğru klasör adları. */
function folderPath(folders, id) {
  const path = []
  const seen = new Set()
  let cursor = folderById(folders, id)
  while (cursor && !seen.has(cursor.id)) {
    seen.add(cursor.id)
    path.unshift(cursor.name)
    cursor = cursor.parentId ? folderById(folders, cursor.parentId) : null
  }
  return path
}

function folderDepth(folders, id) {
  return folderPath(folders, id).length
}

/** Bir klasörün tüm alt klasör kimlikleri (kendisi hariç). */
function descendantIds(folders, id) {
  const target = normalizeId(id)
  const out = new Set()
  if (!target) return out
  let changed = true
  while (changed) {
    changed = false
    for (const folder of Array.isArray(folders) ? folders : []) {
      if (!folder || out.has(folder.id)) continue
      if (folder.parentId === target || out.has(folder.parentId)) {
        out.add(folder.id)
        changed = true
      }
    }
  }
  return out
}

function siblingNameTaken(folders, parentId, name, exceptId) {
  const parent = normalizeId(parentId)
  const wanted = normalizeName(name).toLocaleLowerCase('tr')
  return (Array.isArray(folders) ? folders : []).some((folder) => {
    if (!folder || folder.id === exceptId) return false
    if (normalizeId(folder.parentId) !== parent) return false
    return folder.name.toLocaleLowerCase('tr') === wanted
  })
}

function createFolder(folders, input, options = {}) {
  const list = sanitizeFolders(folders)
  const name = normalizeName(input && input.name)
  if (!name) return { ok: false, folders: list, error: 'Klasör adı gerekli' }
  if (list.length >= MAX_FOLDERS) return { ok: false, folders: list, error: 'Klasör sınırına ulaşıldı' }

  const parentId = normalizeId(input && input.parentId)
  if (parentId && !folderById(list, parentId)) {
    return { ok: false, folders: list, error: 'Üst klasör bulunamadı' }
  }
  if (parentId && folderDepth(list, parentId) >= MAX_DEPTH) {
    return { ok: false, folders: list, error: 'Klasör derinliği aşıldı' }
  }
  if (siblingNameTaken(list, parentId, name, null)) {
    return { ok: false, folders: list, error: 'Bu adda bir klasör zaten var' }
  }

  const makeId = typeof options.makeId === 'function' ? options.makeId : () => crypto.randomUUID()
  const folder = {
    id: normalizeId(makeId()) || crypto.randomUUID(),
    name,
    parentId,
    time: Number(options.time) || Date.now()
  }
  return { ok: true, folders: [...list, folder], folder }
}

function updateFolder(folders, input) {
  const list = sanitizeFolders(folders)
  const id = normalizeId(input && input.id)
  const index = list.findIndex((folder) => folder.id === id)
  if (index < 0) return { ok: false, folders: list, error: 'Klasör bulunamadı' }

  const current = list[index]
  const next = { ...current }
  if (Object.prototype.hasOwnProperty.call(input || {}, 'name')) {
    const name = normalizeName(input.name)
    if (!name) return { ok: false, folders: list, error: 'Klasör adı gerekli' }
    next.name = name
  }
  if (Object.prototype.hasOwnProperty.call(input || {}, 'parentId')) {
    const parentId = normalizeId(input.parentId)
    if (parentId === id) return { ok: false, folders: list, error: 'Klasör kendisinin altına taşınamaz' }
    if (parentId && !folderById(list, parentId)) {
      return { ok: false, folders: list, error: 'Üst klasör bulunamadı' }
    }
    if (parentId && descendantIds(list, id).has(parentId)) {
      return { ok: false, folders: list, error: 'Klasör kendi alt klasörünün içine taşınamaz' }
    }
    next.parentId = parentId
  }
  if (siblingNameTaken(list, next.parentId, next.name, id)) {
    return { ok: false, folders: list, error: 'Bu adda bir klasör zaten var' }
  }
  if (next.parentId && folderDepth(list, next.parentId) >= MAX_DEPTH) {
    return { ok: false, folders: list, error: 'Klasör derinliği aşıldı' }
  }

  list[index] = next
  return { ok: true, folders: list, folder: next }
}

/**
 * Klasörü siler; içindeki alt klasörler ve yer imleri üst klasöre taşınır.
 * Hiçbir yer imi silinmez.
 */
function removeFolder(folders, bookmarks, id) {
  const list = sanitizeFolders(folders)
  const target = folderById(list, id)
  if (!target) {
    return { ok: false, folders: list, bookmarks: Array.isArray(bookmarks) ? bookmarks : [], error: 'Klasör bulunamadı' }
  }
  const parentId = target.parentId || null
  const nextFolders = list
    .filter((folder) => folder.id !== target.id)
    .map((folder) => (folder.parentId === target.id ? { ...folder, parentId } : folder))

  let moved = 0
  const nextBookmarks = (Array.isArray(bookmarks) ? bookmarks : []).map((bookmark) => {
    if (!bookmark || bookmark.folderId !== target.id) return bookmark
    moved += 1
    return { ...bookmark, folderId: parentId }
  })
  return { ok: true, folders: nextFolders, bookmarks: nextBookmarks, folder: target, moved }
}

/** Yer imini klasöre taşır; hedef null ise köke alınır. */
function moveBookmark(bookmarks, id, folderId, folders) {
  const list = Array.isArray(bookmarks) ? bookmarks : []
  const bookmark = list.find((item) => item && item.id === id)
  if (!bookmark) return { ok: false, bookmarks: list, error: 'Yer imi bulunamadı' }
  const target = normalizeId(folderId)
  if (target && !folderById(folders, target)) {
    return { ok: false, bookmarks: list, error: 'Klasör bulunamadı' }
  }
  const next = list.map((item) => (item === bookmark ? { ...item, folderId: target } : item))
  return { ok: true, bookmarks: next, bookmark: next.find((item) => item.id === bookmark.id) }
}

/** Klasör ağacını ada göre sıralı düz liste hâlinde döndürür (arayüz için). */
function sortedFolders(folders) {
  return sanitizeFolders(folders).slice().sort((left, right) => {
    if ((left.parentId || '') !== (right.parentId || '')) {
      return String(left.parentId || '').localeCompare(String(right.parentId || ''))
    }
    return left.name.localeCompare(right.name, 'tr')
  })
}

module.exports = {
  MAX_FOLDERS,
  MAX_NAME,
  MAX_DEPTH,
  normalizeName,
  normalizeId,
  sanitizeFolders,
  folderById,
  folderPath,
  folderDepth,
  descendantIds,
  createFolder,
  updateFolder,
  removeFolder,
  moveBookmark,
  sortedFolders
}

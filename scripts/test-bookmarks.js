'use strict'

/* Yer imi klasörleri sözleşmesi.
 * Saf klasör ağacı, içe aktarma, senkronizasyon, IPC kanalları ve arayüz
 * bağlarını denetler.
 *      npm run test:bookmarks
 */

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')

const root = path.join(__dirname, '..')
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8')

const bookmarkTree = require(path.join(root, 'src', 'main', 'bookmarks'))
const { Importer, parseBookmarksJSON } = require(path.join(root, 'src', 'main', 'importer'))
const { sanitizeSnapshot, sanitizeItem, KEYS } = require(path.join(root, 'src', 'main', 'sync'))

const ipc = read('src', 'main', 'ipc.js')
const preload = read('src', 'preload', 'internal.js')
const win = read('src', 'main', 'browser-window.js')
const page = read('src', 'pages', 'bookmarks.js')
const pageHtml = read('src', 'pages', 'bookmarks.html')
const renderer = read('src', 'renderer', 'app.js')
const styles = read('src', 'renderer', 'styles.css')
const index = read('src', 'main', 'index.js')
const pkg = read('package.json')
const ci = read('.github', 'workflows', 'ci.yml')
const readme = read('README.md')

const checks = []
function check(name, fn) {
  checks.push([name, fn])
}
function has(text, re, label) {
  assert.ok(re.test(text), `eşleşmedi: ${label || String(re)}`)
}

check('klasör adı normalize ediliyor ve boş ad reddediliyor', () => {
  assert.equal(bookmarkTree.normalizeName('  İş\t planı  '), 'İş planı')
  assert.equal(bookmarkTree.normalizeName('a\nb'), 'a b')
  assert.equal(bookmarkTree.normalizeName('x'.repeat(120)).length, bookmarkTree.MAX_NAME)
  const result = bookmarkTree.createFolder([], { name: '   ' })
  assert.equal(result.ok, false)
  assert.match(result.error, /adı gerekli/i)
})

check('kök ve alt klasör oluşturuluyor, yol doğru', () => {
  let result = bookmarkTree.createFolder([], { name: 'İş' }, { makeId: () => 'f1', time: 1 })
  assert.equal(result.ok, true)
  assert.equal(result.folder.parentId, null)
  result = bookmarkTree.createFolder(result.folders, { name: 'Projeler', parentId: 'f1' }, { makeId: () => 'f2', time: 2 })
  assert.equal(result.ok, true)
  assert.deepEqual(bookmarkTree.folderPath(result.folders, 'f2'), ['İş', 'Projeler'])
  assert.equal(bookmarkTree.folderDepth(result.folders, 'f2'), 2)
  assert.deepEqual([...bookmarkTree.descendantIds(result.folders, 'f1')], ['f2'])
})

check('aynı üst düzeyde yinelenen ad (Türkçe büyük/küçük harf) reddediliyor', () => {
  const first = bookmarkTree.createFolder([], { name: 'İş' }, { makeId: () => 'f1' })
  const duplicate = bookmarkTree.createFolder(first.folders, { name: 'iş' }, { makeId: () => 'f2' })
  assert.equal(duplicate.ok, false)
  assert.match(duplicate.error, /zaten var/i)
  const child = bookmarkTree.createFolder(first.folders, { name: 'İş', parentId: 'f1' }, { makeId: () => 'f3' })
  assert.equal(child.ok, true, 'farklı üst düzeyde aynı ad serbest olmalı')
})

check('klasör yeniden adlandırılıyor ve taşınabiliyor; döngü engelleniyor', () => {
  let folders = bookmarkTree.createFolder([], { name: 'A' }, { makeId: () => 'a' }).folders
  folders = bookmarkTree.createFolder(folders, { name: 'B', parentId: 'a' }, { makeId: () => 'b' }).folders
  folders = bookmarkTree.updateFolder(folders, { id: 'a', name: 'A2' }).folders
  assert.equal(bookmarkTree.folderById(folders, 'a').name, 'A2')
  const self = bookmarkTree.updateFolder(folders, { id: 'a', parentId: 'a' })
  assert.equal(self.ok, false)
  const cycle = bookmarkTree.updateFolder(folders, { id: 'a', parentId: 'b' })
  assert.equal(cycle.ok, false)
  assert.match(cycle.error, /alt klasör/i)
  const moved = bookmarkTree.updateFolder(folders, { id: 'b', parentId: null })
  assert.equal(moved.ok, true)
  assert.equal(bookmarkTree.folderById(moved.folders, 'b').parentId, null)
  assert.equal(bookmarkTree.updateFolder(folders, { id: 'yok', name: 'X' }).ok, false)
})

check('derinlik sınırı aşılamıyor', () => {
  let folders = []
  let parentId = null
  for (let depth = 1; depth <= bookmarkTree.MAX_DEPTH; depth += 1) {
    const created = bookmarkTree.createFolder(folders, { name: `D${depth}`, parentId }, { makeId: () => `d${depth}` })
    assert.equal(created.ok, true, `derinlik ${depth}`)
    folders = created.folders
    parentId = `d${depth}`
  }
  const tooDeep = bookmarkTree.createFolder(folders, { name: 'D9', parentId })
  assert.equal(tooDeep.ok, false)
  assert.match(tooDeep.error, /derinli/i)
})

check('bozuk klasör kayıtları ayıklanıyor, döngü köke bağlanıyor', () => {
  const clean = bookmarkTree.sanitizeFolders([
    { id: 'a', name: '  A  ', parentId: 'b', time: 1 },
    { id: 'b', name: 'B', parentId: 'a', time: 2 },
    { id: 'a', name: 'yinelenen' },
    { id: '', name: 'kimliksiz' },
    { id: 'c', name: '   ' },
    { id: 'd', name: 'D', parentId: 'eksik' }
  ])
  assert.deepEqual(clean.map((folder) => folder.id), ['a', 'b', 'd'])
  assert.equal(clean[0].name, 'A')
  assert.equal(clean[1].parentId, 'a')
  assert.equal(clean[2].parentId, null)
})

check('klasör silinince içerik üst klasöre taşınıyor, yer imi silinmiyor', () => {
  const folders = [
    { id: 'p', name: 'Üst', parentId: null, time: 1 },
    { id: 'f', name: 'Silinecek', parentId: 'p', time: 2 },
    { id: 'c', name: 'Alt', parentId: 'f', time: 3 }
  ]
  const bookmarks = [
    { id: 'x', url: 'https://a.example/', folderId: 'f' },
    { id: 'y', url: 'https://b.example/', folderId: 'c' },
    { id: 'z', url: 'https://c.example/', folderId: 'p' }
  ]
  const result = bookmarkTree.removeFolder(folders, bookmarks, 'f')
  assert.equal(result.ok, true)
  assert.equal(result.moved, 1)
  assert.equal(result.bookmarks.length, 3)
  assert.equal(result.bookmarks.find((item) => item.id === 'x').folderId, 'p')
  assert.equal(result.bookmarks.find((item) => item.id === 'y').folderId, 'c')
  assert.equal(bookmarkTree.folderById(result.folders, 'c').parentId, 'p')
  assert.equal(bookmarkTree.removeFolder(folders, bookmarks, 'yok').ok, false)
})

check('yer imi geçerli klasöre taşınıyor, geçersiz klasör reddediliyor', () => {
  const folders = [{ id: 'f', name: 'F', parentId: null, time: 1 }]
  const list = [{ id: 'x', url: 'https://a.example/', folderId: null }]
  const moved = bookmarkTree.moveBookmark(list, 'x', 'f', folders)
  assert.equal(moved.ok, true)
  assert.equal(moved.bookmark.folderId, 'f')
  const root = bookmarkTree.moveBookmark(moved.bookmarks, 'x', null, folders)
  assert.equal(root.bookmark.folderId, null)
  assert.equal(bookmarkTree.moveBookmark(list, 'x', 'yok', folders).ok, false)
  assert.equal(bookmarkTree.moveBookmark(list, 'yok', 'f', folders).ok, false)
})

check('Chrome/Edge içe aktarması klasör yolunu koruyor', () => {
  const rows = parseBookmarksJSON({
    roots: {
      bookmark_bar: {
        children: [
          { type: 'url', name: 'Kök', url: 'https://kok.example/', date_added: '13300000000000000' },
          {
            type: 'folder',
            name: 'Geliştirme',
            children: [
              { type: 'url', name: 'GitHub', url: 'https://github.com/' },
              { type: 'folder', name: 'Araçlar', children: [ { type: 'url', url: 'https://arac.example/' } ] }
            ]
          }
        ]
      },
      other: { children: [ { type: 'url', url: 'https://diger.example/' } ] },
      synced: { children: [ { type: 'url', url: 'https://mobil.example/' } ] }
    }
  })
  assert.equal(rows.length, 5)
  assert.deepEqual(rows.find((row) => row.url === 'https://kok.example/').folderPath, [])
  assert.deepEqual(rows.find((row) => row.url === 'https://github.com/').folderPath, ['Geliştirme'])
  assert.deepEqual(rows.find((row) => row.url === 'https://arac.example/').folderPath, ['Geliştirme', 'Araçlar'])
  assert.deepEqual(rows.find((row) => row.url === 'https://diger.example/').folderPath, ['Diğer yer imleri'])
  assert.deepEqual(rows.find((row) => row.url === 'https://mobil.example/').folderPath, ['Mobil yer imleri'])
})

check('düz dizi ve {bookmarks} belgeleri geriye dönük okunuyor', () => {
  const flat = parseBookmarksJSON([{ url: 'https://a.example/', title: 'A' }])
  assert.equal(flat.length, 1)
  const wrapped = parseBookmarksJSON({ bookmarks: [{ url: 'https://b.example/' }] })
  assert.equal(wrapped.length, 1)
  assert.throws(() => parseBookmarksJSON({ roots: null }), /kökleri/i)
})

check('içe aktarma klasörleri oluşturuyor ve yinelenenleri atlıyor', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexora-bookmarks-'))
  const file = path.join(dir, 'Bookmarks')
  fs.writeFileSync(file, JSON.stringify({
    roots: {
      bookmark_bar: {
        children: [
          { type: 'folder', name: 'İş', children: [
            { type: 'url', name: 'A', url: 'https://a.example/' },
            { type: 'folder', name: 'Alt', children: [{ type: 'url', name: 'B', url: 'https://b.example/' }] }
          ] }
        ]
      }
    }
  }), 'utf8')

  const data = { bookmarks: [], bookmarkFolders: [] }
  const store = {
    get(key, fallback) { return data[key] === undefined ? fallback : data[key] },
    set(key, value) { data[key] = value },
    save() {}
  }
  const importer = new Importer(store)
  const first = await importer.pickAndImportBookmarks('chrome', [file])
  assert.equal(first.ok, true)
  assert.equal(first.added, 2)
  assert.equal(first.foldersAdded, 2)
  assert.equal(data.bookmarks.length, 2)
  assert.equal(data.bookmarkFolders.length, 2)
  const work = data.bookmarkFolders.find((folder) => folder.name === 'İş')
  const alt = data.bookmarkFolders.find((folder) => folder.name === 'Alt')
  assert.equal(alt.parentId, work.id)
  assert.equal(data.bookmarks.find((item) => item.url === 'https://a.example/').folderId, work.id)
  assert.equal(data.bookmarks.find((item) => item.url === 'https://b.example/').folderId, alt.id)

  const second = await importer.pickAndImportBookmarks('chrome', [file])
  assert.equal(second.added, 0)
  assert.equal(data.bookmarks.length, 2)
  assert.equal(data.bookmarkFolders.length, 2)
  fs.rmSync(dir, { recursive: true, force: true })
})

check('senkronizasyon klasörleri taşıyor ve güvenli süzüyor', () => {
  assert.ok(KEYS.includes('bookmarkFolders'))
  const clean = sanitizeSnapshot({
    version: 2,
    bookmarks: [
      { id: 'b', url: 'https://a.example/', folderId: 'f1' },
      { id: 'c', url: 'https://b.example/', folderId: '' }
    ],
    bookmarkFolders: [
      { id: 'f1', name: ' İş ', parentId: null, time: '5' },
      { id: '', name: 'Kimliksiz' },
      { id: 'f2', name: '' }
    ]
  })
  assert.equal(clean.bookmarkFolders.length, 1)
  assert.equal(clean.bookmarkFolders[0].name, 'İş')
  assert.equal(clean.bookmarkFolders[0].time, 5)
  assert.equal(clean.bookmarks.find((item) => item.id === 'b').folderId, 'f1')
  assert.equal(clean.bookmarks.find((item) => item.id === 'c').folderId, null)
  const item = sanitizeItem('bookmarkFolders', { id: 'x', name: 'X\nY', parentId: 'p' })
  assert.equal(item.name, 'X Y')
  assert.equal(item.parentId, 'p')
})

check('IPC ve preload klasör/taşıma kanallarını sunuyor', () => {
  for (const channel of [
    'internal:bookmark-folders:list',
    'internal:bookmark-folders:add',
    'internal:bookmark-folders:update',
    'internal:bookmark-folders:remove',
    'internal:bookmarks:move',
    'internal:bookmarks:import'
  ]) {
    assert.ok(ipc.includes(channel), `ipc kanalı yok: ${channel}`)
    assert.ok(preload.includes(channel), `preload kanalı yok: ${channel}`)
  }
  has(preload, /folders:\s*\{[\s\S]{0,300}remove:/, 'preload folders nesnesi')
  has(ipc, /bookmarkTree\.createFolder/, 'add klasör')
  has(ipc, /bookmarkTree\.removeFolder/, 'remove klasör')
  has(ipc, /bookmarkTree\.moveBookmark/, 'taşıma')
  has(ipc, /pickAndImportBookmarks\('chrome'\)/, 'içe aktarma')
})

check('pencere klasöre ekleme, taşıma ve durum alanlarını sunuyor', () => {
  has(win, /addBookmarkTo\(folderId\)/, 'klasöre ekleme')
  has(win, /setBookmarkFolder\(folderId\)/, 'klasör değiştirme')
  has(win, /bookmarkFolderMenu\(onPick\)/, 'klasör menüsü')
  has(win, /folderId: folder \? folder\.id : null/, 'klasör bağı')
  has(win, /bookmarkFolders: bookmarkTree\.sanitizeFolders/, 'durum klasörleri')
  has(win, /folderId: b\.folderId \|\| null/, 'durum yer imi klasörü')
})

check('varsayılan depo klasör dizisi içeriyor', () => {
  has(index, /bookmarkFolders: \[\]/, 'bookmarkFolders varsayılanı')
})

check('yer imleri sayfası klasör ağacı, taşıma ve yeni klasör arayüzü içeriyor', () => {
  has(pageHtml, /id="folders"/, 'klasör ağacı')
  has(pageHtml, /id="folderForm"/, 'klasör formu')
  has(pageHtml, /id="folderParent"/, 'üst klasör seçimi')
  has(pageHtml, /id="newFolder"/, 'ekleme klasör seçimi')
  has(page, /api\.bookmarks\.folders\.list\(\)/, 'klasör listesi')
  has(page, /api\.bookmarks\.folders\.add/, 'klasör ekleme')
  has(page, /api\.bookmarks\.folders\.update/, 'yeniden adlandırma')
  has(page, /api\.bookmarks\.folders\.remove/, 'silme')
  has(page, /api\.bookmarks\.move/, 'taşıma')
  has(page, /data-move=/, 'satır taşıma menüsü')
  has(page, /data-rename-folder/, 'yeniden adlandırma düğmesi')
  has(page, /api\.bookmarks\.importFile\(\)/, 'klasörlü içe aktarma')
  has(page, /window\.confirm/, 'silme onayı')
  has(page, /clearTimeout\(folderClickTimer\)/, 'çift tıklama koruması')
  has(page, /result\.cancelled/, 'içe aktarma iptali')
})

check('yer imi çubuğu klasör düğmeleri ve açılır menü gösteriyor', () => {
  has(renderer, /className = 'bookmark folder'/, 'klasör düğmesi')
  has(renderer, /openBookmarkMenu\(folder\.id, btn\)/, 'menü açma')
  has(renderer, /data-menu-url/, 'menü yer imi')
  has(renderer, /data-subfolder/, 'alt klasör')
  has(renderer, /bookmarkMenu\.dataset\.folder/, 'menü klasörü')
  has(styles, /\.bookmark-menu \{/, 'menü stili')
  has(styles, /\.bookmark\.folder \{/, 'klasör düğmesi stili')
})

check('test betiği, CI adımı ve README belgeleri güncel', () => {
  has(pkg, /"test:bookmarks":\s*"node scripts\/test-bookmarks\.js"/, 'package script')
  has(ci, /test-bookmarks\.js/, 'CI adımı')
  has(readme, /Yer imi klasörleri/i, 'README bölümü')
  has(readme, /test:bookmarks/, 'README test satırı')
})

;(async () => {
  console.log('Yer imi klasörleri denetimi')
  for (const [name, fn] of checks) {
    await fn()
    console.log('  ok  ', name)
  }
  console.log('')
  console.log(`PASS — ${checks.length} yer imi klasörü kontrolü geçti.`)
})().catch((err) => {
  console.error(err)
  process.exit(1)
})

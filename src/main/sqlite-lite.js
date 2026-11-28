'use strict'

/**
 * Minimal, read-only SQLite file reader (no native modules, no new deps).
 * Supports table b-trees (leaf 0x0D / interior 0x05), varints, record serial
 * types, column names from CREATE TABLE and overflow page chains.
 * Malformed input produces clear errors and all loops are bounded.
 */

const fs = require('node:fs')

const MAGIC = Buffer.from('SQLite format 3\0', 'ascii')
const PAGE_SIZES = new Set([512, 1024, 2048, 4096, 8192, 16384, 32768, 65536])
const SCHEMA_COLUMNS = ['type', 'name', 'tbl_name', 'rootpage', 'sql']
const INT_WIDTHS = [0, 1, 2, 3, 4, 6, 8]
const MAX_PAGES = 200000
const MAX_ROWS = 200000
const MAX_DEPTH = 64

function fail(message) {
  throw new Error('SQLite: ' + message)
}

function need(buf, offset, length) {
  if (!Number.isSafeInteger(offset) || offset < 0 || length < 0 || offset + length > buf.length) {
    fail(`read outside buffer (offset ${offset}, length ${length})`)
  }
}

function u16(buf, offset) {
  need(buf, offset, 2)
  return buf.readUInt16BE(offset)
}

function u32(buf, offset) {
  need(buf, offset, 4)
  return buf.readUInt32BE(offset)
}

/** SQLite variable-length integer: 9 bytes max, first 8 contribute 7 bits. */
function varint(buf, offset) {
  let value = 0
  for (let i = 0; i < 9; i++) {
    if (offset + i >= buf.length) fail('truncated varint')
    const byte = buf[offset + i]
    if (i === 8) {
      value = value * 256 + byte
    } else {
      value = value * 128 + (byte & 0x7f)
      if ((byte & 0x80) === 0) {
        if (!Number.isSafeInteger(value)) fail('varint out of safe integer range')
        return { value, next: offset + i + 1 }
      }
    }
  }
  if (!Number.isSafeInteger(value)) fail('varint out of safe integer range')
  return { value, next: offset + 9 }
}

function pageAt(db, pageNo, pageSize) {
  if (!Number.isInteger(pageNo) || pageNo < 1) fail('invalid page number ' + pageNo)
  const start = (pageNo - 1) * pageSize
  if (!Number.isSafeInteger(start) || start + pageSize > db.length) fail(`page ${pageNo} outside file`)
  return db.subarray(start, start + pageSize)
}

/** Signed big-endian integer of 1/2/3/4/6 bytes. */
function signedInt(buf, offset, width) {
  need(buf, offset, width)
  if (width === 1) return buf.readInt8(offset)
  if (width === 2) return buf.readInt16BE(offset)
  if (width === 4) return buf.readInt32BE(offset)
  const raw = buf.readUIntBE(offset, width)
  const signBit = 2 ** (width * 8 - 1)
  return raw >= signBit ? raw - signBit * 2 : raw
}

/** Decode one SQLite record into an array of JS values. */
function decodeRecord(payload) {
  const header = varint(payload, 0)
  const headerSize = header.value
  if (headerSize < 1 || headerSize > payload.length) fail('invalid record header size')

  const serials = []
  let pos = header.next
  while (pos < headerSize) {
    const next = varint(payload, pos)
    serials.push(next.value)
    pos = next.next
  }
  if (pos !== headerSize) fail('record header overruns its declared size')

  const values = []
  let data = headerSize
  for (const serial of serials) {
    let value
    if (serial === 0) {
      value = null // NULL
    } else if (serial >= 1 && serial <= 6) {
      const width = INT_WIDTHS[serial]
      if (serial === 6) {
        need(payload, data, width)
        // Chrome timestamps (~1.3e16 µs) exceed Number.MAX_SAFE_INTEGER;
        // the µs precision loss is irrelevant after conversion to ms.
        value = Number(payload.readBigInt64BE(data))
      } else {
        value = signedInt(payload, data, width)
      }
      data += width
    } else if (serial === 7) {
      need(payload, data, 8)
      value = payload.readDoubleBE(data)
      data += 8
    } else if (serial === 8) {
      value = 0
    } else if (serial === 9) {
      value = 1
    } else if (serial === 10 || serial === 11) {
      fail('reserved record serial type ' + serial)
    } else if (serial >= 12) {
      const length = Math.floor((serial - (serial % 2 === 0 ? 12 : 13)) / 2)
      need(payload, data, length)
      value = serial % 2 === 0
        ? Buffer.from(payload.subarray(data, data + length)) // BLOB
        : payload.toString('utf8', data, data + length) // TEXT
      data += length
    } else {
      fail('invalid record serial type ' + serial)
    }
    values.push(value)
  }
  if (data > payload.length) fail('record body exceeds payload')
  return values
}

/**
 * Reassemble a table-leaf cell payload, following overflow pages when needed.
 * Local-payload math follows the SQLite file format spec.
 */
function cellPayload(db, ctx, page, offset, length, pageNo) {
  if (!Number.isSafeInteger(length) || length < 0) fail('invalid payload length')
  const maxLocal = ctx.usable - 35
  const minLocal = Math.floor(((ctx.usable - 12) * 32) / 255) - 23
  let local = length
  if (length > maxLocal) {
    local = minLocal + ((length - minLocal) % (ctx.usable - 4))
    if (local > maxLocal) local = minLocal
  }
  if (offset + local > page.length) fail('cell payload crosses page boundary')

  if (local === length) return page.subarray(offset, offset + local)

  const parts = [page.subarray(offset, offset + local)]
  let remaining = length - local
  let nextPage = u32(page, offset + local)
  const visited = new Set([pageNo])
  const chainLimit = Math.ceil(db.length / ctx.usable) + 1

  while (remaining > 0) {
    if (nextPage === 0) fail('overflow chain ended early')
    if (visited.has(nextPage)) fail('overflow chain cycle at page ' + nextPage)
    visited.add(nextPage)
    if (visited.size > chainLimit) fail('overflow chain too long')
    const overflow = pageAt(db, nextPage, ctx.pageSize)
    const chunk = Math.min(remaining, ctx.usable - 4)
    parts.push(overflow.subarray(4, 4 + chunk))
    remaining -= chunk
    nextPage = u32(overflow, 0)
  }
  return Buffer.concat(parts, length)
}

/** Parse a b-tree page into child pointers and decoded records. */
function btreePage(db, ctx, pageNo, depth) {
  if (depth > MAX_DEPTH) fail('b-tree depth limit exceeded')
  const page = pageAt(db, pageNo, ctx.pageSize)
  const base = pageNo === 1 ? 100 : 0 // page 1 starts after the 100-byte DB header
  if (base + 8 > page.length) fail('b-tree header truncated on page ' + pageNo)

  const type = page[base]
  if (type !== 0x05 && type !== 0x0d) {
    fail(`unsupported b-tree page type 0x${type.toString(16)} on page ${pageNo}`)
  }
  const count = u16(page, base + 3)
  const headerSize = type === 0x05 ? 12 : 8
  const pointers = base + headerSize
  if (count > (page.length - pointers) / 2) fail('implausible cell count on page ' + pageNo)

  const children = []
  const records = []
  for (let i = 0; i < count; i++) {
    const cell = u16(page, pointers + i * 2)
    if (cell < pointers || cell >= page.length) fail('cell pointer outside page ' + pageNo)
    if (type === 0x05) {
      children.push(u32(page, cell)) // interior: 4-byte left child + key
    } else {
      const len = varint(page, cell)
      const rowid = varint(page, len.next) // rowid is present but not needed here
      if (rowid.next > page.length) fail('truncated leaf cell on page ' + pageNo)
      const payload = cellPayload(db, ctx, page, rowid.next, len.value, pageNo)
      records.push({ values: decodeRecord(payload), rowid: rowid.value })
    }
  }
  if (type === 0x05) children.push(u32(page, base + 8)) // rightmost child
  return { children, records }
}

function toRow(record, columns) {
  const row = {}
  for (let i = 0; i < record.length; i++) {
    row[columns && columns[i] ? columns[i] : 'column' + (i + 1)] = record[i]
  }
  return row
}

/** Walk a table b-tree from its root page, depth-first, collecting row objects. */
function readBtree(ctx, rootPage, columns) {
  const rows = []
  const stack = [{ pageNo: rootPage, depth: 0 }]
  const seen = new Set()
  while (stack.length) {
    const { pageNo, depth } = stack.pop()
    if (seen.has(pageNo)) continue
    seen.add(pageNo)
    if (seen.size > MAX_PAGES) fail('too many pages visited')
    const parsed = btreePage(ctx.db, ctx, pageNo, depth)
    for (let i = parsed.children.length - 1; i >= 0; i--) {
      stack.push({ pageNo: parsed.children[i], depth: depth + 1 })
    }
    for (const { values, rowid } of parsed.records) {
      if (++ctx.rows > MAX_ROWS) fail('too many rows read')
      const row = toRow(values, columns)
      // INTEGER PRIMARY KEY is an alias for rowid: stored as NULL in the record.
      if (columns && columns[0] === 'id' && row.id === null && Number.isSafeInteger(rowid)) {
        row.id = rowid
      }
      rows.push(row)
    }
  }
  return rows
}

/** Split a CREATE TABLE body on top-level commas (quotes/brackets aware). */
function splitColumns(body) {
  const parts = []
  let depth = 0
  let quote = null
  let start = 0
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]
    if (quote) {
      if (ch === quote) {
        if (body[i + 1] === quote) i++ // escaped quote
        else quote = null
      }
    } else if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch
    } else if (ch === '[') {
      quote = ']'
    } else if (ch === '(') {
      depth++
    } else if (ch === ')') {
      depth--
    } else if (ch === ',' && depth === 0) {
      parts.push(body.slice(start, i))
      start = i + 1
    }
  }
  parts.push(body.slice(start))
  return parts
}

/** Best-effort column names from the CREATE TABLE SQL in sqlite_schema. */
function schemaColumns(sql) {
  if (typeof sql !== 'string') return null
  const start = sql.indexOf('(')
  const end = sql.lastIndexOf(')')
  if (start < 0 || end <= start) return null
  const columns = []
  for (const part of splitColumns(sql.slice(start + 1, end))) {
    const token = part.trim().split(/\s+/)[0] || ''
    if (/^(constraint|primary|unique|check|foreign)$/i.test(token)) continue
    const name = token.replace(/^["'`\[]/, '').replace(/["'`\]]$/, '')
    if (name) columns.push(name)
  }
  return columns.length ? columns : null
}

/**
 * Read the requested tables from a SQLite file.
 * @param {string} file path to the database file
 * @param {string[]} tableNames tables to return
 * @returns {Object<string, Object[]>} tableName -> array of row objects
 */
function readTables(file, tableNames) {
  if (typeof file !== 'string' || !file) fail('a database file path is required')
  if (!Array.isArray(tableNames)) fail('tableNames must be an array')
  const db = fs.readFileSync(file)
  if (db.length < 100) fail('file too short for a SQLite header')
  if (!db.subarray(0, 16).equals(MAGIC)) fail('not a SQLite database (bad magic header)')

  const rawSize = u16(db, 16)
  const pageSize = rawSize === 1 ? 65536 : rawSize
  if (!PAGE_SIZES.has(pageSize)) fail('unsupported page size ' + pageSize)
  const reserved = db[20]
  if (reserved >= pageSize - 480) fail('invalid reserved bytes value ' + reserved)
  const ctx = { db, pageSize, usable: pageSize - reserved, rows: 0 }

  // sqlite_schema (a.k.a. sqlite_master) always has root page 1.
  const schema = readBtree(ctx, 1, SCHEMA_COLUMNS)
  const tables = new Map()
  for (const row of schema) {
    if (row.type === 'table' && typeof row.name === 'string') {
      tables.set(row.name, { root: Number(row.rootpage), columns: schemaColumns(row.sql) })
    }
  }

  const result = {}
  for (const name of tableNames) {
    if (typeof name !== 'string') continue
    const meta = tables.get(name)
    if (!meta || !Number.isInteger(meta.root) || meta.root < 1) {
      result[name] = []
      continue
    }
    result[name] = readBtree(ctx, meta.root, meta.columns)
  }
  return result
}

/** Chrome/Edge time: microseconds since 1601-01-01 -> JS milliseconds. */
function chromeTime(micros) {
  if (typeof micros === 'string' && micros.trim() !== '') micros = Number(micros)
  if (typeof micros !== 'number' || !Number.isFinite(micros) || micros <= 0) return null
  const ms = Math.round(micros / 1000 - 11644473600000)
  if (!Number.isFinite(ms) || ms < -11644473600000 || ms > 8640000000000000) return null
  return ms
}

module.exports = { readTables, chromeTime }

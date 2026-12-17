import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { newEditToken, sha256 } from './auth.ts'
import type { BoothPhotoRow, Db } from './db.ts'
import { removeUpload, saveBoothPhoto } from './images.ts'

export interface BoothPhoto {
  id: number
  src: string
  width: number
  height: number
  createdAt: string
}

export function serializeBoothPhoto(row: BoothPhotoRow): BoothPhoto {
  return {
    id: row.id,
    src: `/media/${row.path.replaceAll(path.sep, '/')}`,
    width: row.width,
    height: row.height,
    createdAt: row.created_at,
  }
}

export function listBoothPhotos(db: Db): BoothPhoto[] {
  const rows = db.prepare('SELECT * FROM booth_photos ORDER BY id DESC').all() as unknown as BoothPhotoRow[]
  return rows.map(serializeBoothPhoto)
}

export async function addBoothPhoto(db: Db, dataDir: string, input: Buffer): Promise<{ photo: BoothPhoto; deleteToken: string }> {
  const saved = await saveBoothPhoto(dataDir, input)
  const deleteToken = newEditToken()
  try {
    const res = db
      .prepare('INSERT INTO booth_photos (path, width, height, delete_token_hash) VALUES (?, ?, ?, ?)')
      .run(saved.path, saved.width, saved.height, sha256(deleteToken))
    const row = db.prepare('SELECT * FROM booth_photos WHERE id = ?').get(Number(res.lastInsertRowid)) as unknown as BoothPhotoRow
    return { photo: serializeBoothPhoto(row), deleteToken }
  } catch (err) {
    removeUpload(dataDir, saved.path)
    throw err
  }
}

function tokenMatches(token: string | null | undefined, expectedHash: string): boolean {
  if (!token) return false
  return crypto.timingSafeEqual(Buffer.from(sha256(token), 'hex'), Buffer.from(expectedHash, 'hex'))
}

export function deleteBoothPhoto(
  db: Db,
  dataDir: string,
  id: number,
  opts: { admin: boolean; deleteToken?: string | null },
): 'ok' | 'not_found' | 'forbidden' {
  if (!Number.isInteger(id) || id <= 0) return 'not_found'
  const row = db.prepare('SELECT * FROM booth_photos WHERE id = ?').get(id) as unknown as BoothPhotoRow | undefined
  if (!row) return 'not_found'
  if (!opts.admin && !tokenMatches(opts.deleteToken, row.delete_token_hash)) return 'forbidden'
  db.exec('BEGIN')
  try {
    db.prepare('DELETE FROM booth_photos WHERE id = ?').run(row.id)
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
  removeUpload(dataDir, row.path)
  return 'ok'
}

function dosDateTime(date: Date): { time: number; dosDate: number } {
  const year = Math.max(1980, Math.min(2107, date.getUTCFullYear()))
  const time = ((date.getUTCHours() & 0x1f) << 11) | ((date.getUTCMinutes() & 0x3f) << 5) | ((date.getUTCSeconds() >> 1) & 0x1f)
  const dosDate = (((year - 1980) & 0x7f) << 9) | (((date.getUTCMonth() + 1) & 0x0f) << 5) | (date.getUTCDate() & 0x1f)
  return { time, dosDate }
}

/** Minimal STORE-method ZIP builder (ideal for already-compressed JPEGs, zero extra dependencies). */
export function buildZip(entries: { name: string; data: Buffer; modified?: Date }[]): Buffer {
  const localParts: Buffer[] = []
  const centralParts: Buffer[] = []
  let offset = 0

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8')
    const crc = zlib.crc32(entry.data) >>> 0
    const size = entry.data.length
    const { time, dosDate } = dosDateTime(entry.modified ?? new Date())

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6)
    local.writeUInt16LE(0, 8)
    local.writeUInt16LE(time, 10)
    local.writeUInt16LE(dosDate, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(size, 18)
    local.writeUInt32LE(size, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    local.writeUInt16LE(0, 28)
    localParts.push(local, nameBuf, entry.data)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x0800, 8)
    central.writeUInt16LE(0, 10)
    central.writeUInt16LE(time, 12)
    central.writeUInt16LE(dosDate, 14)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(size, 20)
    central.writeUInt32LE(size, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    central.writeUInt32LE(0, 38)
    central.writeUInt32LE(offset, 42)
    centralParts.push(central, nameBuf)

    offset += local.length + nameBuf.length + size
  }

  const centralBuf = Buffer.concat(centralParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralBuf.length, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)

  return Buffer.concat([...localParts, centralBuf, eocd])
}

export function buildBoothZip(db: Db, dataDir: string): { buffer: Buffer; count: number } {
  const rows = db.prepare('SELECT * FROM booth_photos ORDER BY id ASC').all() as unknown as BoothPhotoRow[]
  const uploadsRoot = path.resolve(dataDir, 'uploads')
  const entries: { name: string; data: Buffer; modified: Date }[] = []

  for (const row of rows) {
    const full = path.resolve(dataDir, row.path)
    if (!full.startsWith(uploadsRoot + path.sep) || !fs.existsSync(full)) continue
    const stamp = row.created_at.replace(/[^0-9]/g, '').slice(0, 14)
    const modified = new Date(row.created_at.includes('T') ? row.created_at : `${row.created_at.replace(' ', 'T')}Z`)
    entries.push({
      name: `booth-${String(row.id).padStart(4, '0')}-${stamp || 'photo'}.jpg`,
      data: fs.readFileSync(full),
      modified: Number.isNaN(modified.getTime()) ? new Date() : modified,
    })
  }
  return { buffer: buildZip(entries), count: entries.length }
}

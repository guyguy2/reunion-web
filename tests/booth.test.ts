import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import sharp from 'sharp'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../server/app.ts'
import { buildZip } from '../server/booth.ts'
import type { Config } from '../server/config.ts'
import { openDb, type Db } from '../server/db.ts'
import {
  BOOTH_TOKENS_KEY,
  parseBoothTokens,
  readBoothToken,
  removeBoothToken,
  saveBoothToken,
  type StorageLike,
} from '../web/src/boothTokens.ts'

let dataDir: string
let db: Db
let app: ReturnType<typeof createApp>
let member: string
let admin: string

async function cookieFor(passcode: string) {
  const res = await app.request('/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ passcode }),
  })
  return res.headers.get('set-cookie')!.split(';')[0]
}

async function makeStrip(width = 200, height = 600, color = { r: 236, g: 72, b: 153 }) {
  return sharp({ create: { width, height, channels: 3, background: color } }).jpeg({ quality: 90 }).toBuffer()
}

function uploadForm(buf: Buffer, name = 'strip.jpg', type = 'image/jpeg') {
  const form = new FormData()
  form.append('photo', new File([new Uint8Array(buf)], name, { type }))
  return form
}

/** Minimal reader to validate STORE-method ZIP archives produced by buildZip. */
function readZipEntries(zip: Buffer): { name: string; data: Buffer; crc: number }[] {
  const entries: { name: string; data: Buffer; crc: number }[] = []
  let offset = 0
  while (offset + 4 <= zip.length && zip.readUInt32LE(offset) === 0x04034b50) {
    const method = zip.readUInt16LE(offset + 8)
    expect(method).toBe(0)
    const crc = zip.readUInt32LE(offset + 14)
    const size = zip.readUInt32LE(offset + 18)
    const nameLen = zip.readUInt16LE(offset + 26)
    const extraLen = zip.readUInt16LE(offset + 28)
    const nameStart = offset + 30
    const name = zip.subarray(nameStart, nameStart + nameLen).toString('utf8')
    const dataStart = nameStart + nameLen + extraLen
    const data = zip.subarray(dataStart, dataStart + size)
    expect(zlib.crc32(data) >>> 0).toBe(crc)
    entries.push({ name, data, crc })
    offset = dataStart + size
  }
  expect(zip.readUInt32LE(offset)).toBe(0x02014b50)
  return entries
}

beforeEach(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reunion-booth-'))
  const config: Config = {
    dataDir,
    classPasscode: 'class1996',
    adminPasscode: 'admin1996',
    sessionSecret: 'test-secret-booth-1234',
    port: 0,
    webDir: path.join(dataDir, 'web'),
    secureCookies: false,
  }
  db = openDb(dataDir)
  app = createApp(config, db, null)
  member = await cookieFor('class1996')
  admin = await cookieFor('admin1996')
})

afterEach(() => {
  db.close()
  fs.rmSync(dataDir, { recursive: true, force: true })
})

describe('booth photos API', () => {
  it('gates booth photo routes behind the class passcode', async () => {
    expect((await app.request('/api/booth/photos')).status).toBe(401)
    expect((await app.request('/api/booth/photos', { method: 'POST', body: uploadForm(await makeStrip()) })).status).toBe(401)
    expect((await app.request('/api/booth/photos/1', { method: 'DELETE' })).status).toBe(401)
    expect((await app.request('/api/admin/booth/export.zip')).status).toBe(401)
  })

  it('uploads strips at full strip proportions, lists newest-first without leaking tokens, and deletes by owner token or admin', async () => {
    const first = await app.request('/api/booth/photos', {
      method: 'POST',
      headers: { Cookie: member },
      body: uploadForm(await makeStrip(200, 620, { r: 236, g: 72, b: 153 })),
    })
    expect(first.status).toBe(201)
    const p1 = (await first.json()) as { id: number; src: string; width: number; height: number; deleteToken: string }
    expect(p1.width).toBe(200)
    expect(p1.height).toBe(620)
    expect(p1.src).toMatch(/^\/media\/uploads\/booth\/[0-9a-f]+\.jpg$/)
    expect(p1.deleteToken.length).toBeGreaterThan(20)

    const second = await app.request('/api/booth/photos', {
      method: 'POST',
      headers: { Cookie: member },
      body: uploadForm(await makeStrip(200, 620, { r: 20, g: 184, b: 166 })),
    })
    expect(second.status).toBe(201)
    const p2 = (await second.json()) as { id: number; src: string; deleteToken: string }

    // Listed newest-first and never leaks delete tokens or hashes.
    const listRes = await app.request('/api/booth/photos', { headers: { Cookie: member } })
    expect(listRes.status).toBe(200)
    const rawList = await listRes.text()
    expect(rawList).not.toContain(p1.deleteToken)
    expect(rawList).not.toContain('delete_token_hash')
    const list = JSON.parse(rawList) as { id: number; src: string }[]
    expect(list.map((p) => p.id)).toEqual([p2.id, p1.id])

    // Media file is served behind session cookie.
    expect((await app.request(p1.src)).status).toBe(401)
    const imgRes = await app.request(p1.src, { headers: { Cookie: member } })
    expect(imgRes.status).toBe(200)
    expect(imgRes.headers.get('content-type')).toBe('image/jpeg')

    // Missing or wrong delete token is refused for non-admins.
    expect((await app.request(`/api/booth/photos/${p1.id}`, { method: 'DELETE', headers: { Cookie: member } })).status).toBe(403)
    expect(
      (await app.request(`/api/booth/photos/${p1.id}`, { method: 'DELETE', headers: { Cookie: member, 'x-booth-delete-token': p2.deleteToken } })).status,
    ).toBe(403)

    // Owner token deletes from DB and disk.
    const diskPath1 = path.join(dataDir, p1.src.replace('/media/', ''))
    expect(fs.existsSync(diskPath1)).toBe(true)
    const del1 = await app.request(`/api/booth/photos/${p1.id}`, {
      method: 'DELETE',
      headers: { Cookie: member, 'x-booth-delete-token': p1.deleteToken },
    })
    expect(del1.status).toBe(200)
    expect(fs.existsSync(diskPath1)).toBe(false)
    expect((await app.request(p1.src, { headers: { Cookie: member } })).status).toBe(404)
    expect((await app.request(`/api/booth/photos/${p1.id}`, { method: 'DELETE', headers: { Cookie: member, 'x-booth-delete-token': p1.deleteToken } })).status).toBe(
      404,
    )

    // Admin can delete any strip without the creator token.
    const diskPath2 = path.join(dataDir, p2.src.replace('/media/', ''))
    const del2 = await app.request(`/api/booth/photos/${p2.id}`, { method: 'DELETE', headers: { Cookie: admin } })
    expect(del2.status).toBe(200)
    expect(fs.existsSync(diskPath2)).toBe(false)
    expect(await (await app.request('/api/booth/photos', { headers: { Cookie: member } })).json()).toEqual([])
  })

  it('rejects non-image uploads', async () => {
    const bad = await app.request('/api/booth/photos', {
      method: 'POST',
      headers: { Cookie: member },
      body: uploadForm(Buffer.from('not an image'), 'hack.txt', 'text/plain'),
    })
    expect(bad.status).toBe(400)
  })

  it('exports all booth strips as a valid ZIP archive for admins only', async () => {
    expect((await app.request('/api/admin/booth/export.zip', { headers: { Cookie: member } })).status).toBe(403)
    expect((await app.request('/api/admin/booth/export.zip', { headers: { Cookie: admin } })).status).toBe(404)

    const p1 = await (await app.request('/api/booth/photos', { method: 'POST', headers: { Cookie: member }, body: uploadForm(await makeStrip(100, 300)) })).json()
    const p2 = await (await app.request('/api/booth/photos', { method: 'POST', headers: { Cookie: member }, body: uploadForm(await makeStrip(120, 360)) })).json()

    const zipRes = await app.request('/api/admin/booth/export.zip', { headers: { Cookie: admin } })
    expect(zipRes.status).toBe(200)
    expect(zipRes.headers.get('content-type')).toBe('application/zip')
    expect(zipRes.headers.get('content-disposition')).toMatch(/^attachment; filename="reunion-booth-\d{4}-\d{2}-\d{2}\.zip"$/)

    const zipBuf = Buffer.from(await zipRes.arrayBuffer())
    const entries = readZipEntries(zipBuf)
    expect(entries).toHaveLength(2)
    expect(entries[0].name).toMatch(/^booth-0001-.*\.jpg$/)
    expect(entries[1].name).toMatch(/^booth-0002-.*\.jpg$/)
    expect(entries[0].data).toEqual(fs.readFileSync(path.join(dataDir, p1.src.replace('/media/', ''))))
    expect(entries[1].data).toEqual(fs.readFileSync(path.join(dataDir, p2.src.replace('/media/', ''))))
  })

  it('builds valid ZIP archives for arbitrary buffers', () => {
    const zip = buildZip([
      { name: 'a.txt', data: Buffer.from('hello booth') },
      { name: 'b.bin', data: Buffer.from([0, 1, 2, 255]) },
    ])
    const entries = readZipEntries(zip)
    expect(entries.map((e) => e.name)).toEqual(['a.txt', 'b.bin'])
    expect(entries[0].data.toString('utf8')).toBe('hello booth')
    expect([...entries[1].data]).toEqual([0, 1, 2, 255])
  })
})

describe('boothTokens client helper', () => {
  it('saves, reads, removes, and tolerates corrupt storage values', () => {
    const data = new Map<string, string>()
    const storage: StorageLike = {
      getItem: (k) => data.get(k) ?? null,
      setItem: (k, v) => void data.set(k, v),
    }

    expect(parseBoothTokens(null)).toEqual({})
    expect(parseBoothTokens('not-json')).toEqual({})
    expect(parseBoothTokens('[1,2]')).toEqual({})
    expect(parseBoothTokens('{"1":"tok","2":123,"3":""}')).toEqual({ '1': 'tok' })

    saveBoothToken(7, 'secret-7', storage)
    saveBoothToken(8, 'secret-8', storage)
    expect(readBoothToken(7, storage)).toBe('secret-7')
    expect(readBoothToken(8, storage)).toBe('secret-8')
    expect(readBoothToken(9, storage)).toBeNull()

    removeBoothToken(7, storage)
    expect(readBoothToken(7, storage)).toBeNull()
    expect(readBoothToken(8, storage)).toBe('secret-8')
    expect(JSON.parse(data.get(BOOTH_TOKENS_KEY)!)).toEqual({ '8': 'secret-8' })
  })
})

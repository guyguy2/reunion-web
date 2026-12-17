import fs from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'
import { expect, login, test } from './fixtures.ts'

test('serves 404 and hides links before a booth page is installed, then shows links and opens it in a new tab', async ({ page, server }) => {
  const missing = await page.goto('/booth')
  expect(missing?.status()).toBe(404)

  await login(page, 'member')
  await page.goto('/')
  await expect(page.getByRole('link', { name: 'ספר מחזור' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'עמדת צילום' })).toHaveCount(0)
  await page.goto('/memories')
  await expect(page.getByRole('heading', { name: 'לוח הזכרונות' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'פתיחת עמדת הצילום' })).toHaveCount(0)

  const boothDir = path.join(server.dataDir, 'booth')
  fs.mkdirSync(boothDir, { recursive: true })
  fs.writeFileSync(
    path.join(boothDir, 'index.html'),
    '<!doctype html><html lang="he" dir="rtl"><head><meta charset="utf-8"><title>עמדת צילום</title></head><body><h1>עמדת צילום</h1></body></html>',
  )

  for (const url of ['/booth', '/booth/']) {
    const res = await page.goto(url)
    expect(res?.status(), url).toBe(200)
    expect(res?.headers()['x-robots-tag'], url).toContain('noindex')
    await expect(page.getByRole('heading', { name: 'עמדת צילום' })).toBeVisible()
    await expect(page.getByLabel('סיסמה')).toHaveCount(0)
  }

  await page.goto('/memories')
  const headerLink = page.getByRole('link', { name: 'עמדת צילום' })
  await expect(headerLink).toBeVisible()
  await expect(headerLink).toHaveAttribute('href', '/booth')
  await expect(headerLink).toHaveAttribute('target', '_blank')

  const cardLink = page.getByRole('link', { name: 'פתיחת עמדת הצילום' })
  await expect(cardLink).toBeVisible()
  await expect(cardLink).toHaveAttribute('href', '/booth')
  await expect(cardLink).toHaveAttribute('target', '_blank')

  const [popup] = await Promise.all([page.waitForEvent('popup'), headerLink.click()])
  await expect(popup).toHaveURL(/\/booth$/)
  await expect(popup.getByRole('heading', { name: 'עמדת צילום' })).toBeVisible()
  await popup.close()
})

test('shows uploaded booth strips on /memories, lets the creator or admin delete them, and exports a ZIP for admins', async ({
  page,
  anotherUser,
}) => {
  await login(page, 'member')
  await page.goto('/memories')
  await expect(page.getByRole('heading', { name: 'תמונות מעמדת הצילום' })).toHaveCount(0)

  const strip1 = await sharp({ create: { width: 120, height: 360, channels: 3, background: { r: 236, g: 72, b: 153 } } })
    .jpeg({ quality: 85 })
    .toBuffer()
  const strip2 = await sharp({ create: { width: 120, height: 360, channels: 3, background: { r: 20, g: 184, b: 166 } } })
    .jpeg({ quality: 85 })
    .toBuffer()

  // Simulate two strips uploaded from this browser (saving their delete tokens in localStorage just like /booth does).
  const upload1 = await page.request.post('/api/booth/photos', {
    multipart: { photo: { name: 'strip-1.jpg', mimeType: 'image/jpeg', buffer: strip1 } },
  })
  expect(upload1.status()).toBe(201)
  const p1 = (await upload1.json()) as { id: number; deleteToken: string }

  const upload2 = await page.request.post('/api/booth/photos', {
    multipart: { photo: { name: 'strip-2.jpg', mimeType: 'image/jpeg', buffer: strip2 } },
  })
  expect(upload2.status()).toBe(201)
  const p2 = (await upload2.json()) as { id: number; deleteToken: string }

  await page.evaluate(
    ([a, b]) => {
      localStorage.setItem('reunion.boothTokens', JSON.stringify({ [String(a.id)]: a.deleteToken, [String(b.id)]: b.deleteToken }))
    },
    [p1, p2],
  )

  await page.reload()
  await expect(page.getByRole('heading', { name: 'תמונות מעמדת הצילום' })).toBeVisible()
  await expect(page.getByText('2 סטריפים')).toBeVisible()
  // Non-admins do not see the ZIP export link.
  await expect(page.getByRole('link', { name: 'הורדת כל התמונות (ZIP)' })).toHaveCount(0)

  // Another classmate sees the strips, but cannot delete them.
  const other = await anotherUser()
  await login(other, 'member')
  await other.goto('/memories')
  await expect(other.getByRole('heading', { name: 'תמונות מעמדת הצילום' })).toBeVisible()
  await other.getByRole('button', { name: 'פתיחת סטריפ 1' }).click()
  const otherDialog = other.getByRole('dialog', { name: 'צפייה בסטריפ מעמדת הצילום' })
  await expect(otherDialog).toBeVisible()
  await expect(otherDialog.getByRole('button', { name: 'מחיקה' })).toHaveCount(0)
  await otherDialog.getByRole('button', { name: 'סגירה' }).click()

  // Creator browser deletes the newest strip (p2) via 2-step confirmation in the lightbox.
  await page.getByRole('button', { name: 'פתיחת סטריפ 1' }).click()
  const dialog = page.getByRole('dialog', { name: 'צפייה בסטריפ מעמדת הצילום' })
  await dialog.getByRole('button', { name: 'מחיקה' }).click()
  await dialog.getByRole('button', { name: 'אישור מחיקה' }).click()
  await expect(page.getByText('סטריפ אחד')).toBeVisible()
  await dialog.getByRole('button', { name: 'סגירה' }).click()

  // Admin sees the ZIP export link, downloads a valid ZIP, and can delete the remaining strip.
  const adminPage = await anotherUser()
  await login(adminPage, 'admin')
  await adminPage.goto('/memories')
  const zipLink = adminPage.getByRole('link', { name: 'הורדת כל התמונות (ZIP)' })
  await expect(zipLink).toBeVisible()
  const zipRes = await adminPage.request.get('/api/admin/booth/export.zip')
  expect(zipRes.status()).toBe(200)
  expect(zipRes.headers()['content-type']).toBe('application/zip')
  const zipBytes = await zipRes.body()
  expect(zipBytes.subarray(0, 4).toString('hex')).toBe('504b0304')

  await adminPage.getByRole('button', { name: 'פתיחת סטריפ 1' }).click()
  const adminDialog = adminPage.getByRole('dialog', { name: 'צפייה בסטריפ מעמדת הצילום' })
  await adminDialog.getByRole('button', { name: 'מחיקה' }).click()
  await adminDialog.getByRole('button', { name: 'אישור מחיקה' }).click()
  await expect(adminPage.getByRole('heading', { name: 'תמונות מעמדת הצילום' })).toHaveCount(0)
})

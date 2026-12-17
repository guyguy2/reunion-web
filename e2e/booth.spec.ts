import fs from 'node:fs'
import path from 'node:path'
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

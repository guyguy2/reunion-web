import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from './fixtures.ts'

test('serves 404 before a booth page is installed, then serves it standalone without the passcode gate', async ({ page, server }) => {
  const missing = await page.goto('/booth')
  expect(missing?.status()).toBe(404)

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
})

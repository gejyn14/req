import { expect, test } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { apiAs, loginAs } from './support'

test('엑셀 내보내기 downloads the list as {프로젝트명}_{라벨}_{yyyyMMdd}.xlsx', async ({ page }) => {
  const ba1 = await apiAs('ba1')
  const projects = (await ba1.get('/api/projects')) as { id: number; name: string }[]
  const project = projects[0]
  const name = `내보내기 ${Date.now()}`
  const r = (await ba1.post(`/api/projects/${project.id}/batch`, { creates: [{ type: 'SCREEN', values: { name } }] })) as { rejected: unknown[] }
  expect(r.rejected).toEqual([])

  await loginAs(page, 'ba1')
  await page.goto('/lists/SCREEN')
  // ba1's lists open on ba1's own 업무, which the file name would carry: the whole project's list carries no condition.
  await page.getByRole('combobox', { name: '업무' }).selectOption({ label: '전체' })
  await expect(page.locator('section.listpage[data-live="true"]')).toBeVisible()
  await expect(page.getByRole('grid', { name: '화면' })).toBeVisible()
  await expect(page.getByLabel('건수')).not.toContainText('업무')

  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: '엑셀 내보내기' }).click()
  const file = await download

  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(new Date()).replaceAll('-', '')
  expect([today, String(Number(today) - 1)]).toContain(file.suggestedFilename().match(/_(\d{8})\.xlsx$/)?.[1])
  expect(file.suggestedFilename()).toMatch(new RegExp(`^${project.name}_화면_\\d{8}\\.xlsx$`))
  const bytes = readFileSync((await file.path())!)
  expect(bytes.length).toBeGreaterThan(1000)
  expect(bytes.subarray(0, 2).toString()).toBe('PK') // an xlsx is a zip
})

import { expect, test, type Page } from '@playwright/test'
import { apiAs, loginAs } from './support'

/**
 * On an office screen (1280×610) and a laptop at 125% (1093×500) the page starts near the top (14): the top bar keeps one
 * row, the item page's card starts under it, and 진행 is one line for a reader with nothing to press.
 */
let waiting: number

test.beforeAll(async () => {
  const ba1 = await apiAs('ba1')
  const projectId = ((await ba1.get('/api/projects')) as { id: number }[])[0].id
  const r = (await ba1.post(`/api/projects/${projectId}/batch`, {
    creates: [{ type: 'BA_REQ', values: { name: `노트북 ${Date.now()}`, 'fields.content': '정리한 내용' } }],
  })) as { createdIds: number[] }
  waiting = r.createdIds[0]
  // a 산출물 on it, so 진행 has a 구현 진행 to fold
  const p = (await ba1.post(`/api/projects/${projectId}/batch`, { creates: [{ type: 'PROGRAM', values: { name: `노트북 프로그램 ${Date.now()}` } }] })) as {
    createdIds: number[]
  }
  await ba1.post('/api/links', { type: 'REQ_ITEM', fromId: waiting, toId: p.createdIds[0], attrs: {} })
})

/** The top bar's height: one row is about 50 px, two about 85. */
async function topHeight(page: Page): Promise<number> {
  return (await page.locator('header.top').boundingBox())!.height
}

/** The list's title row and toolbar together: one row is about 36 px, two about 75. */
async function listHeadHeight(page: Page): Promise<number> {
  const head = page.locator('header.listhead')
  const boxes = (await Promise.all((await head.locator(':scope > *').all()).map((el) => el.boundingBox()))).filter((b) => b !== null)
  return Math.max(...boxes.map((b) => b.y + b.height)) - Math.min(...boxes.map((b) => b.y))
}

// 05: 기준선 비교 and 영향확인 필요 are under 보기, so a BA's list keeps one row beside the side menu. A 산출물 list
// (테이블: 요구사항에 잇기 too, and no 현행 분석 review buttons) fits from 1366; at 1280 it still takes a second row.
for (const size of [{ width: 1280, height: 610 }, { width: 1366, height: 768 }]) {
  test(`at ${size.width}×${size.height} a BA's list toolbar is one row`, async ({ page }) => {
    await page.setViewportSize(size)
    await loginAs(page, 'ba1')
    for (const type of size.width < 1366 ? ['BA_REQ'] : ['BA_REQ', 'TABLE']) {
      await page.goto(`/lists/${type}`)
      await expect(page.locator('section.listpage[data-live="true"]')).toBeVisible()
      const head = page.locator('header.listhead')
      await expect(head.getByRole('button', { name: '보기', exact: true })).toBeVisible()
      await expect(head.getByRole('button', { name: '행 추가' })).toBeVisible()
      expect(await listHeadHeight(page), `${type}: one row`).toBeLessThan(40)
    }
  })
}

for (const size of [{ width: 1280, height: 610 }, { width: 1093, height: 500 }]) {
  test.describe(`at ${size.width}×${size.height}`, () => {
    test.use({ viewport: size })

    test('the top bar is one row; 의견 보내기, 내 계정 and 로그아웃 are on it or in the menu on the name', async ({ page }) => {
      for (const login of ['biz1', 'ba1']) {
        await loginAs(page, login)
        await page.goto('/lists/BA_REQ')
        await expect(page.locator('section.listpage[data-live="true"]')).toBeVisible()
        expect(await topHeight(page), `${login}: one row`).toBeLessThan(64)
        const top = page.locator('header.top')
        if (size.width < 1200) {
          await expect(top.getByRole('button', { name: '로그아웃' })).toHaveCount(0)
          await top.locator('.whobtn').click()
          await expect(page.getByRole('menu', { name: '내 메뉴' }).getByRole('menuitem')).toHaveText(['의견 보내기', '내 계정', '로그아웃'])
          await page.keyboard.press('Escape')
        } else {
          await expect(top.getByRole('button', { name: '로그아웃' })).toBeVisible()
        }
      }
    })

    test('an item page starts under the top bar, and 진행 is one line for a reader with nothing to press', async ({ page }) => {
      await loginAs(page, 'dev1')
      await page.goto(`/items/${waiting}`)
      const panel = page.getByRole('region', { name: '항목 상세' })
      const strip = panel.getByRole('region', { name: '진행' })
      await expect(strip.getByRole('button', { name: '펼치기' })).toBeVisible()
      await expect(strip.locator('.flowrow')).toContainText('구현 0/1')
      const top = (await page.locator('header.top').boundingBox())!
      const card = (await panel.boundingBox())!
      expect(card.y - (top.y + top.height), 'no empty band above the card').toBeLessThanOrEqual(12)
      expect((await strip.boundingBox())!.height, '진행 in one line').toBeLessThan(48)
      await page.screenshot({ path: test.info().outputPath(`item-${size.width}.png`) })
      await strip.getByRole('button', { name: '펼치기' }).click()
      await expect(strip.getByRole('button', { name: '접기' })).toHaveAttribute('aria-expanded', 'true')
    })
  })
}

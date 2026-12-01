import { expect, test, type Page } from '@playwright/test'
import { apiAs, fileMenu, loginAs, filterMenu } from './support'

async function openList(page: Page, type: string): Promise<void> {
  await page.goto(`/lists/${type}`)
  await expect(page.locator('section.listpage[data-live="true"]')).toBeVisible()
}

/** The height the list's title row and toolbar take together: one row is under 40 px. */
async function headHeight(page: Page): Promise<number> {
  const head = page.locator('header.listhead')
  const boxes = (await Promise.all((await head.locator(':scope > *').all()).map((el) => el.boundingBox()))).filter((b) => b !== null)
  return Math.max(...boxes.map((b) => b.y + b.height)) - Math.min(...boxes.map((b) => b.y))
}

// The list's own search box takes about 150 px, so at 1440 a BA's toolbar beside the 업무 tree takes a second row.
test.describe('at 1600×900', () => {
  test.use({ viewport: { width: 1600, height: 900 } })

  test('a BA\'s list toolbar is one row of named controls; 파일 holds the files and 링크 복사, 필터 the row filters and 기준선 비교', async ({ page }) => {
    await loginAs(page, 'ba1')
    for (const type of ['BA_REQ', 'BIZ_REQ', 'SCREEN']) {
      await openList(page, type)
      const head = page.locator('header.listhead')
      // One row where only the everyday tools show (화면 may carry 현행 분석's review buttons, 현업 요구사항 요구사항 쓰기).
      if (type === 'BA_REQ') expect(await headHeight(page), `${type}: one row`).toBeLessThan(40)
      for (const b of await head.getByRole('button').all()) expect((await b.textContent())?.trim(), `${type}: a word on every button`).not.toBe('')
      const view = head.getByRole('group', { name: '보기 전환' })
      await expect(view.getByRole('button')).toHaveText(type === 'SCREEN' ? ['댓글', '명세·요청', '행 높이 맞춤'] : ['댓글', '행 높이 맞춤'])
      await expect(head.getByRole('button', { name: '휴지통' })).toHaveCount(0)
    }
    await fileMenu(page, '엑셀 내보내기')
    const menu = page.getByRole('menu', { name: '파일' })
    expect((await menu.getByRole('menuitem').allTextContents()).slice(0, 5))
      .toEqual(['링크 복사 · 같은 조건으로 열림', '엑셀 내보내기 · 보이는 행과 열', '문서 내보내기 · .md + 그림 zip', '문서로 보기 · 인쇄', '엑셀 가져오기'])
    await page.keyboard.press('Escape')
    await expect(menu).toHaveCount(0)
    await expect(page.getByRole('button', { name: '파일', exact: true })).toBeFocused()

    await filterMenu(page, '기준선 비교')
    const view = page.getByRole('menu', { name: '필터' })
    // The last list is 화면's; AI 검토 전 shows there once a 현행 분석 has marked a row.
    expect((await view.getByRole('menuitemcheckbox').allTextContents()).filter((t) => !t.startsWith('AI 검토 전'))).toEqual([
      '내 화면 · 내가 담당자이거나 만든 행', '영향확인 필요 · 다시 볼 행', '삭제된 항목 · 휴지통', '기준선 비교 · 추가, 삭제, 변경 표시',
    ])
    await expect(view.getByRole('menuitemcheckbox', { name: '내 화면' })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(view).toHaveCount(0)
    await expect(page.getByRole('button', { name: '필터', exact: true })).toBeFocused()
  })
})

test('a 현업\'s list has their tools only, and the ID opens the row', async ({ page }) => {
  const biz1 = await apiAs('biz1')
  const projectId = ((await biz1.get('/api/projects')) as { id: number }[])[0].id
  const r = (await biz1.post(`/api/projects/${projectId}/batch`, { creates: [{ type: 'BIZ_REQ', values: { name: `툴바 ${Date.now()}` } }] })) as { createdIds: number[] }
  const id = r.createdIds[0]
  await biz1.post(`/api/projects/${projectId}/batch`, { moves: [{ itemId: id, afterId: null }] })
  const code = ((await biz1.get(`/api/items/${id}`)) as { code: string }).code

  // With the search box a 현업's toolbar is one row from 1440; at 1280 it takes two.
  await page.setViewportSize({ width: 1440, height: 610 })
  await loginAs(page, 'biz1')
  for (const type of ['BIZ_REQ', 'BA_REQ']) {
    await openList(page, type)
    expect(await headHeight(page), `${type}: one row`).toBeLessThan(40)
    const head = page.locator('header.listhead')
    for (const gone of ['기준선 비교', '영향확인 필요', '행 추가']) await expect(head.getByRole('button', { name: gone, exact: true })).toHaveCount(0)
    await expect(await fileMenu(page, '엑셀 내보내기')).toBeVisible()
    await expect(page.getByRole('menuitem', { name: '엑셀 가져오기' })).toHaveCount(0)
    await page.keyboard.press('Escape')
  }

  await openList(page, 'BIZ_REQ')
  await expect(page.locator('header.listhead').getByRole('link', { name: '요구사항 쓰기' })).toBeVisible()
  const link = page.getByRole('grid', { name: '현업 요구사항' }).getByRole('link', { name: code, exact: true })
  await expect(link).toHaveAttribute('href', `/items/${id}`)
  await link.click()
  const drawer = page.getByRole('complementary', { name: '항목 상세' })
  await expect(drawer.getByRole('heading', { level: 3 })).toContainText(code)
  await expect(page).toHaveURL(/\/lists\/BIZ_REQ/)
})

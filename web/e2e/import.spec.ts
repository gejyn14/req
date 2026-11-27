import { expect, test, type Page } from '@playwright/test'
import { apiAs, BASE_URL, loginAs } from './support'

/** server/src/test/java/req/excel/ImportE2eFixtureTest.java writes this file and keeps it current. */
const FIXTURE = 'e2e/fixtures/wings-screen-list.xlsx'
const CODES = ['IM0110', 'IM0120', 'IM0130']

/** A reused server may still have the screens of an earlier run: they go to the 휴지통, so the import adds them again. */
async function removeEarlierRuns(): Promise<void> {
  const ba1 = await apiAs('ba1')
  const project = ((await ba1.get('/api/projects')) as { id: number }[])[0]
  const list = (await ba1.get(`/api/projects/${project.id}/items?type=SCREEN`)) as { items: { id: number; code: string }[] }
  const stale = list.items.filter((i) => CODES.includes(i.code) || i.code.startsWith('IM9999')).map((i) => i.id)
  if (stale.length > 0) await ba1.post(`/api/projects/${project.id}/batch`, { deletes: stale })
}

async function filterCodes(page: Page, text: string): Promise<void> {
  await page.getByRole('columnheader', { name: '화면ID', exact: true }).hover()
  await page.getByRole('button', { name: '화면ID 열 메뉴' }).click()
  await page.getByRole('menu', { name: '화면ID 열' }).getByRole('menuitem', { name: '필터…' }).click()
  await page.getByRole('combobox', { name: '조건' }).selectOption('contains')
  await page.getByRole('textbox', { name: '값' }).fill(text)
  await page.getByRole('button', { name: '적용' }).click()
}

test('WINGS 전체화면목록: upload, preset, preview 3 CREATE rows, apply, and the 화면 list shows them as 현행', async ({ page }) => {
  await removeEarlierRuns()
  await loginAs(page, 'ba1')
  await page.goto('/lists/SCREEN')
  await expect(page.locator('section.listpage[data-live="true"]')).toBeVisible()
  await page.getByRole('link', { name: '엑셀 가져오기' }).click()
  await expect(page).toHaveURL(/\/import\?type=SCREEN$/)
  await expect(page.getByRole('heading', { name: '화면 엑셀 가져오기' })).toBeVisible()

  // 1. 파일
  await page.getByLabel('엑셀 파일').setInputFiles(FIXTURE)
  await page.getByRole('button', { name: '올리기' }).click()

  // 2. 시트·머리글: the one sheet, header in row 1
  await expect(page.getByRole('combobox', { name: '시트' })).toHaveValue('0')
  await expect(page.getByRole('table', { name: '시트 내용' })).toContainText('화면번호')
  await page.getByRole('button', { name: '다음' }).click()

  // 3. 열 매핑: the preset finds 화면번호, 화면명 and 업무번호 by their header text
  await page.getByRole('button', { name: 'WINGS 전체화면목록' }).click()
  await expect(page.getByRole('combobox', { name: '화면ID 열' })).toHaveValue('1')
  await expect(page.getByRole('combobox', { name: '화면명 열' })).toHaveValue('3')
  await expect(page.getByRole('combobox', { name: '업무번호 열' })).toHaveValue('2')
  await expect(page.getByRole('textbox', { name: '이 글자가 있는 행은 건너뜀' })).toHaveValue('예시')
  await page.getByRole('button', { name: '미리보기' }).click()

  // 4. 미리보기: three CREATE rows, the 예시 row skipped
  const preview = page.getByRole('table', { name: '미리보기' })
  await expect(page.getByText('추가 3')).toBeVisible()
  await expect(page.getByText('건너뜀 1')).toBeVisible()
  for (const code of CODES) await expect(preview.getByRole('row').filter({ hasText: code })).toContainText('추가')
  await expect(preview.getByRole('row').filter({ hasText: 'IM9999' })).toContainText('건너뜀')

  // 5. 반영
  await page.getByRole('button', { name: '반영' }).click()
  await expect(page.getByRole('status', { name: '반영 결과' })).toContainText('3건 추가')
  await expect(page.getByText('되돌릴 수 없습니다')).toBeVisible()
  await page.getByRole('link', { name: '화면 목록으로' }).click()
  await expect(page).toHaveURL(/\/lists\/SCREEN$/)
  await expect(page.locator('section.listpage[data-live="true"]')).toBeVisible()

  await filterCodes(page, 'IM01')
  const grid = page.getByRole('grid', { name: '화면' })
  // "3건" on a fresh server, "… 3건 (전체 N건)" when other screens are there
  await expect(page.getByLabel('건수')).toHaveText(/(^| )3건( \(전체 [\d,]+건\))?$/)
  for (const [code, name] of [['IM0110', '가져오기 화면 하나'], ['IM0120', '가져오기 화면 둘'], ['IM0130', '가져오기 화면 셋']]) {
    const row = grid.getByRole('row').filter({ hasText: code })
    await expect(row.locator('[data-col=name]')).toHaveText(name)
    await expect(row.locator('[data-col=originLabel]')).toHaveText('현행')
  }
})

test("a saved mapping's 기본 업무 another user may not use is left out, with a notice", async ({ page, browser }) => {
  const name = 'e2e 증거금 기본 매핑'
  // ba1 (증거금) saves the 전체화면목록 mapping with 기본 업무 증거금
  await loginAs(page, 'ba1')
  await page.goto('/import?type=SCREEN')
  await page.getByLabel('엑셀 파일').setInputFiles(FIXTURE)
  await page.getByRole('button', { name: '올리기' }).click()
  await page.getByRole('button', { name: '다음' }).click()
  await page.getByRole('button', { name: 'WINGS 전체화면목록' }).click()
  await expect(page.getByRole('combobox', { name: '화면ID 열' })).toHaveValue('1')
  await page.getByRole('combobox', { name: '기본 업무' }).selectOption({ label: '증거금' })
  await page.getByRole('textbox', { name: '매핑 이름' }).fill(name)
  await page.getByRole('button', { name: '이 매핑 저장' }).click()
  await expect(page.getByText(`매핑 '${name}'을(를) 저장했습니다.`)).toBeVisible()

  // ba2 (회계) uploads a file with the same header row: the mapping is suggested without 증거금
  const other = await browser.newContext({ baseURL: BASE_URL })
  try {
    const page2 = await other.newPage()
    await loginAs(page2, 'ba2')
    await page2.goto('/import?type=SCREEN')
    await page2.getByLabel('엑셀 파일').setInputFiles(FIXTURE)
    await page2.getByRole('button', { name: '올리기' }).click()
    await page2.getByRole('button', { name: '다음' }).click()
    await expect(page2.getByText(`머리글이 같은 저장된 매핑 '${name}'을(를) 적용했습니다.`)).toBeVisible()
    await expect(page2.getByRole('status').filter({ hasText: '저장된 매핑의 기본 업무(증거금)는 사용할 수 없어 비웠습니다.' })).toBeVisible()
    await expect(page2.getByRole('combobox', { name: '기본 업무' })).toHaveValue('')
    await expect(page2.getByRole('combobox', { name: '화면ID 열' })).toHaveValue('1')
    await page2.getByRole('button', { name: '미리보기' }).click()
    await expect(page2.getByRole('table', { name: '미리보기' })).toBeVisible()
    // the 예시 row and three screens: 변경 없음 once the first test added them, else new rows in 회계
    await expect(page2.getByRole('radio', { name: '전체 4' })).toBeVisible()
    await expect(page2.getByRole('alert')).toHaveCount(0)
  } finally {
    await other.close()
  }
})

test('엑셀 가져오기 is offered only to those who may add to the list', async ({ page }) => {
  await loginAs(page, 'viewer1')
  await page.goto('/lists/SCREEN')
  await expect(page.locator('section.listpage[data-live="true"]')).toBeVisible()
  await expect(page.getByRole('button', { name: '엑셀 내보내기' })).toBeVisible()
  await expect(page.getByRole('link', { name: '엑셀 가져오기' })).toHaveCount(0)
})

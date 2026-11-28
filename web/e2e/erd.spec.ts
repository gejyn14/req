import { expect, test, type Browser, type Locator, type Page } from '@playwright/test'
import { apiAs, loginAs, type ApiClient } from './support'

test.describe.configure({ mode: 'serial' })

interface Item {
  id: number
  code: string
  name: string | null
  bizId: number | null
}

let admin: ApiClient
let ba1: ApiClient
let ba2: ApiClient
let projectId: number
/** An 업무 of this run with ba1 and ba2 in it, so its 업무 view holds this run's boxes alone. */
let here: { id: number; name: string }
const before = new Map<number, number[]>()
const t = Date.now()
const names = { customer: `고객${t}`, order: `주문${t}`, renamed: `고객사${t}` }
const tables = { customer: `TB_CUST_${t}`, order: `TB_ORDER_${t}` }
const ids = { customer: 0, order: 0 }

test.beforeAll(async () => {
  admin = await apiAs('admin')
  ba1 = await apiAs('ba1')
  ba2 = await apiAs('ba2')
  projectId = ((await ba1.get('/api/projects')) as { id: number }[])[0].id
  here = (await admin.post(`/api/admin/projects/${projectId}/biz`, { code: `E${t}`, name: `ERD ${t}` })) as { id: number; name: string }
  const userBiz = (await admin.get(`/api/admin/projects/${projectId}/user-biz`)) as Record<string, number[]>
  for (const who of [ba1, ba2]) {
    const id = ((await who.get('/api/auth/me')) as { id: number }).id
    before.set(id, userBiz[String(id)] ?? [])
    await admin.put(`/api/admin/users/${id}/biz`, { bizIds: [...before.get(id)!, here.id] })
  }
})

test.afterAll(async () => {
  for (const [id, bizIds] of before) await admin.put(`/api/admin/users/${id}/biz`, { bizIds })
})

async function person(browser: Browser, login: string): Promise<Page> {
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage()
  await loginAs(page, login)
  return page
}

const exact = (s: string) => new RegExp(`^${s}$`)
const boxOf = (page: Page, name: string) => page.locator('.react-flow__node').filter({ has: page.locator('.erd-name', { hasText: exact(name) }) })
const transform = (box: Locator) => box.evaluate((el) => (el as HTMLElement).style.transform.replace(/\s/g, ''))

async function cell(scope: Page | Locator, row: number, label: string): Promise<Locator> {
  const key = await scope.getByRole('columnheader', { name: label, exact: true }).first().getAttribute('data-col')
  return scope.locator(`[role=gridcell][data-r="${row}"][data-col="${key}"]`).first()
}

async function center(l: Locator): Promise<{ x: number; y: number }> {
  const b = (await l.boundingBox())!
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
}

test('ba1 draws two 엔터티 and a 1:N 관계; ba2 renames one and adds a 속성 in the list and moves a box; ba1 sees it all without reloading', async ({ browser }) => {
  const p1 = await person(browser, 'ba1')
  await p1.goto(`/erd/logical?biz=${here.id}`)
  await expect(p1.getByRole('region', { name: '논리 ERD 다이어그램' })).toBeVisible()

  for (const name of [names.customer, names.order]) {
    await p1.getByRole('button', { name: '엔터티 추가' }).click()
    const dialog = p1.getByRole('dialog', { name: '엔터티 추가' })
    await dialog.getByLabel('엔터티명').fill(name)
    await dialog.getByRole('button', { name: '추가' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(boxOf(p1, name)).toBeVisible()
  }
  // Each box is a row of the 엔터티 list, in this run's 업무.
  const listed = ((await ba1.get(`/api/projects/${projectId}/items?type=ENTITY`)) as { items: Item[] }).items.filter((i) => i.bizId === here.id)
  expect(listed.map((i) => i.name).sort()).toEqual([names.customer, names.order].sort())
  ids.customer = listed.find((i) => i.name === names.customer)!.id
  ids.order = listed.find((i) => i.name === names.order)!.id

  // The connector of 고객 dragged onto 주문 asks the cardinality.
  const from = boxOf(p1, names.customer)
  await from.hover()
  const dot = await center(from.locator('.cbox-out'))
  const target = await center(boxOf(p1, names.order))
  await p1.mouse.move(dot.x, dot.y)
  await p1.mouse.down()
  await p1.mouse.move(target.x, target.y, { steps: 12 })
  await p1.mouse.up()
  const connect = p1.getByRole('dialog', { name: '관계 맺기' })
  await connect.getByRole('radio', { name: /1:N/ }).check()
  await connect.getByLabel('관계 이름').fill('주문한다')
  await connect.getByRole('button', { name: '만들기' }).click()
  await expect(p1.getByRole('button', { name: `${names.customer} 1:N ${names.order} (주문한다)` })).toBeVisible()
  const links = (await ba1.get(`/api/items/${ids.customer}/links`)) as { links: { type: string; fromId: number; toId: number; attrs: unknown }[] }
  expect(links.links.filter((l) => l.type === 'ERD_REL')).toEqual([
    expect.objectContaining({ fromId: ids.customer, toId: ids.order, attrs: { cardinality: '1:N', label: '주문한다' } }),
  ])

  // ba2 renames 고객 and gives it a 속성 in the 엔터티 list.
  await ba2.post(`/api/projects/${projectId}/batch`, { moves: [{ itemId: ids.customer, afterId: null }] })
  const p2 = await person(browser, 'ba2')
  await p2.goto('/lists/ENTITY')
  await expect(p2.locator('section.listpage[data-live="true"]')).toBeVisible()
  const grid = p2.getByRole('grid', { name: '엔터티' })
  await expect(await cell(grid, 0, '엔터티명')).toHaveText(names.customer)
  await (await cell(grid, 0, '엔터티명')).click()
  await p2.keyboard.type(names.renamed)
  await p2.keyboard.press('Enter')
  await expect(await cell(grid, 0, '엔터티명')).toHaveText(names.renamed)
  await expect(boxOf(p1, names.renamed)).toBeVisible()

  await (await cell(grid, 0, '엔터티명')).click()
  await p2.keyboard.press('ControlOrMeta+Enter')
  const drawer = p2.getByRole('complementary', { name: '항목 상세' })
  await drawer.getByRole('tab', { name: '하위 항목' }).click()
  await expect(drawer.getByRole('grid', { name: '속성' })).toBeVisible()
  await drawer.getByRole('button', { name: '행 추가' }).click()
  await p2.keyboard.type(`CUST_NO_${t}`)
  await p2.keyboard.press('Tab')
  await p2.keyboard.type('고객번호')
  await p2.keyboard.press('Enter')
  await expect(boxOf(p1, names.renamed).locator('.erd-col', { hasText: '고객번호' })).toBeVisible()

  // ba2 drags 주문 on the same 업무 view: ba1 sees it moving under ba2's name, then where it was let go.
  const ba2Name = ((await ba2.get('/api/auth/me')) as { displayName: string }).displayName
  await p2.goto(`/erd/logical?biz=${here.id}`)
  const moved = boxOf(p2, names.order)
  await expect(moved).toBeVisible()
  const start = await center(moved.locator('.erd-head'))
  await p2.mouse.move(start.x, start.y)
  await p2.mouse.down()
  await p2.mouse.move(start.x + 60, start.y + 40, { steps: 6 })
  await expect(boxOf(p1, names.order).locator('.cbox-mover')).toHaveText(ba2Name)
  await p2.mouse.move(start.x + 140, start.y + 120, { steps: 6 })
  await p2.mouse.up()
  const there = await transform(moved)
  await expect.poll(() => transform(boxOf(p1, names.order))).toBe(there)
  await expect(boxOf(p1, names.order).locator('.cbox-mover')).toHaveCount(0)

  await p1.getByRole('button', { name: '자동 정렬' }).click()
  await p1.waitForTimeout(400)
  await p1.screenshot({ path: test.info().outputPath('erd-logical-1440.png') })
  await p2.context().close()
  await p1.context().close()
})

test('a 테이블 box lists its 컬럼 with the PK marked, and the 물리 테이블 of a 엔터티 opens 물리 ERD on it', async ({ browser }) => {
  const batch = async (creates: unknown[]) => {
    const r = (await ba1.post(`/api/projects/${projectId}/batch`, { creates })) as { createdIds: (number | null)[]; rejected: unknown[] }
    expect(r.rejected).toEqual([])
    return r.createdIds as number[]
  }
  const [cust, order] = await batch([
    { type: 'TABLE', values: { biz: here.id, code: tables.customer, name: '고객' } },
    { type: 'TABLE', values: { biz: here.id, code: tables.order, name: '주문' } },
  ])
  const column = (parentId: number, code: string, name: string, type: string, length: string, pk = false) =>
    ({ type: 'TABLE_COLUMN', parentId, values: { code, name, 'fields.data_type': type, 'fields.length': length, 'fields.pk': pk } })
  await batch([
    column(cust, 'CUST_NO', '고객번호', 'VARCHAR', '10', true), column(cust, 'CUST_NM', '고객명', 'VARCHAR', '50'),
    column(cust, 'REG_DT', '등록일', 'DATE', ''),
    column(order, 'ORDER_NO', '주문번호', 'VARCHAR', '12', true), column(order, 'CUST_NO', '고객번호', 'VARCHAR', '10'),
    column(order, 'ORDER_AMT', '주문금액', 'NUMBER', '15'),
  ])
  await ba1.post('/api/links', { type: 'ERD_REL', fromId: cust, toId: order, attrs: { cardinality: '1:N' } })
  await ba1.post('/api/links', { type: 'MAPS', fromId: ids.customer, toId: cust, attrs: {} })

  const p1 = await person(browser, 'ba1')
  await p1.goto(`/erd/logical?biz=${here.id}`)
  await boxOf(p1, names.renamed).getByRole('button', { name: `물리 테이블 ${tables.customer}` }).click()
  await expect(p1).toHaveURL(new RegExp(`/erd/physical\\?focus=${cust}$`))
  const region = p1.getByRole('region', { name: '물리 ERD 다이어그램' })
  const table = boxOf(p1, tables.customer)
  await expect(table).toBeVisible()
  await expect(table).toHaveClass(/selected/)
  await expect(table.locator('.erd-row.key .erd-col')).toHaveText(['CUST_NO'])
  await expect(table.locator('.erd-type').first()).toHaveText('VARCHAR(10)')
  await expect(region.getByRole('button', { name: `${tables.customer} 1:N ${tables.order}` })).toBeAttached()
  await expect(table.getByRole('button', { name: `논리 엔터티 ${names.renamed}` })).toBeVisible()

  await p1.getByRole('button', { name: '자동 정렬' }).click()
  await p1.waitForTimeout(400)
  await p1.screenshot({ path: test.info().outputPath('erd-physical-1440.png') })
  await p1.context().close()
})

test('ba1 makes the 관계 N:M on the diagram and ba2 sees the crow\'s foot change, then sees it go when ba1 deletes it', async ({ browser }) => {
  const name = (card: string) => `${names.renamed} ${card} ${names.order} (주문한다)`
  const [p1, p2] = [await person(browser, 'ba1'), await person(browser, 'ba2')]
  for (const p of [p1, p2]) {
    await p.goto(`/erd/logical?biz=${here.id}`)
    await expect(p.getByRole('button', { name: name('1:N') })).toBeVisible()
  }
  await expect(p2.getByRole('button', { name: name('1:N') }).locator('.erd-end.many')).toHaveCount(1)

  await p1.getByRole('button', { name: name('1:N') }).click()
  await expect(p1.locator('.erd-rel.sel')).toHaveCount(1)
  await p1.keyboard.press('Enter')
  const dialog = p1.getByRole('dialog', { name: '관계 고치기' })
  await dialog.getByRole('radio', { name: /N:M/ }).check()
  await dialog.getByRole('button', { name: '저장' }).click()
  await expect(dialog).toHaveCount(0)
  const changed = p2.getByRole('button', { name: name('N:M') })
  await expect(changed).toBeVisible()
  await expect(changed.locator('.erd-end.many')).toHaveCount(2)
  const links = (await ba2.get(`/api/items/${ids.order}/links`)) as { links: { type: string; attrs: unknown }[] }
  expect(links.links.filter((l) => l.type === 'ERD_REL').map((l) => l.attrs)).toEqual([{ cardinality: 'N:M', label: '주문한다' }])
  const history = JSON.stringify(await ba2.get(`/api/items/${ids.customer}/history`))
  expect(history).toContain('N:M')

  await p1.getByRole('button', { name: name('N:M') }).click()
  await p1.keyboard.press('Delete')
  await p1.getByRole('alertdialog', { name: /관계를 삭제할까요/ }).getByRole('button', { name: '삭제' }).click()
  await expect(p2.getByRole('button', { name: name('N:M') })).toHaveCount(0)
  await expect(boxOf(p2, names.order)).toBeVisible()
  await p2.context().close()
  await p1.context().close()
})

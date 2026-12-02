import { test, expect, type Page } from '@playwright/test'

async function example(page: Page) {
  await page.goto('/')
  await page.getByRole('button', { name: '使用示例材料' }).click()
  await expect(
    page.getByRole('heading', { name: 'Small steps, meaningful progress', exact: true }),
  ).toBeVisible()
}
test('material import, lexical and clause interactions, backtranslation feedback and revision', async ({
  page,
}) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await example(page)
  await page.getByRole('button', { name: '解析当前句', exact: true }).click()
  await expect(page.getByRole('heading', { name: '先抓住主干' })).toBeVisible()
  await page.getByRole('button', { name: '词性', exact: true }).click()
  await page.getByRole('button', { name: 'article', exact: true }).click()
  await expect(page.locator('.word-heading')).toContainText('article')
  await expect(page.locator('.word-meaning')).toHaveText('文章')
  await page.getByRole('button', { name: '从句', exact: true }).click()
  await page
    .getByRole('group', { name: '标注片段' })
    .getByRole('button', { name: '关系从句', exact: true })
    .click()
  await expect(page.locator('.relation-highlight')).toHaveCount(3)
  await expect(page.locator('.relation-host')).toHaveText('article')
  await expect(page.getByRole('region', { name: '当前标注详情' })).toContainText('修饰对象')
  await page.getByRole('button', { name: '收藏当前句的表达', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: '已加入学习记录' })).toBeVisible()
  await expect(page.getByRole('button', { name: '生成关联训练', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: '开始回译训练', exact: true }).click()
  await page.getByRole('button', { name: '获取 AI 引导', exact: true }).click()
  await expect(page.locator('.hint-box')).toContainText('AI 引导')
  const editor = page.getByLabel('你的英文回译')
  const first = 'The article you shared explain why sleep matters.'
  const revised = 'The article that you shared explains why sleep matters.'
  await expect(page.getByText(revised, { exact: true })).toHaveCount(0)
  await editor.fill(first)
  await page.getByRole('button', { name: '提交回译', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'AI 批注', exact: true })).toBeVisible()
  await expect(page.locator('.issue code')).toHaveText('explain')
  await expect(page.getByText('AI 优化译文', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '继续修改', exact: true }).click()
  await expect(editor).toHaveValue(first)
  await expect(page.getByRole('heading', { name: '上一稿的 AI 批注', exact: true })).toBeVisible()
  await editor.fill(revised)
  await page.getByRole('button', { name: '提交修改稿', exact: true }).click()
  await expect(page.locator('.quality-score strong').first()).toHaveText('100')
  await page.reload()
  await page.getByRole('button', { name: '回译训练', exact: true }).click()
  await expect(editor).toHaveValue(revised)
  await expect(page.getByText('历史译文与批注', { exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'AI 批注', exact: true })).toBeVisible()
  expect(errors).toEqual([])
})
test('writing autosaves, applies a precise correction, restores and rejects stale suggestions', async ({
  page,
}) => {
  await page.goto('/')
  await page.getByRole('button', { name: '写作与修改', exact: true }).click()
  await page.getByRole('button', { name: '新建练笔', exact: true }).click()
  const editor = page.getByLabel('英文写作草稿')
  await editor.fill('I is learning English.')
  await page.getByRole('button', { name: '检查这段文字', exact: true }).click()
  await expect(page.locator('.patch-card')).toContainText('am')
  await page.getByRole('button', { name: '接受这项', exact: true }).click()
  await expect(editor).toHaveValue('I am learning English.')
  await editor.fill('I is writing about my habits.')
  await page.getByRole('button', { name: '检查这段文字', exact: true }).click()
  await expect(page.getByRole('button', { name: '接受这项', exact: true })).toBeEnabled()
  await editor.fill('This new sentence must stay unchanged.')
  await expect(page.getByRole('button', { name: '接受这项', exact: true })).toBeDisabled()
  await expect(page.locator('.warning')).toContainText('旧版本')
  await page.getByRole('button', { name: '帮我续写一句', exact: true }).click()
  await expect(page.locator('.continuation-list button')).toHaveCount(3)
  await page.locator('.continuation-list button').first().click()
  await expect(editor).toHaveValue(/This new sentence must stay unchanged\. What matters/)
  await page.getByRole('button', { name: '版本历史', exact: true }).click()
  await expect(page.locator('.version-history')).toBeVisible()
  await page.reload()
  await page.getByRole('button', { name: '写作与修改', exact: true }).click()
  await expect(page.getByLabel('英文写作草稿')).toHaveValue(
    /This new sentence must stay unchanged\. What matters/,
  )
})
test('new material form and learning notes work on a narrow viewport without horizontal overflow', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  await page.getByRole('button', { name: '添加学习材料', exact: true }).click()
  await page.getByLabel('材料标题').fill('A mobile learning note')
  await page.getByLabel('英文原文').fill('Small steps can make a difference.')
  await page.getByRole('button', { name: '保存材料', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'A mobile learning note' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.getByRole('button', { name: '展开导航', exact: true }).click()
  await page.getByRole('button', { name: '学习记录', exact: true }).click()
  await page.getByLabel('学习笔记').fill('A small step, taken every day.')
  await page.getByRole('button', { name: '保存记录', exact: true }).click()
  await expect(
    page.locator('.record-card').filter({ hasText: 'A small step, taken every day.' }),
  ).toBeVisible()
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: '导出学习数据', exact: true }).click()
  expect((await download).suggestedFilename()).toMatch(/english-learning-.*\.json/)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

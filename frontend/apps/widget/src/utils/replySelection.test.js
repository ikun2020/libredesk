// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { replySelection } from './replySelection.js'

function selected(body) {
  const { text, start, end } = replySelection(body, 10, 20)
  return text.slice(start, end)
}

it.each([
  ['邀请码是：**LN7JvPGE**。', 'LN7JvPGE'],
  ['订单 AB8900，邀请码是：LN7JvPGE。', 'LN7JvPGE'],
  ['2026-12-12 到期，验证码为 012345。', '012345'],
  ['邀请码：abcd-EFGH。', 'abcd-EFGH'],
  ['请前往 https://test1.example/a1234 查看', null],
  ['请联系 help123@example.com', null],
  ['本次到期日是 2026-12-12。', null],
  ['AB4567 或 CD8900', null]
])('selects an unambiguous code or the whole reply in %s', (text, code) => {
  const body = document.createElement('div')
  body.textContent = text
  expect(selected(body)).toBe(code ?? text)
})

it('uses the pressed code across formatted lines with either caret API', () => {
  const doc = document.implementation.createHTMLDocument()
  const body = doc.body
  body.innerHTML = '<p>邀请码：AB4567。</p><p>备用：<strong>CD8900</strong>。</p>'
  body.innerText = '邀请码：AB4567。\n\n备用：CD8900。'
  const node = body.querySelector('strong').firstChild
  doc.caretPositionFromPoint = () => ({ offsetNode: node, offset: 3 })
  expect(selected(body)).toBe('CD8900')
  delete doc.caretPositionFromPoint
  doc.caretRangeFromPoint = () => ({ startContainer: node, startOffset: 2 })
  expect(selected(body)).toBe('CD8900')
})

import { expect, test } from 'claude-code/testing'

const ACCENT = '#f0a6ec'
const MUTED = '#7f7f8a'

type Found = { props: Record<string, unknown>; text: string }

const message = (text: string) => ({
  plugin: 'openskin',
  component: 'AssistantMessage' as const,
  requestId: 'msg-1',
  props: { text, isFirstOfReply: true },
})

const TABLE = [
  'Here are the mods:',
  '',
  '| Mod | What it does |',
  '|-----|:------------:|',
  '| openskin | The **OpenCode** look and the panel |',
  '| board | `/board` keeps a list |',
  '| summarize | A summary |',
  '',
  'That is all.',
].join('\n')

/** The cells of the table: every Box drawn with a fixed width and a column of padding each side, in drawing order. */
const cells = (boxes: Found[]) =>
  boxes.filter(box => typeof box.props.width === 'number' && box.props.flexShrink === 1 && box.props.paddingX === 1)

test('a table in a terminal reply is drawn as a grid of columns that start at their natural width and shrink to fit', async $ => {
  const ui = await $.ui.mount({ ...message(TABLE), surface: 'terminal' })

  // The prose around the table stays markdown; the table itself is not handed to the engine.
  const markdown = (await ui.findAll({ type: 'Markdown' })).map(node => node.text)
  expect(markdown).toContain('Here are the mods:')
  expect(markdown).toContain('That is all.')
  expect(markdown.some(text => text.includes('|'))).toBe(false)

  // The header: bold, in the accent color.
  const header = await ui.find({ type: 'Text', text: 'What it does' })
  expect(header?.props).toMatchObject({ bold: true, color: ACCENT })

  // Body cells are markdown, so inline code and bold survive.
  expect(markdown).toContain('The **OpenCode** look and the panel')
  expect(markdown).toContain('`/board` keeps a list')

  // Each cell is its column's longest text plus a column of padding each side, and may shrink,
  // so a row narrower than that wraps inside its cells instead of breaking.
  const all = cells(await ui.findAll({ type: 'Box' }))
  expect(all.map(cell => cell.props.width)).toEqual([11, 33, 11, 33, 11, 33, 11, 33])
  expect(all.every(cell => typeof cell.props.minWidth === 'number' && (cell.props.minWidth as number) >= 3)).toBe(true)

  // The grid, in the muted color: a rule above the table, under the header, between the rows
  // and below the table, its joints where the column lines cross it.
  const joints = await ui.findAll({ type: 'Text', text: /^[┌┬┐├┼┤└┴┘]$/ })
  expect(joints.map(joint => joint.text).join('')).toBe('┌┬┐├┼┤├┼┤├┼┤└┴┘')
  const rules = await ui.findAll({ type: 'Text', text: /^─+$/ })
  expect(rules.map(rule => rule.text.length)).toEqual([11, 33, 11, 33, 11, 33, 11, 33, 11, 33])

  // A column line on each side of every cell, as tall as the row: as many lines as the longest
  // cell could wrap to, cut to the row's height by the Box that holds it.
  const lines = await ui.findAll({ type: 'Text', text: /^│(\n│)*$/ })
  expect(lines.length).toBe(12)
  expect(lines[3]!.text.split('\n').length).toBe(31)
  const holders = (await ui.findAll({ type: 'Box' })).filter(box => box.props.position === 'absolute')
  expect(holders.length).toBe(12)
  expect(holders.every(box => box.props.top === 0 && box.props.bottom === 0 && box.props.overflow === 'hidden')).toBe(true)
  expect([...joints, ...rules, ...lines].every(part => part.props.color === MUTED)).toBe(true)

  // No row is painted.
  expect(all.some(cell => cell.props.backgroundColor !== undefined)).toBe(false)
  await ui.unmount()
})

test('cells follow the header: escaped pipes are text, short rows are padded, extra cells dropped', async $ => {
  const text = ['| A | B |', '| --- | --- |', '| x \\| y | z |', '| only |', '| 1 | 2 | 3 |'].join('\n')
  const ui = await $.ui.mount({ ...message(text), surface: 'terminal' })

  const markdown = (await ui.findAll({ type: 'Markdown' })).map(node => node.text)
  expect(markdown).toEqual(['x | y', 'z', 'only', '1', '2'])
  // Two header cells and three rows of two cells each.
  expect(cells(await ui.findAll({ type: 'Box' })).length).toBe(8)
  await ui.unmount()
})

test('what only looks like a table stays the engine markdown: no delimiter row, inside a fence, in a quote or a list', async $ => {
  for (const text of [
    'a | b\nc | d',
    '```text\n| A | B |\n|---|---|\n| 1 | 2 |\n```',
    '```\n```ts\n| A | B |\n|---|---|\n| 1 | 2 |\n```',
    '> | A | B |\n> |---|---|\n> | 1 | 2 |',
    '- item\n\n    | A | B |\n    |---|---|\n    | 1 | 2 |',
  ]) {
    const ui = await $.ui.mount({ ...message(text), surface: 'terminal' })
    expect((await ui.findAll({ type: 'Markdown' })).map(node => node.text)).toEqual([text])
    expect(cells(await ui.findAll({ type: 'Box' }))).toEqual([])
    await ui.unmount()
  }
})

test('the desktop draws a reply table itself: the reply stays one markdown', async $ => {
  const ui = await $.ui.mount({ ...message(TABLE), surface: 'desktop' })
  expect((await ui.findAll({ type: 'Markdown' })).map(node => node.text)).toEqual([TABLE])
  await ui.unmount()
})

test('a table of more than 300 cells stays the engine markdown', async $ => {
  const rows = Array.from({ length: 151 }, (_, i) => `| ${i} | row ${i} |`)
  const text = ['| N | Name |', '|---|---|', ...rows].join('\n')
  const ui = await $.ui.mount({ ...message(text), surface: 'terminal' })
  expect((await ui.findAll({ type: 'Markdown' })).map(node => node.text)).toEqual([text])
  await ui.unmount()
})

test('a shell block and a table in one reply: the command keeps its frame, the table its columns', async $ => {
  const text = `${TABLE}\n\n\`\`\`bash\nls\n\`\`\``
  const ui = await $.ui.mount({ ...message(text), surface: 'terminal' })
  expect((await ui.find({ type: 'Code' }))?.text).toBe('ls')
  expect(cells(await ui.findAll({ type: 'Box' })).length).toBe(8)
  await ui.unmount()
})

test(
  'with the OpenCode look off, a reply with a table is still the engine drawing',
  { options: { opencodeStyle: false } },
  async ($, on) => {
    on('ui.render', ($, e) => {
      const { Text } = $.ui.resolve(e)

      return <Text>engine</Text>
    })
    const ui = await $.ui.mount({ ...message(TABLE), surface: 'terminal' })
    expect(await ui.find({ type: 'Text', text: 'engine' })).toBeDefined()
    expect(cells(await ui.findAll({ type: 'Box' }))).toEqual([])
    await ui.unmount()
  },
)

test('a column is as wide as its cells on screen: emoji and CJK characters take two columns', async $ => {
  const text = ['| Check | Result |', '|---|---|', '| lint | ✅ Passed |', '| city | 東京 |'].join('\n')
  const ui = await $.ui.mount({ ...message(text), surface: 'terminal' })
  expect(cells(await ui.findAll({ type: 'Box' })).map(cell => cell.props.width)).toEqual([7, 11, 7, 11, 7, 11])
  await ui.unmount()
})

test('a cell is inline text: a leading list, heading, quote or rule marker is escaped, emphasis is not', async $ => {
  const text = ['| A | B | C |', '|---|---|---|', '| - | 1. | # x |', '| > q | --- | **bold** |'].join('\n')
  const ui = await $.ui.mount({ ...message(text), surface: 'terminal' })
  expect((await ui.findAll({ type: 'Markdown' })).map(node => node.text)).toEqual([
    '\\-',
    '1\\.',
    '\\# x',
    '\\> q',
    '\\---',
    '**bold**',
  ])
  await ui.unmount()
})

test('a table inside a list item, at any indent, stays the engine markdown', async $ => {
  for (const text of ['- item\n  | A | B |\n  |---|---|\n  | 1 | 2 |', '1. Step\n   | A | B |\n   |---|---|\n   | 1 | 2 |']) {
    const ui = await $.ui.mount({ ...message(text), surface: 'terminal' })
    expect((await ui.findAll({ type: 'Markdown' })).map(node => node.text)).toEqual([text])
    await ui.unmount()
  }
})

import type { Elements, RenderChildren } from 'claude-code'
import { paint, type Theme } from './theme'

/**
 * Markdown tables in a reply, drawn by openskin on the terminal. The engine lays a table out for
 * the whole screen, not for the transcript column beside a docked pane, so a wide one breaks
 * every row there. Drawn as boxes, each column starts at its natural width and shrinks with the
 * column it sits in, its cells wrapping inside themselves: the layout fits it, with no state on
 * the pane's width, so opening, closing or resizing the pane needs nothing.
 */

export type Table = { header: string[]; rows: string[][] }
export type Piece = { kind: 'prose'; text: string } | { kind: 'table'; table: Table }

/** Past this many cells a table is left to the engine: one Markdown per cell would cost too much. */
export const MAX_CELLS = 300

/** Columns of space after every column but the last. */
const CELL_GAP = 2

const FENCE = /^ {0,3}(`{3,}|~{3,})/
/** A closing fence carries no info string: ```` ```ts ```` inside a fence is code. */
const CLOSING_FENCE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/
const DELIMITER_CELL = /^:?-+:?$/

/** A row's cells: outer pipes dropped, split on pipes not escaped, `\|` kept as a pipe. */
export const splitRow = (line: string): string[] => {
  const cells: string[] = []
  let cell = ''
  const row = line.trim().replace(/^\|/, '')

  for (let i = 0; i < row.length; i++) {
    const char = row[i]!
    if (char === '\\' && row[i + 1] === '|') {
      cell += '|'
      i++
    } else if (char === '|') {
      cells.push(cell.trim())
      cell = ''
    } else {
      cell += char
    }
  }
  if (cell.trim() || !/\|\s*$/.test(line)) cells.push(cell.trim())
  return cells
}

/** A table row is at most three spaces in and holds a pipe; deeper is code or a list item's. */
const isRowLine = (line: string) => /^ {0,3}[^\s>]/.test(line) && line.includes('|')

/** A table's header starts at the margin: an indented one belongs to the list item above it. */
const isHeaderLine = (line: string) => /^[^\s>]/.test(line) && line.includes('|')

const isDelimiter = (line: string, columns: number) => {
  if (!isRowLine(line)) return false
  const cells = splitRow(line)

  return cells.length === columns && cells.every(cell => DELIMITER_CELL.test(cell))
}

/**
 * Splits prose into prose and tables. A table is a header row, a delimiter row with as many
 * cells, then the rows up to a blank line or a line with no pipe; fenced code is never read for
 * tables. A table past MAX_CELLS stays in the prose, for the engine.
 */
export const splitTables = (text: string): Piece[] => {
  const lines = text.split('\n')
  const pieces: Piece[] = []
  let prose: string[] = []
  let fence: string | null = null

  const flushProse = () => {
    const chunk = prose.join('\n').trim()
    if (chunk) pieces.push({ kind: 'prose', text: chunk })
    prose = []
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    const opening = FENCE.exec(line)

    if (fence !== null) {
      const closing = CLOSING_FENCE.exec(line)
      if (closing && closing[1]![0] === fence[0] && closing[1]!.length >= fence.length) fence = null
      prose.push(line)
      continue
    }
    if (opening) {
      fence = opening[1]!
      prose.push(line)
      continue
    }

    const header = isHeaderLine(line) ? splitRow(line) : []
    if (header.length === 0 || i + 1 >= lines.length || !isDelimiter(lines[i + 1]!, header.length)) {
      prose.push(line)
      continue
    }

    let end = i + 2
    while (end < lines.length && lines[end]!.trim() !== '' && isRowLine(lines[end]!)) end++
    const rows = lines.slice(i + 2, end).map(row => header.map((_, k) => splitRow(row)[k] ?? ''))

    if ((rows.length + 1) * header.length > MAX_CELLS) {
      prose.push(...lines.slice(i, end))
    } else {
      flushProse()
      pieces.push({ kind: 'table', table: { header, rows } })
    }
    i = end - 1
  }

  flushProse()
  return pieces
}

/** What a cell shows, near enough to size its column: emphasis, code ticks and link targets dropped. */
export const shownText = (cell: string) =>
  cell
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\*\*|__|`/g, '')
    .replace(/(^|[^\w*])[*_]([^*_]+)[*_](?=$|[^\w*])/g, '$1$2')

const WIDE = /[\p{Emoji_Presentation}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff01-\uff60\uffe0-\uffe6]/u
const ZERO = /[\p{M}\u200b-\u200f\ufe00-\ufe0f]/u

/** Columns a text takes on screen: emoji and CJK take two, combining marks and joiners none. */
export const screenWidth = (text: string) =>
  [...text].reduce((width, char) => width + (ZERO.test(char) ? 0 : WIDE.test(char) ? 2 : 1), 0)

/** Each column's natural width: its longest cell as shown, at least one. */
export const columnWidths = ({ header, rows }: Table): number[] =>
  header.map((cell, k) => Math.max(1, ...[cell, ...rows.map(row => row[k] ?? '')].map(text => screenWidth(shownText(text)))))

/**
 * A cell as inline markdown: `Markdown` draws blocks, so a leading list, heading, quote or rule
 * marker (`-`, `1.`, `# x`, `> q`, `---`) is escaped to stay text, as it is in a table.
 */
export const inlineCell = (cell: string) => {
  if (/^([-*_])( *\1){2,} *$/.test(cell) || /^(#{1,6}|[-+*])(?=\s|$)/.test(cell) || cell.startsWith('>')) return `\\${cell}`
  return cell.replace(/^(\d{1,9})([.)])(?=\s|$)/, '$1\\$2')
}

export type TableUi = Pick<Elements['terminal'], 'Box' | 'Text' | 'Markdown'>

/**
 * A table as rows of cells: each cell a box as wide as its column (plus the gap after it) that
 * may shrink, down to a few columns, when the row does not fit. The header is bold in the accent
 * color over a dim rule, the cells markdown, the odd body rows on the surface color.
 */
export function drawTable({ Box, Text, Markdown }: TableUi, theme: Theme, table: Table, key: string) {
  const widths = columnWidths(table)
  const last = widths.length - 1
  const stripe = paint(theme.surface)

  const cell = (k: number, content: RenderChildren, background?: string) => (
    <Box
      key={`cell:${k}`}
      flexDirection="column"
      width={widths[k]! + (k === last ? 0 : CELL_GAP)}
      minWidth={Math.min(widths[k]!, 3) + (k === last ? 0 : CELL_GAP)}
      flexShrink={1}
      paddingRight={k === last ? 0 : CELL_GAP}
      backgroundColor={background}
    >
      {content}
    </Box>
  )

  return (
    <Box key={key} flexDirection="column">
      <Box key="header" flexDirection="row" alignItems="stretch">
        {table.header.map((text, k) =>
          cell(k, [
            <Text key="label" bold color={theme.accent} wrap="wrap">
              {shownText(text) || ' '}
            </Text>,
            <Text key="rule" dimColor wrap="truncate-end">
              {'─'.repeat(widths[k]!)}
            </Text>,
          ]),
        )}
      </Box>
      {table.rows.map((row, r) => (
        <Box key={`row:${r}`} flexDirection="row" alignItems="stretch">
          {row.map((text, k) =>
            cell(k, text ? <Markdown text={inlineCell(text)} /> : <Text> </Text>, r % 2 === 0 ? stripe : undefined),
          )}
        </Box>
      ))}
    </Box>
  )
}

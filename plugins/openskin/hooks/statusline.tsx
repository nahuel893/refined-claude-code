import { atom, read, update } from 'claude-code'
import type { EngineInterface, On, PluginOptions } from 'claude-code'
import { contextSection, measureContext, readThresholds, startContextMeter, stopContextMeter } from './meters/context'
import { countTurn, startTokenMeter, tokenSection } from './meters/tokens'
import { measureUsage, startUsageMeter, stopUsageMeter, usageSection } from './meters/usage'
import {
  callDocsTool,
  createDocsStore,
  docsHintOf,
  docsTabState,
  drawDocsTab,
  DOCS_TOOL,
  DOCS_TOOL_DESCRIPTION,
  DOCS_TOOL_NAME,
  DOCS_TOOL_SCHEMA,
  startDocsView,
} from './docs'
import { drawGitTab, gitTabState, startGitView } from './git'
import { boardSection, startNotes, summarySection } from './notes'
import { GIT_EVERY, inputDir, projectStatus, shortHome, startProject } from './project'
import { drawScrollbar, type Tracker } from './scrollbar'
import { drawTabBar, showTab, shownTab, tabNamed, TABS } from './tabs'
import { paint, type Theme } from './theme'
import type { PanelTab, StatusLines } from '../types'

/**
 * The status panel docked beside the transcript in fullscreen. Claude Code runs the person's
 * `~/.claude/statusline.sh`, which keeps each session's latest input in SESSIONS; a timer
 * runs the script again on this session's input whenever it changes (with OPENSKIN_PANEL
 * set, so it prints) and keeps the output in `$.state`, which the panel draws from (a render
 * hook cannot write state itself). Once docked, the panel marks the session in DOCKED and the
 * script prints nothing for Claude Code's own status line, which would repeat the panel.
 * Under the status line the panel draws the meters of `./meters/` (context fill, tokens,
 * subscription usage), whose hooks are registered here: a module takes one hook per event.
 * Last come the board and the session summary of `./notes`, polled on the same timer.
 * Down the panel's left edge runs a scrollbar for the transcript (`./scrollbar`): click a cell to jump there.
 * Over the cards runs a tab bar (`./tabs`): Panel holds the cards, Git the repository (`./git`),
 * Summary the session summary, Docs the project's docs index (`./docs`), which Claude keeps through
 * the `docs` tool.
 *
 * Each part is a card: a round border with its title drawn over the top edge. The first card,
 * Status, is the mod's own: the project's directory, branch and uncommitted changes from
 * `./project` (git run on the same timer), then the status line's rows.
 */
const SESSIONS = '.cache/openskin/sessions'
const DOCKED = '.cache/openskin/docked'
const SCRIPT = '.claude/statusline.sh'
const REFRESH_MS = 1500
const SCROLLBAR_MS = 250
/** How often the Git tab reads git while it is shown; never while another tab is. */
const GIT_TAB_MS = 2500
/** How often the Docs tab reads the index and the open document while it is shown; never while another tab is. */
const DOCS_TAB_MS = 2500
const PANE = 'openskin-status'
/** The fullscreen terminal's width from which the engine docks a pane beside the transcript. */
const DOCK_COLUMNS = 110
/** How long `/panel <tab>` waits after answering before it opens the panel with the keys. */
const OPEN_DELAY_MS = 100
const SEPARATOR = / \| /

const statusLines = atom({ plugin: 'openskin', key: 'statusLines' } as const, [])
// Counts the changes of the transcript scrollbar's tracker: a render hook cannot write state, so a timer does.
const scrollbarTick = atom({ plugin: 'openskin', key: 'scrollbarTick' } as const, 0)

/** A run of text in one style, as the ANSI codes before it left the style. */
export type Span = {
  text: string
  color?: string
  backgroundColor?: string
  bold?: boolean
  dimColor?: boolean
  strikethrough?: boolean
}

type Style = Omit<Span, 'text'>

/**
 * A block of the panel under the status line: a muted heading over rows of styled spans, each row
 * cut at the panel's edge, or wrapped onto the next lines with `wrap`.
 */
export type Section = { heading: string; rows: Span[][]; wrap?: 'wrap' }

/** The eight standard colors by name, so they follow the terminal's own palette. */
const STANDARD = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white']

/** The eight bright colors, xterm's defaults. */
const BRIGHT = ['#7f7f7f', '#ff0000', '#00ff00', '#ffff00', '#5c5cff', '#ff00ff', '#00ffff', '#ffffff']

const hex = (...channels: number[]) =>
  `#${channels.map(c => Math.max(0, Math.min(255, c)).toString(16).padStart(2, '0')).join('')}`

/** A color of the 256-color palette: the 16 basic ones, the 6x6x6 cube, then 24 greys. */
export const color256 = (n: number): string | undefined => {
  if (!Number.isInteger(n) || n < 0 || n > 255) return undefined
  if (n < 8) return STANDARD[n]
  if (n < 16) return BRIGHT[n - 8]
  if (n < 232) {
    const level = (v: number) => (v === 0 ? 0 : 55 + v * 40)
    const i = n - 16
    return hex(level(Math.floor(i / 36)), level(Math.floor(i / 6) % 6), level(i % 6))
  }
  const grey = 8 + (n - 232) * 10
  return hex(grey, grey, grey)
}

/** Applies one SGR sequence's parameters to the style in force. */
const applySgr = (style: Style, params: number[]): Style => {
  const next = { ...style }
  for (let i = 0; i < params.length; i++) {
    const p = params[i]!
    if (p === 0) {
      for (const key of Object.keys(next) as (keyof Style)[]) delete next[key]
    } else if (p === 1) next.bold = true
    else if (p === 2) next.dimColor = true
    else if (p === 22) {
      delete next.bold
      delete next.dimColor
    } else if (p >= 30 && p <= 37) next.color = STANDARD[p - 30]
    else if (p >= 90 && p <= 97) next.color = BRIGHT[p - 90]
    else if (p === 39) delete next.color
    else if (p >= 40 && p <= 47) next.backgroundColor = STANDARD[p - 40]
    else if (p >= 100 && p <= 107) next.backgroundColor = BRIGHT[p - 100]
    else if (p === 49) delete next.backgroundColor
    else if (p === 38 || p === 48) {
      const key = p === 38 ? 'color' : 'backgroundColor'
      let value: string | undefined
      if (params[i + 1] === 5) {
        value = color256(params[i + 2] ?? -1)
        i += 2
      } else if (params[i + 1] === 2) {
        value = hex(params[i + 2] ?? 0, params[i + 3] ?? 0, params[i + 4] ?? 0)
        i += 4
      }
      if (value) next[key] = value
    }
  }
  return next
}

/** Every escape sequence: CSI (SGR and the rest), OSC, and two-character escapes. */
const ESCAPE = /\x1b(?:\[([0-9;:]*)([@-~])|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])/g

/**
 * One line of terminal output as styled spans: SGR codes become styles, any other
 * escape sequence or control character is dropped.
 */
export const parseAnsi = (line: string): Span[] => {
  const spans: Span[] = []
  let style: Style = {}
  let at = 0

  const push = (raw: string) => {
    const text = raw.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')
    if (!text) return
    const last = spans[spans.length - 1]
    const { text: _, ...lastStyle } = last ?? { text: '' }
    if (last && JSON.stringify(lastStyle) === JSON.stringify(style)) last.text += text
    else spans.push({ text, ...style })
  }

  for (const match of line.matchAll(ESCAPE)) {
    push(line.slice(at, match.index))
    at = match.index! + match[0].length
    if (match[2] === 'm') {
      const params = (match[1] ?? '').split(/[;:]/).map(p => (p === '' ? 0 : Number(p)))
      style = applySgr(style, params)
    }
  }
  push(line.slice(at))
  return spans
}

/** Columns a block adds around its text: both gutters, the bar and the content padding. */
const BLOCK_CHROME = 2 + 1 + 2 + 2 + 2

/** Columns a card of the panel adds around its rows: the border and the padding on each side. */
const CARD_CHROME = 2 + 2

/** The scrollbar's column at the panel's left edge. */
const BAR_WIDTH = 1

/**
 * Columns a status line takes on screen: its text without escape codes, an emoji
 * counted as two columns, joiners and variation selectors as none.
 */
export const displayWidth = (line: string): number =>
  [...parseAnsi(line).map(span => span.text).join('')].reduce(
    (width, char) =>
      width + (/[‍︎️]/.test(char) ? 0 : /\p{Extended_Pictographic}/u.test(char) ? 2 : 1),
    0,
  )

/** The script's output as lines: trailing blank lines and carriage returns dropped. */
export const outputLines = (stdout: string): StatusLines => {
  const lines = stdout.replace(/\r/g, '').split('\n')
  while (lines.length && !lines[lines.length - 1]!.trim()) lines.pop()
  return lines
}

/**
 * The status line's parts the meter sections replace: its 5-hour and weekly windows
 * (Usage) and its context bar, `██░░ 27% (…)` (Context).
 */
const REPLACED_PART = /^(5h|7d):|^[█░]+\s+\d+%/

/** Text of a row with its escape codes gone. */
const plain = (row: string) => parseAnsi(row).map(span => span.text).join('')

/**
 * The panel's rows: one per part of the status line, as a sidebar reads (the script's ` | `
 * separators become line breaks), without the parts a meter section shows.
 */
export const panelRows = (lines: StatusLines): string[] =>
  lines
    .flatMap(line => line.split(SEPARATOR))
    .map(row => row.trim())
    .filter(row => row && !REPLACED_PART.test(plain(row).trim()))

export const registerStatusPanel = (on: On, theme: Theme, options: PluginOptions, tracker: Tracker) => {
  const thresholds = readThresholds(options)
  // This session's mark in DOCKED, known once session.start has read the home and session id.
  let dockedMark = ''
  // The home directory, which the Status card writes as `~`.
  let homeDir = ''
  // The Git tab's reader, known once session.start has run.
  let gitView: ReturnType<typeof startGitView> | null = null
  const pollGit = async () => {
    await gitView?.poll()
  }
  // The project's docs index, kept by Claude through the docs tool, and the Docs tab's reader.
  const docsStore = createDocsStore()
  let pollDocsView: (() => Promise<void>) | null = null
  const pollDocs = async () => {
    await pollDocsView?.()
  }
  // Binds what hangs on the session id again, once /clear, /resume, /branch or a rewind swapped it:
  // known once session.start has run.
  let rebind: ((id: string) => Promise<void>) | null = null
  // A tab shown by a press or /panel: the Git tab reads git at once, the Docs tab the index.
  const onShow = async (tab: PanelTab) => {
    if (tab === 'git') await pollGit()
    if (tab === 'docs') await pollDocs()
  }

  on('session.start', async ($, e, next) => {
    // The meters drawn under the status line; one that fails leaves the others and the status line be.
    await Promise.allSettled([startContextMeter($), startTokenMeter($), startUsageMeter($, e.isInteractive)])

    // A session whose host takes no tools keeps the rest of the panel.
    await $.tool.register({ name: DOCS_TOOL_NAME, description: DOCS_TOOL_DESCRIPTION, inputSchema: DOCS_TOOL_SCHEMA }).catch(() => undefined)

    const home = await $.env.get('HOME')
    if (home) {
      Object.assign(docsStore, { home, cwd: e.cwd })
      pollDocsView = startDocsView($, home, e.cwd)
    }
    const id = await $.session.id().catch(() => '')
    if (!home || !id) return next(e)
    homeDir = home

    const script = `${home}/${SCRIPT}`
    let source = ''
    let seenMtime = -1
    let seenJson = ''
    let isBusy = false
    let pollNotes: () => Promise<void> = async () => undefined
    let pollProject: (dir?: string) => Promise<void> = async () => undefined
    // Everything read for one session id. A new id starts each reader afresh: the swapped-in
    // session's state is empty, so what the last one drew is written again.
    const bind = (sessionId: string) => {
      source = `${home}/${SESSIONS}/${sessionId}.json`
      dockedMark = `${home}/${DOCKED}/${sessionId}`
      seenMtime = -1
      seenJson = ''
      pollNotes = startNotes($, home, e.cwd, sessionId)
      pollProject = startProject($, e.cwd)
    }
    bind(id)
    gitView = startGitView($, e.cwd)
    let ticks = 0

    // The script rewrites SOURCE on every run, so a new mtime alone is not new input:
    // the text decides.
    const refresh = async () => {
      if (isBusy) return
      isBusy = true
      try {
        const { mtimeMs } = await $.fs.stat(source)
        if (mtimeMs === seenMtime) return
        seenMtime = mtimeMs

        const json = await $.fs.read(source)
        if (json === seenJson) return
        seenJson = json
        // New input (a turn ended, or the session moved): git is read again, in the directory it names.
        const dir = inputDir(json, e.cwd)
        void pollProject(dir)
        gitView?.moveTo(dir)

        const { exitCode, stdout } = await $.process.run([script], {
          stdin: json,
          env: { OPENSKIN_PANEL: '1' },
          timeoutMs: 10_000,
        })
        if (exitCode !== 0) return

        const lines = outputLines(stdout)
        await update($, statusLines, () => lines)
      } catch {
        // No input yet, or the script failed: the band keeps what it last drew.
      } finally {
        isBusy = false
      }
    }

    void refresh()
    void pollProject()
    await pollNotes()

    rebind = async sessionId => {
      const oldMark = dockedMark
      bind(sessionId)
      // The old session's mark goes; the band marks the new one at its next draw.
      isMarked = false
      if (oldMark !== dockedMark) await $.process.run(['rm', '-f', oldMark], { timeoutMs: 5000 }).catch(() => null)
      await Promise.allSettled([startContextMeter($), startTokenMeter($), startUsageMeter($, e.isInteractive)])
      gitView = startGitView($, e.cwd)
      pollDocsView = startDocsView($, home, e.cwd)
      void refresh()
      void pollProject()
      await pollNotes()
    }

    $.clock.every(REFRESH_MS, () => {
      void refresh()
      void pollNotes()
      // Edits made outside the session change no input: git is read anyway every GIT_EVERY ticks.
      if (++ticks % GIT_EVERY === 0) void pollProject()
    })
    // The Git tab follows the repository while it is shown: edits made anywhere show up within GIT_TAB_MS.
    $.clock.every(GIT_TAB_MS, () => {
      void shownPaneTab($).then(tab => (tab === 'git' ? pollGit() : undefined))
    })
    // The Docs tab follows the index and the open document while it is shown.
    $.clock.every(DOCS_TAB_MS, () => {
      void shownPaneTab($).then(tab => (tab === 'docs' ? pollDocs() : undefined))
    })
    // The scrollbar follows the transcript's viewport: draw it again whenever the tracker moved.
    let seenVersion = tracker.version
    $.clock.every(SCROLLBAR_MS, () => {
      if (tracker.version === seenVersion) return
      seenVersion = tracker.version
      void update($, scrollbarTick, n => n + 1)
    })

    await $.command.register({
      name: 'panel',
      description: 'Open the status panel beside the transcript; /panel panel, git, summary or docs opens it on that tab',
    })

    return next(e)
  })

  // /clear ends the session with no session.start after it: the meters keep their timers, and the
  // swap starts them again on the new session.
  on('session.end', ($, e, next) => {
    if (e.reason !== 'clear') {
      stopContextMeter()
      stopUsageMeter()
    }
    return next(e)
  })

  // A swap binds a new session id (or, refused, keeps the one there was).
  on('session.load', async ($, e, next) => {
    const result = await next(e)
    const id = await $.session.id().catch(() => '')
    if (rebind && id && `${homeDir}/${DOCKED}/${id}` !== dockedMark) await rebind(id)
    return result
  }).catch(($, e, next) => next(e))

  on('session.measure', async ($, e, next) => {
    await Promise.all([measureContext($, e), measureUsage($, e.rateLimits)])
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    await countTurn($, e.usage)
    return next(e)
  })

  // MCP tools may wait behind ToolSearch, where the model sees the name alone: one line says when to use it.
  on('classic.SessionStart', async ($, e, next) => {
    const result = await next(e)
    return { ...result, additionalContext: [...(result.additionalContext ?? []), docsHintOf(DOCS_TOOL)] }
  }).catch(($, e, next) => next(e))

  // The docs tool is answered here: a module takes one hook per event. A tool call that completed may
  // have changed the repository, the index or a document: the tab shown reads again at once, without
  // holding the call's result. Should this hook fail, the call settles as it would without it.
  on('tool.call', async ($, e, next) => {
    const result = e.tool === DOCS_TOOL ? { result: await callDocsTool($, docsStore, e as Record<string, unknown>) } : await next(e)
    const tab = await shownPaneTab($)
    if (tab === 'git') void pollGit()
    if (tab === 'docs') void pollDocs()
    return result
  }).catch(($, e, next) => next(e))

  on('command.run', { command: 'panel' }, async ($, e) => {
    if (!e.args.trim()) {
      await $.ui.open({ id: PANE, title: 'Status' })

      return { text: 'Status panel opened.' }
    }

    const tab = tabNamed(e.args)
    if (tab === null) {
      return { text: `No tab "${e.args.trim()}": /panel opens the panel, /panel panel, /panel git, /panel summary or /panel docs opens it on that tab.` }
    }

    await showTab($, tab)
    void onShow(tab)
    // The surface grants the keys only while the composer is idle, which it is not while this
    // command runs: open once it has returned.
    $.clock.after(OPEN_DELAY_MS, () => {
      void openFocused($)
    })
    const label = TABS.find(each => each.id === tab)!.label

    const keys = TABS.map(each => each.hotkey)

    return { text: `Status panel opened on ${label}: ${keys.slice(0, -1).join(', ')} and ${keys.at(-1)} switch tabs while it has the keys.` }
  })

  // Only the fullscreen layout docks a pane beside the transcript; elsewhere a pane
  // would take rows above the prompt, so the status line stays where it is.
  let isOpened = false
  let isMarked = false
  // Hidden by a terminal narrowed under the dock, until the engine docks the panel again.
  let isHidden = false
  let isBusy = false
  let lastColumns = 0
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const columns = e.viewport?.isFullscreen === true ? e.viewport.columns : 0
    const wasDocked = lastColumns >= DOCK_COLUMNS
    if (columns > 0) lastColumns = columns

    if (columns > 0 && !isOpened) {
      isOpened = true
      void $.ui.open({ id: PANE, title: 'Status' })
    }

    // Under the dock's width the engine seats an open pane over the prompt, the whole panel
    // taller than the room. Closed and opened again unasked, it waits undrawn until the terminal
    // is wide enough; the mark goes, so the script prints Claude Code's whole status line again.
    // A panel the person opened on a narrow terminal had no dock to leave, and one they closed
    // is gone: both stay as they are.
    if (isOpened && !isBusy && wasDocked && columns > 0 && columns < DOCK_COLUMNS) {
      isBusy = true
      void (async () => {
        const panes = await $.ui.panes().catch(() => [])
        if (!panes.some(pane => pane.id === PANE && pane.isPlaced)) return
        isHidden = true
        await $.ui.close({ id: PANE }).catch(() => undefined)
        await $.ui.open({ id: PANE, title: 'Status' }).catch(() => undefined)
        if (dockedMark) await $.process.run(['rm', '-f', dockedMark], { timeoutMs: 5000 }).catch(() => null)
        isMarked = false
      })().finally(() => {
        isBusy = false
      })
    } else if (isHidden && !isBusy && columns >= DOCK_COLUMNS) {
      // An unasked pane waits for 144 columns (110 once the person opened it): marked once drawn.
      const panes = await $.ui.panes().catch(() => [])
      if (panes.some(pane => pane.id === PANE && pane.isPlaced)) isHidden = false
    }

    // The panel shows the status line now: the script leaves Claude Code's own one empty.
    // The first draws can come before session.start knows the mark, so a later one writes it.
    if (isOpened && !isHidden && !isBusy && dockedMark && !isMarked) {
      isMarked = true
      void $.fs.write(dockedMark, '').catch(() => {
        isMarked = false
      })
    }

    return next(e)
  })

  // The tab bar, then the tab shown. Panel: the Status card (the project, then the status line's
  // parts, one row each), then a card per section that has something to show, stacked with no
  // blank row between them. Summary: the session summary's card, or a dim line without one. Docs: the
  // index's list, then the picked document.
  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e)
    // The body less each card's border and padding on both sides.
    const columns = Math.max(1, e.props.bodyColumns - CARD_CHROME - BAR_WIDTH)
    // After the Status card, in this order: the context window, the tokens, the subscription,
    // the board.
    const [lines, project, , tab, summary, git, docs, ...drawn] = await Promise.all([
      read($, statusLines),
      projectStatus($),
      read($, scrollbarTick),
      shownTab($),
      summarySection($),
      gitTabState($),
      docsTabState($),
      contextSection($, thresholds, theme),
      tokenSection($),
      usageSection($, columns, theme),
      boardSection($, theme),
    ])
    const rows = panelRows(lines)
    const sections = drawn.filter((section): section is Section => section !== null)

    const drawRow = (spans: Span[], wrap: 'wrap' | 'truncate-end' = 'truncate-end') => (
      <Text wrap={wrap}>
        {spans.map(({ text, ...style }) => (
          <Text {...style}>{text}</Text>
        ))}
      </Text>
    )
    const label = (text: string) => <Text color={theme.muted}>{text}</Text>

    // A round border in a quiet color, its title laid over the top edge. The title is a sibling of
    // the bordered Box, after it so it paints over it, at the wrapper's row 0 (the border row) two
    // columns in (`╭─` before it): a Box clips what it holds to the inside of its own border.
    const card = (title: string, body: JSX.Element[]) => (
      <Box flexDirection="column">
        <Box flexDirection="column" borderStyle="round" borderColor={theme.toolBar} paddingX={1}>
          {body}
        </Box>
        <Box position="absolute" top={0} left={2} right={2}>
          <Text wrap="truncate-end">
            {' '}
            <Text color={theme.accent}>{title}</Text>{' '}
          </Text>
        </Box>
      </Box>
    )

    const drawSection = (section: Section) => card(section.heading, section.rows.map(row => drawRow(row, section.wrap)))

    const status: JSX.Element[] = []
    if (project) {
      status.push(label('Project'), <Text bold wrap="wrap">{shortHome(project.dir, homeDir)}</Text>)
      if (project.branch !== null) {
        status.push(
          <Text wrap="truncate-end">
            {label('Branch')} <Text bold>{project.branch}</Text>
          </Text>,
        )
      }
      if (project.files > 0) {
        status.push(
          label('Changes'),
          <Text wrap="truncate-end">
            <Text>{`${project.files} ${project.files === 1 ? 'file' : 'files'} · `}</Text>
            <Text color="green">{`+${project.added}`}</Text> <Text color={theme.error}>{`-${project.deleted}`}</Text>
          </Text>,
        )
      }
    }
    status.push(...rows.map(row => drawRow(parseAnsi(row))))
    if (status.length === 0) status.push(<Text color={theme.muted}>Waiting for the status line…</Text>)

    // `panelBackground` paints the whole body, at least as tall as the pane shows; `none` paints nothing.
    const background = paint(theme.panelBackground)
    const fill = background === undefined ? {} : { backgroundColor: background, minHeight: e.props.scroll.bodyRows }

    // The transcript's scrollbar runs down the left edge, a cell per row of the pane's body, then the cards.
    const bar = drawScrollbar({ Box, Button, Text }, $, tracker, Math.max(1, e.props.scroll.bodyRows), theme)

    let body: JSX.Element[]
    if (tab === 'summary') {
      body = [summary ? drawSection(summary) : <Text dimColor>No summary yet: /summ writes one.</Text>]
    } else if (tab === 'git') {
      // The pane's body less the tab bar's row.
      body = drawGitTab({ Box, Button, Text }, $, theme, git, e.props.scroll.bodyRows - 1, homeDir, card, pollGit)
    } else if (tab === 'docs') {
      // The pane's body less the tab bar's row.
      body = drawDocsTab({ Box, Button, Text }, $, theme, docs, e.props.scroll.bodyRows - 1, card, pollDocs)
    } else {
      body = [card('✿ Status', status), ...sections.map(drawSection)]
    }

    return (
      <Box flexDirection="row" {...fill}>
        {bar}
        <Box flexDirection="column" flexGrow={1} flexShrink={1}>
          {drawTabBar({ Box, Button, Text }, $, tab, onShow, {
            isFocused: e.props.isFocused,
            color: theme.accent,
            idleColor: theme.muted,
            fill: theme.accent,
            ink: theme.surface,
          })}
          {body}
        </Box>
      </Box>
    )
  })
}

/**
 * (A function declaration: the engine follows `$` past an import only into one.)
 * Opens the panel with the keys. Opening an id that is already open only retitles it and does not
 * grant them: close it first.
 */
async function openFocused($: EngineInterface) {
  if ((await $.ui.panes()).some(pane => pane.id === PANE)) await $.ui.close({ id: PANE })
  await $.ui.open({ id: PANE, title: 'Status', focus: true })
}

/**
 * (A function declaration: the engine follows `$` past an import only into one.)
 * The tab on screen: the tab picked while the panel is open and shown, else null. A closed panel,
 * or one fullscreen no longer shows, keeps its tab but its Git and Docs tabs read nothing.
 */
async function shownPaneTab($: EngineInterface): Promise<PanelTab | null> {
  const tab = await shownTab($)
  if (tab !== 'git' && tab !== 'docs') return null
  const panes = await $.ui.panes().catch(() => [])

  return panes.some(pane => pane.id === PANE && pane.isShown) ? tab : null
}

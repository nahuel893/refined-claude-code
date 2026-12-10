import { expect, mock, test } from 'claude-code/testing'
import { outputLines, panelRows, parseAnsi } from '../hooks/statusline'

/** What `~/.claude/statusline.sh` printed for a real session, escape codes and all. */
const SCRIPT_OUTPUT =
  '\u001b[36m[Opus 5.5]\u001b[0m 📁 openskin-claude-code | 🌿 main \u001b[32m+15\u001b[0m\n' +
  '\u001b[32m██░░░░░░░░\u001b[0m 23% (233811/1000000) | \u001b[33m$32.15\u001b[0m | ⏱ 213m38s (api 77m12s) | \u001b[32m+1999\u001b[0m/\u001b[31m-401\u001b[0m\n'

const BAND = {
  plugin: 'openskin',
  component: 'AbovePrompt',
  requestId: 'above-prompt',
  props: {
    hasSurvey: false,
    isWorking: false,
    maxRows: 12,
    bodyColumns: 100,
    scroll: { offset: 0, bodyRows: 11 },
    view: {},
  },
} as const

const FULLSCREEN_BAND = { ...BAND, viewport: { columns: 200, rows: 50, isFullscreen: true } } as const

test("the status line script's output becomes styled spans, escape codes gone", async () => {
  const [first, second] = outputLines(SCRIPT_OUTPUT).map(parseAnsi)

  expect(first).toEqual([
    { text: '[Opus 5.5]', color: 'cyan' },
    { text: ' 📁 openskin-claude-code | 🌿 main ' },
    { text: '+15', color: 'green' },
  ])
  expect(second?.map(span => span.color)).toEqual(['green', undefined, 'yellow', undefined, 'green', undefined, 'red'])
  expect(second?.map(span => span.text).join('')).toBe(
    '██░░░░░░░░ 23% (233811/1000000) | $32.15 | ⏱ 213m38s (api 77m12s) | +1999/-401',
  )
})

test('256-color, truecolor, bold, dim and other escapes', async () => {
  expect(parseAnsi('\x1b[1;38;5;196mA\x1b[2;38;2;1;2;3mB\x1b[39;22mC\x1b]0;title\x07\x1b[KD\x1b[48;5;244mE')).toEqual([
    { text: 'A', bold: true, color: '#ff0000' },
    { text: 'B', bold: true, dimColor: true, color: '#010203' },
    { text: 'CD' },
    { text: 'E', backgroundColor: '#808080' },
  ])
})


test("the panel's rows leave out the status line's 5h and 7d parts, colored or not", async () => {
  const lines = ['[Opus 5.5] | 🌿 main', '$1.20 | 5h:58% | \u001b[33m7d:24%\u001b[0m | ⏱ 3m']

  expect(panelRows(lines)).toEqual(['[Opus 5.5]', '🌿 main', '$1.20', '⏱ 3m'])
})

test("the panel's rows leave out the status line's context bar, which the Context section replaces", async () => {
  const lines = ['\u001b[32m██░░░░░░░░\u001b[0m 27% (267159/1000000) | \u001b[33m$38.02\u001b[0m']

  expect(panelRows(lines).map(row => parseAnsi(row).map(span => span.text).join(''))).toEqual(['$38.02'])
})

test('the panel draws the status line without its 5h and 7d parts', async ($, on) => {
  const clock = mock.clock(on, { now: 0 })
  const runs: unknown[] = []
  on('env.get', () => ({ value: '/home/test' }))
  on('session.id', () => ({ value: 'session-1' }))
  on('fs.stat', () => ({ value: { mtimeMs: 1 } as never }))
  on('fs.read', () => ({ value: '{}' }))
  on('process.run', ($, e) => {
    if (e.argv[0] !== 'git') runs.push(e)
    return { value: { exitCode: 0, stdout: '[Opus 5.5] | 5h:58% | 7d:24% | $1.20\n', stderr: '' } as never }
  })
  on('command.register', () => ({ value: { command: 'panel' } }))
  on('store.get', () => ({ value: undefined }))
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200_000 }, rateLimits: [] } }))

  await $.session.start({ cwd: '/project', surface: 'terminal', isInteractive: true })
  // The first run of the script is not awaited by the start; the next tick finds it done.
  await clock.advance(1500)
  const ui = await $.ui.mount({
    plugin: 'openskin',
    component: 'Pane',
    requestId: 'openskin-status',
    surface: 'terminal',
    props: { title: 'Status', isFocused: false, bodyColumns: 40, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} },
  })
  const texts = (await ui.findAll({ type: 'Text' })).map(text => text.text)

  expect(texts).toContain('[Opus 5.5]')
  expect(texts).toContain('$1.20')
  expect(texts.some(text => /5h:|7d:/.test(text ?? ''))).toBe(false)
  // The panel asks the script for its lines, which it leaves out of the docked session's own status line.
  expect(JSON.stringify(runs[0])).toContain('"OPENSKIN_PANEL":"1"')
  await ui.unmount()
})

test('docked in fullscreen, the panel marks the session so the script leaves the status line empty', async ($, on) => {
  const writes: string[] = []
  on('env.get', () => ({ value: '/home/test' }))
  on('session.id', () => ({ value: 'session-1' }))
  on('fs.stat', () => ({ deny: 'no input yet' }))
  on('fs.write', ($, e) => {
    writes.push((e as { path: string }).path)
    return { value: undefined }
  })
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('command.register', () => ({ value: { command: 'panel' } }))
  on('store.get', () => ({ value: undefined }))
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200_000 }, rateLimits: [] } }))
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine</Text>
  })

  // The band can draw before session.start has read the session id: a later draw marks it.
  const early = await $.ui.mount({ ...FULLSCREEN_BAND, surface: 'terminal' })
  await early.findAll({ type: 'Text' })
  await early.unmount()
  expect(writes).toEqual([])

  await $.session.start({ cwd: '/project', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...FULLSCREEN_BAND, surface: 'terminal' })
  await ui.findAll({ type: 'Text' })

  expect(writes).toEqual(['/home/test/.cache/openskin/docked/session-1'])
  await ui.unmount()
})

/** A session whose band is drawn at the widths given, logging what the panel asks of the engine. */
const narrowing = async ($: Parameters<Parameters<typeof test>[1]>[0], on: Parameters<Parameters<typeof test>[1]>[1]) => {
  const calls: string[] = []
  let isPlaced = true
  let isOpen = true
  on('env.get', () => ({ value: '/home/test' }))
  on('session.id', () => ({ value: 'session-1' }))
  on('fs.stat', () => ({ deny: 'no input yet' }))
  on('fs.write', ($, e) => {
    calls.push(`write ${(e as { path: string }).path}`)
    return { value: undefined }
  })
  on('process.run', ($, e) => {
    const argv = (e as { argv: string[] }).argv
    if (argv[0] === 'rm') calls.push(argv.join(' '))
    return { value: { exitCode: 0, stdout: '', stderr: '' } as never }
  })
  on('ui.open', () => {
    calls.push('open')
    return { value: isPlaced ? { isPlaced: true } : { isPlaced: false, reason: 'narrow' } }
  })
  on('ui.close', () => {
    calls.push('close')
    return { value: undefined }
  })
  on('ui.panes', () => ({ value: isOpen ? [{ id: 'openskin-status', title: 'Status', isShown: true, isFocused: false, isPlaced }] : [] }))
  on('command.register', () => ({ value: { command: 'panel' } }))
  on('store.get', () => ({ value: undefined }))
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200_000 }, rateLimits: [] } }))
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine</Text>
  })
  await $.session.start({ cwd: '/project', surface: 'terminal', isInteractive: true })

  const band = async (columns: number) => {
    const ui = await $.ui.mount({ ...BAND, viewport: { columns, rows: 50, isFullscreen: true }, surface: 'terminal' })
    await ui.findAll({ type: 'Text' })
    await ui.unmount()
  }
  return { calls, band, place: (placed: boolean) => (isPlaced = placed), closeByHand: () => (isOpen = false) }
}

const MARK = '/home/test/.cache/openskin/docked/session-1'

test('a terminal narrowed under the dock hides the panel until it widens, and the status line comes back whole', async ($, on) => {
  const { calls, band, place } = await narrowing($, on)

  await band(200)
  expect(calls).toEqual(['open', `write ${MARK}`])

  // Under 110 columns the engine would seat the panel over the prompt: it is closed and opened
  // again unasked, which the engine keeps undrawn until the terminal is wide enough, and the
  // mark goes, so the status line script prints the whole line again.
  calls.length = 0
  await band(90)
  expect(calls).toEqual(['close', 'open', `rm -f ${MARK}`])
  place(false)

  // Still narrow: nothing more.
  calls.length = 0
  await band(95)
  expect(calls).toEqual([])

  // Wide again but not yet drawn (an unasked pane waits for 144 columns): no mark.
  await band(120)
  expect(calls).toEqual([])

  // Once the engine docks it again, the session is marked again.
  place(true)
  await band(150)
  expect(calls).toEqual([`write ${MARK}`])
})

test('a panel the person closed stays closed when the terminal narrows', async ($, on) => {
  const { calls, band, closeByHand } = await narrowing($, on)

  await band(200)
  closeByHand()
  calls.length = 0
  await band(90)
  expect(calls).toEqual([])
})

test('a panel the person opened on a narrow terminal stays where the engine put it', async ($, on) => {
  const { calls, band } = await narrowing($, on)

  // The band's first draw is already narrow: there was no dock to leave, so nothing is hidden.
  await band(90)
  await band(90)
  expect(calls.filter(call => call === 'close' || call.startsWith('rm'))).toEqual([])
})

test('after /clear the panel follows the new session: its mark, its status line input and its cards', async ($, on) => {
  const clock = mock.clock(on, { now: 0 })
  let id = 'session-1'
  const calls: string[] = []
  on('env.get', () => ({ value: '/home/test' }))
  on('session.id', () => ({ value: id }))
  on('fs.stat', ($, e) => {
    const path = (e as { path: string }).path
    return path.includes('/sessions/') ? { value: { mtimeMs: 1 } as never } : { deny: 'no file' }
  })
  on('fs.read', ($, e) => ({ value: JSON.stringify({ session_id: (e as { path: string }).path }) }))
  on('fs.write', ($, e) => {
    calls.push(`write ${(e as { path: string }).path}`)
    return { value: undefined }
  })
  on('process.run', ($, e) => {
    const { argv, init } = e as { argv: string[]; init?: { stdin?: string } }
    if (argv[0] === 'rm') calls.push(argv.join(' '))
    const stdout = init?.stdin?.includes('session-2.json') ? '[Two]\n' : '[One]\n'
    return { value: { exitCode: 0, stdout, stderr: '' } as never }
  })
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.panes', () => ({ value: [{ id: 'openskin-status', title: 'Status', isShown: true, isFocused: false, isPlaced: true }] }))
  on('command.register', () => ({ value: { command: 'panel' } }))
  on('store.get', () => ({ value: undefined }))
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200_000 }, rateLimits: [] } }))
  // /clear binds a new session id, and no session.start follows it. `{ id }` is core's alone, so
  // the bottom here moves the id the session reports and answers the swap as settled.
  on('session.load', () => {
    id = 'session-2'
    return { skip: 'the kit binds no session' }
  })
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine</Text>
  })
  const band = async () => {
    const ui = await $.ui.mount({ ...FULLSCREEN_BAND, surface: 'terminal' })
    await ui.findAll({ type: 'Text' })
    await ui.unmount()
  }
  const paneTexts = async () => {
    const ui = await $.ui.mount({
      plugin: 'openskin',
      component: 'Pane',
      requestId: 'openskin-status',
      surface: 'terminal',
      props: { title: 'Status', isFocused: false, bodyColumns: 40, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} },
    })
    const texts = (await ui.findAll({ type: 'Text' })).map(text => text.text)
    await ui.unmount()
    return texts
  }

  await $.session.start({ cwd: '/project', surface: 'terminal', isInteractive: true })
  await clock.advance(1500)
  await band()
  expect(calls).toEqual(['write /home/test/.cache/openskin/docked/session-1'])
  expect(await paneTexts()).toContain('[One]')

  calls.length = 0
  await $.session.load({ messages: [] })
  await clock.advance(1500)
  await band()

  // The old mark goes and the new session is marked, so the script trims the new session's line.
  expect(calls).toEqual(['rm -f /home/test/.cache/openskin/docked/session-1', 'write /home/test/.cache/openskin/docked/session-2'])
  // The Status card reads the new session's status line input.
  expect(await paneTexts()).toContain('[Two]')
})

test('with nothing stored the band is the engine alone', async ($, on) => {
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine</Text>
  })

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

  expect((await ui.findAll({ type: 'Text' })).map(text => text.text)).toEqual(['engine'])
  await ui.unmount()
})


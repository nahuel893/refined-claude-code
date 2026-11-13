import { atom, read, update } from 'claude-code'
import type { Elements, EngineInterface } from 'claude-code'
import type { PanelTab } from '../types'

/**
 * The status panel's tabs: Panel (the cards), Git (the repository at a glance), Summary (the
 * session summary) and Docs (the project's reference documents). The tab shown is kept in `$.state`, so a press or `/panel <tab>` redraws the
 * panel. A tab's letter presses it while the panel holds the keys (ctrl+x tab, or a click), the
 * engine's rule for a Button's `hotkey`.
 */
export const TABS: readonly { id: PanelTab; label: string; hotkey: string }[] = [
  { id: 'panel', label: 'Panel', hotkey: 'p' },
  { id: 'git', label: 'Git', hotkey: 'g' },
  { id: 'summary', label: 'Summary', hotkey: 's' },
  { id: 'docs', label: 'Docs', hotkey: 'd' },
]

const shown = atom({ plugin: 'openskin', key: 'tab' } as const, 'panel' as PanelTab)

/** The tab `/panel` names (any case, spaces around ignored), null for none of them. */
export const tabNamed = (name: string): PanelTab | null => {
  const wanted = name.trim().toLowerCase()

  return TABS.find(tab => tab.id === wanted)?.id ?? null
}

/** The tab the panel shows. */
export async function shownTab($: EngineInterface): Promise<PanelTab> {
  return read($, shown)
}

/** Shows `tab`; the panel redraws. */
export async function showTab($: EngineInterface, tab: PanelTab): Promise<void> {
  await update($, shown, () => tab)
}

export type TabBarUi = Pick<Elements['terminal'], 'Box' | 'Button' | 'Text'>

/**
 * How the bar is drawn. The square says where the panel stands with the keyboard: filled while it
 * holds the keys, so its letters work. The shown tab is a block of `fill` with its label in `ink`.
 */
export type FocusMark = { isFocused: boolean; color: string; idleColor: string; fill: string; ink: string }

/**
 * The tab bar: a focus square (`■` while the panel holds the keys, `□` otherwise), then one plain
 * Button per tab, each label padded by a space: the shown one a solid block in the accent color,
 * the rest dim on the panel's own background. `onShow` runs once a pressed tab is shown.
 */
export function drawTabBar(
  { Box, Button, Text }: TabBarUi,
  $: EngineInterface,
  current: PanelTab,
  onShow: (tab: PanelTab) => Promise<void>,
  focus: FocusMark,
) {
  return (
    <Box flexDirection="row" gap={1} paddingX={1}>
      <Text color={focus.isFocused ? focus.color : focus.idleColor}>{focus.isFocused ? '■' : '□'}</Text>
      {TABS.map(tab => (
        <Button
          key={`tab:${tab.id}`}
          label={tab.label}
          hotkey={tab.hotkey}
          plain
          dimColor={tab.id !== current}
          onPress={async () => {
            await showTab($, tab.id)
            await onShow(tab.id)
          }}
        >
          {tab.id === current ? (
            <Text backgroundColor={focus.fill} color={focus.ink}>{` ${tab.label} `}</Text>
          ) : (
            <Text>{` ${tab.label} `}</Text>
          )}
        </Button>
      ))}
    </Box>
  )
}

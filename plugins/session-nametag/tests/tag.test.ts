import { describe, expect, test, tier } from 'claude-code/testing'

import {
  asConfig,
  assign,
  baseName,
  COLORS,
  folderKey,
  isAlive,
  modelLabel,
  mustYield,
  ordinal,
  suggest,
  updatedLabel,
  parseArgs,
  pickColor,
  pickNumber,
  PRESETS,
  render,
  resolveTemplate,
  STALE_MS,
  type LiveEntry,
  type TagValues,
} from '../hooks/tag'

tier('user')

// Wed Oct 7th, 2026 9:05 am in local time, whatever the machine's zone.
const START = new Date(2026, 9, 7, 9, 5).getTime()

const V: TagValues = {
  model: 'Opus 5.6',
  folder: 'hess-laundry',
  dir: 'hess-laundry',
  branch: 'fix/backfill',
  n: 2,
  host: 'LUIS-DESKTOP',
  startedAt: START,
  updatedAt: START,
}

function live(id: string, key: string, n: number, color: string | null = null): LiveEntry {
  return { id, key, n, color, at: 0, title: null, isManual: false }
}

describe('render', () => {
  test('the presets from compact to full', () => {
    expect(render(PRESETS.compact, V)).toBe('hess-laundry #2')
    expect(render(PRESETS.branch, V)).toBe('hess-laundry/fix/backfill #2')
    expect(render(PRESETS.host, V)).toBe('hess-laundry/fix/backfill #2 @ LUIS-DESKTOP')
    expect(render(PRESETS.model, V)).toBe('[Opus 5.6] hess-laundry/fix/backfill #2 @ LUIS-DESKTOP')
    expect(render(PRESETS.timed, V)).toBe('[Opus 5.6] hess-laundry/fix/backfill #2 @ LUIS-DESKTOP Wed 9:05 am')
    expect(render(PRESETS.full, V)).toBe(
      '[Opus 5.6] hess-laundry/fix/backfill #2 @ LUIS-DESKTOP Wed Oct 7th, 2026 9:05 am',
    )
  })

  test('a group with an empty token disappears', () => {
    expect(render(PRESETS.full, { ...V, n: 1, branch: '' })).toBe(
      '[Opus 5.6] hess-laundry @ LUIS-DESKTOP Wed Oct 7th, 2026 9:05 am',
    )
    expect(render(PRESETS.full, { ...V, topic: 'fix the backfill script' })).toBe(
      '[Opus 5.6] hess-laundry/fix/backfill #2 · fix the backfill script @ LUIS-DESKTOP Wed Oct 7th, 2026 9:05 am',
    )
  })

  test('num always shows, nth hides the first instance', () => {
    expect(render('{folder} #{num}', { ...V, n: 1 })).toBe('hess-laundry #1')
    expect(render('{folder}{ #nth}', { ...V, n: 1 })).toBe('hess-laundry')
  })

  test('text outside groups and groups without tokens are kept', () => {
    expect(render('work: {folder} {hello}', V)).toBe('work: hess-laundry {hello}')
  })

  test('token names inside words are not tokens', () => {
    expect(render('{in folder}', V)).toBe('in hess-laundry')
  })

  test('very long titles are cut', () => {
    expect(render('{folder}', { ...V, folder: 'x'.repeat(300) }).length).toBe(120)
  })
})

describe('labels', () => {
  test('model ids read as people say them', () => {
    expect(modelLabel('claude-opus-5-6')).toBe('Opus 5.6')
    expect(modelLabel('claude-opus-5-5')).toBe('Opus 5.5')
    expect(modelLabel('claude-sonnet-4-5-20250929[1m]')).toBe('Sonnet 4.5')
    expect(modelLabel('claude-fable-5-1')).toBe('Fable 5.1')
    expect(modelLabel('opus')).toBe('Opus')
    expect(modelLabel('claude-haiku-4-5-20251001')).toBe('Haiku 4.5')
  })

  test('updated reads the time on the start day and adds the weekday later', () => {
    expect(updatedLabel(START, START + 3 * 3600_000)).toBe('12:05 pm')
    expect(updatedLabel(START, START + 24 * 3600_000)).toBe('Thu 9:05 am')
    expect(render('{folder}{ (updated)}', { ...V, updatedAt: START + 3 * 3600_000 })).toBe('hess-laundry (12:05 pm)')
    const nextDay = { ...V, updatedAt: START + 26 * 3600_000 }

    expect(render('{folder} {datetime} · {updateddatetime}', nextDay)).toBe(
      'hess-laundry Wed Oct 7th, 2026 9:05 am · Thu Oct 8th, 2026 11:05 am',
    )
    expect(render('{updateddate}', nextDay)).toBe('Oct 8th, 2026')
  })

  test('ordinals', () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 31].map(ordinal)).toEqual([
      '1st',
      '2nd',
      '3rd',
      '4th',
      '11th',
      '12th',
      '13th',
      '21st',
      '22nd',
      '23rd',
      '31st',
    ])
  })

  test('paths', () => {
    expect(baseName('D:\\Python\\hess-laundry', 'windows')).toBe('hess-laundry')
    expect(baseName('/home/luis/app/', 'linux')).toBe('app')
    expect(baseName('D:\\', 'windows')).toBe('D:')
    expect(folderKey('D:\\Python\\Hess-Laundry\\', 'windows')).toBe('d:/python/hess-laundry')
  })
})

describe('picking', () => {
  test('a folder keeps its color and moves on when it is taken', () => {
    const own = pickColor('d:/python/a', [])

    expect(pickColor('d:/python/a', [])).toBe(own)
    expect(pickColor('d:/python/a', [own])).not.toBe(own)
    expect(pickColor('d:/python/a', [...COLORS])).toBe(own)
  })

  test('the lowest free number', () => {
    expect(pickNumber([])).toBe(1)
    expect(pickNumber([1, 2, 4])).toBe(3)
  })

  test('numbers count per folder, colors across all sessions', () => {
    const others = [live('a', 'x', 1, 'red'), live('b', 'y', 1, 'blue')]

    expect(assign('x', others, 'auto').n).toBe(2)
    expect(assign('z', others, 'auto').n).toBe(1)
    expect(['red', 'blue']).not.toContain(assign('z', others, 'auto').color)
    expect(assign('z', others, 'off').color).toBe(null)
    expect(assign('z', others, 'green').color).toBe('green')
  })

  test('on a tie the earlier id keeps the number', () => {
    expect(mustYield(live('b', 'x', 1), [live('a', 'x', 1)])).toBe(true)
    expect(mustYield(live('a', 'x', 1), [live('b', 'x', 1)])).toBe(false)
    expect(mustYield(live('b', 'x', 1), [live('a', 'y', 1)])).toBe(false)
  })

  test('stale entries are dead', () => {
    expect(isAlive(live('a', 'x', 1), STALE_MS - 1)).toBe(true)
    expect(isAlive(live('a', 'x', 1), STALE_MS)).toBe(false)
  })
})

describe('config', () => {
  test('defaults fill what is missing', () => {
    expect(asConfig(undefined)).toEqual({
      template: 'full',
      color: 'auto',
      isOn: true,
      offFolders: [],
      saved: {},
      sigils: {},
    })
    expect(asConfig({ template: 'compact', isOn: false }).template).toBe('compact')
  })
})

describe('parseArgs', () => {
  test('bare shows, help helps', () => {
    expect(parseArgs('')).toEqual({ kind: 'show' })
    expect(parseArgs('help')).toEqual({ kind: 'help' })
  })

  test('presets and templates', () => {
    expect(parseArgs('Compact')).toEqual({ kind: 'preset', name: 'compact' })
    expect(parseArgs('template {folder}{/branch}')).toEqual({ kind: 'template', template: '{folder}{/branch}' })
    expect(parseArgs('{folder} #{num}')).toEqual({ kind: 'template', template: '{folder} #{num}' })
    expect(parseArgs('presets')).toEqual({ kind: 'presets' })
    expect(parseArgs('default')).toEqual({ kind: 'preset', name: 'full' })
    expect(parseArgs('reset')).toEqual({ kind: 'preset', name: 'full' })
    expect(parseArgs('save default').kind).toBe('error')
  })

  test('force, color, off and on', () => {
    expect(parseArgs('force')).toEqual({ kind: 'apply' })
    expect(parseArgs('color Pink')).toEqual({ kind: 'color', color: 'pink' })
    expect(parseArgs('color teal').kind).toBe('error')
    expect(parseArgs('off here')).toEqual({ kind: 'power', isOn: false, isHere: true })
    expect(parseArgs('on')).toEqual({ kind: 'power', isOn: true, isHere: false })
    expect(parseArgs('bogus')).toEqual({ kind: 'named', name: 'bogus' })
    expect(parseArgs('bogus extra').kind).toBe('error')
  })

  test('save and delete', () => {
    expect(parseArgs('save Work')).toEqual({ kind: 'save', name: 'work', template: null })
    expect(parseArgs('save work {family} {folder}')).toEqual({
      kind: 'save',
      name: 'work',
      template: '{family} {folder}',
    })
    expect(parseArgs('save full').kind).toBe('error')
    expect(parseArgs('save color').kind).toBe('error')
    expect(parseArgs('save a/b').kind).toBe('error')
    expect(parseArgs('save').kind).toBe('error')
    expect(parseArgs('delete work')).toEqual({ kind: 'delete', name: 'work' })
  })

  test('saved templates resolve by name, presets win', () => {
    expect(resolveTemplate('work', { work: '{folder}' })).toBe('{folder}')
    expect(resolveTemplate('toString', {})).toBe('toString')
    expect(asConfig({ saved: { work: '{folder}', full: 'x', 'Bad Name': 'y', empty: ' ' } }).saved).toEqual({
      work: '{folder}',
    })
  })
})

describe('typeahead', () => {
  const at = (text: string) => {
    const token = text.split(' ').pop() ?? ''

    return suggest(text, token, text.length - token.length)
  }

  test('the options after /nametag', () => {
    expect(at('/nametag c').map((s) => s.text)).toEqual(['compact', 'color'])
    expect(at('/nametag t').map((s) => s.text)).toEqual(['timed', 'template', 'topic'])
  })

  test('colors and here', () => {
    expect(at('/nametag color p').map((s) => s.text)).toEqual(['purple', 'pink'])
    expect(at('/nametag off h').map((s) => s.text)).toEqual(['here'])
  })

  test('a { lists every token, and narrows as you type', () => {
    const all = at('/nametag template {')

    expect(all.length).toBeGreaterThan(12)
    expect(all[0]?.label).toBe('{[model] }')
    expect(at('/nametag template {folder}{/b').map((s) => s.text)).toEqual(['{folder}{/branch}'])
    expect(at('/nametag template {fa').map((s) => s.label)).toEqual(['{[family] }', '{family}'])
  })

  test('saved templates show up as options, and after delete', () => {
    const saved = { work: '{family} {folder}' }
    const pick = (text: string) => {
      const token = text.split(' ').pop() ?? ''

      return suggest(text, token, text.length - token.length, saved).map((s) => s.text)
    }

    expect(pick('/nametag w')).toEqual(['work'])
    expect(pick('/nametag delete w')).toEqual(['work'])
    expect(pick('/nametag save work {fa')).toEqual(['{[family] }', '{family}'])
  })

  test('nothing outside /nametag or on the command word itself', () => {
    expect(at('hello {')).toEqual([])
    expect(at('/nametag')).toEqual([])
  })

  test('family is the model without its version', () => {
    expect(render('{family}', V)).toBe('Opus')
  })
})

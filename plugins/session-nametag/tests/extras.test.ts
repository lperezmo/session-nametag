import { describe, expect, test, tier } from 'claude-code/testing'

import {
  backReference,
  foldPath,
  isSamePath,
  workTreeFromConfig,
  branchFromHead,
  codenameFor,
  dayKey,
  gitDirFromFile,
  gitPath,
  macHostName,
  originFromConfig,
  remoteSlug,
  shareOf,
  shorten,
  sigilFor,
  SIGILS,
} from '../hooks/extras'
import {
  asConfig,
  asLive,
  asSeen,
  clean,
  parseArgs,
  render,
  resolveTemplate,
  usedTokens,
  type TagValues,
} from '../hooks/tag'

tier('user')

const V: TagValues = {
  model: 'Opus 5.5',
  folder: 'pyofiles',
  dir: 'pyofiles',
  branch: 'main',
  n: 1,
  host: 'OFFICE20',
  startedAt: new Date(2026, 9, 7, 9, 5).getTime(),
  updatedAt: new Date(2026, 9, 7, 9, 5).getTime(),
}

describe('shorten', () => {
  test('long text is cut on a word', () => {
    expect(shorten('one two three four', 10)).toBe('one two…')
  })
})

describe('git', () => {
  test('the branch from HEAD, the short commit when detached', () => {
    expect(branchFromHead('ref: refs/heads/fix/backfill\n')).toBe('fix/backfill')
    expect(branchFromHead('abc1234def5678\n')).toBe('abc1234')
    expect(branchFromHead('')).toBe('')
  })

  test('a worktree .git file points at its git folder', () => {
    expect(gitDirFromFile('gitdir: D:/Python/x/.git/worktrees/y\n', 'D:/Python/y', 'windows')).toBe(
      'D:/Python/x/.git/worktrees/y',
    )
    expect(gitDirFromFile('gitdir: ../x/.git/worktrees/y\n', '/home/u/y', 'linux')).toBe(
      '/home/u/y/../x/.git/worktrees/y',
    )
    expect(gitDirFromFile('nonsense', '/a', 'linux')).toBe('')
    expect(gitDirFromFile('gitdir: /home/u/x/.git/worktrees/y', '/home/u/y', 'linux')).toBe(
      '/home/u/x/.git/worktrees/y',
    )
  })

  test('the origin url from the config', () => {
    const config =
      '[core]\n\tbare = false\n[remote "upstream"]\n\turl = https://host/a/b\n[remote "origin"]\n\turl = git@host:owner/x.git\n\tfetch = +refs/heads/*\n'

    expect(originFromConfig(config)).toBe('git@host:owner/x.git')
    expect(originFromConfig('[core]\n')).toBe('')
  })

  test('the Mac name from its system plist', () => {
    const plist =
      '<dict><key>ComputerName</key>\n<string>Luis MacBook</string><key>LocalHostName</key>\n\t<string>Luis-MacBook</string></dict>'

    expect(macHostName(plist)).toBe('Luis-MacBook')
    expect(macHostName('<key>ComputerName</key><string>Luis MacBook</string>')).toBe('Luis MacBook')
    expect(macHostName('')).toBe('')
  })

  test('remotes as owner/name', () => {
    expect(remoteSlug('git@github.com:lperezmo/hess-trading.git')).toBe('lperezmo/hess-trading')
    expect(remoteSlug('https://github.com/lperezmo/pyofiles')).toBe('lperezmo/pyofiles')
    expect(remoteSlug('ssh://git@host:22/team/sub/repo.git/')).toBe('sub/repo')
    expect(remoteSlug('')).toBe('')
  })
})

describe('identity', () => {
  test('a codename is two words and the same for the same id', () => {
    expect(codenameFor('abc')).toBe(codenameFor('abc'))
    expect(codenameFor('abc')).toMatch(/^[a-z]+-[a-z]+$/)
    expect(codenameFor('abc')).not.toBe(codenameFor('abd'))
  })

  test('a folder keeps its emoji, and a chosen one wins', () => {
    expect(SIGILS).toContain(sigilFor('d:/python/pyofiles'))
    expect(sigilFor('d:/python/pyofiles')).toBe(sigilFor('d:/python/pyofiles'))
    expect(sigilFor('d:/python/pyofiles', { 'd:/python/pyofiles': '🦀' })).toBe('🦀')
  })

  test('the day key is the local date', () => {
    expect(dayKey(new Date(2026, 9, 7, 23, 59).getTime())).toBe('day.2026-10-07')
  })
})

describe('rendering the new tokens', () => {
  test('status-style names hide what is empty', () => {
    const t = '{sigil }{folder}{/branch}{ #nth}{ · topic}'

    expect(render(t, { ...V, sigil: '🦀', topic: 'fix pyo3 build' })).toBe('🦀 pyofiles/main · fix pyo3 build')
    expect(render(t, { ...V, sigil: '🦀' })).toBe('🦀 pyofiles/main')
  })

  test('remote, codename and todaycount', () => {
    expect(
      render('{remote} {codename}{ #todaycount today}', {
        ...V,
        remote: 'lperezmo/pyofiles',
        codename: 'brisk-otter',
        today: 7,
      }),
    ).toBe('lperezmo/pyofiles brisk-otter #7 today')
  })

  test('a template names the tokens it uses', () => {
    expect([...usedTokens('{folder}{/branch}{remote} plain branch text')].sort()).toEqual([
      'branch',
      'folder',
      'remote',
    ])
  })
})

describe('hardening', () => {
  const ESC = String.fromCharCode(27)
  const RLO = String.fromCharCode(0x202e)
  const V: TagValues = {
    model: 'Opus 5.5',
    folder: 'app',
    dir: 'app',
    branch: 'main',
    n: 1,
    host: 'box',
    startedAt: 0,
    updatedAt: 0,
  }

  test('a branch or folder cannot carry an escape sequence or a bidi control into the name', () => {
    expect(clean(`a${ESC}[31mb${RLO}c\td`)).toBe('a[31mbc d')
    expect(
      render('{folder}{/branch}', { ...V, branch: `x${ESC}]0;owned${String.fromCharCode(7)}`, folder: `a${RLO}pp` }),
    ).toBe('app/x]0;owned')
    // Emoji keep their joiner and variation selector.
    expect(clean('🏔️ 👩‍💻')).toBe('🏔️ 👩‍💻')
    // Invisible characters can hide text from the person: tag characters, soft hyphens, fillers.
    const hidden = [...'run'].map((c) => String.fromCodePoint(0xe0000 + c.charCodeAt(0))).join('')

    expect(clean(`proj${hidden}${String.fromCharCode(0xad, 0x3164, 0x180e)}`)).toBe('proj')
    // A cut never splits a character.
    expect(clean('a'.repeat(39) + '😀', 40)).toBe('a'.repeat(39) + '😀')
    expect(clean('😀'.repeat(50), 16)).toBe('😀'.repeat(16))
    expect(render('{folder}', { ...V, folder: 'a'.repeat(118) + '😀😀' })).toBe('a'.repeat(118) + '…')
    expect(shorten('a'.repeat(38) + '😀😀', 40)).toBe('a'.repeat(38) + '…')
  })

  test('a .git file cannot point the mod at a network share the repository is not on', () => {
    expect(gitDirFromFile('gitdir: \\\\evil\\share\\x\n', 'D:/Python/y', 'windows')).toBe('')
    expect(gitDirFromFile('gitdir: //evil/share/x\n', '/home/u/y', 'linux')).toBe('')
    expect(gitDirFromFile('gitdir: \\\\?\\UNC\\evil\\share\n', 'D:/Python/y', 'windows')).toBe('')
    expect(gitPath('\\\\evil\\share', 'D:/x/.git/worktrees/y', 'windows')).toBe('')
    // A repository that lives on a share may name its own share.
    expect(gitDirFromFile('gitdir: \\\\nas\\code\\x\\.git\\worktrees\\y\n', '\\\\NAS\\code\\y', 'windows')).toBe(
      '\\\\nas\\code\\x\\.git\\worktrees\\y',
    )
    expect(gitDirFromFile(`gitdir: /tmp/${ESC}[2Jx\n`, '/home/u/y', 'linux')).toBe('')
    // The long forms: a share is a share however it is spelled, and a drive is not one.
    expect(gitPath('\\\\?\\UNC\\evil\\share\\x', '\\\\?\\UNC\\nas\\code\\y', 'windows')).toBe('')
    expect(gitPath('\\\\.\\UNC\\evil\\share\\x', '\\\\nas\\code\\y', 'windows')).toBe('')
    expect(gitPath('\\\\\\evil\\share\\x', 'D:/wt', 'windows')).toBe('')
    expect(shareOf('\\\\?\\UNC\\NAS\\code\\y')).toBe(shareOf('//nas/code'))
    expect(gitPath('\\\\?\\D:\\repo\\.git\\worktrees\\y', 'D:/wt', 'windows')).toBe(
      '\\\\?\\D:\\repo\\.git\\worktrees\\y',
    )
    expect(gitDirFromFile('gitdir: /' + 'a'.repeat(5000), '/home/u/y', 'linux')).toBe('')
  })

  test('credentials in a remote url never reach the name', () => {
    expect(remoteSlug('https://user:token@host')).toBe('')
    expect(remoteSlug('https://user:token@github.com/owner/x.git')).toBe('owner/x')
    expect(remoteSlug('https://host/o/x.git?access_token=SECRET')).toBe('o/x')
    expect(remoteSlug('https://host/o/x#tok')).toBe('o/x')
    expect(remoteSlug('C:\\repos\\x.git')).toBe('repos/x')
  })

  test('the store is not trusted: colors, numbers and text are checked', () => {
    const live = asLive({
      id: 'a',
      key: '/x',
      n: 2,
      at: 1,
      color: 'red; rm',
      title: `t${ESC}[0m`,
      topic: 'x'.repeat(99),
    })

    expect(live?.color).toBeNull()
    expect(live?.title).toBe('t[0m')
    expect(live?.topic?.length).toBe(40)
    expect(asLive({ id: 'a', key: '/x', n: 1.5, at: 1 })).toBeNull()
    expect(asLive({ id: 'a', key: '/x', n: 0, at: 1 })).toBeNull()
    expect(asLive({ id: 'a', key: '/x', n: 1, at: Infinity })).toBeNull()
    expect(asSeen({ id: 'a', at: 1, n: -3, color: 'teal', today: Infinity })).toMatchObject({ n: 1, color: null })
    expect(asSeen({ id: 'a', at: 1, color: 'pink' })?.color).toBe('pink')
    expect(asConfig({ color: 'mauve' }).color).toBe('auto')
    expect(asConfig({ color: 'off' }).color).toBe('off')
    expect(asConfig({ template: '{folder}'.repeat(100) }).template).toBe('full')
    expect(asConfig({ sigils: { '/x': `🦀${ESC}` } }).sigils).toEqual({ '/x': '🦀' })
  })

  test('a name every object inherits is not a saved template', () => {
    expect(resolveTemplate('constructor', {})).toBe('constructor')
    expect(sigilFor('constructor', {})).toBe(sigilFor('constructor'))
    expect(SIGILS).toContain(sigilFor('constructor', {}))
  })

  test('templates and emoji have a length', () => {
    expect(parseArgs('template ' + '{folder}'.repeat(100)).kind).toBe('error')
    expect(parseArgs('save work ' + 'x'.repeat(400)).kind).toBe('error')
    expect(parseArgs('sigil ' + 'x'.repeat(40)).kind).toBe('error')
    expect(parseArgs('sigil 🦀')).toEqual({ kind: 'sigil', emoji: '🦀' })
  })
})

describe('the way back from a git folder', () => {
  test('a worktree is named in its gitdir file, absolute or relative', () => {
    expect(backReference('/home/u/trees/y/.git\n', '/home/u/x/.git/worktrees/y', 'linux')).toBe('/home/u/trees/y/.git')
    expect(backReference('../../../../trees/y/.git\n', '/home/u/x/.git/worktrees/y', 'linux')).toBe(
      '/home/u/trees/y/.git',
    )
    expect(backReference('D:\\trees\\y\\.git\r\n', 'D:/x/.git/worktrees/y', 'windows')).toBe('D:/trees/y/.git')
    expect(backReference('', '/a', 'linux')).toBe('')
    expect(backReference(`/tmp/${String.fromCharCode(27)}[2J/.git`, '/a', 'linux')).toBe('')
  })

  test('a submodule is named in core.worktree', () => {
    const config = '[core]\n\tbare = false\n\tworktree = ../../../vendor/lib\n[remote "origin"]\n\turl = x\n'

    expect(workTreeFromConfig(config, '/home/u/x/.git/modules/lib', 'linux')).toBe('/home/u/x/vendor/lib')
    expect(workTreeFromConfig('[core]\n\tworktree = "/home/u/my tree"\n', '/g', 'linux')).toBe('/home/u/my tree')
    expect(workTreeFromConfig('[core]\n\tbare = false\n', '/g', 'linux')).toBe('')
    // Only [core] counts.
    expect(workTreeFromConfig('[other]\n\tworktree = /x\n', '/g', 'linux')).toBe('')
  })

  test('two spellings of one place are the same path', () => {
    expect(foldPath('/a/b/../c/./d/', 'linux')).toBe('/a/c/d')
    expect(isSamePath('D:\\Trees\\y\\.git', 'd:/trees/x/../y/.git', 'windows')).toBe(true)
    expect(isSamePath('/home/u/trees/y/.git', '/home/u/trees/z/.git', 'linux')).toBe(false)
  })
})

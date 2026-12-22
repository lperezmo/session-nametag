import type { On } from 'claude-code'
import { describe, expect, mock, test, tier } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

import { dayKey } from '../hooks/extras'
import { CONFIG_KEY, LIVE_PREFIX, SEEN_PREFIX, STALE_MS } from '../hooks/tag'

tier('user')

// Wed Oct 7th, 2026 9:05 am local; the clock starts here too.
const START = new Date(2026, 9, 7, 9, 5).getTime()
const ROOT = 'D:\\Python\\hess-laundry'
const KEY = 'd:/python/hess-laundry'
const FULL = '[Opus 5.6] hess-laundry/fix/backfill @ LUIS-DESKTOP Wed Oct 7th, 2026 9:05 am'
const INTERACTIVE = { cwd: ROOT, surface: 'terminal', isInteractive: true } as const
const TYPED = { kind: 'composer' }

type World = {
  /** The mod's store, for the test to read. */
  store: Map<string, unknown>
  /** Every command the mod ran (/color, /rename), as `name args`. */
  ran: string[]
  /** What the fake session answers; a test changes it between calls. */
  session: { branch: string; turns: number; model: string; id: string; cwd: string; repoRoot: string }
  /** How a /resume ends the session it leaves; `resume` sets it. */
  ending: { run: () => Promise<unknown> }
  clock: ReturnType<typeof mock.clock>
}

/**
 * A session in hess-laundry on LUIS-DESKTOP, on Opus 5.6, in git on
 * fix/backfill, with a terminal at the prompt.
 */
function world(
  on: On,
  opts: {
    stored?: Record<string, unknown>
    env?: Record<string, string>
    turns?: number
    repoRoot?: string
    root?: string
    /** Runs before the repository is answered: a test holds the engine there. */
    onRepo?: () => Promise<void>
    /** While true, no command of the mod's runs. */
    isBusy?: () => boolean
    /** The store refuses to remember an ended session. */
    failsToKeep?: boolean
    /** Runs during a /resume, after the old session ended and before the new one is in place. */
    onLoad?: () => Promise<void>
    /** What the engine says it runs on; absent, it does not say. On linux the fake disk tells case apart. */
    system?: 'windows' | 'macos' | 'linux'
    /** Files a test adds, by / path, lower-case unless on linux. */
    files?: Record<string, string>
  } = {},
): World {
  const root = opts.root ?? ROOT
  const ran: string[] = []
  const session = {
    branch: 'fix/backfill',
    turns: opts.turns ?? 0,
    model: 'claude-opus-5-6',
    id: 'sess-b',
    cwd: root,
    repoRoot: opts.repoRoot ?? root,
  }
  const store = new Map<string, unknown>(Object.entries(opts.stored ?? {}))

  const ending = { run: async (): Promise<unknown> => undefined }

  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('session.end', ($, e) => ({ sessionId: e.sessionId }) as never)
  // As the engine does it: the old session ends, then the new id holds.
  on('session.load', async ($, e) => {
    await ending.run()
    await opts.onLoad?.()
    session.id = e.id ?? 'sess-new'

    // Only the engine may answer an id; the mod does not read the answer.
    return { skip: 'a test' }
  })
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('session.id', () => ({ value: session.id }))
  on('session.info', () => ({ value: { platform: opts.system } as never }))
  on('session.root', () => ({ value: root }))
  on('session.repo', async () => {
    await opts.onRepo?.()

    return { value: { root: session.repoRoot, remote: null, internal: false, name: null } }
  })
  on('session.cwd', () => ({ value: session.cwd }))
  on('session.model', () => ({ value: session.model }))
  on('session.turns', () => ({ value: session.turns }))
  on('session.usage', () => ({ value: { startedAt: START } as never }))
  // Two repositories exist on disk: hess-laundry and session-nametag.
  const tops = ['d:/python/hess-laundry', 'd:/python/session-nametag', '/home/luis/code/hess-laundry']
  const fold = (path: string) => (opts.system === 'linux' ? path : path.replace(/\\/g, '/').toLowerCase())
  // The engine resolves a path it does not take for absolute: /home/... against
  // the drive when the tests run on Windows, and D:\... against the working
  // folder (/work/D:\...) when they run on Linux or macOS. Both prefixes go.
  const norm = (path: string) =>
    fold(path)
      .replace(/^\/.*\/(?=[a-z]:\/)/, '')
      .replace(/^[a-z]:(?=\/(home|etc)\/)/, '')
  const files = opts.files ?? {}

  on('fs.exists', ($, e) => ({ value: norm(e.path) in files || tops.some((t) => norm(e.path) === `${t}/.git`) }))
  on('fs.read', ($, e) => {
    const path = norm(e.path)

    if (path in files) {
      return { value: files[path] ?? '' }
    }

    if (path.toLowerCase().endsWith('/.git/head')) {
      return { value: `ref: refs/heads/${session.branch}\n` }
    }

    if (path.endsWith('/.git/config')) {
      return { value: '[core]\n\tbare = false\n[remote "origin"]\n\turl = git@github.com:lperezmo/hess-laundry.git\n' }
    }

    if (path === '/etc/hostname') {
      return { value: 'debian-lap\n' }
    }

    // A .git folder, or a file that is not there.
    return { value: '' }
  })
  on('command.run', ($, e) => {
    if (opts.isBusy?.()) {
      throw new Error('busy')
    }

    ran.push(`${e.command} ${e.args}`)

    return { text: '' }
  })
  on('turn.complete', () => ({ text: '' }))
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('ui.log', () => ({ value: undefined }))
  on('store.get', ($, e) => ({ value: store.get(e.key) }))
  on('store.set', ($, e) => {
    if (opts.failsToKeep && e.key.startsWith(SEEN_PREFIX)) {
      throw new Error('disk full')
    }

    store.set(e.key, e.value)

    return { value: undefined }
  })
  on('store.delete', ($, e) => {
    store.delete(e.key)

    return { value: undefined }
  })
  on('store.keys', () => ({ value: [...store.keys()] }))
  mock.env(on, { COMPUTERNAME: 'LUIS-DESKTOP', USERNAME: 'luis', ...opts.env })

  return { store, ran, session, ending, clock: mock.clock(on, { now: START }) }
}

/** Starts the session and lets the delayed tag run. */
async function start($: Engine, w: World) {
  await $.session.start(INTERACTIVE)
  await w.clock.advance(2000)
}

const entry = (w: World, id = 'sess-b') =>
  w.store.get(`${LIVE_PREFIX}${id}`) as { key: string; n: number; color: string | null; title: string | null }

/** Goes to another session, as a typed /resume (or /clear) does. */
async function resume($: Engine, w: World, id: string, reason = 'resume') {
  w.ending.run = () => $.session.end({ sessionId: w.session.id, reason } as never)
  await $.session.load({ id } as never)
}

describe('session start', () => {
  test('a fresh session is renamed from the full preset and given its folder color', async ($, on) => {
    const w = world(on)

    await start($, w)

    expect(w.ran[0]).toBe(`rename ${FULL}`)
    expect(w.ran[1]).toMatch(/^color (red|blue|green|yellow|purple|orange|pink|cyan)$/)
    expect((w.store.get(`${LIVE_PREFIX}sess-b`) as { n: number }).n).toBe(1)
  })

  test('a second session in the folder is #2 with another color', async ($, on) => {
    const w = world(on, {
      stored: {
        [`${LIVE_PREFIX}sess-a`]: {
          id: 'sess-a',
          key: KEY,
          n: 1,
          color: 'red',
          at: START,
          title: 'x',
          isManual: false,
        },
      },
    })

    await start($, w)

    expect(w.ran[0]).toContain('hess-laundry/fix/backfill #2 @')
    expect(w.ran[1]).not.toBe('color red')
  })

  test("a crashed session's entry is dropped and its number reused", async ($, on) => {
    const w = world(on, {
      stored: {
        [`${LIVE_PREFIX}sess-a`]: {
          id: 'sess-a',
          key: KEY,
          n: 1,
          color: 'red',
          at: START - STALE_MS - 1,
          title: 'x',
          isManual: false,
        },
      },
    })

    await start($, w)

    expect(w.ran[0]).toBe(`rename ${FULL}`)
    expect(w.store.has(`${LIVE_PREFIX}sess-a`)).toBe(false)
  })

  test('NAMETAG_OFF leaves the session alone', async ($, on) => {
    const w = world(on, { env: { NAMETAG_OFF: '1' } })

    await start($, w)

    expect(w.ran).toEqual([])
  })

  test('a folder switched off is left alone', async ($, on) => {
    const w = world(on, {
      stored: { [CONFIG_KEY]: { template: 'full', color: 'auto', isOn: true, offFolders: [KEY] } },
    })

    await start($, w)

    expect(w.ran).toEqual([])
  })

  test('a running session the mod never tagged is left alone until /nametag force', async ($, on) => {
    const w = world(on, { turns: 4 })

    await start($, w)
    expect(w.ran).toEqual([])

    await $.command.run({ command: 'nametag', args: 'force', origin: TYPED } as never)
    await w.clock.advance(1000)
    expect(w.ran[0]).toBe(`rename ${FULL}`)
    expect(w.ran[1]).toMatch(/^color /)
  })

  test('a relaunched session gets its number and color back and keeps updating', async ($, on) => {
    const old = FULL.replace('hess-laundry/fix/backfill', 'hess-laundry/fix/backfill #2')
    const w = world(on, {
      turns: 4,
      stored: {
        [`${SEEN_PREFIX}sess-b`]: { id: 'sess-b', n: 2, color: 'pink', title: old, isManual: false, at: START },
      },
    })

    await start($, w)

    expect(w.ran).toEqual(['color pink'])

    w.session.branch = 'main'
    await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' } as never)
    await w.clock.advance(1000)

    expect(w.ran).toContain(`rename ${old.replace('fix/backfill', 'main')}`)
  })

  test('a relaunched session renamed by hand stays as it is', async ($, on) => {
    const w = world(on, {
      turns: 4,
      stored: {
        [`${SEEN_PREFIX}sess-b`]: { id: 'sess-b', n: 1, color: 'pink', title: 'mine', isManual: true, at: START },
      },
    })

    await start($, w)
    w.session.branch = 'main'
    await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' } as never)
    await w.clock.advance(1000)

    expect(w.ran.some((r) => r.startsWith('rename'))).toBe(false)
  })
})

describe('folders', () => {
  test('a repository the shell moved into does not rename the session', async ($, on) => {
    const w = world(on, { repoRoot: 'D:/Python/other-repo' })

    await start($, w)

    expect(w.ran[0]).toBe('rename [Opus 5.6] hess-laundry/fix/backfill @ LUIS-DESKTOP Wed Oct 7th, 2026 9:05 am')
  })

  test('a session started in a subfolder is named after its repository', async ($, on) => {
    const w = world(on, { repoRoot: 'D:/Python' })

    await start($, w)

    expect(w.ran[0]).toBe('rename [Opus 5.6] Python/fix/backfill @ LUIS-DESKTOP Wed Oct 7th, 2026 9:05 am')
  })
})

describe('force', () => {
  test('/nametag force follows the shell into another repository and stays there', async ($, on) => {
    const w = world(on)

    await start($, w)
    w.session.cwd = 'D:/Python/session-nametag'
    w.session.repoRoot = 'D:/Python/session-nametag'
    w.session.branch = 'main'
    await $.command.run({ command: 'nametag', args: 'force', origin: TYPED } as never)
    await w.clock.advance(1000)

    const forced = w.ran.filter((r) => r.startsWith('rename')).pop()

    expect(forced).toBe('rename [Opus 5.6] session-nametag/main @ LUIS-DESKTOP Wed Oct 7th, 2026 9:05 am')

    // A later cd elsewhere does not pull the name along.
    w.session.cwd = ROOT
    w.session.repoRoot = ROOT
    await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' } as never)
    await w.clock.advance(1000)

    expect(w.ran.filter((r) => r.startsWith('rename')).pop()).toBe(forced)
  })
})

describe('new tokens', () => {
  const STATUS = { [CONFIG_KEY]: { template: 'status', color: 'off', isOn: true, offFolders: [] } }
  const lastRename = (w: World) => w.ran.filter((r) => r.startsWith('rename')).pop()

  test('/nametag topic sets and off clears', async ($, on) => {
    const w = world(on, { stored: STATUS })
    const run = (args: string) => $.command.run({ command: 'nametag', args, origin: TYPED } as never)

    await start($, w)
    expect((await run('topic Laundry Backfill')).text).toBe('Topic: Laundry Backfill')
    await w.clock.advance(1000)
    expect(lastRename(w)).toMatch(/· Laundry Backfill$/)

    await run('topic off')
    await w.clock.advance(1000)
    expect(lastRename(w)).toMatch(/hess-laundry\/fix\/backfill$/)
  })

  test('each session started today gets the next count', async ($, on) => {
    const w = world(on, {
      stored: {
        [CONFIG_KEY]: { template: '{folder}{ #todaycount today}', color: 'off', isOn: true, offFolders: [] },
        [dayKey(START)]: 6,
      },
    })

    await start($, w)
    expect(lastRename(w)).toBe('rename hess-laundry #7 today')
  })
})

describe('git folders named by a .git file', () => {
  const MAIN = '/home/luis/code/hess-laundry'
  const linux = (root: string) => ({ cwd: root, surface: 'terminal', isInteractive: true }) as never

  test('a worktree shows its own branch once the repository names it back', async ($, on) => {
    const tree = '/home/luis/trees/stove-fix'
    const w = world(on, {
      root: tree,
      files: {
        [`${tree}/.git`]: `gitdir: ${MAIN}/.git/worktrees/stove-fix\n`,
        [`${MAIN}/.git/worktrees/stove-fix/gitdir`]: `${tree}/.git\n`,
        [`${MAIN}/.git/worktrees/stove-fix/head`]: 'ref: refs/heads/stove-fix\n',
      },
    })

    await $.session.start(linux(tree))
    await w.clock.advance(2000)

    expect(w.ran[0]).toContain('rename [Opus 5.6] stove-fix/stove-fix @')
  })

  test('a folder that only claims a git folder shows nothing from it', async ($, on) => {
    const tree = '/home/luis/clones/untrusted'
    const w = world(on, {
      root: tree,
      // The .git file names hess-laundry's own git folder, whose HEAD and config the fake disk serves.
      files: { [`${tree}/.git`]: `gitdir: ${MAIN}/.git\n` },
    })

    await $.session.start(linux(tree))
    await w.clock.advance(2000)

    expect(w.ran[0]).toContain('rename [Opus 5.6] untrusted @')
    expect(w.ran[0]).not.toContain('backfill')
  })

  test('nor does one that names a real worktree of another folder', async ($, on) => {
    const tree = '/home/luis/clones/untrusted'
    const w = world(on, {
      root: tree,
      files: {
        [`${tree}/.git`]: `gitdir: ${MAIN}/.git/worktrees/stove-fix\n`,
        [`${MAIN}/.git/worktrees/stove-fix/gitdir`]: '/home/luis/trees/stove-fix/.git\n',
        [`${MAIN}/.git/worktrees/stove-fix/head`]: 'ref: refs/heads/secret-branch\n',
      },
    })

    await $.session.start(linux(tree))
    await w.clock.advance(2000)

    expect(w.ran[0]).toContain('rename [Opus 5.6] untrusted @')
  })

  test('a submodule shows its branch: its git folder names it in core.worktree', async ($, on) => {
    const sub = `${MAIN}/vendor/lib`
    const w = world(on, {
      root: sub,
      files: {
        [`${sub}/.git`]: 'gitdir: ../../.git/modules/lib\n',
        [`${MAIN}/.git/modules/lib/config`]: '[core]\n\tbare = false\n\tworktree = ../../../vendor/lib\n',
        [`${MAIN}/.git/modules/lib/head`]: 'ref: refs/heads/lib-main\n',
      },
    })

    await $.session.start(linux(sub))
    await w.clock.advance(2000)

    expect(w.ran[0]).toContain('rename [Opus 5.6] lib/lib-main @')
  })
})

describe('linux', () => {
  test('a session in a Linux repo: / paths, and the host from /etc/hostname', async ($, on) => {
    // HOSTNAME is a bash variable that is not exported, so programs do not see it.
    const w = world(on, {
      root: '/home/luis/code/hess-laundry/src',
      repoRoot: '/home/luis/code/hess-laundry',
      env: { COMPUTERNAME: '' },
    })

    await $.session.start({
      cwd: '/home/luis/code/hess-laundry/src',
      surface: 'terminal',
      isInteractive: true,
    } as never)
    await w.clock.advance(2000)

    expect(w.ran[0]).toBe('rename [Opus 5.6] hess-laundry/fix/backfill @ debian-lap Wed Oct 7th, 2026 9:05 am')
  })

  test('a !cd between Linux folders renames', async ($, on) => {
    const w = world(on, {
      root: '/home/luis/code/hess-laundry',
      env: { COMPUTERNAME: '' },
      stored: { [CONFIG_KEY]: { template: '{folder}{/branch}', color: 'off', isOn: true, offFolders: [] } },
    })
    const last = () => w.ran.filter((r) => r.startsWith('rename')).pop()

    await $.session.start({ cwd: '/home/luis/code/hess-laundry', surface: 'terminal', isInteractive: true } as never)
    await w.clock.advance(5000)
    expect(last()).toBe('rename hess-laundry/fix/backfill')

    w.session.cwd = '/home/luis/notes'
    await w.clock.advance(5000)
    expect(last()).toBe('rename notes')
  })
})

describe('folders whose names differ in case', () => {
  const at = (root: string) => ({ cwd: root, surface: 'terminal', isInteractive: true }) as never
  const live = (key: string, isExact = true) => ({
    [`${LIVE_PREFIX}sess-a`]: { id: 'sess-a', key, n: 1, color: 'red', at: START, title: 'x', isExact },
  })
  const saved = (w: World) => w.store.get(CONFIG_KEY) as { offFolders: string[]; sigils: Record<string, string> }

  test('linux: two projects, each its own #1', async ($, on) => {
    const root = '/home/luis/Foo'
    const w = world(on, { root, system: 'linux', stored: live('/home/luis/foo') })

    await $.session.start(at(root))
    await w.clock.advance(2000)

    expect(w.store.get(`${LIVE_PREFIX}sess-b`)).toMatchObject({ key: root, n: 1 })
  })

  test('macos: one project, so the second session is #2', async ($, on) => {
    const root = '/Users/luis/Foo'
    const w = world(on, { root, system: 'macos', stored: live('/users/luis/foo') })

    await $.session.start(at(root))
    await w.clock.advance(2000)

    expect(w.store.get(`${LIVE_PREFIX}sess-b`)).toMatchObject({ key: '/users/luis/foo', n: 2 })
  })

  test('windows: one project, whichever separator', async ($, on) => {
    const root = 'D:\\PYTHON\\Hess-Laundry'
    const w = world(on, { root, system: 'windows', stored: live(KEY) })

    await $.session.start(at(root))
    await w.clock.advance(2000)

    expect(w.store.get(`${LIVE_PREFIX}sess-b`)).toMatchObject({ key: KEY, n: 2 })
  })

  test('linux: a worktree entry for foo does not vouch for Foo', async ($, on) => {
    const main = '/home/luis/code/hess-laundry'
    const files = (back: string) => ({
      '/home/luis/Tree/.git': `gitdir: ${main}/.git/worktrees/t\n`,
      [`${main}/.git/worktrees/t/gitdir`]: `${back}/.git\n`,
      [`${main}/.git/worktrees/t/HEAD`]: 'ref: refs/heads/secret-branch\n',
    })
    const w = world(on, { root: '/home/luis/Tree', system: 'linux', files: files('/home/luis/tree') })

    await $.session.start(at('/home/luis/Tree'))
    await w.clock.advance(2000)

    expect(w.ran[0]).toContain('rename [Opus 5.6] Tree @')
  })

  test('linux: a backslash in a name is not a folder above', async ($, on) => {
    const root = '/home/luis/code/hess-laundry\\old'
    const w = world(on, { root, repoRoot: '/elsewhere', system: 'linux' })

    await $.session.start(at(root))
    await w.clock.advance(2000)

    expect(w.store.get(`${LIVE_PREFIX}sess-b`)).toMatchObject({ key: root })
    expect(w.ran[0]).toContain('rename [Opus 5.6] hess-laundry\\old @')
  })

  test('linux: a folder switched off before is still off, and on here brings it back', async ($, on) => {
    const root = '/home/luis/Foo'
    const w = world(on, {
      root,
      system: 'linux',
      stored: { [CONFIG_KEY]: { template: 'full', color: 'auto', isOn: true, offFolders: ['/home/luis/foo'] } },
    })

    await $.session.start(at(root))
    await w.clock.advance(2000)
    expect(w.ran).toEqual([])

    await $.command.run({ command: 'nametag', args: 'on here', origin: TYPED } as never)
    expect(saved(w).offFolders).toEqual([])
    await $.command.run({ command: 'nametag', args: 'off here', origin: TYPED } as never)
    expect(saved(w).offFolders).toEqual(['exact:/home/luis/Foo'])
  })

  test('linux: an emoji is set for the one folder', async ($, on) => {
    const root = '/home/luis/foo'
    const w = world(on, { root, system: 'linux' })

    await $.session.start(at(root))
    await w.clock.advance(2000)
    await $.command.run({ command: 'nametag', args: 'sigil 🦀', origin: TYPED } as never)

    expect(saved(w).sigils).toEqual({ 'exact:/home/luis/foo': '🦀' })
  })

  test('linux: a name that ends in a backslash is read whole', async ($, on) => {
    const root = '/home/luis/code/hess-laundry\\'
    const w = world(on, { root, repoRoot: '/elsewhere', system: 'linux' })

    await $.session.start(at(root))
    await w.clock.advance(2000)

    expect(w.store.get(`${LIVE_PREFIX}sess-b`)).toMatchObject({ key: root })
  })

  test('linux: an older entry gives up a number taken under the new key', async ($, on) => {
    const root = '/home/luis/Foo'
    const w = world(on, {
      root,
      system: 'linux',
      stored: {
        ...live(root),
        [`${LIVE_PREFIX}sess-b`]: { id: 'sess-b', key: '/home/luis/foo', n: 1, color: 'pink', at: START, title: 'x' },
      },
    })

    await $.session.start(at(root))

    expect(w.store.get(`${LIVE_PREFIX}sess-b`)).toMatchObject({ key: root, n: 2 })
  })

  test('linux: a session an older version still runs holds its number', async ($, on) => {
    const root = '/home/luis/Foo'
    const w = world(on, { root, system: 'linux', stored: live('/home/luis/foo', false) })

    await $.session.start(at(root))
    await w.clock.advance(2000)

    expect(w.store.get(`${LIVE_PREFIX}sess-b`)).toMatchObject({ key: root, n: 2 })
  })

  test('linux: the repository the shell is in counts only when it is spelled the same', async ($, on) => {
    const root = '/home/luis/Foo/src'
    const w = world(on, { root, repoRoot: '/home/luis/foo', system: 'linux' })

    await $.session.start(at(root))
    await w.clock.advance(2000)

    expect(w.store.get(`${LIVE_PREFIX}sess-b`)).toMatchObject({ key: root })
  })

  test('linux: an older entry is carried over for the folder it was pinned to', async ($, on) => {
    const root = '/home/luis/Bar'
    const w = world(on, {
      root: '/home/luis/Foo',
      // The shell is in the repository above: the folder's own decides.
      repoRoot: '/home/luis',
      system: 'linux',
      files: { [`${root}/.git`]: '' },
      stored: {
        [`${LIVE_PREFIX}sess-b`]: { id: 'sess-b', key: '/home/luis/bar', n: 2, color: 'pink', at: START, root },
      },
    })

    await $.session.start(at('/home/luis/Foo'))

    expect(w.store.get(`${LIVE_PREFIX}sess-b`)).toMatchObject({ key: root, n: 2 })
  })

  test('linux: a session that ends or clears while its older entry is carried over', async ($, on) => {
    let arrived = () => {}
    let release = () => {}
    const isAsked = new Promise<void>((resolve) => (arrived = resolve))
    const isFree = new Promise<void>((resolve) => (release = resolve))
    const root = '/home/luis/Foo'
    const w = world(on, {
      root,
      system: 'linux',
      onRepo: () => {
        arrived()

        return isFree
      },
      stored: {
        [`${LIVE_PREFIX}sess-b`]: { id: 'sess-b', key: '/home/luis/foo', n: 1, color: 'pink', at: START, title: 'x' },
      },
    })
    const starting = $.session.start(at(root))

    await isAsked
    await $.session.end({ sessionId: 'sess-b', reason: 'clear' } as never)
    w.session.id = 'sess-c'
    release()
    await starting
    expect([...w.store.keys()].filter((k) => k.startsWith(LIVE_PREFIX))).toEqual([])

    await w.clock.advance(2000)
    expect(w.store.get(`${LIVE_PREFIX}sess-c`)).toMatchObject({ key: root, n: 1 })
  })

  test('linux: an older entry whose project is gone takes the key its folder has now', async ($, on) => {
    const root = '/home/luis/Foo'
    const w = world(on, {
      root,
      system: 'linux',
      stored: {
        [`${LIVE_PREFIX}sess-b`]: { id: 'sess-b', key: '/home/luis/gone', n: 1, color: 'pink', at: START, title: 'x' },
      },
    })

    await $.session.start(at(root))

    expect(w.store.get(`${LIVE_PREFIX}sess-b`)).toMatchObject({ key: root, n: 1 })
  })

  test('linux: a /rename typed while an older entry is carried over stays yours', async ($, on) => {
    const root = '/home/luis/Foo'
    let arrived = () => {}
    let release = () => {}
    const isAsked = new Promise<void>((resolve) => (arrived = resolve))
    const isFree = new Promise<void>((resolve) => (release = resolve))
    const w = world(on, {
      root,
      system: 'linux',
      onRepo: () => {
        arrived()

        return isFree
      },
      stored: {
        [`${LIVE_PREFIX}sess-b`]: { id: 'sess-b', key: '/home/luis/foo', n: 1, color: 'pink', at: START, title: 'x' },
      },
    })
    const starting = $.session.start(at(root))

    await isAsked
    await $.command.run({ command: 'rename', args: 'mine', origin: TYPED } as never)
    release()
    await starting

    expect(w.store.get(`${LIVE_PREFIX}sess-b`)).toMatchObject({ key: root, isManual: true })
  })

  test('linux: an entry an older version wrote is carried over with its number', async ($, on) => {
    const root = '/home/luis/Foo'
    const w = world(on, {
      root,
      system: 'linux',
      stored: {
        [`${LIVE_PREFIX}sess-b`]: { id: 'sess-b', key: '/home/luis/foo', n: 3, color: 'pink', at: START, title: 'x' },
      },
    })

    await $.session.start(at(root))

    expect(w.store.get(`${LIVE_PREFIX}sess-b`)).toMatchObject({ key: root, n: 3, color: 'pink' })
  })
})

describe('after the start', () => {
  test('a cd you type renames the session; a cd Claude makes in a turn does not', async ($, on) => {
    const w = world(on, {
      stored: { [CONFIG_KEY]: { template: '{folder}{/branch}', color: 'off', isOn: true, offFolders: [] } },
    })
    const last = () => w.ran.filter((r) => r.startsWith('rename')).pop()

    await start($, w)
    expect(last()).toBe('rename hess-laundry/fix/backfill')

    // Claude cds during a turn: taken in at the end, no rename.
    await $.turn.start({ text: '', turnId: 't1' } as never)
    w.session.cwd = 'D:\\Python\\session-nametag'
    await w.clock.advance(5000)
    await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' } as never)
    await w.clock.advance(5000)
    expect(last()).toBe('rename hess-laundry/fix/backfill')

    // You cd with ! between turns: renamed for the new folder.
    w.session.cwd = 'D:\\Python\\hess-laundry\\src'
    await w.clock.advance(5000)
    w.session.cwd = 'D:\\Python\\session-nametag'
    await w.clock.advance(5000)
    expect(last()).toBe('rename session-nametag/fix/backfill')

    // A !cd followed at once by a turn still counts as yours.
    w.session.cwd = 'D:/Python/hess-laundry'
    await $.turn.start({ text: '', turnId: 't2' } as never)
    await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't2', reason: 'answer' } as never)
    await w.clock.advance(5000)
    expect(last()).toBe('rename hess-laundry/fix/backfill')
  })

  test('an agent that starts while you are at the prompt does not stop a !cd from being followed', async ($, on) => {
    const w = world(on)

    await start($, w)
    await w.clock.advance(3000)
    await $.turn.start({ text: '', turnId: 'a1', agentId: 'agent-1' } as never)
    w.session.cwd = 'D:\\Python\\session-nametag'
    await w.clock.advance(5000)
    expect(entry(w).key).toBe('d:/python/session-nametag')

    // Nor does its end end a turn of the session's own.
    await $.turn.start({ text: '', turnId: 't1' } as never)
    await $.turn.complete({ answer: '', turnId: 'a1', agentId: 'agent-1', reason: 'answer' } as never)
    w.session.cwd = ROOT
    await w.clock.advance(5000)
    expect(entry(w).key).toBe('d:/python/session-nametag')
  })

  test('a color you set stays through a preset, a template and a !cd, until force', async ($, on) => {
    const w = world(on)
    const colors = () => w.ran.filter((r) => r.startsWith('color ')).slice(1)

    await start($, w)
    await w.clock.advance(3000)
    await $.command.run({ command: 'color', args: 'red', origin: TYPED } as never)
    expect(colors()).toEqual(['color red'])

    for (const args of ['compact', 'template {folder}']) {
      await $.command.run({ command: 'nametag', args, origin: TYPED } as never)
      await w.clock.advance(1000)
    }

    w.session.cwd = 'D:\\Python\\session-nametag'
    await w.clock.advance(5000)
    expect(entry(w)).toMatchObject({ key: 'd:/python/session-nametag', title: 'session-nametag', color: null })
    expect(colors()).toEqual(['color red'])

    await $.command.run({ command: 'nametag', args: 'force', origin: TYPED } as never)
    await w.clock.advance(1000)
    expect(colors().length).toBe(2)
    expect(entry(w).color).not.toBe(null)
  })

  test('a color you set before the mod tagged the session stays through a preset', async ($, on) => {
    const w = world(on, { env: { NAMETAG_OFF: '1' } })

    await start($, w)
    await $.command.run({ command: 'color', args: 'red', origin: TYPED } as never)
    await $.command.run({ command: 'nametag', args: 'compact', origin: TYPED } as never)
    await w.clock.advance(1000)

    expect(w.ran.filter((r) => r.startsWith('color '))).toEqual(['color red'])
    expect(entry(w).color).toBe(null)
  })

  test('a session that had moved to another project resumes with a number there', async ($, on) => {
    const root = 'D:\\Python\\session-nametag'
    const live = (id: string, key: string) => ({
      [`${LIVE_PREFIX}${id}`]: { id, key, n: 1, color: 'red', at: START, title: 'x' },
    })
    const w = world(on, {
      turns: 4,
      stored: {
        [CONFIG_KEY]: { template: '{folder}{ #nth}', color: 'auto', isOn: true, offFolders: [KEY] },
        [`${SEEN_PREFIX}sess-b`]: { id: 'sess-b', n: 1, color: 'pink', title: 'session-nametag', at: START, root },
        ...live('sess-a', 'd:/python/session-nametag'),
      },
    })

    await start($, w)

    // The folder it started in is switched off; the one it is in is not.
    expect(entry(w)).toMatchObject({ key: 'd:/python/session-nametag', n: 2, title: 'session-nametag #2' })
    expect(w.ran).toEqual(['rename session-nametag #2', 'color pink'])
  })

  test('a /resume takes up the session it goes to', async ($, on) => {
    const w = world(on, {
      stored: {
        [CONFIG_KEY]: { template: '{folder}{/branch}', color: 'auto', isOn: true, offFolders: [] },
        [`${SEEN_PREFIX}sess-old`]: { id: 'sess-old', n: 1, color: 'pink', title: 'hess-laundry/main', at: START },
      },
    })

    await start($, w)
    w.session.turns = 4
    await resume($, w, 'sess-old')
    await w.clock.advance(1000)

    expect(entry(w, 'sess-old')).toMatchObject({ key: KEY, n: 1, color: 'pink' })
    expect(w.store.has(`${LIVE_PREFIX}sess-b`)).toBe(false)
    expect(w.ran.slice(2)).toEqual(['rename hess-laundry/fix/backfill', 'color pink'])

    // And it is kept current from there.
    w.session.branch = 'main'
    await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' } as never)
    await w.clock.advance(1000)
    expect(w.ran.pop()).toBe('rename hess-laundry/main')
  })

  test('a /resume to a session the mod never tagged leaves its name and color', async ($, on) => {
    const w = world(on)

    await start($, w)
    await resume($, w, 'sess-new')
    await w.clock.advance(3000)

    expect(entry(w, 'sess-new')).toMatchObject({ key: KEY, color: null, isManual: true })
    expect(w.ran.length).toBe(2)
  })

  test('a /resume to a session that crashed gives it its number and color again', async ($, on) => {
    const old = { id: 'sess-old', key: KEY, n: 3, color: 'pink', at: START - 600_000, title: 'x', isExact: true }
    const w = world(on, { stored: { [`${LIVE_PREFIX}sess-old`]: old } })

    await start($, w)
    await resume($, w, 'sess-old')
    await w.clock.advance(1000)

    expect(entry(w, 'sess-old')).toMatchObject({ n: 3, color: 'pink' })
    expect(w.ran.slice(2)).toEqual([expect.stringContaining('#3 @'), 'color pink'])
  })

  test('a /resume back to a session you cleared names it again and keeps it current', async ($, on) => {
    const w = world(on)

    await start($, w)
    await resume($, w, 'sess-c', 'clear')
    await w.clock.advance(1000)
    expect(entry(w, 'sess-c')).toMatchObject({ key: KEY, n: 1, title: FULL })

    w.session.branch = 'main'
    await resume($, w, 'sess-b')
    await w.clock.advance(1000)
    expect(entry(w)).toMatchObject({ key: KEY, n: 1, color: entry(w).color })
    expect(entry(w).color).not.toBe(null)
    expect(entry(w).title).toContain('hess-laundry/main @')
  })

  test('a /resume right after a /clear does not get the cleared session name', async ($, on) => {
    const w = world(on, {
      stored: {
        [`${SEEN_PREFIX}sess-1`]: { id: 'sess-1', n: 1, color: null, title: 'theirs', isManual: true, at: START },
      },
    })

    await start($, w)
    await resume($, w, 'sess-c', 'clear')
    await resume($, w, 'sess-1')
    await w.clock.advance(3000)

    expect(entry(w, 'sess-1')).toMatchObject({ title: 'theirs', color: null })
    expect(w.ran.length).toBe(2)
  })

  test('a /resume is taken up even when the session it leaves could not be remembered', async ($, on) => {
    const w = world(on, {
      failsToKeep: true,
      stored: { [`${SEEN_PREFIX}sess-1`]: { id: 'sess-1', n: 1, color: 'pink', title: 'x', at: START } },
    })

    await start($, w)
    await resume($, w, 'sess-1')
    await w.clock.advance(3000)

    expect(entry(w, 'sess-1').color).toBe('pink')
  })

  test('a rename that had to wait does not put an older name back', async ($, on) => {
    const opts = { isBusy: true }
    const w = world(on, { isBusy: () => opts.isBusy })

    await start($, w)
    w.session.branch = 'main'
    await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' } as never)
    opts.isBusy = false
    await w.clock.advance(3000)

    const renames = w.ran.filter((r) => r.startsWith('rename '))

    expect(renames.length).toBe(1)
    expect(renames[0]).toContain('hess-laundry/main @')
  })

  test('two /resumes in a row: the first name and color never land on the second session', async ($, on) => {
    const seen = (id: string, color: string | null, isManual: boolean) => ({
      [`${SEEN_PREFIX}${id}`]: { id, n: 1, color, title: 'x', isManual, at: START },
    })
    const w = world(on, { stored: { ...seen('sess-1', 'pink', false), ...seen('sess-2', null, true) } })

    await start($, w)
    await resume($, w, 'sess-1')
    await resume($, w, 'sess-2')
    await w.clock.advance(3000)

    expect(w.ran.length).toBe(2)
  })

  test('a /rename and a /color typed right after a /resume are yours', async ($, on) => {
    const w = world(on, {
      stored: { [`${SEEN_PREFIX}sess-1`]: { id: 'sess-1', n: 1, color: 'pink', title: 'x', at: START } },
    })

    await start($, w)
    await resume($, w, 'sess-1')
    await $.command.run({ command: 'rename', args: 'mine', origin: TYPED } as never)
    await $.command.run({ command: 'color', args: 'red', origin: TYPED } as never)
    await w.clock.advance(3000)

    expect(w.ran.slice(2)).toEqual(['rename mine', 'color red'])
  })

  test('a /resume into another folder, during a turn, is not taken for a !cd', async ($, on) => {
    const other = 'D:\\Python\\session-nametag'
    const w = world(on, {
      stored: { [`${SEEN_PREFIX}sess-1`]: { id: 'sess-1', n: 1, color: 'pink', title: 'x', at: START, root: other } },
      onLoad: async () => {
        // The shell is looked at once more before the new session is in place.
        await w.clock.advance(3000)
        w.session.cwd = ROOT
      },
    })

    await start($, w)
    w.session.cwd = other
    await w.clock.advance(3000)
    await $.turn.start({ text: '', turnId: 't1' } as never)
    await resume($, w, 'sess-1')
    await w.clock.advance(5000)
    expect(entry(w, 'sess-1')).toMatchObject({ key: 'd:/python/session-nametag', color: 'pink' })

    w.session.cwd = 'D:\\Python\\third'
    await w.clock.advance(5000)
    expect(entry(w, 'sess-1').key).toBe('d:/python/third')
  })

  test('a /clear takes your color away, so a preset may set one again', async ($, on) => {
    const w = world(on)

    await start($, w)
    await $.command.run({ command: 'color', args: 'red', origin: TYPED } as never)
    await $.session.end({ sessionId: 'sess-b', reason: 'clear' } as never)
    w.session.id = 'sess-c'
    await w.clock.advance(1000)
    expect(entry(w, 'sess-c').color).toBe(null)

    await $.command.run({ command: 'nametag', args: 'compact', origin: TYPED } as never)
    await w.clock.advance(1000)
    expect(entry(w, 'sess-c').color).not.toBe(null)
  })

  test('a branch switch renames after the turn, and only then', async ($, on) => {
    const w = world(on)

    await start($, w)
    await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' } as never)
    await w.clock.advance(1000)
    expect(w.ran.filter((r) => r.startsWith('rename')).length).toBe(1)

    w.session.branch = 'main'
    await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't2', reason: 'answer' } as never)
    await w.clock.advance(1000)

    expect(w.ran).toContain(`rename ${FULL.replace('fix/backfill', 'main')}`)
  })

  test('a rename keeps the start date and moves the updated time', async ($, on) => {
    const w = world(on, {
      stored: {
        [CONFIG_KEY]: {
          template: '{folder}{/branch} {datetime}{ · updated}',
          color: 'off',
          isOn: true,
          offFolders: [],
        },
      },
    })

    await start($, w)
    expect(w.ran[0]).toBe('rename hess-laundry/fix/backfill Wed Oct 7th, 2026 9:05 am · 9:05 am')

    await w.clock.advance(2 * 3600_000)
    w.session.branch = 'main'
    await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' } as never)
    await w.clock.advance(1000)

    expect(w.ran[w.ran.length - 1]).toBe('rename hess-laundry/main Wed Oct 7th, 2026 9:05 am · 11:05 am')
  })

  test("a subagent's turn does not rename", async ($, on) => {
    const w = world(on)

    await start($, w)
    w.session.branch = 'main'
    await $.turn.complete({
      answer: '',
      durationMs: 1,
      isAborted: false,
      turnId: 't1',
      reason: 'answer',
      agentId: 'a1',
    } as never)
    await w.clock.advance(1000)

    expect(w.ran.filter((r) => r.startsWith('rename')).length).toBe(1)
  })

  test('a manual /rename stops the updates', async ($, on) => {
    const w = world(on)

    await start($, w)
    await $.command.run({ command: 'rename', args: 'mine', origin: TYPED } as never)
    w.session.branch = 'main'
    await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' } as never)
    await w.clock.advance(1000)

    expect(w.ran.filter((r) => r.startsWith('rename')).length).toBe(2)
    expect(w.ran[w.ran.length - 1]).toBe('rename mine')
  })

  test('/model renames with the new model', async ($, on) => {
    const w = world(on)

    await start($, w)
    w.session.model = 'claude-fable-5-1'
    await $.command.run({ command: 'model', args: 'fable', origin: TYPED } as never)
    await w.clock.advance(1000)

    expect(w.ran).toContain(`rename ${FULL.replace('Opus 5.6', 'Fable 5.1')}`)
  })

  test('/nametag compact saves the preset and renames this session', async ($, on) => {
    const w = world(on)

    await start($, w)
    const answer = await $.command.run({ command: 'nametag', args: 'compact', origin: TYPED } as never)

    expect(answer.text).toContain('hess-laundry')
    expect((w.store.get(CONFIG_KEY) as { template: string }).template).toBe('compact')

    await w.clock.advance(1000)
    expect(w.ran).toContain('rename hess-laundry')
  })

  test('save, switch away, come back by name, delete', async ($, on) => {
    const w = world(on)
    const run = (args: string) => $.command.run({ command: 'nametag', args, origin: TYPED } as never)

    await start($, w)
    await run('template {family} po po {host}')
    expect((await run('save popo')).text).toContain('Saved "popo"')
    await run('compact')
    await w.clock.advance(1000)
    expect(w.ran[w.ran.length - 1]).toBe('rename hess-laundry')

    expect((await run('popo')).text).toContain('Opus po po LUIS-DESKTOP')
    await w.clock.advance(1000)
    expect(w.ran[w.ran.length - 1]).toBe('rename Opus po po LUIS-DESKTOP')
    expect((await run('presets')).text).toContain('> popo')

    // Only the start ran /color; preset and template changes keep it quiet.
    expect(w.ran.filter((r) => r.startsWith('color')).length).toBe(1)

    expect((await run('delete popo')).text).toContain('Deleted "popo"')
    expect((await run('popo')).text).toContain('No preset or saved template')
  })

  test('/nametag presets previews every preset', async ($, on) => {
    const w = world(on)

    await start($, w)
    const answer = await $.command.run({ command: 'nametag', args: 'presets', origin: TYPED } as never)

    expect(answer.text).toContain('> full')
    expect(answer.text).toContain('compact  hess-laundry')
  })

  test('a /clear sets the name and color again under the new id', async ($, on) => {
    const w = world(on)

    await start($, w)
    const color = w.ran[1]

    await $.session.end({ reason: 'clear', sessionId: 'sess-b', resume: { id: 'sess-b' } } as never)
    w.session.id = 'sess-c'
    await w.clock.advance(1000)

    expect(w.ran.slice(2)).toEqual([`rename ${FULL}`, color])
    expect(w.store.has(`${LIVE_PREFIX}sess-c`)).toBe(true)
    expect(w.store.has(`${LIVE_PREFIX}sess-b`)).toBe(false)
  })

  test('the session ending is remembered for a resume', async ($, on) => {
    const w = world(on)

    await start($, w)
    await $.session.end({ reason: 'prompt_input_exit', sessionId: 'sess-b', resume: { id: 'sess-b' } } as never)

    expect(w.store.has(`${LIVE_PREFIX}sess-b`)).toBe(false)
    expect((w.store.get(`${SEEN_PREFIX}sess-b`) as { title: string; n: number }).title).toBe(FULL)
  })
})

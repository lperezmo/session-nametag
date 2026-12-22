/**
 * session-nametag: names and colors each Claude Code session when it starts,
 * so a desktop full of sessions (and the Remote Control list on a phone) can
 * be told apart at a glance.
 *
 * - The name comes from a template (`/nametag <preset>` or `/nametag
 *   template ...`) and is set by running /rename. After each turn and each
 *   /model it is worked out again, and renamed only when it changed (a branch
 *   switch, a new model). A /rename typed by the person stops that.
 * - The color is set by running /color. A folder hashes to one of the eight
 *   colors, moving to the next free one when another live session holds it.
 * - Live sessions keep an entry in the shared store with a heartbeat; that is
 *   where the per-folder instance number and the taken colors come from.
 * - A resumed session the mod tagged before (a /relaunch, a plain --resume)
 *   gets its number and color back and keeps updating. A resumed session it
 *   never tagged keeps its name. /nametag force renames either.
 *
 * Why /rename and not the SessionStart hook's `sessionTitle`: the built-in
 * security mod passes every classic hook event past user-installed mods, so
 * a mod cannot answer it. /rename and /color each leave one short line.
 *
 * Every `$.noun.verb(...)` is written literally; the loader inventories them.
 */

import type { EngineInterface, On } from 'claude-code'

import {
  asConfig,
  asLive,
  asSeen,
  assign,
  baseName,
  clean,
  CONFIG_KEY,
  folderKey,
  HEARTBEAT_MS,
  isAlive,
  isColor,
  isCount,
  isIn,
  isOffFor,
  isPreset,
  isWithin,
  LIVE_PREFIX,
  MAX_SAVED,
  modelLabel,
  mustYield,
  offCount,
  oldKey,
  own,
  parentOf,
  parseArgs,
  PRESET_ORDER,
  render,
  resolveTemplate,
  SEEN_PREFIX,
  SEEN_TTL_MS,
  systemFrom,
  trimEnd,
  USAGE,
  type Config,
  type LiveEntry,
  type System,
  type TagValues,
  type Token,
  usedTokens,
  withFor,
  withPower,
} from './tag'
import {
  backReference,
  branchFromHead,
  codenameFor,
  dayKey,
  gitDirFromFile,
  gitPath,
  isSamePath,
  macHostName,
  originFromConfig,
  remoteSlug,
  shorten,
  sigilFor,
  workTreeFromConfig,
} from './extras'

const COMMAND_NAME = 'nametag'

/** The first tag waits for the prompt to mount, then retries while it is busy. */
const START_DELAY_MS = 800
const RUN_RETRIES = 20
const RUN_RETRY_MS = 500

/** `$.command.run` inside a hook that holds a turn or command is refused, so it waits a beat. */
const DEFER_MS = 300

/**
 * The most of a file that is read. The files the mod reads are a line or two
 * (HEAD, a `.git` file, the host name) or small (a git config, the macOS
 * preferences); a huge or endless one in a folder someone else made must not
 * be pulled into memory on every turn.
 */
const SMALL_FILE = 4096
const CONFIG_FILE = 512 * 1024

/** Longest machine name shown. */
const MAX_HOST = 64

/** This session's live entry; null when the mod is not tagging it. */
let me: LiveEntry | null = null

let isHeartbeat = false

/** How often the shell's folder is looked at, to follow a `!cd` you type. */
const FOLLOW_MS = 2000

/** The shell's folder when last looked at; null until the first look. */
let shellAt: string | null = null

/** True while a main-loop turn runs: a cd then is Claude's, not yours. */
let isTurn = false

/** The host and the start time never change mid-session, so they are read once. */
let fixed: { host: string; startedAt: number } | null = null

/** True once the person ran /color: the session's color is theirs, tagged or not. */
let isColorTheirs = false

/** True after a /clear took away the color you had set: there is none of yours to keep. */
let isColorGone = false

/** True from a session's end by /resume until the one it goes to is taken up. */
let isResuming = false

/** Counts the sessions that ended in this process. */
let ends = 0

/** Which system's path rules hold here; it never changes, so it is read once. */
let system: System | null = null

/**
 * The system this session's paths are on.
 *
 * @param $ the engine interface
 */
async function systemOf($: EngineInterface): Promise<System> {
  if (system === null) {
    let platform: string | undefined

    try {
      platform = (await $.session.info()).platform
    } catch {
      // An engine that does not say: the folder's spelling decides.
    }

    system = systemFrom(platform, await $.session.root())
  }

  return system
}

async function readConfig($: EngineInterface): Promise<Config> {
  return asConfig(await $.store.get(CONFIG_KEY))
}

async function save($: EngineInterface, entry: LiveEntry) {
  await $.store.set(`${LIVE_PREFIX}${entry.id}`, entry)
}

/**
 * Every other live session's entry. Stale ones (a crash, a killed terminal)
 * are put with the ended ones on the way, and remembered sessions past their
 * time are deleted.
 *
 * @param $ the engine interface
 * @param selfId this session's id, left out of the answer
 */
async function others($: EngineInterface, selfId: string): Promise<LiveEntry[]> {
  const now = await $.clock.now()
  const keys = await $.store.keys()
  const live: LiveEntry[] = []

  for (const key of keys) {
    if (key.startsWith(LIVE_PREFIX)) {
      const entry = asLive(await $.store.get(key))

      if (!entry) {
        await $.store.delete(key)
      } else if (!isAlive(entry, now)) {
        // It may be resumed yet.
        await retire($, entry, entry.at)
      } else if (entry.id !== selfId) {
        live.push(entry)
      }
    } else if (key.startsWith(SEEN_PREFIX)) {
      const seen = asSeen(await $.store.get(key))

      if (!seen || now - seen.at > SEEN_TTL_MS) {
        await $.store.delete(key)
      }
    } else if (key.startsWith('day.') && key !== dayKey(now)) {
      await $.store.delete(key)
    }
  }

  return live
}

/**
 * The machine's name: the environment first, then /etc/hostname, then the
 * macOS system configuration; empty when none has it, and the host group hides.
 *
 * @param $ the engine interface
 */
async function hostName($: EngineInterface): Promise<string> {
  const fromEnv = (await $.env.get('COMPUTERNAME')) ?? (await $.env.get('HOSTNAME'))

  // The environment can come from a project's settings, so the name is cleaned and cut like any other.
  const tidy = (name: string) => clean(name, MAX_HOST).trim()

  if (fromEnv && tidy(fromEnv)) {
    return tidy(fromEnv)
  }

  // Linux; missing or unreadable elsewhere.
  const fromFile = tidy(await readText($, '/etc/hostname', SMALL_FILE))

  if (fromFile) {
    return fromFile
  }

  // macOS keeps the name in the system configuration file.
  const plist = await readText($, '/Library/Preferences/SystemConfiguration/preferences.plist', CONFIG_FILE)

  return tidy(macHostName(plist))
}

/**
 * A git repository as its files show it: its top folder and its git folder.
 * The git folder is empty when a `.git` file named one that does not name the
 * folder back: the folder is still the project, but nothing is read from it.
 */
type Repo = { top: string; gitDir: string }

/**
 * The start of a file's text, or empty when it is missing or not a file.
 *
 * @param $ the engine interface
 * @param path the file
 * @param length the most bytes to read
 */
async function readText($: EngineInterface, path: string, length: number): Promise<string> {
  try {
    const text = await $.fs.read(path, { as: 'text', length })

    return typeof text === 'string' ? text : ''
  } catch {
    return ''
  }
}

/**
 * Where a path lands with every link followed, or empty when it leads nowhere.
 *
 * @param $ the engine interface
 * @param path the path
 */
async function landing($: EngineInterface, path: string): Promise<string> {
  try {
    return (await $.fs.stat(path, { resolve: true })).realPath ?? ''
  } catch {
    return ''
  }
}

/**
 * Whether two paths are one place: by their spelling, or else by where each
 * lands once links are followed.
 *
 * @param $ the engine interface
 * @param a a path
 * @param b another
 */
async function isSamePlace($: EngineInterface, a: string, b: string): Promise<boolean> {
  if (isSamePath(a, b, await systemOf($))) {
    return true
  }

  const landed = await landing($, a)

  return landed !== '' && landed === (await landing($, b))
}

/**
 * Whether the git folder a `.git` file names is this folder's own. Git
 * records the way back: a worktree's git folder holds a `gitdir` file with
 * the `.git` file's path, and a submodule's holds `core.worktree` in its
 * config. A folder that only claims someone else's git folder has neither
 * there and cannot write one, so it cannot put that repository's branch or
 * remote into its name.
 *
 * A git folder made with `git init --separate-git-dir` records no way back,
 * so it cannot be told from a forged claim and shows no branch either, until
 * `core.worktree` is set in it.
 *
 * @param $ the engine interface
 * @param gitDir the git folder the `.git` file named
 * @param dir the folder holding the `.git` file
 */
async function claimsBack($: EngineInterface, gitDir: string, dir: string): Promise<boolean> {
  const system = await systemOf($)
  const back = backReference(await readText($, gitDir + '/gitdir', SMALL_FILE), gitDir, system)

  if (back && (await isSamePlace($, back, dir + '/.git'))) {
    return true
  }

  const tree = workTreeFromConfig(await readText($, gitDir + '/config', CONFIG_FILE), gitDir, system)

  return tree !== '' && (await isSamePlace($, tree, dir))
}

/**
 * The git repository holding a folder, found by walking up to the nearest
 * `.git`; null outside git. Reads files only: no git program runs.
 *
 * @param $ the engine interface
 * @param folder the folder
 */
async function findRepo($: EngineInterface, folder: string): Promise<Repo | null> {
  const system = await systemOf($)
  let dir = trimEnd(folder, system)

  while (dir) {
    const dotGit = dir + '/.git'

    if (await $.fs.exists(dotGit)) {
      // A folder in a plain clone; a file pointing elsewhere in a worktree.
      const text = await readText($, dotGit, SMALL_FILE)

      if (!text) {
        return { top: dir, gitDir: dotGit }
      }

      const gitDir = gitDirFromFile(text, dir, system)

      // A `.git` file only claims a git folder. The branch and the remote are
      // read from it once that folder names this one back.
      return { top: dir, gitDir: gitDir && (await claimsBack($, gitDir, dir)) ? gitDir : '' }
    }

    const up = parentOf(dir, system)

    if (up === dir) {
      break
    }

    dir = up
  }

  return null
}

/**
 * The branch checked out, from the repository's HEAD file.
 *
 * @param $ the engine interface
 * @param repo the repository
 */
async function readBranch($: EngineInterface, repo: Repo): Promise<string> {
  return branchFromHead(await readText($, repo.gitDir + '/HEAD', SMALL_FILE))
}

/**
 * The origin remote's URL, from the repository's config file (a worktree's
 * config lives in the main repository, named by its commondir file).
 *
 * @param $ the engine interface
 * @param repo the repository
 */
async function readOrigin($: EngineInterface, repo: Repo): Promise<string> {
  const common = (await readText($, repo.gitDir + '/commondir', SMALL_FILE)).trim()
  // A commondir that should not be followed leaves the remote out.
  const shared = common ? gitPath(common, repo.gitDir, await systemOf($)) : repo.gitDir

  return shared ? originFromConfig(await readText($, shared + '/config', CONFIG_FILE)) : ''
}

/**
 * What the template is filled from, for this session right now, and the key
 * of its folder (the repository's main folder, so worktrees and subfolders
 * count as the project they belong to).
 *
 * @param $ the engine interface
 * @param n the instance number
 * @param at the folder to name it after; absent, the folder /nametag force
 *   pinned, else the folder the session started in
 * @param isAll work out every token, not only the ones the template uses
 *   (the presets preview)
 */
async function values(
  $: EngineInterface,
  n: number,
  at?: string,
  isAll = false,
): Promise<{ v: TagValues; key: string }> {
  const config = await readConfig($)
  const used = usedTokens(resolveTemplate(config.template, config.saved))
  const wants = (...tokens: Token[]) => isAll || tokens.some((t) => used.has(t))
  const root = at ?? me?.root ?? (await $.session.root())
  const repo = await $.session.repo()
  const system = await systemOf($)
  // The repository follows the shell's current folder, which moves when a
  // tool cds somewhere; only one that holds the session's own folder counts.
  const isShellRepo = repo !== null && isWithin(root, repo.root, system)
  // The session's own repository, from its files.
  const found = await findRepo($, root)
  const project = isShellRepo && repo ? repo.root : (found?.top ?? root)

  if (!fixed) {
    fixed = { host: await hostName($), startedAt: (await $.session.usage()).startedAt }
  }

  const key = folderKey(project, system)
  const branch = found?.gitDir && wants('branch') ? await readBranch($, found) : ''
  let remote = ''

  if (found?.gitDir && wants('remote')) {
    // The engine's remote is for the shell's repository; trust it only when that is this one.
    const url = repo && folderKey(repo.root, system) === key && repo.remote ? repo.remote : await readOrigin($, found)

    remote = url ? remoteSlug(url) : ''
  }

  const v: TagValues = {
    model: modelLabel(await $.session.model()),
    folder: baseName(project, system),
    dir: baseName(root, system),
    branch,
    remote,
    n,
    host: fixed.host,
    startedAt: fixed.startedAt,
    updatedAt: me?.updatedAt ?? fixed.startedAt,
    topic: me?.topic ?? '',
    codename: me?.codename ?? codenameFor(await $.session.id()),
    sigil: sigilFor(key, config.sigils),
    today: me?.today ?? 0,
  }

  return { v, key }
}

/**
 * Rewrites this session's folder key as it is written now, when an older
 * version of the mod wrote the entry: the folder did not change, so neither
 * should the number or the color. Only a number another session took meanwhile
 * is given up. The entry is changed as it stands once the key is known: a
 * /rename or the session's end may have come meanwhile.
 *
 * @param $ the engine interface
 */
async function renewKey($: EngineInterface) {
  if (!me || me.isExact) {
    return
  }

  const { id, key: before, n, root } = me
  const folder = root ?? (await $.session.root())
  const system = await systemOf($)
  // The shell may stand in another repository, so the folder's own is tried too.
  const top = folderKey((await findRepo($, folder))?.top ?? folder, system)
  const match = [(await values($, n, folder)).key, top].find((k) => oldKey(k) === before)
  // No match: the folder's project is another one by now (a worktree since removed).
  const key = match ?? (system === 'windows' ? before : top)

  if (me?.id !== id || me.key !== before) {
    return
  }

  me = { ...me, key, isExact: true }
  await save($, me)

  for (let i = 0; i < 5; i++) {
    const live = await others($, id)

    if (me?.id !== id || me.key !== key || !mustYield(me, live)) {
      break
    }

    me = { ...me, n: assign(key, live, 'off').n }
    await save($, me)
  }

  if (me?.id === id && me.n !== n) {
    await refresh($)
  }
}

/**
 * Whether the mod should leave this session alone: switched off, off for the
 * folder, or off through NAMETAG_OFF (a project's settings `env` or the shell).
 *
 * @param $ the engine interface
 * @param config the person's choices
 * @param key the folder key
 */
async function isOff($: EngineInterface, config: Config, key: string): Promise<boolean> {
  const env = (await $.env.get('NAMETAG_OFF')) ?? ''

  return (
    !config.isOn || isOffFor(config.offFolders, key) || (env !== '' && env !== '0' && env.toLowerCase() !== 'false')
  )
}

/**
 * Runs /rename and then /color (either may be left out) once nothing holds
 * the prompt, retrying while the session is still mounting or busy.
 *
 * @param $ the engine interface
 * @param title the new name, or null to leave it
 * @param color the new color, or null to leave it
 * @param delayMs the wait before the first try
 * @param tries attempts left
 * @param owner the session it is for: nothing runs once another took its place
 */
function runSoon(
  $: EngineInterface,
  title: string | null,
  color: string | null,
  delayMs = DEFER_MS,
  tries = RUN_RETRIES,
  owner = me?.id,
) {
  // Only one of the eight colors is ever handed to /color, whatever the store held.
  if (color && !isColor(color)) {
    color = null
  }

  if (!title && !color) {
    return
  }

  $.clock.after(delayMs, async () => {
    // The session is another by now.
    if (me?.id !== owner) {
      return
    }

    try {
      // A name or color you set meanwhile stays, and so does a newer one.
      if (title && me?.title === title && !me.isManual) {
        await $.command.run({ command: 'rename', args: title })
      }

      if (color && me?.id === owner && me?.color === color) {
        await $.command.run({ command: 'color', args: color })
      }
    } catch (error) {
      if (tries > 1) {
        runSoon($, title, color, RUN_RETRY_MS, tries - 1, owner)
      } else {
        $.ui.log(
          `session-nametag could not tag this session: ${error instanceof Error ? error.message : String(error)}`,
        )
      }
    }
  })
}

/**
 * Takes a number and a color for this session, writes its live entry, and
 * moves to the next number if another session starting at the same moment
 * took the same one and wins the tie.
 *
 * @param $ the engine interface
 * @param id this session's id
 * @param key the folder key
 * @param config the person's choices
 * @param keep a color to keep instead of picking one (a resume), or undefined
 * @param preferN the number to keep when it is still free (a resume)
 */
async function claim(
  $: EngineInterface,
  id: string,
  key: string,
  config: Config,
  keep?: string | null,
  preferN?: number,
): Promise<LiveEntry> {
  const now = await $.clock.now()
  let live = await others($, id)
  const picked = assign(key, live, config.color)
  const isFree = preferN !== undefined && !live.some((o) => isIn(o, key) && o.n === preferN)
  const entry: LiveEntry = {
    id,
    key,
    n: isFree ? preferN : picked.n,
    color: keep === undefined ? picked.color : keep,
    at: now,
    title: null,
    isManual: false,
    codename: codenameFor(id),
    isExact: true,
  }

  await save($, entry)

  for (let i = 0; i < 5; i++) {
    live = await others($, id)

    if (!mustYield(entry, live)) {
      break
    }

    entry.n = assign(key, live, 'off').n
    await save($, entry)
  }

  return entry
}

/**
 * Counts this session among the ones started today on this machine.
 *
 * @param $ the engine interface
 */
async function countToday($: EngineInterface): Promise<number> {
  const key = dayKey(await $.clock.now())
  const before = await $.store.get(key)
  const count = (isCount(before) ? before : 0) + 1

  await $.store.set(key, count)

  return count
}

/**
 * What the store holds of a session from before: the live entry it still has
 * when it ended without saying so (a crash), else what was kept at its end.
 *
 * @param $ the engine interface
 * @param id the session's id
 */
async function recall($: EngineInterface, id: string) {
  return asSeen(await $.store.get(`${LIVE_PREFIX}${id}`)) ?? asSeen(await $.store.get(`${SEEN_PREFIX}${id}`))
}

/**
 * Tags the session once it has started. A session with turns already in it
 * was resumed or forked: one this mod tagged before gets its number and color
 * back; any other keeps its name and color.
 *
 * @param $ the engine interface
 * @param isResumed whether the session is known to be an earlier one
 */
async function tagAtStart($: EngineInterface, isResumed = false) {
  const config = await readConfig($)
  const id = await $.session.id()
  const seen = await recall($, id)
  // One that had moved to another folder takes its number there.
  const { key } = await values($, 1, seen?.root)

  if (await isOff($, config, key)) {
    return
  }

  // A resume (a /relaunch) keeps its place in today's count; anything else takes the next one.
  const today = seen?.today ?? (await countToday($))

  if (seen) {
    me = await claim($, id, key, config, isColorTheirs ? null : seen.color, seen.n)
    me = {
      ...me,
      today,
      ...(seen.codename ? { codename: seen.codename } : {}),
      ...(seen.topic ? { topic: seen.topic } : {}),
      ...(seen.isTopicSet ? { isTopicSet: true } : {}),
      title: seen.title,
      isManual: seen.isManual,
      ...(seen.updatedAt ? { updatedAt: seen.updatedAt } : {}),
      ...(seen.root ? { root: seen.root } : {}),
    }

    const { v } = await values($, me.n)
    let title = me.isManual ? null : render(resolveTemplate(config.template, config.saved), v)
    const isRename = title !== null && title !== seen.title

    if (title && isRename) {
      const now = await $.clock.now()

      title = render(resolveTemplate(config.template, config.saved), { ...v, updatedAt: now })
      me = { ...me, title, updatedAt: now }
    }

    await save($, me)
    runSoon($, isRename ? title : null, me.color, START_DELAY_MS)

    return
  }

  if (isResumed || (await $.session.turns()) > 0) {
    // Resumed, forked, or the mod was just installed into a running session:
    // its name and color may be the person's own, and neither can be read, so
    // leave both. It still holds a number; /nametag force tags it.
    me = await claim($, id, key, config, null)
    me = { ...me, isManual: true, today }
    await save($, me)

    return
  }

  me = { ...(await claim($, id, key, config, isColorTheirs ? null : undefined)), today }

  const { v } = await values($, me.n)
  const title = render(resolveTemplate(config.template, config.saved), v)

  me = { ...me, title }
  await save($, me)
  runSoon($, title, me.color, START_DELAY_MS)
}

/**
 * Works the name out again and renames when it changed: a branch switch, a
 * /model, a new template.
 *
 * @param $ the engine interface
 */
async function refresh($: EngineInterface) {
  if (!me || me.isManual || !me.title) {
    return
  }

  const config = await readConfig($)
  const { v } = await values($, me.n)
  const title = render(resolveTemplate(config.template, config.saved), v)

  if (title === me.title) {
    return
  }

  // Something real changed: that is the moment the `updated` token shows.
  const now = await $.clock.now()
  const updated = render(resolveTemplate(config.template, config.saved), { ...v, updatedAt: now })

  me = { ...me, title: updated, updatedAt: now }
  await save($, me)
  runSoon($, updated, null)
}

/**
 * Follows a `!cd` you typed: when the shell's folder moved while no turn ran,
 * the session is named for the new folder, as /nametag force would. A cd
 * Claude runs during a turn is taken in when the turn ends and never renames.
 *
 * @param $ the engine interface
 */
async function followShell($: EngineInterface) {
  if (isTurn) {
    return
  }

  const cwd = await $.session.cwd()

  if (shellAt === null || cwd === shellAt) {
    shellAt = cwd

    return
  }

  shellAt = cwd

  if (!me || me.isManual || !me.title) {
    return
  }

  const config = await readConfig($)
  const { key } = await values($, me.n, cwd)

  if (await isOff($, config, key)) {
    return
  }

  const colorBefore = me.color

  if (me.key !== key) {
    const picked = assign(key, await others($, await $.session.id()), config.color)

    // No color of the mod's: the person set their own, and it stays.
    const isPicked = me.color ? config.color === 'auto' : isColorGone
    const color = isPicked ? picked.color : me.color

    me = { ...me, key, n: picked.n, color }
  }

  me = { ...me, root: cwd, isExact: true }
  await save($, me)
  await refresh($)

  if (me.color && me.color !== colorBefore) {
    runSoon($, null, me.color)
  }
}

/**
 * Names and colors this session now, whatever its state: /nametag force and
 * a preset change use it.
 *
 * @param $ the engine interface
 */
async function applyNow($: EngineInterface, isPin = false): Promise<string> {
  const id = await $.session.id()
  const config = await readConfig($)
  const colorBefore = me?.color ?? null

  if (isPin) {
    // /nametag force: follow the shell to wherever it is now, and keep the
    // session there; later re-checks use this folder, not the starting one.
    const here = await $.session.cwd()
    const { key } = await values($, 1, here)

    if (!me || me.key !== key) {
      const live = await others($, id)
      const picked = assign(key, live, config.color)
      const color = me?.color && config.color !== 'auto' ? me.color : picked.color

      me = me ? { ...me, key, n: picked.n, color } : await claim($, id, key, config)
    }

    me = { ...me, root: here, isExact: true }
  }

  if (!me) {
    const { key } = await values($, 1)

    me = await claim($, id, key, config, isColorTheirs && !isPin ? null : undefined)
  }

  // Only force colors over a color the person set.
  if ((isPin || isColorGone) && !me.color && config.color !== 'off') {
    me = { ...me, color: assign(me.key, await others($, id), config.color).color }
  }

  const now = await $.clock.now()
  const { v } = await values($, me.n)
  const title = render(resolveTemplate(config.template, config.saved), { ...v, updatedAt: now })

  me = { ...me, title, isManual: false, at: now, updatedAt: now }
  await save($, me)
  // A preset or template change keeps the color; only force, or a color that
  // actually changed, runs /color again.
  runSoon($, title, isPin || me.color !== colorBefore ? me.color : null)

  return title
}

/**
 * Forgets this session's live entry and remembers its number, name and color
 * for a later resume.
 *
 * @param $ the engine interface
 * @param entry the session's entry
 * @param at when it was last seen; absent, now
 */
async function retire($: EngineInterface, entry: LiveEntry, at?: number) {
  await $.store.delete(`${LIVE_PREFIX}${entry.id}`)
  await $.store.set(`${SEEN_PREFIX}${entry.id}`, {
    id: entry.id,
    n: entry.n,
    color: entry.color,
    title: entry.title,
    isManual: entry.isManual,
    at: at ?? (await $.clock.now()),
    updatedAt: entry.updatedAt,
    root: entry.root,
    topic: entry.topic,
    isTopicSet: entry.isTopicSet,
    codename: entry.codename,
    today: entry.today,
  })
}

/**
 * After a /clear the process goes on under a new id and the color is reset:
 * carry the entry over and set the name and color again.
 *
 * @param $ the engine interface
 * @param before the entry from before the clear
 */
async function afterClear($: EngineInterface, before: LiveEntry) {
  const id = await $.session.id()

  me = { ...before, id, at: await $.clock.now() }
  isColorGone = me.color === null
  await save($, me)
  runSoon($, me.isManual ? null : me.title, me.color)
  // Ended while it was being carried over: that is still to do.
  await renewKey($)
}

/**
 * The answer to a bare /nametag: this session's tag and the live sessions.
 *
 * @param $ the engine interface
 */
async function status($: EngineInterface): Promise<string> {
  const config = await readConfig($)
  const id = await $.session.id()
  const live = await others($, id)
  const system = await systemOf($)
  const template = isPreset(config.template)
    ? `preset "${config.template}"`
    : own(config.saved, config.template) !== undefined
      ? `saved "${config.template}" (${own(config.saved, config.template) ?? ''})`
      : `template ${config.template}`
  const lines = [
    me
      ? `This session: ${me.title ?? '(name left as is)'}${me.color ? `, ${me.color}` : ''}${me.isManual ? ', name kept as you set it' : ''}`
      : 'This session is not tagged. /nametag force tags it.',
    `Naming: ${template}. Color: ${config.color}.${config.isOn ? '' : ' Off for new sessions.'}${config.offFolders.length ? ` Off in ${offCount(config.offFolders)} folder(s).` : ''}`,
  ]

  if (live.length) {
    lines.push('Other live sessions:')

    for (const o of live) {
      lines.push(`  ${o.title ?? clean(baseName(o.key, system), 80)}${o.color ? ` (${o.color})` : ''}`)
    }
  }

  return lines.join('\n')
}

/**
 * An answer to /nametag. It is for the person alone: it names branches and
 * folders, which a cloned repository can choose, so it goes in no request to
 * the model.
 *
 * @param text what to show
 */
function say(text: string) {
  return { text, isTextDisplayOnly: true as const }
}

export function register(on: On) {
  on('session.start', async ($, e, next) => {
    const result = await next(e)

    if (!e.isInteractive) {
      return result
    }

    await $.command.register({
      name: COMMAND_NAME,
      description: 'Name and color this session: presets, topic, templates, force, color, off',
      argumentHint: '[preset|default|topic|template|save|force|color|sigil|off|on|presets|help]',
    })

    if (!isHeartbeat) {
      isHeartbeat = true
      $.clock.every(HEARTBEAT_MS, async () => {
        if (me) {
          const at = await $.clock.now()

          // Read again: the wait may have seen a change, or the session's end.
          if (me) {
            me = { ...me, at }
            await save($, me)
          }
        }
      })
      $.clock.every(FOLLOW_MS, () => followShell($))
    }

    // A hot reload starts the module over mid-session: pick the entry back up
    // instead of tagging again.
    const existing = asLive(await $.store.get(`${LIVE_PREFIX}${await $.session.id()}`))

    if (existing) {
      me = existing
      await renewKey($).catch(() => undefined)

      return result
    }

    $.clock.after(0, () => {
      tagAtStart($).catch((error: unknown) => {
        $.ui.log(
          `session-nametag could not tag this session: ${error instanceof Error ? error.message : String(error)}`,
        )
      })
    })

    return result
  })

  // A folder change found as a turn starts happened before it: a `!cd` you
  // typed. Then the turn is marked, so a cd Claude makes in it is not
  // followed. The prompt itself is never read.
  on('turn.start', async ($, e, next) => {
    // An agent's turn is not the session's: it may start while you are at the
    // prompt, and its end would not take the mark off again.
    if (e.agentId) {
      return next(e)
    }

    if (!isTurn) {
      await followShell($)
    }

    isTurn = true

    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)

    if (!e.agentId) {
      isTurn = false
      shellAt = await $.session.cwd()
      await refresh($)
    }

    return result
  })

  on('command.run', async ($, e, next) => {
    const isPlugin = e.origin?.kind === 'plugin'

    if (e.command === 'rename' && !isPlugin && me) {
      me = { ...me, isManual: true }
      await save($, me)
    }

    if (e.command === 'color' && !isPlugin) {
      isColorTheirs = true
      isColorGone = false

      if (me) {
        me = { ...me, color: null }
        await save($, me)
      }
    }

    if (e.command === 'model') {
      const result = await next(e)

      $.clock.after(DEFER_MS, () => {
        refresh($).catch(() => undefined)
      })

      return result
    }

    if (e.command !== COMMAND_NAME) {
      return next(e)
    }

    const parsed = parseArgs(e.args)

    switch (parsed.kind) {
      case 'show':
        return say(await status($))
      case 'help':
        return say(USAGE)
      case 'error':
        return say(parsed.text)
      case 'presets': {
        const { v } = await values($, me?.n ?? 1, undefined, true)
        const config = await readConfig($)
        const names = [...PRESET_ORDER, ...Object.keys(config.saved).sort()]
        const width = Math.max(8, ...names.map((name) => name.length))
        const lines = names.map(
          (name) =>
            `${name === config.template ? '>' : ' '} ${name.padEnd(width)} ${render(resolveTemplate(name, config.saved), v)}`,
        )
        const custom =
          isPreset(config.template) || own(config.saved, config.template) !== undefined
            ? []
            : [`> ${'(yours)'.padEnd(width)} ${render(config.template, v)}   /nametag save <name> keeps it`]

        return {
          isTextDisplayOnly: true,
          text: ['Presets for this session (> is in use; /nametag <name> picks one):', ...lines, ...custom].join('\n'),
        }
      }
      case 'preset':
      case 'template': {
        const config = await readConfig($)
        const template = parsed.kind === 'preset' ? parsed.name : parsed.template

        await $.store.set(CONFIG_KEY, { ...config, template })
        const title = await applyNow($)

        return say(`New sessions will be named like this one: ${title}`)
      }
      case 'named': {
        const config = await readConfig($)

        if (own(config.saved, parsed.name) === undefined) {
          return {
            isTextDisplayOnly: true,
            text: `No preset or saved template called "${parsed.name}". /nametag presets lists them; /nametag help lists the options.`,
          }
        }

        await $.store.set(CONFIG_KEY, { ...config, template: parsed.name })
        const title = await applyNow($)

        return say(`Using "${parsed.name}": ${title}`)
      }
      case 'save': {
        const config = await readConfig($)
        const text = parsed.template ?? resolveTemplate(config.template, config.saved)
        const isNew = own(config.saved, parsed.name) === undefined

        if (isNew && Object.keys(config.saved).length >= MAX_SAVED) {
          return say(`You have ${MAX_SAVED} saved templates already; /nametag delete <name> makes room.`)
        }

        await $.store.set(CONFIG_KEY, {
          ...config,
          saved: { ...config.saved, [parsed.name]: text },
          template: parsed.name,
        })

        if (parsed.template) {
          const title = await applyNow($)

          return say(`Saved "${parsed.name}" and using it: ${title}`)
        }

        return {
          isTextDisplayOnly: true,
          text: `${isNew ? 'Saved' : 'Updated'} "${parsed.name}": ${text}. /nametag ${parsed.name} brings it back.`,
        }
      }
      case 'topic': {
        if (!me) {
          return say('This session is not tagged. /nametag force tags it.')
        }

        if (parsed.mode === 'show') {
          return say(me.topic ? `Topic: ${me.topic}` : 'No topic yet. /nametag topic <text> sets one.')
        }

        me =
          parsed.mode === 'set'
            ? { ...me, topic: shorten(parsed.text, 40), isTopicSet: true }
            : { ...me, topic: '', isTopicSet: true }
        await save($, me)
        await refresh($)

        return say(parsed.mode === 'set' ? `Topic: ${me.topic}` : 'No topic for this session.')
      }
      case 'sigil': {
        const config = await readConfig($)
        const { key } = await values($, me?.n ?? 1)
        const sigils = withFor(config.sigils, key, parsed.emoji, await systemOf($))

        await $.store.set(CONFIG_KEY, { ...config, sigils })
        await refresh($)

        return say(`This folder's emoji: ${sigilFor(key, sigils)}`)
      }
      case 'delete': {
        const config = await readConfig($)

        if (own(config.saved, parsed.name) === undefined) {
          return say(`No saved template called "${parsed.name}".`)
        }

        const saved = { ...config.saved }
        const text = own(saved, parsed.name) ?? ''

        delete saved[parsed.name]

        // Deleting the one in use keeps its text as the template, so nothing renames.
        const template = config.template === parsed.name ? text : config.template

        await $.store.set(CONFIG_KEY, { ...config, saved, template })

        return say(`Deleted "${parsed.name}".`)
      }
      case 'apply': {
        const title = await applyNow($, true)

        return say(`Tagged: ${title}`)
      }
      case 'color': {
        const config = await readConfig($)

        await $.store.set(CONFIG_KEY, { ...config, color: parsed.color })
        isColorTheirs = false

        if (me && parsed.color !== 'off') {
          const live = await others($, me.id)
          const color = assign(me.key, live, parsed.color).color

          me = { ...me, color }
          await save($, me)
          runSoon($, null, color)

          return {
            isTextDisplayOnly: true,
            text: `Color: ${parsed.color}${color && color !== parsed.color ? ` (${color} for this session)` : ''}.`,
          }
        }

        if (me && parsed.color === 'off') {
          me = { ...me, color: null }
          await save($, me)
        }

        return say(`Color: ${parsed.color}. New sessions follow it.`)
      }
      case 'power': {
        const config = await readConfig($)

        if (parsed.isHere) {
          const { key } = await values($, 1)
          const offFolders = withPower(config.offFolders, key, parsed.isOn, await systemOf($))

          await $.store.set(CONFIG_KEY, { ...config, offFolders })

          return say(`New sessions in this folder will ${parsed.isOn ? 'be tagged again' : 'be left alone'}.`)
        }

        await $.store.set(CONFIG_KEY, { ...config, isOn: parsed.isOn })

        return {
          isTextDisplayOnly: true,
          text: parsed.isOn
            ? 'New sessions will be tagged again.'
            : 'New sessions will be left alone. /nametag on turns it back on.',
        }
      }
    }
  })
    // A failure here must never cost the person their command.
    .catch(($, e, next) => next(e))

  // A /resume goes on as another session, and no `session.start` says so. The
  // old one ends inside `next`; once it answers, the new one is in place.
  on('session.load', async ($, e, next) => {
    try {
      const result = await next(e)

      if (isResuming && isHeartbeat) {
        // It is at the prompt, in a folder of its own.
        shellAt = null
        isTurn = false
        fixed = null

        try {
          await tagAtStart($, true)
        } catch (error) {
          $.ui.log(
            `session-nametag could not tag this session: ${error instanceof Error ? error.message : String(error)}`,
          )
        }
      }

      return result
    } finally {
      isResuming = false
    }
  })

  on('session.end', async ($, e, next) => {
    const mine = ++ends

    // First, so a store that fails or is slow does not lose it.
    isResuming = e.reason === 'resume'

    // Yours went with the session.
    isColorTheirs = false
    isColorGone = false

    const result = await next(e)

    if (me) {
      const before = me

      me = null

      if (e.reason === 'clear') {
        $.clock.after(DEFER_MS, () => {
          // Unless it was left again at once: then the session is another one.
          if (mine === ends) {
            afterClear($, before).catch(() => undefined)
          }
        })
      }

      // Kept after a /clear too: a /resume can go back to it.
      await retire($, before)
    }

    return result
  })
}

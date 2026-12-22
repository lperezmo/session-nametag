/**
 * Pure helpers for the tokens beyond place and time: git files, remote,
 * codename, sigil and today's count. Nothing here takes `$`.
 */

import { clean, folderKey, hash, isAbsolute, MAX_PATH, oldKey, ownFor, slashed, type System } from './tag'

/**
 * Cuts text to a length on a word boundary, with an ellipsis when it was cut.
 *
 * @param text the text
 * @param max the most characters to keep
 */
export function shorten(text: string, max: number): string {
  const t = text.replace(/\s+/g, ' ').trim()

  if (t.length <= max) {
    return t
  }

  const cut = t.slice(0, max - 1)
  const space = cut.lastIndexOf(' ')

  // Cleaned after the cut, so half of a character is never left at the end.
  return `${clean(space > max / 2 ? cut.slice(0, space) : cut).trimEnd()}…`
}

/**
 * The branch named by a repository's HEAD file: the branch, or the short
 * commit when detached; empty when HEAD says neither.
 *
 * @param head the HEAD file's text
 */
export function branchFromHead(head: string): string {
  const text = head.trim()
  const ref = /^ref:\s*refs\/heads\/(.+)$/.exec(text)

  if (ref) {
    return (ref[1] ?? '').trim()
  }

  return /^[0-9a-f]{7,}$/i.test(text) ? text.slice(0, 7) : ''
}

/**
 * Where a `.git` file points: a worktree's or submodule's `.git` is a file
 * reading `gitdir: <path>`, relative to the folder holding it or absolute.
 * Empty when the text is not that.
 *
 * @param text the `.git` file's text
 * @param dir the folder holding the `.git` file
 * @param system the system it is on
 */
export function gitDirFromFile(text: string, dir: string, system: System): string {
  const match = /^gitdir:[ \t]*(.+)$/m.exec(text.slice(0, MAX_PATH * 2))

  return gitPath(match?.[1] ?? '', dir, system)
}

/**
 * A path with one separator style and its `.` and `..` steps folded, so two
 * spellings of one place compare equal.
 *
 * @param path an absolute path
 * @param system the system it is on
 */
export function foldPath(path: string, system: System): string {
  const parts = slashed(path, system).split('/')
  const out: string[] = []

  for (const part of parts.slice(1)) {
    if (part === '..') {
      out.pop()
    } else if (part && part !== '.') {
      out.push(part)
    }
  }

  return [parts[0] ?? '', ...out].join('/')
}

/**
 * Whether two spellings name the same place by the system's own rules, `.` and
 * `..` folded.
 *
 * @param a a path
 * @param b another
 * @param system the system both are on
 */
export function isSamePath(a: string, b: string, system: System): boolean {
  return folderKey(foldPath(a, system), system) === folderKey(foldPath(b, system), system)
}

/**
 * A path a git folder names back, resolved from that folder and folded.
 * Empty when it is not a usable path.
 *
 * @param target the path as the file gives it
 * @param gitDir the git folder, which a relative path starts from
 * @param system the system it is on
 */
function pathBack(target: string, gitDir: string, system: System): string {
  const path = target.trim()

  if (!path || path.length > MAX_PATH || clean(path) !== path) {
    return ''
  }

  return foldPath(isAbsolute(path, system) ? path : `${gitDir}/${path}`, system)
}

/**
 * The worktree `.git` file a git folder names back: git keeps its path in
 * `<main>/.git/worktrees/<name>/gitdir`, absolute or relative to that folder.
 * Empty when the text is not a usable path.
 *
 * @param text the `gitdir` file's text
 * @param gitDir the folder holding it
 * @param system the system it is on
 */
export function backReference(text: string, gitDir: string, system: System): string {
  return pathBack(text.slice(0, MAX_PATH * 2).split(/\r?\n/)[0] ?? '', gitDir, system)
}

/**
 * The working folder a git folder names back in its config: a submodule's
 * git folder holds `worktree = <path>` under `[core]`, absolute or relative
 * to the git folder, and so does any repository with `core.worktree` set.
 * Empty when the config has none.
 *
 * @param config the config file's text
 * @param gitDir the git folder holding it
 * @param system the system it is on
 */
export function workTreeFromConfig(config: string, gitDir: string, system: System): string {
  let isCore = false

  for (const raw of config.split(/\r?\n/)) {
    const line = raw.trim()

    if (line.startsWith('[')) {
      isCore = /^\[core\]$/i.test(line)
    } else if (isCore) {
      const match = /^worktree\s*=\s*(.+)$/i.exec(line)

      if (match) {
        // Git quotes a path that needs it, and doubles a backslash in one.
        const path = (match[1] ?? '').trim().replace(/^"(.*)"$/, '$1')

        return pathBack(system === 'windows' ? path : path.replace(/\\([\\"])/g, '$1'), gitDir, system)
      }
    }
  }

  return ''
}

/**
 * The network share a path is on, as `//host/share` in lower case; empty for
 * a path on this machine. `\\host\share\x` and `//host/share/x` both count,
 * and so do the `\\?\` and `\\.\` device forms.
 *
 * @param path the path
 */
export function shareOf(path: string): string {
  if (!/^[\\/]{2}/.test(path)) {
    return ''
  }

  let parts = path.split(/[\\/]+/).filter(Boolean)

  if (parts[0] === '?' || parts[0] === '.') {
    const device = parts[1] ?? ''

    // `\\?\D:\x` is a long path on this machine's own drive.
    if (/^[a-z]:$/i.test(device)) {
      return ''
    }

    // `\\?\UNC\host\share` is the share itself; any other device stands for itself.
    parts = device.toLowerCase() === 'unc' ? parts.slice(2) : ['?', ...parts.slice(1)]
  }

  return `//${parts[0] ?? ''}/${parts[1] ?? ''}`.toLowerCase()
}

/**
 * A path a git file names (a `gitdir:` line, a `commondir` file), resolved
 * against the folder it is relative to. Empty when it should not be followed:
 * the repository's files are not the person's own words, so a path with a
 * control character in it, one too long, or one on a network share the
 * repository itself is not on is refused. Opening `\\host\share` makes Windows
 * sign in to that host, which a cloned repository must not be able to ask for.
 *
 * @param target the path as the file gives it
 * @param base the folder a relative path starts from
 * @param system the system it is on
 */
export function gitPath(target: string, base: string, system: System): string {
  const path = target.trim()

  if (!path || path.length > MAX_PATH || clean(path) !== path) {
    return ''
  }

  const share = shareOf(path)

  if (share && share !== shareOf(base)) {
    return ''
  }

  return isAbsolute(path, system) ? path : base + '/' + path
}

/**
 * The `origin` remote's URL from a repository's config file; empty when it
 * has none.
 *
 * @param config the config file's text
 */
export function originFromConfig(config: string): string {
  let isOrigin = false

  for (const raw of config.split(/\r?\n/)) {
    const line = raw.trim()

    if (line.startsWith('[')) {
      isOrigin = /^\[remote\s+"origin"\]$/.test(line)
    } else if (isOrigin) {
      const match = /^url\s*=\s*(.+)$/.exec(line)

      if (match) {
        return (match[1] ?? '').trim()
      }
    }
  }

  return ''
}

/**
 * The Mac's name from its system configuration plist: LocalHostName (the
 * network name, e.g. Luiss-MacBook-Pro), else ComputerName; empty when the
 * file is missing or not XML.
 *
 * @param plist the preferences.plist text
 */
export function macHostName(plist: string): string {
  for (const name of ['LocalHostName', 'ComputerName']) {
    const match = new RegExp('<key>' + name + '</key>\\s*<string>([^<]+)</string>').exec(plist)

    if (match) {
      return (match[1] ?? '').trim()
    }
  }

  return ''
}

/**
 * A remote URL as owner/name: scp style `git@host:owner/x.git`,
 * `https://host/owner/x` and `ssh://host/a/owner/x.git` all work.
 *
 * @param url the remote's URL
 */
export function remoteSlug(url: string): string {
  const path = url
    .trim()
    // A query or fragment is no part of the name, and may hold a token.
    .replace(/[?#].*$/, '')
    .replace(/[\\/]+$/, '')
    .replace(/\.git$/, '')
    .replace(/^[a-z+]+:\/\/[^/]+\//i, '')
    .replace(/^[^@/]+@[^:]+:/, '')
  const parts = path.split(/[\\/]/).filter(Boolean)
  const slug = parts.length >= 2 ? parts.slice(-2).join('/') : (parts[0] ?? '')

  // A URL this did not take apart may still hold its `user:token@host`: show nothing.
  return /[@:]/.test(slug) ? '' : slug
}

const ADJECTIVES = [
  'amber',
  'brisk',
  'calm',
  'clever',
  'cosmic',
  'crisp',
  'daring',
  'dusty',
  'eager',
  'fancy',
  'fuzzy',
  'gentle',
  'giddy',
  'glossy',
  'golden',
  'happy',
  'hasty',
  'humble',
  'icy',
  'jolly',
  'keen',
  'lively',
  'lucky',
  'mellow',
  'mighty',
  'misty',
  'nimble',
  'noble',
  'odd',
  'plucky',
  'polite',
  'proud',
  'quick',
  'quiet',
  'rapid',
  'rusty',
  'shiny',
  'silly',
  'sleepy',
  'snappy',
  'sneaky',
  'sunny',
  'swift',
  'tidy',
  'tiny',
  'vivid',
  'witty',
  'zesty',
]

const ANIMALS = [
  'otter',
  'badger',
  'beaver',
  'bison',
  'camel',
  'crane',
  'dingo',
  'eagle',
  'ferret',
  'finch',
  'gecko',
  'heron',
  'ibis',
  'koala',
  'lemur',
  'llama',
  'lynx',
  'marmot',
  'moose',
  'newt',
  'ocelot',
  'orca',
  'owl',
  'panda',
  'pelican',
  'puffin',
  'quokka',
  'raven',
  'robin',
  'salmon',
  'seal',
  'shrew',
  'sloth',
  'squid',
  'stoat',
  'swan',
  'tapir',
  'toucan',
  'turtle',
  'walrus',
  'weasel',
  'whale',
  'wombat',
  'yak',
  'zebra',
  'magpie',
  'mole',
  'goose',
]

/**
 * Two words picked from the session id, the same every time for that id.
 *
 * @param id the session id
 */
export function codenameFor(id: string): string {
  const h = hash(id)

  return `${ADJECTIVES[h % ADJECTIVES.length] ?? 'brisk'}-${ANIMALS[Math.floor(h / ADJECTIVES.length) % ANIMALS.length] ?? 'otter'}`
}

/** Emoji a folder's hash picks from: plain, single-glyph, no flags or skin tones. */
export const SIGILS = [
  '🦀',
  '🐙',
  '🦊',
  '🐢',
  '🦉',
  '🐝',
  '🦋',
  '🐳',
  '🦜',
  '🐸',
  '🦔',
  '🐧',
  '🦦',
  '🦥',
  '🐌',
  '🦩',
  '🌵',
  '🍄',
  '🌻',
  '🌲',
  '🍀',
  '🌊',
  '🔥',
  '⚡',
  '🌙',
  '⭐',
  '🪐',
  '☄️',
  '🌈',
  '❄️',
  '🚂',
  '🚀',
  '⛵',
  '🛸',
  '🎈',
  '🎲',
  '🧩',
  '🔭',
  '🧪',
  '🧭',
  '🔧',
  '📦',
  '🗿',
  '🏔️',
  '🍉',
  '🍋',
]

/**
 * The folder's emoji: the one the person set for it, or the one its hash picks.
 *
 * @param folder the folder key
 * @param chosen emoji the person set per folder key
 */
export function sigilFor(folder: string, chosen: Readonly<Record<string, string>> = {}): string {
  return ownFor(chosen, folder) ?? SIGILS[hash('sigil:' + oldKey(folder)) % SIGILS.length] ?? '📦'
}

/**
 * The local calendar day of a moment, as the key today's count is kept under.
 *
 * @param ms epoch milliseconds
 */
export function dayKey(ms: number): string {
  const d = new Date(ms)

  return `day.${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

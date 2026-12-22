import { describe, expect, test, tier } from 'claude-code/testing'

import { backReference, gitDirFromFile, gitPath, isSamePath, sigilFor, workTreeFromConfig } from '../hooks/extras'
import {
  baseName,
  folderKey,
  isOffFor,
  offCount,
  isWithin,
  ownFor,
  parentOf,
  pickColor,
  systemFrom,
  trimEnd,
  withFor,
  withPower,
} from '../hooks/tag'

tier('user')

describe('paths per system', () => {
  test('the engine names the system; the spelling decides where it does not', () => {
    expect(systemFrom('linux', 'D:\\x')).toBe('linux')
    expect(systemFrom('wsl', '/mnt/c/x')).toBe('linux')
    expect(systemFrom('macos', '/Users/luis/x')).toBe('macos')
    expect(systemFrom('windows', '/x')).toBe('windows')
    expect(systemFrom(undefined, 'D:/Python/x')).toBe('windows')
    expect(systemFrom('unknown', '\\\\nas\\code')).toBe('windows')
    expect(systemFrom('unknown', '/home/luis/x')).toBe('linux')
  })

  test('linux tells Foo from foo, windows and macos do not', () => {
    expect(folderKey('/home/luis/Foo/', 'linux')).toBe('/home/luis/Foo')
    expect(folderKey('/Users/luis/Foo/', 'macos')).toBe('/users/luis/foo')
    expect(folderKey('D:\\Python\\Foo\\', 'windows')).toBe('d:/python/foo')
    expect(isWithin('/x/Foo/src', '/x/foo', 'linux')).toBe(false)
    expect(isWithin('/x/Foo/src', '/x/foo', 'macos')).toBe(true)
    expect(isWithin('D:\\X\\Foo\\src', 'd:/x/foo', 'windows')).toBe(true)
    expect(isSamePath('/x/Foo/.git', '/x/foo/.git', 'linux')).toBe(false)
    expect(isSamePath('/x/a/../Foo/.git', '/x/Foo/.git', 'linux')).toBe(true)
    expect(isSamePath('/x/Foo/.git', '/x/foo/.git', 'macos')).toBe(true)
  })

  test('a backslash separates folders on windows and is a letter elsewhere', () => {
    for (const system of ['linux', 'macos'] as const) {
      expect(folderKey('/x/a\\b', system)).toBe('/x/a\\b')
      expect(folderKey('/x/a\\', system)).toBe('/x/a\\')
      expect(baseName('/x/a\\b', system)).toBe('a\\b')
      expect(parentOf('/x/a\\b', system)).toBe('/x')
      expect(trimEnd('/x/a\\/', system)).toBe('/x/a\\')
      expect(isWithin('/x/a\\b', '/x/a', system)).toBe(false)
      expect(isSamePath('/x/a\\b', '/x/a/b', system)).toBe(false)
      expect(backReference('/x/a\\b/.git\n', '/g', system)).toBe('/x/a\\b/.git')
    }

    expect(baseName('D:\\a\\b', 'windows')).toBe('b')
    expect(parentOf('D:\\a\\b', 'windows')).toBe('D:\\a')
    expect(trimEnd('D:\\a\\', 'windows')).toBe('D:\\a')
    expect(isWithin('D:\\a\\b', 'D:/a', 'windows')).toBe(true)
  })

  test('off windows a git path that starts with a drive or a backslash is relative', () => {
    expect(gitDirFromFile('gitdir: D:/x/.git\n', '/home/u/y', 'linux')).toBe('/home/u/y/D:/x/.git')
    expect(gitPath('\\x', '/g', 'linux')).toBe('/g/\\x')
    expect(backReference('D:/x/.git\n', '/g', 'linux')).toBe('/g/D:/x/.git')
  })

  test('a backslash in a git config is doubled', () => {
    expect(workTreeFromConfig('[core]\n\tworktree = ../../../a\\\\b\n', '/x/.git/modules/s', 'linux')).toBe('/x/a\\b')
    expect(workTreeFromConfig('[core]\n\tworktree = "D:\\\\x\\\\b"\n', 'D:/g', 'windows')).toBe('D:/x/b')
  })

  test('a folder keeps the emoji it had, and the one set for it', () => {
    // What versions that lowercased every path picked.
    expect(sigilFor('/x/Foo')).toBe('🎲')
    expect(sigilFor('/x/Foo\\Bar')).toBe('📦')
    expect(sigilFor('/x/Foo', { '/x/foo': '🦀' })).toBe('🦀')
    expect(sigilFor('/x/Foo', { '/x/foo': '🦀', 'exact:/x/Foo': '🐙' })).toBe('🐙')
  })
  test('a setting saved under the old lowercase key is found, and a new one is the folder own', () => {
    const old = { '/x/foo': 'old' }

    expect(ownFor(old, '/x/Foo')).toBe('old')
    expect(ownFor(old, '/x/foo')).toBe('old')
    expect(ownFor({ 'd:/x/foo': 'old' }, folderKey('D:\\X\\Foo', 'windows'))).toBe('old')
    expect(ownFor({ '/x/a/b': 'old' }, '/x/a\\b')).toBe('old')

    // Set for foo alone: Foo does not see it.
    expect(ownFor(withFor({}, '/x/foo', 'new', 'linux'), '/x/Foo')).toBe(undefined)
    expect(ownFor(withFor(old, '/x/foo', 'new', 'linux'), '/x/foo')).toBe('new')
    expect(ownFor(withFor(old, '/x/foo', 'new', 'linux'), '/x/Foo')).toBe('old')
    // Taken out, nothing older shows through.
    expect(withFor(withFor(old, '/x/Foo', 'new', 'linux'), '/x/Foo', null, 'linux')).toEqual({})
    // A Mac's name with a backslash is no longer read as two folders.
    expect(ownFor(withFor({}, '/x/a/b', 'new', 'macos'), '/x/a\\b')).toBe(undefined)
    // Windows saves as it always did.
    expect(withFor({}, 'd:/x', 'new', 'windows')).toEqual({ 'd:/x': 'new' })
  })

  test('a folder switched off under the old key stays off, and comes back on', () => {
    expect(isOffFor(['/x/foo'], '/x/Foo')).toBe(true)
    // Said for Foo itself, so it stays off when foo comes back on.
    expect(withPower(['/x/foo'], '/x/Foo', false, 'linux')).toEqual(['/x/foo', 'exact:/x/Foo'])
    expect(withPower(['/x/foo', 'exact:/x/Foo'], '/x/foo', true, 'linux')).toEqual(['exact:/x/Foo'])
    expect(withPower(['/x/foo', '/y'], '/x/Foo', true, 'linux')).toEqual(['/y'])
    expect(isOffFor(withPower([], '/x/foo', false, 'linux'), '/x/Foo')).toBe(false)
    expect(isOffFor(withPower([], '/x/foo', false, 'linux'), '/x/foo')).toBe(true)
    expect(withPower([], 'd:/x', false, 'windows')).toEqual(['d:/x'])
    expect(offCount(['/x/foo', 'exact:/x/Foo', '/y'])).toBe(2)
    expect(offCount(['exact:/x/foo', 'exact:/x/Foo'])).toBe(2)
  })

  test('a folder keeps the color it had', () => {
    // What versions that lowercased every path picked.
    expect(pickColor(folderKey('/home/luis/Foo', 'linux'), [])).toBe('pink')
    expect(pickColor(folderKey('/home/luis/Foo\\Bar', 'linux'), [])).toBe('purple')
    expect(pickColor(folderKey('D:\\Python\\Foo', 'windows'), [])).toBe('orange')
  })
})

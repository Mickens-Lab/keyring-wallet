// run-integration.mjs chooses which integration suites run. A choice that silently runs fewer suites than asked
// for, or none, would leave a green job that checked nothing, so the choice is held here.
//
//   node --test packages/vrc-reference/scripts/run-integration.test.mjs
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { selectSuites } from './run-integration.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const ALL = ['b.test.ts', 'a.test.ts', 'c.test.ts']

test('with no arguments every suite runs, in name order, and jest gets nothing extra', () => {
  assert.deepEqual(selectSuites(ALL, []), {
    suites: ['a.test.ts', 'b.test.ts', 'c.test.ts'],
    excluded: [],
    jestArgs: [],
  })
})

test('--exclude leaves a named suite out and is not passed to jest; every other argument is', () => {
  assert.deepEqual(selectSuites(ALL, ['--ci', '--exclude=b.test.ts', '--verbose=false']), {
    suites: ['a.test.ts', 'c.test.ts'],
    excluded: ['b.test.ts'],
    jestArgs: ['--ci', '--verbose=false'],
  })
  assert.deepEqual(selectSuites(ALL, ['--exclude=c.test.ts', '--exclude=a.test.ts']).suites, ['b.test.ts'])
})

test('an excluded name that matches no suite is refused: a renamed suite cannot stay excluded by its old name', () => {
  assert.throws(() => selectSuites(ALL, ['--exclude=gone.test.ts']), /names no integration suite: gone\.test\.ts/)
  // Only the file name matches, never a path to it or a part of it.
  assert.throws(() => selectSuites(ALL, ['--exclude=__tests__/integration/a.test.ts']), /names no integration suite/)
  assert.throws(() => selectSuites(ALL, ['--exclude=a']), /names no integration suite/)
})

test('a selection that would run nothing is refused', () => {
  assert.throws(
    () =>
      selectSuites(
        ALL,
        ALL.map((name) => `--exclude=${name}`)
      ),
    /no integration suite is left to run/
  )
  assert.throws(() => selectSuites([], []), /no integration suite is left to run/)
})

test('--exclude without a name is refused instead of reaching jest as an unknown option', () => {
  assert.throws(() => selectSuites(ALL, ['--exclude', 'a.test.ts']), /--exclude needs a suite file name/)
})

test('the script exits 2 on a bad exclusion, before any suite starts', () => {
  // A `yarn` of the test's own, alone on PATH: if the script ever got past its check, it would start this and not
  // jest, and the call would be on record.
  const bin = mkdtempSync(path.join(tmpdir(), 'run-integration-'))
  const calls = path.join(bin, 'calls')
  writeFileSync(path.join(bin, 'yarn'), `#!/bin/sh\necho "$*" >> "${calls}"\nexit 1\n`)
  chmodSync(path.join(bin, 'yarn'), 0o755)
  const r = spawnSync(process.execPath, [path.join(here, 'run-integration.mjs'), '--exclude=gone.test.ts'], {
    encoding: 'utf8',
    env: { PATH: bin },
  })
  assert.equal(r.status, 2)
  assert.match(r.stderr, /run-integration: --exclude names no integration suite: gone\.test\.ts/)
  assert.doesNotMatch(r.stdout, /===/)
  assert.equal(existsSync(calls), false, 'the script started a suite')
})

test('the real suites are found: the directory read is not empty', () => {
  const real = readdirSync(path.join(here, '..', '__tests__', 'integration')).filter((f) => f.endsWith('.test.ts'))
  assert.ok(real.length >= 10, `only ${real.length} integration suites were found`)
  assert.equal(selectSuites(real, []).suites.length, real.length)
})

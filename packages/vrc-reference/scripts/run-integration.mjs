#!/usr/bin/env node
/**
 * Runs each integration suite in its OWN jest process.
 *
 * Why: askar-nodejs's FFI struct registry is process-global, but jest
 * re-executes modules per test file (fresh sandbox: new module registry,
 * globalThis AND process), so the second suite in any shared process dies at
 * import with "Duplicate type name 'ByteBuffer'". One process per suite is
 * the supported mode for native-FFI agents; suites were already written to
 * be independently runnable (worker-aware ports, per-suite wallets).
 *
 *   node scripts/run-integration.mjs [--exclude=<suite file>]... [jest arguments]
 *
 * --exclude=<suite file> leaves one suite out, by its file name under
 * __tests__/integration (repeatable). A name that matches no suite is an
 * error, so a renamed suite cannot stay excluded by its old name. Every other
 * argument goes to each jest run.
 */
import { execFileSync } from 'node:child_process'
import { readdirSync, realpathSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const EXCLUDE = '--exclude='

/**
 * Which suites to run, and what to pass to jest.
 * @param all  every suite file name under __tests__/integration
 * @param argv the script's arguments
 * @returns { suites, excluded, jestArgs }; throws when the arguments name a suite that does not exist, or leave none
 */
export function selectSuites(all, argv) {
  const excluded = []
  const jestArgs = []
  for (const arg of argv) {
    if (arg === '--exclude') throw new Error('--exclude needs a suite file name: --exclude=<name>.test.ts')
    if (arg.startsWith(EXCLUDE)) excluded.push(arg.slice(EXCLUDE.length))
    else jestArgs.push(arg)
  }
  const unknown = excluded.filter((name) => !all.includes(name))
  if (unknown.length > 0) {
    throw new Error(`--exclude names no integration suite: ${unknown.join(', ')}`)
  }
  const suites = all.filter((name) => !excluded.includes(name)).sort()
  // A selection that runs nothing would pass while checking nothing.
  if (suites.length === 0) throw new Error('no integration suite is left to run')
  return { suites, excluded: [...new Set(excluded)].sort(), jestArgs }
}

function main() {
  const packageRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
  const integrationDir = join(packageRoot, '__tests__', 'integration')
  const all = readdirSync(integrationDir).filter((f) => f.endsWith('.test.ts'))

  let selection
  try {
    selection = selectSuites(all, process.argv.slice(2))
  } catch (e) {
    console.error(`run-integration: ${e.message}`)
    process.exit(2)
  }
  const { suites, excluded, jestArgs } = selection

  // Stale wallets from aborted runs make agents fail to open stores
  rmSync(join(packageRoot, '.wallets'), { recursive: true, force: true })

  const failed = []
  for (const suite of suites) {
    const rel = join('__tests__', 'integration', suite)
    console.log(`\n=== ${rel} ===`)
    try {
      execFileSync('yarn', ['jest', rel, '--runInBand', ...jestArgs], {
        cwd: packageRoot,
        stdio: 'inherit',
        env: { ...process.env, TZ: process.env.TZ ?? 'GMT' },
      })
    } catch {
      failed.push(rel)
    }
  }

  console.log(`\n=== integration summary: ${suites.length - failed.length}/${suites.length} suites passed ===`)
  if (excluded.length > 0) console.log(`excluded, not run:\n  ${excluded.join('\n  ')}`)
  if (failed.length > 0) {
    console.log(`failed:\n  ${failed.join('\n  ')}`)
    process.exit(1)
  }
}

// Run only as the script itself; the test beside this file imports selectSuites without starting a run.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main()

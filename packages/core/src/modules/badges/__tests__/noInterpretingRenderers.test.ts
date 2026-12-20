import fs from 'node:fs'
import path from 'node:path'

// A badge's name, description and picture words are a community's, and reach the screens as InertText: they must be
// shown as plain text. Nothing in the badges module may import a renderer that interprets markup, a link parser, a
// web view, or Linking (which would follow a link). Screens elsewhere that show community text add their files to
// COMMUNITY_TEXT_SCREENS below.
//
// This guard was the rooms module's (rooms/__tests__/noInterpretingRenderers.test.ts, over rooms and directory) until
// those modules were removed; badges is the module left that draws community-supplied text.
const MODULES = path.resolve(__dirname, '..', '..')
// With the fewest sources it has, so a root the walk misses fails here rather than checking nothing.
const ROOTS: Array<[string, number]> = [['badges', 12]]
const COMMUNITY_TEXT_SCREENS: string[] = []
const FORBIDDEN = [
  /markdown/i,
  /render-html/i,
  /react-native-webview/,
  /react-native-hyperlink/,
  /react-native-parsed-text/,
  /react-native-autolink/,
  /\bLinking\b/,
  /dangerouslySetInnerHTML/,
]

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sourceFiles(full)
    return /\.(ts|tsx)$/.test(entry.name) ? [full] : []
  })
}

describe('community text on a badge is never interpreted', () => {
  const files = [...ROOTS.flatMap(([root]) => sourceFiles(path.join(MODULES, root))), ...COMMUNITY_TEXT_SCREENS]

  it.each(ROOTS)('finds the %s module’s sources (a guard that checked nothing would pass)', (root, fewest) => {
    expect(sourceFiles(path.join(MODULES, root)).length).toBeGreaterThanOrEqual(fewest)
  })

  it.each(files.map((f) => [path.relative(MODULES, f), f]))('%s imports no interpreting renderer', (_name, file) => {
    const imports = fs
      .readFileSync(file, 'utf8')
      .split('\n')
      .filter(
        (line) => /^\s*import\b|require\(|from\s+['"]/.test(line) || /\bLinking\b|dangerouslySetInnerHTML/.test(line)
      )
    for (const pattern of FORBIDDEN) expect(imports.filter((line) => pattern.test(line))).toEqual([])
  })
})

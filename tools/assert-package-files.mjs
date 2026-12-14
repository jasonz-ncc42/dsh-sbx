// Assert that the published tarball carries every file the bundle needs at
// runtime, so a `files` edit cannot ship a package that loads nothing.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

/** Files a working install needs: the patch row, its module, the locales, the card. */
const REQUIRED = [
  'package.json',
  'index.js',
  'cordis.patch.yml',
  'sandbox.js',
  'README.md',
  'LICENSE',
  'icon.svg',
  'locale/en.json',
  'locale/zh.json',
  'tools/preflight.mjs',
]

const manifest = JSON.parse(readFileSync('package.json', 'utf8'))
const problems = []

if (manifest.dsh?.bundle?.patch !== './cordis.patch.yml') {
  problems.push(`package.json: dsh.bundle.patch must be ./cordis.patch.yml, found ${JSON.stringify(manifest.dsh?.bundle?.patch)}`)
}
if (typeof manifest.engines?.dsh !== 'string' || manifest.engines.dsh === '') {
  problems.push('package.json: engines.dsh must declare the DSH releases this bundle supports')
}

// --ignore-scripts keeps this check from re-entering the prepack hook.
const packed = JSON.parse(execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { encoding: 'utf8' }))
const shipped = new Set((packed[0]?.files ?? []).map(file => file.path))

for (const required of REQUIRED) {
  if (!shipped.has(required)) problems.push(`tarball is missing ${required}`)
}
for (const path of shipped) {
  if (path.startsWith('node_modules/') || path.endsWith('.tgz')) problems.push(`tarball must not contain ${path}`)
}

if (problems.length > 0) {
  console.error(`dsh-sbx package check failed:\n- ${problems.join('\n- ')}`)
  process.exit(1)
}
console.log(`dsh-sbx package check passed: ${shipped.size} files, ${REQUIRED.length} required present`)

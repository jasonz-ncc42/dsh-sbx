// Assert that the published tarball carries every file the bundle needs at
// runtime, so a `files` edit cannot ship a package that loads nothing.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
/** Files a working install needs: the patch row, its compiled modules, the locales, the card. */
const REQUIRED = [
    'package.json',
    'lib/index.js',
    'lib/sandbox.js',
    'lib/sandbox-list.js',
    'lib/tools/preflight.js',
    'cordis.patch.yml',
    'README.md',
    'LICENSE',
    'icon.svg',
    'locale/en.json',
    'locale/zh.json',
];
function isRecord(value) {
    return typeof value === 'object' && value !== null;
}
function field(value, ...keys) {
    let current = value;
    for (const key of keys) {
        if (!isRecord(current))
            return undefined;
        current = current[key];
    }
    return current;
}
const manifest = JSON.parse(readFileSync('package.json', 'utf8'));
const problems = [];
if (field(manifest, 'dsh', 'bundle', 'patch') !== './cordis.patch.yml') {
    problems.push(`package.json: dsh.bundle.patch must be ./cordis.patch.yml, found ${JSON.stringify(field(manifest, 'dsh', 'bundle', 'patch'))}`);
}
const dshRange = field(manifest, 'engines', 'dsh');
if (typeof dshRange !== 'string' || dshRange === '') {
    problems.push('package.json: engines.dsh must declare the DSH releases this bundle supports');
}
// --ignore-scripts keeps this check from re-entering the prepack hook.
const rawPacked = execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { encoding: 'utf8' });
const packed = JSON.parse(rawPacked);
const shipped = new Set();
if (Array.isArray(packed)) {
    const first = packed[0];
    if (isRecord(first) && Array.isArray(first.files)) {
        for (const file of first.files) {
            if (isRecord(file) && typeof file.path === 'string')
                shipped.add(file.path);
        }
    }
}
for (const required of REQUIRED) {
    if (!shipped.has(required))
        problems.push(`tarball is missing ${required}`);
}
for (const path of shipped) {
    if (path.startsWith('node_modules/') || path.endsWith('.tgz'))
        problems.push(`tarball must not contain ${path}`);
}
if (problems.length > 0) {
    console.error(`dsh-sbx package check failed:\n- ${problems.join('\n- ')}`);
    process.exit(1);
}
console.log(`dsh-sbx package check passed: ${shipped.size} files, ${REQUIRED.length} required present`);
//# sourceMappingURL=assert-package-files.js.map
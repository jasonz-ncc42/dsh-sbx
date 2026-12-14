#!/usr/bin/env node
// Check that this machine can drive a Docker Sandbox as a DSH execution host,
// without opening a Session: sbx exists and is signed in, the generated config
// lists the sandbox, the host key is recorded, and ssh reaches the sandbox with
// the same options the execution-host transport passes.
//
//   node lib/tools/preflight.js [--sandbox <name>]
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseSandboxRows } from '../sandbox-list.js';
const HOME = process.env.DSH_HOME ?? join(homedir(), '.dsh');
const CONFIG = join(HOME, 'state', 'sbx', 'ssh_config');
const KNOWN_HOSTS = join(HOME, 'state', 'exec-host-ssh', 'known_hosts');
const SANDBOX_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const results = [];
const record = (state, name, detail) => {
    results.push({ state, name, detail });
};
const ok = (name, detail) => record('ok', name, detail);
const warn = (name, detail) => record('warn', name, detail);
const fail = (name, detail) => record('fail', name, detail);
function isRecord(value) {
    return typeof value === 'object' && value !== null;
}
function errorMessage(error) {
    return error instanceof Error ? error.message : String(error);
}
/** A buffer or string captured from a child process, as text. */
function toText(value) {
    if (typeof value === 'string')
        return value;
    if (Buffer.isBuffer(value))
        return value.toString();
    return '';
}
/** Run a command and capture its outcome instead of throwing. */
function run(command, args) {
    try {
        const stdout = execFileSync(command, args, {
            encoding: 'utf8', timeout: 60000, stdio: ['ignore', 'pipe', 'pipe'],
        });
        return { code: 0, stdout, stderr: '' };
    }
    catch (error) {
        const code = isRecord(error) && typeof error.status === 'number' ? error.status : 1;
        const rawStdout = isRecord(error) ? error.stdout : undefined;
        const rawStderr = isRecord(error) ? error.stderr : undefined;
        return {
            code,
            stdout: rawStdout === undefined || rawStdout === null ? '' : toText(rawStdout),
            stderr: rawStderr === undefined || rawStderr === null ? errorMessage(error) : toText(rawStderr),
        };
    }
}
/** The `sbx` executable, matching how the plugin resolves it. */
function findSbx() {
    if (process.env.SBX_BIN)
        return process.env.SBX_BIN;
    const finder = process.platform === 'win32' ? 'where' : 'which';
    const found = run(finder, ['sbx']);
    return found.code === 0 ? found.stdout.split(/\r?\n/).map(line => line.trim()).find(Boolean) : undefined;
}
function parseArgs(argv) {
    const index = argv.indexOf('--sandbox');
    return { sandbox: index === -1 ? undefined : argv[index + 1] };
}
function usable(row) {
    if (!SANDBOX_NAME.test(row.name))
        return false;
    return row.mount_missing !== true && row.workspace_missing !== true;
}
/** Host aliases in the generated config, in file order. */
function configuredAliases() {
    let text;
    try {
        text = readFileSync(CONFIG, 'utf8');
    }
    catch {
        return undefined;
    }
    return text.split('\n')
        .map(line => line.trim())
        .filter(line => line.startsWith('Host '))
        .map(line => line.slice(5).trim())
        .filter(Boolean);
}
function main() {
    const { sandbox } = parseArgs(process.argv.slice(2));
    const sbx = findSbx();
    if (sbx === undefined) {
        fail('sbx', 'not found on PATH. Install Docker Sandboxes, or set SBX_BIN.');
        return;
    }
    ok('sbx', sbx);
    const listing = run(sbx, ['ls', '--format', 'json']);
    if (listing.code !== 0) {
        fail('sbx ls', (listing.stderr.trim().split('\n')[0] || 'failed').slice(0, 200) + '  (run `sbx login`)');
        return;
    }
    let rows;
    try {
        const parsed = JSON.parse(listing.stdout);
        rows = parseSandboxRows(parsed);
    }
    catch (error) {
        fail('sbx ls', `unreadable JSON: ${errorMessage(error)}`);
        return;
    }
    const exposed = rows.filter(usable);
    const skipped = rows.filter(row => !usable(row));
    const wanted = sandbox === undefined ? exposed : exposed.filter(row => row.name === sandbox);
    if (wanted.length === 0) {
        if (sandbox !== undefined)
            fail('sandbox', `"${sandbox}" is not a usable sandbox on this machine`);
        else
            fail('sandbox', 'no usable sandbox. Create one with `sbx create --name <name> shell`.');
        return;
    }
    ok('sandboxes', `${exposed.length} usable${skipped.length > 0 ? `, ${skipped.length} skipped (missing workspace or mount)` : ''}: ${exposed.map(row => row.name).join(', ')}`);
    const aliases = configuredAliases();
    if (aliases === undefined) {
        fail('ssh config', `${CONFIG} is missing. Start DSH once so the bundle writes it, then run this again.`);
        return;
    }
    for (const row of wanted) {
        const alias = `${row.name}.sbx`;
        if (aliases.includes(alias))
            ok('ssh config', `Host ${alias} present`);
        else
            fail('ssh config', `Host ${alias} missing (config lists: ${aliases.join(', ') || 'nothing'})`);
    }
    for (const row of wanted) {
        const alias = `${row.name}.sbx`;
        const found = existsSync(KNOWN_HOSTS) ? run('ssh-keygen', ['-F', alias, '-f', KNOWN_HOSTS]) : { code: 1, stdout: '' };
        if (found.code === 0 && found.stdout.trim() !== '')
            ok('host key', `${alias} recorded in ${KNOWN_HOSTS}`);
        else
            warn('host key', `${alias} not recorded yet. The bundle records it once the sandbox runs with trust: running, or on its next refresh.`);
    }
    for (const row of wanted) {
        const alias = `${row.name}.sbx`;
        if (row.status !== 'running')
            warn('sandbox state', `${row.name} is ${row.status}. The first connection boots it, which can take a while.`);
        const probe = run('ssh', [
            '-F', CONFIG, '-T',
            '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
            '-o', `UserKnownHostsFile=${KNOWN_HOSTS} /dev/null`, '-o', 'ConnectTimeout=20',
            '--', alias,
            'uname -s; uname -m; id -un; pwd; command -v node || echo node-missing; command -v bwrap || echo bwrap-missing; '
                + 'ls "$HOME/.cache/dsh/daemon/daemon-1.js" 2>/dev/null || echo daemon-not-installed',
        ]);
        if (probe.code !== 0) {
            const reason = probe.stderr.trim().split('\n')[0] || `exit ${probe.code}`;
            fail('ssh', `${alias}: ${reason.slice(0, 200)}`);
            continue;
        }
        const [system = '', machine = '', user = '', cwd = '', node = '', bwrap = '', daemon = ''] = probe.stdout.trim().split('\n').map(line => line.trim());
        ok('ssh', `${alias}: ${system} ${machine}, user ${user}, cwd ${cwd}`);
        if (node === 'node-missing')
            warn('node', 'not on PATH in the sandbox. The transport provisions Node 24, which needs nodejs.org:443.');
        else
            ok('node', node);
        if (bwrap === 'bwrap-missing')
            warn('bwrap', 'missing. Confined remote commands will be refused with SANDBOX_UNAVAILABLE.');
        else
            ok('bwrap', bwrap);
        if (daemon === 'daemon-not-installed')
            warn('transport', 'no daemon in the sandbox yet: no Session has connected to this Host.');
        else
            ok('transport', `daemon installed at ${daemon}`);
    }
}
try {
    main();
}
catch (error) {
    fail('preflight', errorMessage(error));
}
const labels = { ok: '  ok  ', warn: ' warn ', fail: ' FAIL ' };
for (const result of results)
    console.log(`${labels[result.state]}  ${result.name}: ${result.detail}`);
const failed = results.filter(result => result.state === 'fail').length;
const warned = results.filter(result => result.state === 'warn').length;
console.log(`\n${results.length - failed - warned} ok, ${warned} warning${warned === 1 ? '' : 's'}, ${failed} failure${failed === 1 ? '' : 's'}`);
process.exit(failed > 0 ? 1 : 0);
//# sourceMappingURL=preflight.js.map
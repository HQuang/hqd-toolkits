'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const cli = path.resolve(__dirname, '../bin/hqd-toolkits.js');

// The docker stub records each call as one tab-separated line and answers from
// fixture files: for "docker a b c" it looks for fixtures/<a_b_c>.out, then
// <a_b>.out, then <a>.out (and a matching .exit file for the exit status).
// Keys are cut to 200 characters to stay under the filename length limit.
const DOCKER_STUB = `#!/usr/bin/env bash
{ printf 'docker'; for a in "$@"; do printf '\\t%s' "$a"; done; printf '\\n'; } >> "$SIM_TEST_LOG"
if [[ "\${1:-}" == run && -n "\${VNC_PASSWORD:-}" ]]; then printf '%s' "$VNC_PASSWORD" > "$SIM_TEST_LOG.vnc"; fi
if [[ "\${SIM_DOCKER_REQUIRE_SUDO:-0}" == 1 && -z "\${SIM_VIA_SUDO:-}" ]]; then
  echo "permission denied while trying to connect to the Docker daemon socket" >&2
  exit 1
fi
args=("$@")
for ((n = \${#args[@]}; n > 0; n--)); do
  key="\${args[*]:0:n}"
  key="\${key//[^A-Za-z0-9._=-]/_}"; key="\${key:0:200}"
  if [[ -e "$SIM_FIXTURES/$key.out" || -e "$SIM_FIXTURES/$key.exit" ]]; then
    [[ -e "$SIM_FIXTURES/$key.out" ]] && cat "$SIM_FIXTURES/$key.out"
    [[ -e "$SIM_FIXTURES/$key.exit" ]] && exit "$(cat "$SIM_FIXTURES/$key.exit")"
    exit 0
  fi
done
exit 0
`;

const SS_STUB = `#!/usr/bin/env bash
port="\${@: -1}"; port="\${port##*:}"
[[ -e "$SIM_FIXTURES/ss-$port.out" ]] && cat "$SIM_FIXTURES/ss-$port.out"
exit 0
`;

const SUDO_STUB = `#!/usr/bin/env bash
{ printf 'sudo'; for a in "$@"; do printf '\\t%s' "$a"; done; printf '\\n'; } >> "$SIM_TEST_LOG"
while [[ "\${1:-}" == -* ]]; do shift; done
SIM_VIA_SUDO=1 exec "$@"
`;

// Real tools the CLI needs, linked into a private directory so host binaries
// such as adb or kvm-ok on the developer machine never leak into a test.
const SYSTEM_TOOLS = ['bash', 'sh', 'env', 'cat', 'sed', 'grep', 'awk', 'sort', 'head', 'tail', 'tr', 'cut', 'mkdir',
  'mktemp', 'chmod', 'mv', 'rm', 'rmdir', 'cp', 'tee', 'ls', 'dirname', 'basename', 'touch', 'wc', 'sleep'];

function linkSystemTools(dir) {
  fs.mkdirSync(dir);
  for (const tool of SYSTEM_TOOLS) {
    const found = spawnSync('bash', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).stdout.trim();
    if (found.startsWith('/')) fs.symlinkSync(found, path.join(dir, tool));
  }
}

function writeExec(file, body) {
  fs.writeFileSync(file, body, { mode: 0o755 });
}

function makeSandbox(t, { os: osName = 'Linux' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hqd-sim-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'bin');
  const fixtures = path.join(dir, 'fixtures');
  const log = path.join(dir, 'calls');
  const sys = path.join(dir, 'sys');
  fs.mkdirSync(bin);
  fs.mkdirSync(fixtures);
  linkSystemTools(sys);
  fs.writeFileSync(log, '');
  writeExec(path.join(bin, 'docker'), DOCKER_STUB);
  writeExec(path.join(bin, 'sudo'), SUDO_STUB);
  writeExec(path.join(bin, 'ss'), SS_STUB);
  const kvm = path.join(dir, 'kvm');
  fs.writeFileSync(kvm, '');
  const meminfo = path.join(dir, 'meminfo');
  fs.writeFileSync(meminfo, 'MemAvailable:   16000000 kB\n');
  writeExec(path.join(bin, 'uname'), `#!/bin/sh\n[ "$1" = -s ] && echo ${osName} || echo test-kernel\n`);
  const env = {
    HOME: dir,
    HQD_HOME: path.join(dir, 'hqd'),
    PATH: `${bin}:${sys}`,
    SIM_TEST_LOG: log,
    SIM_FIXTURES: fixtures,
    LANG: 'C.UTF-8',
    SIM_KVM_DEVICE: kvm,
    SIM_MEMINFO: meminfo,
  };
  const fixture = (key, out, exit) => {
    const name = key.replace(/[^A-Za-z0-9._=-]/g, '_').slice(0, 200);
    if (out !== undefined) fs.writeFileSync(path.join(fixtures, `${name}.out`), out);
    if (exit !== undefined) fs.writeFileSync(path.join(fixtures, `${name}.exit`), String(exit));
  };
  const run = (args, { input = '', env: extra = {} } = {}) =>
    spawnSync(process.execPath, [cli, 'simulator', ...args], {
      env: { ...env, ...extra },
      input,
      encoding: 'utf8',
      timeout: 10000,
    });
  const calls = () => fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((line) => line.split('\t'));
  const vncPassword = () => (fs.existsSync(`${log}.vnc`) ? fs.readFileSync(`${log}.vnc`, 'utf8') : null);
  return { dir, bin, env, fixture, run, calls, vncPassword, kvm, meminfo, writeExec: (name, body) => writeExec(path.join(bin, name), body) };
}

test('simulator help lists every subcommand and option', (t) => {
  const sb = makeSandbox(t);
  const help = sb.run(['--help']);
  assert.equal(help.status, 0, help.stderr);
  for (const sub of ['install', 'uninstall', 'status', 'doctor', 'device_list', 'start', 'stop', 'restart', 'refresh', 'logs', 'install_app', 'remove']) {
    assert.match(help.stdout, new RegExp(`^  ${sub}\\b`, 'm'), sub);
  }
  for (const flag of ['--device', '--playstore', '--persist', '--port', '--adb-port', '--password', '--lan', '--pause', '--follow', '--tail', '--emulator', '--yes', '--remove-docker']) {
    assert.ok(help.stdout.includes(flag), flag);
  }
  assert.ok(!help.stdout.includes('--gpu'));
  assert.ok(!help.stdout.includes('--platform'));
  assert.equal(sb.run([]).stdout, help.stdout);
  assert.equal(sb.run(['-h']).stdout, help.stdout);

  const top = spawnSync(process.execPath, [cli, '--help'], { env: sb.env, encoding: 'utf8' });
  assert.match(top.stdout, /simulator\s+Chạy emulator Android qua Docker/);
});

test('simulator device_list prints twelve devices with default ports', (t) => {
  const sb = makeSandbox(t);
  fs.rmSync(path.join(sb.bin, 'docker'));
  const list = sb.run(['device_list']);
  assert.equal(list.status, 0, list.stderr);
  const rows = list.stdout.split('\n').filter((line) => line.startsWith('  '));
  assert.equal(rows.length, 12);
  assert.match(list.stdout, /^Phone:$/m);
  assert.match(list.stdout, /^Tablet:$/m);
  assert.match(list.stdout, /Samsung Galaxy S10\s+noVNC 6080\s+adb 5600\s+\(mặc định\)/);
  assert.match(list.stdout, /Samsung Galaxy S9\s+noVNC 6081\s+adb 5601\s*$/m);
  assert.match(list.stdout, /Pixel C\s+noVNC 6091\s+adb 5611/);
  assert.ok(!list.stdout.includes('[đang chạy]'));
});

test('simulator device_list marks running devices', (t) => {
  const sb = makeSandbox(t);
  sb.fixture('ps --filter label=hqd.simulator=1 --filter status=running --format {{.Label "hqd.simulator.device"}}', 'Pixel C\n');
  const list = sb.run(['device_list']);
  assert.equal(list.status, 0, list.stderr);
  assert.match(list.stdout, /Pixel C\s+noVNC 6091\s+adb 5611\s+\[đang chạy\]/);
  assert.doesNotMatch(list.stdout, /Galaxy S10.*\[đang chạy\]/);
});

test('simulator rejects unknown subcommands and invalid flags', (t) => {
  const sb = makeSandbox(t);
  const cases = [
    ['bogus'],
    ['start', '--port', 'abc'],
    ['start', '--port', '70000'],
    ['start', '--port', '0'],
    ['start', '--adb-port', '-1'],
    ['start', '--device'],
    ['start', 'extra'],
    ['start', '--gpu', 'nvidia'],
    ['start', '--platform', 'ios'],
    ['stop', '--persist'],
    ['logs', '--tail', 'x'],
    ['device_list', '--device', 'Pixel C'],
  ];
  for (const args of cases) {
    const result = sb.run(args);
    assert.equal(result.status, 1, `${args.join(' ')}: ${result.stdout}`);
    assert.notEqual(result.stderr, '', args.join(' '));
  }
  assert.deepEqual(sb.calls(), []);
});

test('simulator refuses to run on non-Linux hosts', (t) => {
  const sb = makeSandbox(t, { os: 'Darwin' });
  const start = sb.run(['start']);
  assert.equal(start.status, 1);
  assert.match(start.stderr, /chỉ hỗ trợ Linux/);
  assert.deepEqual(sb.calls(), []);
  assert.equal(sb.run(['device_list']).status, 0);
});

test('simulator uses sudo docker when the daemon denies the current user', (t) => {
  const sb = makeSandbox(t);
  sb.fixture('ps --filter label=hqd.simulator=1 --filter status=running --format {{.Label "hqd.simulator.device"}}', 'Samsung Galaxy S10\n');
  const list = sb.run(['device_list'], { env: { SIM_DOCKER_REQUIRE_SUDO: '1' } });
  assert.equal(list.status, 0, list.stderr);
  assert.match(list.stdout, /Samsung Galaxy S10.*\[đang chạy\]/);
  const sudoCalls = sb.calls().filter((call) => call[0] === 'sudo');
  assert.ok(sudoCalls.some((call) => call.includes('ps')), JSON.stringify(sb.calls()));
});

const INSPECT_FORMAT = '{{.State.Status}}|{{.Image}}|{{index .Config.Labels "hqd.simulator.device"}}|{{index .Config.Labels "hqd.simulator.playstore"}}|{{index .Config.Labels "hqd.simulator.persist"}}|{{index .Config.Labels "hqd.simulator.port"}}|{{index .Config.Labels "hqd.simulator.adb_port"}}|{{index .Config.Labels "hqd.simulator.lan"}}|{{index .Config.Labels "hqd.simulator.instance"}}';
const ENV_FORMAT = '{{range .Config.Env}}{{println .}}{{end}}';
const DEVICES = ['Samsung Galaxy S10', 'Samsung Galaxy S9', 'Samsung Galaxy S8', 'Samsung Galaxy S7 Edge', 'Samsung Galaxy S7', 'Samsung Galaxy S6', 'Nexus 4', 'Nexus 5', 'Nexus One', 'Nexus S', 'Nexus 7', 'Pixel C'];
const containerOf = (device, instance = 1) =>
  `hqd-sim-${device.toLowerCase().replace(/[^a-z0-9]+/g, '-')}${instance > 1 ? `-${instance}` : ''}`;

// Registers existing containers: the container list and one inspect answer per device.
function devices(sb, specs) {
  sb.fixture('ps -a --filter label=hqd.simulator=1', specs.map((s) => containerOf(s.device, s.instance)).join('\n') + '\n');
  for (const s of specs) {
    const i = DEVICES.indexOf(s.device);
    const n = s.instance ?? 1;
    const line = [s.state ?? 'running', s.image ?? 'sha256:current', s.device, s.playstore ?? 0, s.persist ?? 0,
      s.port ?? 6080 + i + 100 * (n - 1), s.adb ?? 5600 + i + 100 * (n - 1), s.lan ?? 0, n].join('|');
    sb.fixture(`inspect ${containerOf(s.device, s.instance)} --format ${INSPECT_FORMAT}`, `${line}\n`);
  }
}

const dockerCalls = (sb, sub) => sb.calls().filter((c) => c[0] === 'docker' && c[1] === sub);
const runCall = (sb) => dockerCalls(sb, 'run')[0];
const pairs = (call, flag) => call.flatMap((v, i) => (v === flag ? [call[i + 1]] : []));

test('simulator start publishes default ports, labels and image', (t) => {
  const sb = makeSandbox(t);
  const start = sb.run(['start']);
  assert.equal(start.status, 0, start.stderr);
  const call = runCall(sb);
  assert.ok(call, JSON.stringify(sb.calls()));
  assert.deepEqual(call.slice(1, 5), ['run', '-d', '--name', 'hqd-sim-samsung-galaxy-s10']);
  assert.deepEqual(pairs(call, '--label'), [
    'hqd.simulator=1', 'hqd.simulator.device=Samsung Galaxy S10', 'hqd.simulator.playstore=0',
    'hqd.simulator.persist=0', 'hqd.simulator.port=6080', 'hqd.simulator.adb_port=5600', 'hqd.simulator.lan=0',
    'hqd.simulator.instance=1',
  ]);
  assert.deepEqual(pairs(call, '-p'), ['127.0.0.1:6080:6080', '127.0.0.1:5600:5555']);
  assert.deepEqual(pairs(call, '--device'), ['/dev/kvm']);
  assert.deepEqual(pairs(call, '-e'), ['EMULATOR_DEVICE=Samsung Galaxy S10', 'WEB_VNC=true']);
  assert.ok(!call.includes('-v'));
  assert.equal(call.at(-1), 'budtmo/docker-android:emulator_14.0');
  assert.deepEqual(dockerCalls(sb, 'pull')[0].slice(2), ['budtmo/docker-android:emulator_14.0']);
  assert.match(start.stdout, /http:\/\/127\.0\.0\.1:6080/);
  assert.match(start.stdout, /adb connect 127\.0\.0\.1:5600/);
});

test('simulator start derives ports from the device position and honours overrides', (t) => {
  const sb = makeSandbox(t);
  assert.equal(sb.run(['start', '--device', 'samsung galaxy s9']).status, 0);
  assert.deepEqual(pairs(runCall(sb), '-p'), ['127.0.0.1:6081:6080', '127.0.0.1:5601:5555']);
  assert.equal(runCall(sb)[4], 'hqd-sim-samsung-galaxy-s9');
  const sb2 = makeSandbox(t);
  assert.equal(sb2.run(['start', '--device', 'Pixel C', '--port', '7000', '--adb-port', '7001']).status, 0);
  assert.deepEqual(pairs(runCall(sb2), '-p'), ['127.0.0.1:7000:6080', '127.0.0.1:7001:5555']);
  const unknown = makeSandbox(t).run(['start', '--device', 'iPhone 15']);
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /device_list/);
});

test('simulator start uses the playstore image and a persist volume when requested', (t) => {
  const sb = makeSandbox(t);
  const start = sb.run(['start', '--device', 'Nexus 5', '--playstore', '--persist']);
  assert.equal(start.status, 0, start.stderr);
  const call = runCall(sb);
  assert.equal(call.at(-1), 'budtmo/docker-android:emulator_playstore_14.0');
  assert.deepEqual(pairs(call, '-v'), ['hqd-sim-nexus-5:/home/androidusr']);
  assert.ok(pairs(call, '--label').includes('hqd.simulator.persist=1'));
  assert.ok(pairs(call, '--label').includes('hqd.simulator.playstore=1'));
});

test('simulator start refuses LAN access without a password', (t) => {
  const sb = makeSandbox(t);
  const start = sb.run(['start', '--lan']);
  assert.equal(start.status, 1);
  assert.match(start.stderr, /--lan cần mật khẩu/);
  assert.deepEqual(sb.calls(), []);
});

test('simulator start binds only noVNC to all interfaces in LAN mode', (t) => {
  const sb = makeSandbox(t);
  const start = sb.run(['start', '--lan', '--password', 's3cret']);
  assert.equal(start.status, 0, start.stderr);
  const call = runCall(sb);
  assert.deepEqual(pairs(call, '-p'), ['0.0.0.0:6080:6080', '127.0.0.1:5600:5555']);
  assert.ok(pairs(call, '-e').includes('VNC_PASSWORD'));
  assert.ok(!sb.calls().flat().some((arg) => arg.includes('s3cret')));
  assert.equal(sb.vncPassword(), 's3cret');
  assert.ok(pairs(call, '--label').includes('hqd.simulator.lan=1'));

  const fromEnv = makeSandbox(t);
  const viaEnv = fromEnv.run(['start', '--lan'], { env: { HQD_SIM_VNC_PASSWORD: 'envpw' } });
  assert.equal(viaEnv.status, 0, viaEnv.stderr);
  assert.equal(fromEnv.vncPassword(), 'envpw');
});

test('simulator start passes the password through sudo without putting it in argv', (t) => {
  const sb = makeSandbox(t);
  const start = sb.run(['start', '--password', 'pw1'], { env: { SIM_DOCKER_REQUIRE_SUDO: '1' } });
  assert.equal(start.status, 0, start.stderr);
  const sudoRun = sb.calls().find((c) => c[0] === 'sudo' && c.includes('run'));
  assert.ok(sudoRun.includes('--preserve-env=VNC_PASSWORD'), JSON.stringify(sudoRun));
  assert.equal(sb.vncPassword(), 'pw1');
  assert.ok(!sb.calls().flat().includes('pw1'));
});

test('simulator start reports the port owner and creates no container', (t) => {
  const sb = makeSandbox(t);
  sb.fixture('ss-6080', 'LISTEN 0 4096 127.0.0.1:6080 0.0.0.0:* users:(("python3",pid=4242,fd=3))\n');
  const start = sb.run(['start']);
  assert.equal(start.status, 1);
  assert.match(start.stderr, /Cổng 6080 đang bị chiếm bởi python3 \(PID 4242\)/);
  assert.equal(runCall(sb), undefined);

  const taken = makeSandbox(t);
  taken.fixture('ps -a --filter label=hqd.simulator.adb_port=5600', 'hqd-sim-pixel-c\n');
  const clash = taken.run(['start']);
  assert.equal(clash.status, 1);
  assert.match(clash.stderr, /Cổng 5600 đã được thiết bị hqd-sim-pixel-c dùng/);
  assert.equal(runCall(taken), undefined);
});

test('simulator start requires /dev/kvm', (t) => {
  const sb = makeSandbox(t);
  fs.rmSync(sb.kvm);
  const start = sb.run(['start']);
  assert.equal(start.status, 1);
  assert.match(start.stderr, /simulator install/);
  assert.deepEqual(sb.calls(), []);
});

test('simulator start unpauses, restarts or recreates existing containers', (t) => {
  const running = makeSandbox(t);
  devices(running, [{ device: 'Samsung Galaxy S10', state: 'running' }]);
  const r = running.run(['start']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /đang chạy/);
  assert.equal(runCall(running), undefined);
  assert.equal(dockerCalls(running, 'pull').length, 0);

  const paused = makeSandbox(t);
  devices(paused, [{ device: 'Samsung Galaxy S10', state: 'paused' }]);
  assert.equal(paused.run(['start']).status, 0);
  assert.deepEqual(dockerCalls(paused, 'unpause')[0].slice(2), ['hqd-sim-samsung-galaxy-s10']);

  const exited = makeSandbox(t);
  devices(exited, [{ device: 'Samsung Galaxy S10', state: 'exited' }]);
  assert.equal(exited.run(['start']).status, 0);
  assert.deepEqual(dockerCalls(exited, 'start')[0].slice(2), ['hqd-sim-samsung-galaxy-s10']);
  assert.equal(runCall(exited), undefined);

  const changed = makeSandbox(t);
  devices(changed, [{ device: 'Samsung Galaxy S10', state: 'exited' }]);
  const c = changed.run(['start', '--playstore']);
  assert.equal(c.status, 0, c.stderr);
  assert.match(c.stderr, /dữ liệu thiết bị cũ sẽ mất/);
  assert.deepEqual(dockerCalls(changed, 'rm')[0].slice(2), ['-f', 'hqd-sim-samsung-galaxy-s10']);
  assert.equal(runCall(changed).at(-1), 'budtmo/docker-android:emulator_playstore_14.0');
});

test('simulator start falls back to a local image when pull fails', (t) => {
  const sb = makeSandbox(t);
  sb.fixture('pull', 'network down\n', 1);
  const start = sb.run(['start']);
  assert.equal(start.status, 0, start.stderr);
  assert.match(start.stderr, /dùng bản có sẵn/);
  assert.ok(runCall(sb));

  const missing = makeSandbox(t);
  missing.fixture('pull', '', 1);
  missing.fixture('image inspect', '', 1);
  const fail = missing.run(['start']);
  assert.equal(fail.status, 1);
  assert.match(fail.stderr, /Không tải được image/);
  assert.equal(runCall(missing), undefined);
});

test('simulator picks the only device automatically and uses --device', (t) => {
  const sb = makeSandbox(t);
  devices(sb, [{ device: 'Pixel C', state: 'running' }]);
  assert.equal(sb.run(['stop']).status, 0);
  assert.deepEqual(dockerCalls(sb, 'stop')[0].slice(2), ['hqd-sim-pixel-c']);

  const many = makeSandbox(t);
  devices(many, [{ device: 'Samsung Galaxy S10', state: 'running' }, { device: 'Pixel C', state: 'exited' }]);
  const r = many.run(['restart', '--device', 'Samsung Galaxy S10']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(dockerCalls(many, 'restart')[0].slice(2), ['hqd-sim-samsung-galaxy-s10']);
  const notCreated = many.run(['stop', '--device', 'Nexus 4']);
  assert.equal(notCreated.status, 1);
  assert.match(notCreated.stderr, /chưa được tạo/);
});

test('simulator requires --device without a TTY when several devices exist', (t) => {
  const sb = makeSandbox(t);
  devices(sb, [{ device: 'Samsung Galaxy S10', state: 'running' }, { device: 'Pixel C', state: 'exited' }]);
  const stop = sb.run(['stop']);
  assert.equal(stop.status, 1);
  assert.match(stop.stderr, /--device/);
  assert.match(stop.stderr, /Samsung Galaxy S10 \(running, noVNC 6080, adb 5600\)/);
  assert.match(stop.stderr, /Pixel C \(exited, noVNC 6091, adb 5611\)/);
  assert.equal(dockerCalls(sb, 'stop').length, 0);
  const none = makeSandbox(t);
  const empty = none.run(['logs']);
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /Chưa có thiết bị nào/);
});

test('simulator picker lists every device with its state on a TTY', (t) => {
  const scriptBin = spawnSync('bash', ['-c', 'command -v script'], { encoding: 'utf8' }).stdout.trim();
  if (!scriptBin || spawnSync(scriptBin, ['--version']).status !== 0) return t.skip('util-linux script is not available');
  const sb = makeSandbox(t);
  devices(sb, [{ device: 'Samsung Galaxy S10', state: 'running' }, { device: 'Pixel C', state: 'exited' }]);
  const quote = (s) => `'${s.replace(/'/g, `'\\''`)}'`;
  const cmd = [process.execPath, cli, 'simulator', 'logs'].map(quote).join(' ');
  const result = spawnSync(scriptBin, ['-qec', cmd, '/dev/null'], { env: { ...sb.env, SHELL: '/bin/sh' }, input: '2\n', encoding: 'utf8', timeout: 10000 });
  assert.equal(result.status, 0, result.stdout);
  assert.match(result.stdout, /1\) Pixel C \(exited, noVNC 6091, adb 5611\)/);
  assert.match(result.stdout, /2\) Samsung Galaxy S10 \(running, noVNC 6080, adb 5600\)/);
  assert.deepEqual(dockerCalls(sb, 'logs')[0].slice(2), ['--tail', '200', 'hqd-sim-samsung-galaxy-s10']);
});

test('simulator stop and pause call the matching docker commands', (t) => {
  const sb = makeSandbox(t);
  devices(sb, [{ device: 'Pixel C', state: 'running' }]);
  const pause = sb.run(['stop', '--pause']);
  assert.equal(pause.status, 0, pause.stderr);
  assert.match(pause.stdout, /giữ RAM/);
  assert.deepEqual(dockerCalls(sb, 'pause')[0].slice(2), ['hqd-sim-pixel-c']);

  const stopped = makeSandbox(t);
  devices(stopped, [{ device: 'Pixel C', state: 'exited' }]);
  const again = stopped.run(['stop']);
  assert.equal(again.status, 0);
  assert.match(again.stdout, /đã dừng/);
  assert.equal(dockerCalls(stopped, 'stop').length, 0);
  assert.equal(stopped.run(['stop', '--pause']).status, 1);
});

test('simulator restart warns about data loss and refuses a stopped device', (t) => {
  const sb = makeSandbox(t);
  devices(sb, [{ device: 'Pixel C', state: 'running', persist: 0 }]);
  const restart = sb.run(['restart']);
  assert.equal(restart.status, 0, restart.stderr);
  assert.match(restart.stderr, /dữ liệu sẽ mất/);

  const persisted = makeSandbox(t);
  devices(persisted, [{ device: 'Pixel C', state: 'running', persist: 1 }]);
  assert.doesNotMatch(persisted.run(['restart']).stderr, /dữ liệu sẽ mất/);

  const stopped = makeSandbox(t);
  devices(stopped, [{ device: 'Pixel C', state: 'exited' }]);
  const refused = stopped.run(['restart']);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /simulator start --device "Pixel C"/);
  assert.equal(dockerCalls(stopped, 'restart').length, 0);
});

test('simulator refresh recreates the device from its labels and keeps the password', (t) => {
  const sb = makeSandbox(t);
  devices(sb, [{ device: 'Nexus 7', state: 'running', persist: 1, playstore: 1, port: 7100, adb: 7101, lan: 1 }]);
  sb.fixture(`inspect hqd-sim-nexus-7 --format ${ENV_FORMAT}`, 'PATH=/usr/bin\nVNC_PASSWORD=keepme\n');
  const refresh = sb.run(['refresh', '-y']);
  assert.equal(refresh.status, 0, refresh.stderr);
  const order = sb.calls().filter((c) => c[0] === 'docker').map((c) => c[1]);
  assert.ok(order.indexOf('pull') < order.indexOf('rm'));
  assert.ok(order.indexOf('rm') < order.indexOf('run'));
  assert.deepEqual(dockerCalls(sb, 'volume').map((c) => c.slice(2)), [['inspect', 'hqd-sim-nexus-7'], ['rm', 'hqd-sim-nexus-7']]);
  const call = runCall(sb);
  assert.deepEqual(pairs(call, '-p'), ['0.0.0.0:7100:6080', '127.0.0.1:7101:5555']);
  assert.deepEqual(pairs(call, '-v'), ['hqd-sim-nexus-7:/home/androidusr']);
  assert.equal(call.at(-1), 'budtmo/docker-android:emulator_playstore_14.0');
  assert.equal(sb.vncPassword(), 'keepme');
  assert.match(refresh.stdout, /install_app --device "Nexus 7"/);
});

test('simulator refresh does nothing when the prompt is declined', (t) => {
  for (const input of ['n\n', '']) {
    const sb = makeSandbox(t);
    devices(sb, [{ device: 'Pixel C', state: 'running' }]);
    const refresh = sb.run(['refresh'], { input });
    assert.equal(refresh.status, 1);
    assert.match(refresh.stderr, /Đã huỷ/);
    for (const sub of ['rm', 'volume', 'run', 'pull']) assert.equal(dockerCalls(sb, sub).length, 0, sub);
  }
});

test('simulator logs reads stopped containers and validates --emulator', (t) => {
  const sb = makeSandbox(t);
  devices(sb, [{ device: 'Pixel C', state: 'exited' }]);
  assert.equal(sb.run(['logs', '-n', '50', '-f']).status, 0);
  assert.deepEqual(dockerCalls(sb, 'logs')[0].slice(2), ['--tail', '50', '--follow', 'hqd-sim-pixel-c']);
  const emu = sb.run(['logs', '--emulator']);
  assert.equal(emu.status, 1);
  assert.match(emu.stderr, /cần thiết bị đang chạy/);

  const running = makeSandbox(t);
  devices(running, [{ device: 'Pixel C', state: 'running' }]);
  assert.equal(running.run(['logs', '--emulator', '-f']).status, 0);
  assert.deepEqual(dockerCalls(running, 'exec')[0].slice(2),
    ['hqd-sim-pixel-c', 'tail', '-n', '200', '-F', '/home/androidusr/logs/device.stdout.log']);
});

test('simulator status lists every device and exits non-zero when none run', (t) => {
  const sb = makeSandbox(t);
  sb.fixture('image inspect budtmo/docker-android:emulator_14.0', 'sha256:current\n');
  sb.fixture('image inspect budtmo/docker-android:emulator_playstore_14.0', '', 1);
  devices(sb, [
    { device: 'Samsung Galaxy S10', state: 'running', image: 'sha256:old' },
    { device: 'Pixel C', state: 'exited', lan: 1 },
  ]);
  sb.fixture('exec hqd-sim-samsung-galaxy-s10 cat device_status', 'READY\r\n');
  const status = sb.run(['status']);
  assert.equal(status.status, 0, status.stderr);
  assert.match(status.stdout, /Docker: OK \(trực tiếp\)/);
  assert.match(status.stdout, /emulator_14\.0: có \(sha256:current\)/);
  assert.match(status.stdout, /Samsung Galaxy S10\s+running\s+device_status=READY\s+http:\/\/127\.0\.0\.1:6080\s+adb 127\.0\.0\.1:5600.*\[image cũ/);
  assert.match(status.stdout, /Pixel C\s+exited\s+device_status=-\s+http:\/\/<IP máy này>:6091/);
  assert.doesNotMatch(status.stdout.split('\n').find((l) => l.includes('Pixel C')), /image cũ/);

  const idle = makeSandbox(t);
  devices(idle, [{ device: 'Pixel C', state: 'exited' }]);
  assert.equal(idle.run(['status']).status, 1);
  assert.equal(makeSandbox(t).run(['status']).status, 1);
});

const RECEIPT = (sb) => path.join(sb.dir, 'hqd', 'state', 'simulator', 'receipt');
const BOTH_TOOLS = 'adb=/opt/android/platform-tools/adb\naapt2=/opt/android/build-tools/34.0.0/aapt2\n';

// Sandbox for install: stubs for id, apt-get, modprobe and kvm-ok, plus fixture
// files for os-release and cpuinfo. The apt-get stub "installs" docker.io by
// copying the docker stub back into bin.
function installSandbox(t, { docker = true, groups = 'tester docker', kvm = true, cpu = 'flags : fpu vmx sse', kvmOk = true, imageTools = BOTH_TOOLS } = {}) {
  const sb = makeSandbox(t);
  const stubCopy = path.join(sb.dir, 'docker-stub');
  fs.copyFileSync(path.join(sb.bin, 'docker'), stubCopy);
  if (!docker) fs.rmSync(path.join(sb.bin, 'docker'));
  if (!kvm) fs.rmSync(sb.kvm);
  sb.writeExec('id', '#!/usr/bin/env bash\ncase "$1" in -nG) echo "${SIM_GROUPS:-tester}" ;; *) echo tester ;; esac\n');
  sb.writeExec('apt-get', '#!/usr/bin/env bash\nfor a in "$@"; do if [[ "$a" == docker.io ]]; then cp "$SIM_DOCKER_STUB_SRC" "$(dirname "$0")/docker"; fi; done\nexit 0\n');
  sb.writeExec('modprobe', '#!/usr/bin/env bash\nif [[ "${SIM_MODPROBE_CREATES:-0}" == 1 ]]; then touch "$SIM_KVM_DEVICE"; fi\nexit 0\n');
  sb.writeExec('usermod', '#!/bin/sh\nexit 0\n');
  if (kvmOk) sb.writeExec('kvm-ok', '#!/bin/sh\necho "KVM acceleration can be used"\n');
  const osRelease = path.join(sb.dir, 'os-release');
  fs.writeFileSync(osRelease, 'ID=ubuntu\nVERSION_ID="24.04"\n');
  const cpuinfo = path.join(sb.dir, 'cpuinfo');
  fs.writeFileSync(cpuinfo, `${cpu}\n`);
  const modules = path.join(sb.dir, 'modules-load.d');
  fs.mkdirSync(modules);
  Object.assign(sb.env, {
    SIM_GROUPS: groups, SIM_DOCKER_STUB_SRC: stubCopy, SIM_OS_RELEASE: osRelease,
    SIM_CPUINFO: cpuinfo, SIM_MODULES_LOAD_DIR: modules,
  });
  sb.fixture('run --rm --entrypoint sh', imageTools);
  sb.modulesConf = path.join(modules, 'hqd-simulator-kvm.conf');
  sb.receipt = () => (fs.existsSync(RECEIPT(sb)) ? fs.readFileSync(RECEIPT(sb), 'utf8') : null);
  sb.sudo = () => sb.calls().filter((c) => c[0] === 'sudo').map((c) => c.slice(1).join(' '));
  return sb;
}

test('simulator install declines to install docker on no or EOF', (t) => {
  for (const input of ['n\n', '']) {
    const sb = installSandbox(t, { docker: false });
    const install = sb.run(['install'], { input });
    assert.equal(install.status, 1);
    assert.match(install.stderr, /Docker chưa được cài/);
    assert.ok(!sb.sudo().some((c) => c.startsWith('apt-get install')), JSON.stringify(sb.sudo()));
    assert.equal(sb.receipt(), null);
  }
});

test('simulator install installs docker.io and records it with --yes', (t) => {
  const sb = installSandbox(t, { docker: false });
  const install = sb.run(['install', '-y']);
  assert.equal(install.status, 0, install.stderr);
  const sudo = sb.sudo();
  assert.equal(sudo.filter((c) => c === 'apt-get update').length, 1);
  assert.ok(sudo.includes('apt-get install -y docker.io'), JSON.stringify(sudo));
  assert.match(sb.receipt(), /^docker_pkg=docker\.io$/m);
  assert.doesNotMatch(sb.receipt(), /docker_preexisting/);
  assert.equal(fs.statSync(RECEIPT(sb)).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.dirname(RECEIPT(sb))).mode & 0o777, 0o700);
});

test('simulator install never claims a preexisting docker', (t) => {
  const sb = installSandbox(t);
  const install = sb.run(['install']);
  assert.equal(install.status, 0, install.stderr);
  assert.deepEqual(sb.sudo(), []);
  assert.equal(sb.receipt(), 'docker_preexisting=1\n');
  assert.deepEqual(dockerCalls(sb, 'pull')[0].slice(2), ['budtmo/docker-android:emulator_14.0']);
});

test('simulator install asks before adding the user to the docker group', (t) => {
  const declined = installSandbox(t, { groups: 'tester' });
  const no = declined.run(['install'], { input: 'n\n' });
  assert.equal(no.status, 0, no.stderr);
  assert.match(no.stderr, /tương đương root/);
  assert.match(no.stdout, /sudo docker/);
  assert.ok(!declined.sudo().some((c) => c.startsWith('usermod')));

  const accepted = installSandbox(t, { groups: 'tester' });
  const yes = accepted.run(['install', '--yes']);
  assert.equal(yes.status, 0, yes.stderr);
  assert.ok(accepted.sudo().includes('usermod -aG docker tester'));
  assert.match(accepted.receipt(), /^docker_group_added=tester$/m);
  assert.match(yes.stdout, /Đăng nhập lại/);
});

test('simulator install records only newly pulled images', (t) => {
  const sb = installSandbox(t);
  sb.fixture('image inspect budtmo/docker-android:emulator_playstore_14.0', '', 1);
  const install = sb.run(['install', '--playstore']);
  assert.equal(install.status, 0, install.stderr);
  assert.deepEqual(dockerCalls(sb, 'pull').map((c) => c[2]), ['budtmo/docker-android:emulator_14.0', 'budtmo/docker-android:emulator_playstore_14.0']);
  assert.match(sb.receipt(), /^images=budtmo\/docker-android:emulator_playstore_14\.0$/m);
});

test('simulator install creates the apps directory and honours SIMULATOR_APPS_DIR', (t) => {
  const sb = installSandbox(t);
  assert.equal(sb.run(['install']).status, 0);
  assert.ok(fs.statSync(path.join(sb.dir, 'hqd', 'Simulator', 'apps')).isDirectory());
  const custom = path.join(sb.dir, 'my apps');
  const install = sb.run(['install'], { env: { SIMULATOR_APPS_DIR: custom } });
  assert.equal(install.status, 0, install.stderr);
  assert.ok(fs.statSync(custom).isDirectory());
  assert.ok(install.stdout.includes(`Thư mục app: ${custom}`));
});

test('simulator install is idempotent', (t) => {
  const sb = installSandbox(t, { docker: false, groups: 'tester' });
  sb.fixture('image inspect', '', 1);
  assert.equal(sb.run(['install', '-y']).status, 0);
  const first = sb.receipt();
  assert.match(first, /docker_pkg=docker\.io/);
  assert.match(first, /docker_group_added=tester/);
  assert.match(first, /images=budtmo\/docker-android:emulator_14\.0/);
  const before = sb.sudo().length;
  const again = sb.run(['install']);
  assert.equal(again.status, 0, again.stderr);
  assert.doesNotMatch(again.stderr, /\[y\/N\]/);
  assert.equal(sb.sudo().length, before);
  assert.equal(sb.receipt(), first);
});

test('simulator receipt ignores unknown keys and malformed values', (t) => {
  const sb = installSandbox(t);
  fs.mkdirSync(path.dirname(RECEIPT(sb)), { recursive: true });
  const marker = path.join(sb.dir, 'PWNED');
  fs.writeFileSync(RECEIPT(sb), `evil=1\ndocker_pkg=$(touch ${marker})\nimages=budtmo/docker-android:emulator_14.0\nnot a pair\n`);
  const install = sb.run(['install']);
  assert.equal(install.status, 0, install.stderr);
  assert.match(install.stderr, /Bỏ qua dòng receipt không hợp lệ/);
  assert.equal(fs.existsSync(marker), false);
  assert.equal(sb.receipt(), 'docker_preexisting=1\nimages=budtmo/docker-android:emulator_14.0\n');

  const linked = installSandbox(t);
  fs.mkdirSync(path.join(linked.dir, 'hqd', 'state'), { recursive: true });
  fs.symlinkSync(linked.dir, path.join(linked.dir, 'hqd', 'state', 'simulator'));
  const refused = linked.run(['install']);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /symlink/);
});

test('simulator install loads kvm modules and records them when /dev/kvm is missing', (t) => {
  const sb = installSandbox(t, { kvm: false });
  const install = sb.run(['install', '-y'], { env: { SIM_MODPROBE_CREATES: '1' } });
  assert.equal(install.status, 0, install.stderr);
  assert.ok(sb.sudo().includes('modprobe kvm_intel'), JSON.stringify(sb.sudo()));
  assert.equal(fs.readFileSync(sb.modulesConf, 'utf8'), 'kvm_intel\n');
  assert.match(sb.receipt(), /^kvm_modules_conf=1$/m);

  const amd = installSandbox(t, { kvm: false, cpu: 'flags : svm' });
  assert.equal(amd.run(['install', '-y'], { env: { SIM_MODPROBE_CREATES: '1' } }).status, 0);
  assert.ok(amd.sudo().includes('modprobe kvm_amd'));

  const declined = installSandbox(t, { kvm: false });
  const no = declined.run(['install'], { input: 'n\n' });
  assert.equal(no.status, 0, no.stderr);
  assert.ok(!declined.sudo().some((c) => c.startsWith('modprobe')));
  assert.equal(fs.existsSync(declined.modulesConf), false);
});

test('simulator install drops the kvm conf when modprobe does not create /dev/kvm', (t) => {
  const sb = installSandbox(t, { kvm: false });
  const install = sb.run(['install', '-y']);
  assert.equal(install.status, 0, install.stderr);
  assert.ok(sb.sudo().includes('modprobe kvm_intel'));
  assert.equal(fs.existsSync(sb.modulesConf), false);
  assert.doesNotMatch(sb.receipt(), /kvm_modules_conf/);
  assert.match(install.stderr, /BIOS/);
});

test('simulator install only warns when the CPU lacks virtualization', (t) => {
  const sb = installSandbox(t, { kvm: false, cpu: 'flags : fpu sse' });
  const install = sb.run(['install', '-y']);
  assert.equal(install.status, 0, install.stderr);
  assert.match(install.stderr, /không báo hỗ trợ ảo hoá/);
  assert.ok(!sb.sudo().some((c) => c.startsWith('modprobe')));
  assert.equal(dockerCalls(sb, 'pull').length, 1);
});

test('simulator install offers cpu-checker when kvm-ok is missing', (t) => {
  const sb = installSandbox(t, { kvmOk: false });
  assert.equal(sb.run(['install', '-y']).status, 0);
  assert.ok(sb.sudo().includes('apt-get install -y cpu-checker'));
  assert.match(sb.receipt(), /^kvm_pkg=cpu-checker$/m);
  const declined = installSandbox(t, { kvmOk: false });
  assert.equal(declined.run(['install'], { input: 'n\n' }).status, 0);
  assert.deepEqual(declined.sudo(), []);
});

test('simulator install skips host tools when the image has adb and aapt2', (t) => {
  const sb = installSandbox(t);
  const install = sb.run(['install']);
  assert.equal(install.status, 0, install.stderr);
  assert.match(install.stdout, /adb trong image: \/opt\/android\/platform-tools\/adb/);
  assert.match(install.stdout, /aapt2 trong image: \/opt\/android\/build-tools\/34\.0\.0\/aapt2/);
  assert.deepEqual(sb.sudo(), []);
});

test('simulator install offers host adb and aapt when the image lacks them', (t) => {
  const sb = installSandbox(t, { imageTools: 'adb=\naapt2=\n' });
  const install = sb.run(['install', '-y']);
  assert.equal(install.status, 0, install.stderr);
  assert.ok(sb.sudo().includes('apt-get install -y adb'));
  assert.ok(sb.sudo().includes('apt-get install -y aapt'));
  assert.match(sb.receipt(), /^adb_pkg=adb$/m);
  assert.match(sb.receipt(), /^aapt_pkg=aapt$/m);

  const declined = installSandbox(t, { imageTools: 'adb=\naapt2=\n' });
  const no = declined.run(['install']);
  assert.equal(no.status, 0, no.stderr);
  assert.match(no.stderr, /install_app sẽ không chạy được/);
  assert.deepEqual(declined.sudo(), []);
});

test('simulator install does not reinstall host tools that already exist', (t) => {
  const sb = installSandbox(t, { imageTools: 'adb=\naapt2=/opt/aapt2\n' });
  sb.writeExec('adb', '#!/bin/sh\nexit 0\n');
  const install = sb.run(['install']);
  assert.equal(install.status, 0, install.stderr);
  assert.doesNotMatch(install.stderr, /\[y\/N\]/);
  assert.deepEqual(sb.sudo(), []);
});

const ADB_PROBE = 'command -v adb || ls "$ANDROID_HOME/platform-tools/adb" "$ANDROID_SDK_ROOT/platform-tools/adb" 2>/dev/null';
const AAPT_PROBE = 'command -v aapt2 || ls -1 "$ANDROID_HOME"/build-tools/*/aapt2 2>/dev/null | sort -V | tail -n1';
const PIXEL = 'hqd-sim-pixel-c';

// A running Pixel C whose image ships adb and aapt2, an apps directory with the
// given files, and badging answers that map each APK to com.<name>.
function appSandbox(t, files, { packages = ['com.android.settings'], boot = '1', tools = 'container' } = {}) {
  const sb = makeSandbox(t);
  devices(sb, [{ device: 'Pixel C', state: 'running' }]);
  if (tools === 'container') {
    sb.fixture(`exec ${PIXEL} sh -c ${ADB_PROBE}`, '/opt/adb\n');
    sb.fixture(`exec ${PIXEL} sh -c ${AAPT_PROBE}`, '/opt/aapt2\n');
    sb.fixture(`exec ${PIXEL} /opt/adb shell getprop sys.boot_completed`, `${boot}\r\n`);
  }
  sb.setPackages = (list) => sb.fixture(`exec ${PIXEL} /opt/adb shell pm list packages`, list.map((p) => `package:${p}\r\n`).join(''));
  sb.setPackages(packages);
  sb.apps = path.join(sb.dir, 'hqd', 'Simulator', 'apps');
  fs.mkdirSync(sb.apps, { recursive: true });
  for (const file of files) {
    fs.writeFileSync(path.join(sb.apps, file), 'apk');
    const pkg = `com.${path.parse(file).name.replace(/\W/g, '')}`;
    sb.fixture(`exec ${PIXEL} /opt/aapt2 dump badging /tmp/hqd-apps/${file}`, `package: name='${pkg}' versionCode='1'\n`);
  }
  return sb;
}

const summary = (stdout) => stdout.trim().split('\n').at(-1);

test('simulator install_app installs missing apps and skips installed ones', (t) => {
  const sb = appSandbox(t, ['alpha.apk', 'beta.apk'], { packages: ['com.android.settings', 'com.alpha'] });
  const result = sb.run(['install_app']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^SKIP alpha\.apk \(đã có: com\.alpha\)$/m);
  assert.match(result.stdout, /^INSTALLED beta\.apk \(com\.beta\)$/m);
  assert.equal(summary(result.stdout), 'INSTALLED=1 SKIP=1 FAIL=0 WARN=0');
  assert.ok(dockerCalls(sb, 'cp').some((c) => c[2] === path.join(sb.apps, 'beta.apk') && c[3] === `${PIXEL}:/tmp/hqd-apps/beta.apk`));
  assert.ok(dockerCalls(sb, 'exec').some((c) => c.slice(2).join(' ') === `${PIXEL} /opt/adb install /tmp/hqd-apps/beta.apk`));
  assert.ok(!dockerCalls(sb, 'exec').some((c) => c.slice(2).join(' ') === `${PIXEL} /opt/adb install /tmp/hqd-apps/alpha.apk`));
});

test('simulator install_app is a no-op the second time', (t) => {
  const sb = appSandbox(t, ['alpha.apk', 'beta.apk']);
  assert.equal(summary(sb.run(['install_app']).stdout), 'INSTALLED=2 SKIP=0 FAIL=0 WARN=0');
  sb.setPackages(['com.android.settings', 'com.alpha', 'com.beta']);
  const again = sb.run(['install_app']);
  assert.equal(again.status, 0, again.stderr);
  assert.equal(summary(again.stdout), 'INSTALLED=0 SKIP=2 FAIL=0 WARN=0');
});

test('simulator install_app warns about unsupported bundles', (t) => {
  const sb = appSandbox(t, ['game.xapk', 'split.apks']);
  const result = sb.run(['install_app']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^WARN game\.xapk: chưa hỗ trợ/m);
  assert.match(result.stdout, /^WARN split\.apks: chưa hỗ trợ/m);
  assert.equal(summary(result.stdout), 'INSTALLED=0 SKIP=0 FAIL=0 WARN=2');
  assert.equal(dockerCalls(sb, 'cp').length, 0);
});

test('simulator install_app exits cleanly when the apps directory is empty or missing', (t) => {
  const empty = appSandbox(t, []);
  fs.mkdirSync(path.join(empty.apps, 'nested'));
  const result = empty.run(['install_app']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Không có app nào/);
  fs.rmSync(empty.apps, { recursive: true });
  assert.equal(empty.run(['install_app']).status, 0);
});

test('simulator install_app requires a running, fully booted device', (t) => {
  const sb = appSandbox(t, ['alpha.apk'], { boot: '0' });
  const result = sb.run(['install_app']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /chưa boot xong/);
  assert.equal(dockerCalls(sb, 'cp').length, 0);

  const stopped = appSandbox(t, ['alpha.apk']);
  devices(stopped, [{ device: 'Pixel C', state: 'exited' }]);
  const refused = stopped.run(['install_app']);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /simulator start --device "Pixel C"/);
});

test('simulator install_app continues after a failure and removes temporary copies', (t) => {
  const sb = appSandbox(t, ['alpha.apk', 'beta.apk']);
  sb.fixture(`exec ${PIXEL} /opt/adb install /tmp/hqd-apps/alpha.apk`, 'Failure [INSTALL_FAILED_OLDER_SDK]\n', 1);
  const result = sb.run(['install_app']);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /^FAIL alpha\.apk: Failure \[INSTALL_FAILED_OLDER_SDK\]$/m);
  assert.match(result.stdout, /^INSTALLED beta\.apk/m);
  assert.equal(summary(result.stdout), 'INSTALLED=1 SKIP=0 FAIL=1 WARN=0');
  const removed = dockerCalls(sb, 'exec').filter((c) => c[3] === 'rm').map((c) => c.at(-1));
  assert.deepEqual(removed, ['/tmp/hqd-apps/alpha.apk', '/tmp/hqd-apps/beta.apk']);
});

test('simulator install_app treats a Failure line as a failure even on exit 0', (t) => {
  const sb = appSandbox(t, ['alpha.apk']);
  sb.fixture(`exec ${PIXEL} /opt/adb install /tmp/hqd-apps/alpha.apk`, 'Failure [INSTALL_PARSE_FAILED]\n', 0);
  const result = sb.run(['install_app']);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /^FAIL alpha\.apk/m);
});

test('simulator install_app honours SIMULATOR_APPS_DIR', (t) => {
  const sb = appSandbox(t, []);
  const custom = path.join(sb.dir, 'my apps');
  fs.mkdirSync(custom);
  fs.writeFileSync(path.join(custom, 'my tool.apk'), 'apk');
  sb.fixture(`exec ${PIXEL} /opt/aapt2 dump badging /tmp/hqd-apps/my tool.apk`, "package: name='com.mytool'\n");
  const result = sb.run(['install_app'], { env: { SIMULATOR_APPS_DIR: custom } });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^INSTALLED my tool\.apk \(com\.mytool\)$/m);
  assert.ok(dockerCalls(sb, 'cp').some((c) => c[2] === path.join(custom, 'my tool.apk')));
});

test('simulator uses adb inside the container and prefers its aapt2 over host tools', (t) => {
  const sb = appSandbox(t, ['alpha.apk']);
  sb.writeExec('aapt2', '#!/bin/sh\necho "host aapt2 used" >> "$SIM_TEST_LOG"\n');
  sb.writeExec('adb', '#!/bin/sh\necho "host adb used" >> "$SIM_TEST_LOG"\n');
  const result = sb.run(['install_app']);
  assert.equal(result.status, 0, result.stderr);
  const log = fs.readFileSync(sb.env.SIM_TEST_LOG, 'utf8');
  assert.doesNotMatch(log, /host aapt2 used|host adb used/);
  assert.ok(dockerCalls(sb, 'exec').some((c) => c.slice(2).join(' ') === `${PIXEL} /opt/aapt2 dump badging /tmp/hqd-apps/alpha.apk`));
});

test('simulator falls back to host adb and aapt through the published port', (t) => {
  const sb = appSandbox(t, ['alpha.apk'], { tools: 'host' });
  const hostLog = '{ printf "%s" "$(basename "$0")"; for a in "$@"; do printf "\\t%s" "$a"; done; printf "\\n"; } >> "$SIM_TEST_LOG"\n';
  sb.writeExec('adb', `#!/usr/bin/env bash\n${hostLog}case "$*" in *getprop*) echo 1 ;; *"pm list packages"*) echo package:com.android.settings ;; esac\nexit 0\n`);
  sb.writeExec('aapt2', `#!/usr/bin/env bash\n${hostLog}echo "package: name='com.$(basename "$3" .apk)'"\n`);
  const result = sb.run(['install_app']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^INSTALLED alpha\.apk \(com\.alpha\)$/m);
  const adbCalls = sb.calls().filter((c) => c[0] === 'adb').map((c) => c.slice(1).join(' '));
  assert.equal(adbCalls[0], 'connect 127.0.0.1:5611');
  assert.ok(adbCalls.includes(`-s 127.0.0.1:5611 install ${path.join(sb.apps, 'alpha.apk')}`), JSON.stringify(adbCalls));
  assert.equal(dockerCalls(sb, 'cp').length, 0);
});

test('simulator reports missing adb with an install hint', (t) => {
  const sb = appSandbox(t, ['alpha.apk'], { tools: 'none' });
  const result = sb.run(['install_app']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Không có adb.*simulator install/);
});

// uninstall and doctor run on top of the install sandbox, with stubs for the
// extra host tools they call.
function hostSandbox(t, options = {}) {
  const sb = installSandbox(t, options);
  sb.writeExec('gpasswd', '#!/bin/sh\nexit 0\n');
  sb.writeExec('dpkg', '#!/bin/sh\nexit "${SIM_DPKG_EXIT:-0}"\n');
  sb.writeExec('df', '#!/bin/sh\necho "Filesystem 1024-blocks Used Available Capacity Mounted"\necho "/dev/x 1 1 ${SIM_DF_AVAIL:-104857600} 1% /"\n');
  sb.writeReceipt = (text) => {
    fs.mkdirSync(path.dirname(RECEIPT(sb)), { recursive: true, mode: 0o700 });
    fs.writeFileSync(RECEIPT(sb), text, { mode: 0o600 });
  };
  return sb;
}

const PLAYSTORE = 'budtmo/docker-android:emulator_playstore_14.0';

test('simulator uninstall removes managed containers, volumes and recorded images only', (t) => {
  const sb = hostSandbox(t);
  sb.writeReceipt(`docker_preexisting=1\nimages=${PLAYSTORE}\n`);
  devices(sb, [{ device: 'Pixel C', state: 'running' }]);
  sb.fixture('volume ls', 'hqd-sim-pixel-c\nsomeone-else\n');
  const result = sb.run(['uninstall', '-y']);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(dockerCalls(sb, 'rm')[0].slice(2), ['-f', PIXEL]);
  assert.deepEqual(dockerCalls(sb, 'volume').filter((c) => c[2] === 'rm').map((c) => c.slice(3)), [[PIXEL]]);
  assert.deepEqual(dockerCalls(sb, 'rmi').map((c) => c[2]), [PLAYSTORE]);
  assert.equal(fs.existsSync(path.dirname(RECEIPT(sb))), false);
  assert.match(result.stdout, /Đã gỡ xong/);
});

test('simulator uninstall asks separately before removing persist volumes', (t) => {
  const sb = hostSandbox(t);
  devices(sb, [{ device: 'Pixel C', state: 'exited' }]);
  sb.fixture('volume ls', 'hqd-sim-pixel-c\n');
  const result = sb.run(['uninstall'], { input: 'y\nn\n' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(dockerCalls(sb, 'rm').length, 1);
  assert.equal(dockerCalls(sb, 'volume').filter((c) => c[2] === 'rm').length, 0);
  assert.match(result.stderr, /volume dữ liệu persist/);
});

test('simulator uninstall never removes a preexisting docker', (t) => {
  const sb = hostSandbox(t);
  sb.writeReceipt('docker_preexisting=1\n');
  const result = sb.run(['uninstall', '-y', '--remove-docker']);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!sb.sudo().some((c) => c.startsWith('apt-get remove')));
  assert.match(result.stdout, /không do simulator cài/);
});

test('simulator uninstall removes docker.io only when recorded, confirmed and unused', (t) => {
  const sb = hostSandbox(t);
  sb.writeReceipt('docker_pkg=docker.io\n');
  const result = sb.run(['uninstall', '--remove-docker']);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(sb.sudo().includes('apt-get remove -y docker.io'));

  const declined = hostSandbox(t);
  declined.writeReceipt('docker_pkg=docker.io\n');
  assert.equal(declined.run(['uninstall'], { input: 'n\n' }).status, 0);
  assert.deepEqual(declined.sudo(), []);
  assert.equal(declined.receipt(), 'docker_pkg=docker.io\n');

  const busy = hostSandbox(t);
  busy.writeReceipt('docker_pkg=docker.io\n');
  busy.fixture('images', 'nginx:latest\n');
  const refused = busy.run(['uninstall', '-y', '--remove-docker']);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /nginx:latest/);
  assert.ok(!busy.sudo().some((c) => c.startsWith('apt-get remove')));
  assert.equal(busy.receipt(), 'docker_pkg=docker.io\n');
});

test('simulator uninstall reverts the docker group change and host packages it made', (t) => {
  const sb = hostSandbox(t);
  sb.writeReceipt('aapt_pkg=aapt\nadb_pkg=adb\ndocker_group_added=tester\n');
  const result = sb.run(['uninstall', '-y']);
  assert.equal(result.status, 0, result.stderr);
  const sudo = sb.sudo();
  assert.ok(sudo.includes('gpasswd -d tester docker'));
  assert.ok(sudo.includes('apt-get remove -y adb'));
  assert.ok(sudo.includes('apt-get remove -y aapt'));
  assert.equal(fs.existsSync(RECEIPT(sb)), false);
});

test('simulator uninstall keeps user APK files', (t) => {
  const sb = hostSandbox(t);
  const apps = path.join(sb.dir, 'hqd', 'Simulator', 'apps');
  fs.mkdirSync(apps, { recursive: true });
  fs.writeFileSync(path.join(apps, 'a.apk'), 'apk');
  const kept = sb.run(['uninstall', '-y']);
  assert.equal(kept.status, 0, kept.stderr);
  assert.equal(fs.readFileSync(path.join(apps, 'a.apk'), 'utf8'), 'apk');
  assert.match(kept.stdout, /Giữ nguyên thư mục app/);
  fs.rmSync(path.join(apps, 'a.apk'));
  assert.equal(sb.run(['uninstall', '-y']).status, 0);
  assert.equal(fs.existsSync(path.join(sb.dir, 'hqd', 'Simulator')), false);
});

test('simulator uninstall does nothing on no or EOF', (t) => {
  const receipt = `adb_pkg=adb\ndocker_group_added=tester\ndocker_pkg=docker.io\nimages=${PLAYSTORE}\nkvm_modules_conf=1\n`;
  for (const input of ['n\nn\nn\nn\nn\nn\nn\n', '']) {
    const sb = hostSandbox(t);
    sb.writeReceipt(receipt);
    devices(sb, [{ device: 'Pixel C', state: 'running' }]);
    sb.fixture('volume ls', 'hqd-sim-pixel-c\n');
    fs.writeFileSync(sb.modulesConf, 'kvm_intel\n');
    const result = sb.run(['uninstall'], { input });
    assert.equal(result.status, 0, result.stderr);
    for (const sub of ['rm', 'rmi']) assert.equal(dockerCalls(sb, sub).length, 0, sub);
    assert.equal(dockerCalls(sb, 'volume').filter((c) => c[2] === 'rm').length, 0);
    assert.deepEqual(sb.sudo(), []);
    assert.equal(sb.receipt(), receipt);
    assert.ok(fs.existsSync(sb.modulesConf));
  }
});

test('simulator uninstall removes the kvm conf and cpu-checker it added', (t) => {
  const sb = hostSandbox(t);
  sb.writeReceipt('kvm_modules_conf=1\nkvm_pkg=cpu-checker\n');
  fs.writeFileSync(sb.modulesConf, 'kvm_intel\n');
  const result = sb.run(['uninstall', '-y']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.existsSync(sb.modulesConf), false);
  assert.ok(sb.sudo().includes('apt-get remove -y cpu-checker'));
  assert.ok(!sb.sudo().some((c) => c.startsWith('modprobe')));
  assert.match(result.stdout, /sau khi khởi động lại/);

  const untouched = hostSandbox(t);
  fs.writeFileSync(untouched.modulesConf, 'kvm_intel\n');
  assert.equal(untouched.run(['uninstall', '-y']).status, 0);
  assert.ok(fs.existsSync(untouched.modulesConf));
  assert.deepEqual(untouched.sudo(), []);
});

test('simulator uninstall keeps the receipt when a step fails', (t) => {
  const sb = hostSandbox(t);
  sb.writeReceipt(`docker_preexisting=1\nimages=${PLAYSTORE}\n`);
  sb.fixture('rmi', 'image is being used\n', 1);
  const result = sb.run(['uninstall', '-y']);
  assert.equal(result.status, 1);
  assert.equal(sb.receipt(), `images=${PLAYSTORE}\n`);
});

test('simulator doctor reports each check with a fix hint', (t) => {
  const sb = hostSandbox(t);
  const ok = sb.run(['doctor']);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  for (const label of ['Hệ điều hành', 'CPU ảo hoá', 'KVM', 'kvm-ok', 'Docker', 'Dung lượng', 'Cổng', 'Receipt', 'Công cụ install_app']) {
    assert.match(ok.stdout, new RegExp(`^(OK|WARN|FAIL)\\s+${label}:`, 'm'), label);
  }
  assert.match(ok.stdout, /^OK\s+CPU ảo hoá: có vmx\/svm$/m);
  assert.match(ok.stdout, /^WARN Công cụ install_app: adb: không có.*\n\s+Cách sửa: hqd-toolkits simulator install$/m);

  const broken = hostSandbox(t, { kvm: false, cpu: 'flags : fpu' });
  const bad = broken.run(['doctor'], { env: { SIM_DF_AVAIL: '1048576', SIM_DOCKER_REQUIRE_SUDO: '1' } });
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /^FAIL CPU ảo hoá: .*\n\s+Cách sửa: Bật VT-x\/AMD-V/m);
  assert.match(bad.stdout, /^FAIL KVM: .*\n\s+Cách sửa: Bật ảo hoá trong BIOS/m);
  assert.match(bad.stdout, /^WARN Docker: chỉ dùng được qua sudo/m);
  assert.match(bad.stdout, /^WARN Dung lượng: còn 1 GB/m);

  const noKvm = hostSandbox(t, { kvm: false });
  assert.match(noKvm.run(['doctor']).stdout, /^FAIL KVM: .*\n\s+Cách sửa: hqd-toolkits simulator install$/m);
});

test('simulator doctor flags port conflicts and receipt drift', (t) => {
  const sb = hostSandbox(t);
  sb.writeReceipt(`docker_pkg=docker.io\nimages=${PLAYSTORE}\n`);
  sb.fixture(`image inspect ${PLAYSTORE}`, '', 1);
  devices(sb, [{ device: 'Pixel C', state: 'exited' }]);
  sb.fixture('ss-6091', 'LISTEN 0 4096 127.0.0.1:6091 0.0.0.0:* users:(("nginx",pid=77,fd=3))\n');
  const result = sb.run(['doctor'], { env: { SIM_DPKG_EXIT: '1' } });
  assert.match(result.stdout, /^WARN Cổng: Pixel C: Cổng 6091 đang bị chiếm bởi nginx \(PID 77\)/m);
  assert.match(result.stdout, /^WARN Receipt: docker\.io đã bị gỡ; image budtmo\/docker-android:emulator_playstore_14\.0 đã mất$/m);
});

test('simulator doctor fails for a LAN device without a password', (t) => {
  const sb = hostSandbox(t);
  devices(sb, [{ device: 'Pixel C', state: 'running', lan: 1 }]);
  sb.fixture(`inspect ${PIXEL} --format ${ENV_FORMAT}`, 'PATH=/usr/bin\n');
  const result = sb.run(['doctor']);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /^FAIL Mật khẩu LAN: Pixel C/m);
  sb.fixture(`inspect ${PIXEL} --format ${ENV_FORMAT}`, 'VNC_PASSWORD=x\n');
  assert.doesNotMatch(sb.run(['doctor']).stdout, /Mật khẩu LAN/);
});

test('simulator start runs another instance of the same device on shifted ports', (t) => {
  const sb = makeSandbox(t);
  devices(sb, [{ device: 'Samsung Galaxy S10', state: 'running' }]);
  const start = sb.run(['start', '--instance', '2']);
  assert.equal(start.status, 0, start.stderr);
  const call = runCall(sb);
  assert.equal(call[4], 'hqd-sim-samsung-galaxy-s10-2');
  assert.deepEqual(pairs(call, '-p'), ['127.0.0.1:6180:6080', '127.0.0.1:5700:5555']);
  assert.ok(pairs(call, '--label').includes('hqd.simulator.instance=2'));
  assert.ok(pairs(call, '--label').includes('hqd.simulator.device=Samsung Galaxy S10'));
  assert.deepEqual(pairs(call, '-e'), ['EMULATOR_DEVICE=Samsung Galaxy S10', 'WEB_VNC=true']);
  assert.match(start.stdout, /Thiết bị: Samsung Galaxy S10 #2/);

  const pixel = makeSandbox(t);
  assert.equal(pixel.run(['start', '--device', 'Pixel C', '--instance', '3', '--persist']).status, 0);
  assert.deepEqual(pairs(runCall(pixel), '-p'), ['127.0.0.1:6291:6080', '127.0.0.1:5811:5555']);
  assert.deepEqual(pairs(runCall(pixel), '-v'), ['hqd-sim-pixel-c-3:/home/androidusr']);
});

test('simulator rejects invalid instances and --instance without --device', (t) => {
  const sb = makeSandbox(t);
  for (const value of ['0', '10', 'x']) {
    assert.equal(sb.run(['start', '--instance', value]).status, 1, value);
  }
  assert.equal(sb.run(['install', '--instance', '2']).status, 1);
  assert.deepEqual(sb.calls(), []);
  devices(sb, [{ device: 'Pixel C', state: 'running' }, { device: 'Pixel C', state: 'running', instance: 2 }]);
  const stop = sb.run(['stop', '--instance', '2']);
  assert.equal(stop.status, 1);
  assert.match(stop.stderr, /--instance cần đi cùng --device/);
});

test('simulator picks an instance by --device and --instance and labels it in menus', (t) => {
  const sb = makeSandbox(t);
  devices(sb, [{ device: 'Pixel C', state: 'running' }, { device: 'Pixel C', state: 'exited', instance: 2 }]);
  const restart = sb.run(['restart', '--device', 'Pixel C', '--instance', '2']);
  assert.equal(restart.status, 1);
  assert.match(restart.stderr, /Pixel C #2 không chạy \(exited\).*--device "Pixel C" --instance 2/);
  assert.equal(sb.run(['stop', '--device', 'Pixel C', '--instance', '2']).status, 0);
  assert.equal(sb.run(['stop', '--device', 'Pixel C']).status, 0);
  assert.deepEqual(dockerCalls(sb, 'stop').map((c) => c[2]), ['hqd-sim-pixel-c']);
  const menu = sb.run(['logs']);
  assert.equal(menu.status, 1);
  assert.match(menu.stderr, /Pixel C #2 \(exited, noVNC 6191, adb 5711\)/);
  assert.match(menu.stderr, /Pixel C \(running, noVNC 6091, adb 5611\)/);
  const missing = sb.run(['logs', '--device', 'Pixel C', '--instance', '3']);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /Pixel C #3 chưa được tạo.*start --device "Pixel C" --instance 3/);
});

test('simulator refresh keeps the instance of the device it recreates', (t) => {
  const sb = makeSandbox(t);
  devices(sb, [{ device: 'Nexus 5', state: 'running', instance: 2 }]);
  const refresh = sb.run(['refresh', '-y']);
  assert.equal(refresh.status, 0, refresh.stderr);
  const call = runCall(sb);
  assert.equal(call[4], 'hqd-sim-nexus-5-2');
  assert.deepEqual(pairs(call, '-p'), ['127.0.0.1:6187:6080', '127.0.0.1:5707:5555']);
  assert.deepEqual(dockerCalls(sb, 'rm')[0].slice(2), ['-f', 'hqd-sim-nexus-5-2']);
  assert.match(refresh.stdout, /install_app --device "Nexus 5" --instance 2/);
});

test('simulator status shows the instance number', (t) => {
  const sb = makeSandbox(t);
  devices(sb, [{ device: 'Pixel C', state: 'running' }, { device: 'Pixel C', state: 'running', instance: 2 }]);
  const status = sb.run(['status']);
  assert.equal(status.status, 0, status.stderr);
  assert.match(status.stdout, /Pixel C #2\s+running.*http:\/\/127\.0\.0\.1:6191\s+adb 127\.0\.0\.1:5711/);
  assert.match(status.stdout, /Pixel C\s+running.*http:\/\/127\.0\.0\.1:6091/);
});

test('simulator remove deletes the chosen device and its persist volume after confirming', (t) => {
  const sb = makeSandbox(t);
  devices(sb, [{ device: 'Samsung Galaxy S10', state: 'running' }, { device: 'Samsung Galaxy S10', state: 'running', instance: 2 }]);
  const remove = sb.run(['remove', '--device', 'Samsung Galaxy S10', '--instance', '2'], { input: 'y\n' });
  assert.equal(remove.status, 0, remove.stderr);
  assert.match(remove.stderr, /Xoá Samsung Galaxy S10 #2 \(container hqd-sim-samsung-galaxy-s10-2 và volume dữ liệu/);
  assert.deepEqual(dockerCalls(sb, 'rm').map((c) => c.slice(2)), [['-f', 'hqd-sim-samsung-galaxy-s10-2']]);
  assert.deepEqual(dockerCalls(sb, 'volume').filter((c) => c[2] === 'rm').map((c) => c[3]), ['hqd-sim-samsung-galaxy-s10-2']);
  assert.match(remove.stdout, /Đã xoá Samsung Galaxy S10 #2/);
  for (const sub of ['rmi', 'pull', 'run']) assert.equal(dockerCalls(sb, sub).length, 0, sub);
});

test('simulator remove skips a missing volume and does nothing when declined', (t) => {
  const sb = makeSandbox(t);
  devices(sb, [{ device: 'Pixel C', state: 'exited' }]);
  sb.fixture(`volume inspect ${PIXEL}`, '', 1);
  const remove = sb.run(['remove', '-y']);
  assert.equal(remove.status, 0, remove.stderr);
  assert.deepEqual(dockerCalls(sb, 'rm').map((c) => c.slice(2)), [['-f', PIXEL]]);
  assert.equal(dockerCalls(sb, 'volume').filter((c) => c[2] === 'rm').length, 0);

  for (const input of ['n\n', '']) {
    const declined = makeSandbox(t);
    devices(declined, [{ device: 'Pixel C', state: 'running' }]);
    const result = declined.run(['remove'], { input });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Đã huỷ/);
    assert.equal(dockerCalls(declined, 'rm').length, 0);
  }

  const several = makeSandbox(t);
  devices(several, [{ device: 'Pixel C', state: 'running' }, { device: 'Nexus 5', state: 'running' }]);
  const ambiguous = several.run(['remove', '-y']);
  assert.equal(ambiguous.status, 1);
  assert.match(ambiguous.stderr, /--device/);
  assert.equal(dockerCalls(several, 'rm').length, 0);
});

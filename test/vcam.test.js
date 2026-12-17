'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const cli = path.resolve(__dirname, '../bin/hqd-toolkits.js');

test('vcam starts colors, switches sources, and rejects invalid colors without stopping playback', (t) => {
  const ffmpeg = spawnSync('which', ['ffmpeg'], { encoding: 'utf8' });
  if (ffmpeg.status !== 0) return t.skip('ffmpeg is not installed');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hqd-vcam-color-'));
  const bin = path.join(dir, 'bin');
  const runDir = path.join(dir, 'run');
  const mediaDir = path.join(dir, 'media');
  fs.mkdirSync(bin);
  fs.mkdirSync(mediaDir);
  const ffmpegPath = ffmpeg.stdout.trim();
  fs.writeFileSync(path.join(bin, 'ffmpeg'), `#!/usr/bin/env bash\nargs=("$@")\nif [[ "\${args[\${#args[@]}-2]}" == v4l2 ]]; then args[\${#args[@]}-2]=null; args[\${#args[@]}-1]=-; fi\nexec "${ffmpegPath}" "\${args[@]}"\n`, { mode: 0o755 });
  const video = path.join(mediaDir, 'sample.mp4');
  const generated = spawnSync(ffmpegPath, ['-v', 'error', '-f', 'lavfi', '-i', 'color=blue:s=16x16:r=1', '-frames:v', '1', '-c:v', 'mpeg4', video], { encoding: 'utf8' });
  assert.equal(generated.status, 0, generated.stderr);
  const env = { ...process.env, HOME: dir, HQD_HOME: path.join(dir, 'hqd'), PATH: `${bin}:${process.env.PATH}`, VCAM_DIR: mediaDir, VCAM_RUN_DIR: runDir };
  const run = (...args) => spawnSync(process.execPath, [cli, 'vcam', ...args], { env, encoding: 'utf8', timeout: 10000 });
  t.after(() => {
    run('stop');
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const start = run('start', '--color', 'red');
  assert.equal(start.status, 0, start.stderr);
  assert.equal(run('now').stdout.trim(), '--color red');
  const decoder = fs.readFileSync(path.join(runDir, 'decoder.pid'), 'utf8');
  assert.notEqual(run('set', '--color', 'notacolor').status, 0);
  assert.notEqual(run('set', '--color', 'red:evil').status, 0);
  assert.equal(fs.readFileSync(path.join(runDir, 'decoder.pid'), 'utf8'), decoder);
  assert.equal(run('now').stdout.trim(), '--color red');
  const color = run('set', '--color', '#00ff00');
  assert.equal(color.status, 0, color.stderr);
  assert.equal(run('now').stdout.trim(), '--color 0x00ff00');
  const setVideo = run('set', 'sample.mp4');
  assert.equal(setVideo.status, 0, setVideo.stderr);
  assert.equal(run('now').stdout.trim(), video);
  const stop = run('stop');
  assert.equal(stop.status, 0, stop.stderr);
});

test('vcam install creates and uses the HQD video directory after installing dependencies', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hqd-vcam-install-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'bin');
  const hqdHome = path.join(dir, 'hqd');
  const log = path.join(dir, 'calls');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'uname'), '#!/bin/sh\n[ "$1" = -s ] && echo Linux || echo test-kernel\n', { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'apt-get'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'sudo'), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$VCAM_TEST_LOG"\n[ "${VCAM_FAIL:-0}" != 1 ]\n', { mode: 0o755 });
  const env = { ...process.env, HOME: dir, HQD_HOME: hqdHome, PATH: `${bin}:/usr/bin:/bin`, VCAM_TEST_LOG: log };
  delete env.VCAM_DIR;
  const run = (args, extra = {}) => spawnSync(process.execPath, [cli, 'vcam', ...args], { env: { ...env, ...extra }, encoding: 'utf8' });
  const failed = run(['--install'], { VCAM_FAIL: '1' });
  assert.notEqual(failed.status, 0);
  assert.equal(fs.existsSync(path.join(hqdHome, 'VCam')), false);
  fs.writeFileSync(log, '');
  const install = run(['--install']);
  assert.equal(install.status, 0, install.stderr);
  assert.equal(fs.readFileSync(log, 'utf8'), 'apt-get update\napt-get install -y ffmpeg util-linux kmod v4l2loopback-dkms linux-headers-test-kernel\n');
  const media = path.join(hqdHome, 'VCam', 'sample.mp4');
  fs.writeFileSync(media, 'video');
  const list = run(['list']);
  assert.equal(list.status, 0, list.stderr);
  assert.match(list.stdout, /sample\.mp4/);
  assert.equal(run(['--install']).status, 0);
  assert.equal(fs.readFileSync(media, 'utf8'), 'video');
  const custom = path.join(dir, 'custom-videos');
  assert.equal(run(['--install'], { VCAM_DIR: custom }).status, 0);
  assert.equal(fs.statSync(custom).isDirectory(), true);
});

test('vcam checks dependencies and loads the requested module settings', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hqd-vcam-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  const log = path.join(dir, 'calls');
  for (const name of ['ffmpeg', 'setsid', 'modprobe', 'modinfo']) {
    fs.writeFileSync(path.join(bin, name), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  }
  fs.writeFileSync(path.join(bin, 'sudo'), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$VCAM_TEST_LOG"\n', { mode: 0o755 });
  const env = { ...process.env, HOME: dir, HQD_HOME: path.join(dir, '.hqd'), PATH: `${bin}:/usr/bin:/bin`, VCAM_TEST_LOG: log };
  delete env.VCAM_DIR;
  const run = (...args) => spawnSync(process.execPath, [cli, 'vcam', ...args], { env, encoding: 'utf8' });
  const status = run('--status');
  assert.equal(status.status, 0, status.stderr);
  assert.match(status.stdout, /v4l2loopback: OK/);
  assert.ok(status.stdout.includes(`Thư mục video: ${path.join(dir, '.hqd', 'VCam')}`));
  const customDir = path.join(dir, 'custom videos');
  const customStatus = spawnSync(process.execPath, [cli, 'vcam', '--status'], { env: { ...env, VCAM_DIR: customDir }, encoding: 'utf8' });
  assert.equal(customStatus.status, 0, customStatus.stderr);
  assert.ok(customStatus.stdout.includes(`Thư mục video: ${customDir}`));
  const load = run('--load-module');
  assert.equal(load.status, 0, load.stderr);
  assert.equal(fs.readFileSync(log, 'utf8'), 'modprobe -r v4l2loopback\nmodprobe v4l2loopback devices=1 video_nr=0 card_label=VCam exclusive_caps=1\n');
  fs.writeFileSync(path.join(bin, 'sudo'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  assert.notEqual(run('--load-module').status, 0);
  assert.equal(run('start', 'missing.mp4').status, 1);
  assert.equal(fs.existsSync(path.join(dir, 'run')), false);
});

test('vcam stop closes the FIFO holder and bounds stubborn process cleanup', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hqd-vcam-stop-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'bin');
  const runDir = path.join(dir, 'run');
  const mediaDir = path.join(dir, 'media');
  fs.mkdirSync(bin);
  fs.mkdirSync(mediaDir);
  fs.writeFileSync(path.join(mediaDir, 'sample.mp4'), 'test');
  fs.writeFileSync(path.join(bin, 'setsid'), '#!/bin/sh\nexec /usr/bin/setsid "$@"\n', { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'ffmpeg'), '#!/bin/sh\ntrap \'\' TERM\nwhile :; do :; done\n', { mode: 0o755 });
  const env = {
    ...process.env,
    HOME: dir,
    HQD_HOME: path.join(dir, '.hqd'),
    PATH: `${bin}:/usr/bin:/bin`,
    VCAM_DIR: mediaDir,
    VCAM_RUN_DIR: runDir
  };
  const run = (...args) => spawnSync(process.execPath, [cli, 'vcam', ...args], {
    env,
    encoding: 'utf8',
    timeout: 7000
  });

  const start = run('start', 'sample.mp4');
  assert.equal(start.status, 0, start.stderr);
  const pids = ['decoder.pid', 'output.pid', 'holder.pid'].map((name) =>
    Number(fs.readFileSync(path.join(runDir, name), 'utf8'))
  );
  const startedAt = Date.now();
  const stop = run('stop');
  assert.equal(stop.status, 0, stop.stderr);
  assert.ok(Date.now() - startedAt < 6000, 'stop must not wait indefinitely');
  assert.match(stop.stdout, /Đã dừng\./);
  assert.equal(fs.existsSync(path.join(runDir, 'pipe')), false);
  for (const name of ['decoder.pid', 'output.pid', 'holder.pid', 'current']) {
    assert.equal(fs.existsSync(path.join(runDir, name)), false, `${name} should be cleaned up`);
  }
  for (const pid of pids) {
    assert.equal(spawnSync('kill', ['-0', String(pid)]).status, 1, `pid ${pid} should be stopped`);
  }

  fs.mkdirSync(runDir, { recursive: true });
  fs.writeFileSync(path.join(runDir, 'output.pid'), '0\n');
  const failedStop = run('stop');
  assert.equal(failedStop.status, 1);
  assert.match(failedStop.stderr, /PID không hợp lệ/);
  assert.equal(fs.readFileSync(path.join(runDir, 'output.pid'), 'utf8'), '0\n');
});

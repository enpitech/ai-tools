#!/usr/bin/env node
// Can phone screens be tested on this machine? Installs and starts nothing.
//   node phone-check.mjs [--json]
// Exit code 0 = an emulator or simulator can run here. 1 = not here; the output says what is missing.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const win = process.platform === 'win32';
const run = (cmd, args) => { try { return execFileSync(cmd, args, { encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }); } catch { return null; } };
const env = process.env;
const sdk = [env.ANDROID_HOME, env.ANDROID_SDK_ROOT, path.join(os.homedir(), 'Library/Android/sdk'), path.join(os.homedir(), 'Android/Sdk'), env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Android', 'Sdk')]
  .find((d) => d && fs.existsSync(d)) || null;
const tool = (...p) => { const f = sdk && path.join(sdk, ...p) + (win ? '.exe' : ''); return f && fs.existsSync(f) ? f : null; };
const adb = tool('platform-tools', 'adb'), emulator = tool('emulator', 'emulator');

const devices = adb ? (run(adb, ['devices']) || '').split('\n').slice(1).filter((l) => /\tdevice\s*$/.test(l)).map((l) => l.split('\t')[0]) : [];
const running = devices.filter((d) => d.startsWith('emulator-')); // a person's own phone is never used
const avds = emulator ? (run(emulator, ['-list-avds']) || '').split('\n').map((l) => l.trim()).filter((l) => /^[\w.-]+$/.test(l) && usable(l)) : [];
/** The emulator also lists virtual phones whose files are gone. */
function usable(name) {
  const home = env.ANDROID_AVD_HOME || path.join(env.ANDROID_USER_HOME || path.join(os.homedir(), '.android'), 'avd');
  try { return fs.existsSync(path.join(/^path=(.+)$/m.exec(fs.readFileSync(path.join(home, `${name}.ini`), 'utf8'))[1].trim(), 'config.ini')); } catch { return false; }
}
const fast = Boolean(emulator && run(emulator, ['-accel-check']) !== null);
const missing = [];
if (!running.length) {
  if (!sdk) missing.push('the Android tools (Android Studio installs them)');
  else if (!emulator) missing.push('the Android emulator (Android Studio, SDK Manager)');
  else {
    if (!avds.length) missing.push('a virtual phone (Android Studio, Device Manager)');
    if (!fast) missing.push('hardware acceleration: without it the emulator is too slow to judge a screen or an animation. Many cloud machines do not offer it');
  }
}
const android = { ready: missing.length === 0, running, avds, adb, emulator, missing };
const sims = process.platform === 'darwin' ? run('xcrun', ['simctl', 'list', 'devices', 'available', '-j']) : null;
let ios = { ready: false, count: 0 };
if (sims) try { const n = Object.entries(JSON.parse(sims).devices).filter(([k]) => /iOS/.test(k)).flatMap(([, v]) => v).length; ios = { ready: n > 0, count: n }; } catch { /* no simulator */ }
const maestro = run(win ? 'where' : 'which', ['maestro']) !== null;
const ready = android.ready || ios.ready;

if (process.argv.includes('--json')) console.log(JSON.stringify({ ready, android, ios, maestro }, null, 2));
else {
  console.log(`PHONE SCREENS: ${ready ? 'CAN BE TESTED HERE' : 'NOT ON THIS MACHINE'}`);
  console.log(android.ready ? `Android: ${running.length ? `running (${running.join(', ')})` : `ready, not started (${avds.join(', ')})`}` : `Android: missing ${missing.join('; ')}`);
  if (process.platform === 'darwin') console.log(ios.ready ? `iPhone: ready (${ios.count} simulators)` : 'iPhone: missing a simulator (Xcode)');
  else console.log('iPhone: a simulator runs only on a Mac; otherwise use the Expo connector');
  if (android.ready) console.log(`adb: ${adb}\nemulator: ${emulator}`);
  console.log(`Maestro: ${maestro ? 'installed' : 'not installed (optional)'}`);
}
process.exit(ready ? 0 : 1);

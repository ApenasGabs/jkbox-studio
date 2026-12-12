import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);
const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');
const DISPLAY_SCRIPT = path.join(REPO_ROOT, 'os', 'jkbox-display.sh');

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()!();
  }
});

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeExecutable(filePath: string, body: string): string {
  fs.writeFileSync(filePath, `#!/usr/bin/env bash\nset -euo pipefail\n${body}\n`, { mode: 0o755 });
  return filePath;
}

describe('os/jkbox-display.sh (#156)', () => {
  it('supports cec-ctl backend (/dev/cec0) with --dry-run, real execution, and status JSON', async () => {
    const tmp = makeTempDir('jkbox-display-cecctl-');
    const devDir = path.join(tmp, 'dev');
    fs.mkdirSync(devDir, { recursive: true });
    const cecDev = path.join(devDir, 'cec0');
    fs.writeFileSync(cecDev, '');

    const cecLog = path.join(tmp, 'cec.log');
    const xsetLog = path.join(tmp, 'xset.log');
    const tvStateFile = path.join(tmp, 'tv-state');
    const dpmsStateFile = path.join(tmp, 'dpms-state');
    fs.writeFileSync(tvStateFile, 'on');
    fs.writeFileSync(dpmsStateFile, 'Monitor is On');

    const mockCecCtl = writeExecutable(
      path.join(tmp, 'mock-cec-ctl'),
      `
if printf '%s' "$*" | grep -q -- '--give-device-power-status'; then
  state="$(cat "${tvStateFile}")"
  printf 'Power Status: %s (0x00)\\n' "$state"
  exit 0
fi
if [ "$#" -eq 2 ] && [ "$1" = "-d" ]; then
  printf 'Physical Address : 1.2.0.0\\n'
  exit 0
fi
printf '%s\\n' "$*" >> "${cecLog}"
`,
    );

    const mockXset = writeExecutable(
      path.join(tmp, 'mock-xset'),
      `
if [ "\${1:-}" = "q" ]; then
  printf 'DPMS (Energy Star):\\n  DPMS is Enabled\\n  %s\\n' "$(cat "${dpmsStateFile}")"
  exit 0
fi
printf '%s\\n' "$*" >> "${xsetLog}"
`,
    );

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      DISPLAY: ':0',
      JKBOX_DEV_DIR: devDir,
      JKBOX_CEC_CTL_BIN: mockCecCtl,
      JKBOX_CEC_CLIENT_BIN: path.join(tmp, 'missing-cec-client'),
      JKBOX_XSET_BIN: mockXset,
    };

    const dryOff = await execFileAsync('bash', [DISPLAY_SCRIPT, 'off', '--dry-run'], { env });
    expect(dryOff.stdout).toContain(`${mockCecCtl} -d ${cecDev} --playback --to 0 --standby`);
    expect(dryOff.stdout).toContain(`${mockXset} +dpms`);
    expect(dryOff.stdout).toContain(`${mockXset} dpms force off`);
    expect(dryOff.stdout).not.toContain('xrandr');
    expect(fs.existsSync(cecLog)).toBe(false);
    expect(fs.existsSync(xsetLog)).toBe(false);

    const dryOn = await execFileAsync('bash', [DISPLAY_SCRIPT, 'on', '--dry-run'], { env });
    expect(dryOn.stdout).toContain(`${mockCecCtl} -d ${cecDev} --playback --to 0 --image-view-on`);
    expect(dryOn.stdout).toContain('--active-source phys-addr=1.2.0.0');
    expect(dryOn.stdout).toContain(`${mockXset} dpms force on`);
    expect(dryOn.stdout).toContain(`${mockXset} s off -dpms`);

    await execFileAsync('bash', [DISPLAY_SCRIPT, 'off'], { env });
    expect(fs.readFileSync(cecLog, 'utf8')).toContain(`-d ${cecDev} --playback --to 0 --standby`);
    expect(fs.readFileSync(xsetLog, 'utf8')).toContain('dpms force off');

    fs.writeFileSync(tvStateFile, 'standby');
    fs.writeFileSync(dpmsStateFile, 'Monitor is Off');
    const statusOff = await execFileAsync('bash', [DISPLAY_SCRIPT, 'status'], { env });
    expect(JSON.parse(statusOff.stdout)).toEqual({
      backend: 'cec',
      tvPower: 'standby',
      dpms: 'off',
    });

    await execFileAsync('bash', [DISPLAY_SCRIPT, 'on'], { env });
    expect(fs.readFileSync(cecLog, 'utf8')).toContain('--image-view-on');
    expect(fs.readFileSync(cecLog, 'utf8')).toContain('--active-source phys-addr=1.2.0.0');
    expect(fs.readFileSync(xsetLog, 'utf8')).toContain('s off -dpms');
  });

  it('falls back to cec-client (USB-CEC) when /dev/cec* is absent', async () => {
    const tmp = makeTempDir('jkbox-display-cecclient-');
    const emptyDev = path.join(tmp, 'dev');
    fs.mkdirSync(emptyDev, { recursive: true });

    const cecLog = path.join(tmp, 'cec-client.log');
    const xsetLog = path.join(tmp, 'xset.log');

    const mockCecClient = writeExecutable(
      path.join(tmp, 'mock-cec-client'),
      `
if [ "\${1:-}" = "-l" ]; then
  printf 'Found devices: 1\\ndevice: 1\\n'
  exit 0
fi
stdin_data="$(cat)"
printf 'ARGS:%s|STDIN:%s\\n' "$*" "$(printf '%s' "$stdin_data" | tr '\\n' ';')" >> "${cecLog}"
if printf '%s' "$stdin_data" | grep -q 'pow 0'; then
  printf 'power status: on\\n'
fi
`,
    );

    const mockXset = writeExecutable(
      path.join(tmp, 'mock-xset'),
      `
if [ "\${1:-}" = "q" ]; then
  printf 'DPMS (Energy Star):\\n  DPMS is Enabled\\n  Monitor is On\\n'
  exit 0
fi
printf '%s\\n' "$*" >> "${xsetLog}"
`,
    );

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      DISPLAY: ':0',
      JKBOX_DEV_DIR: emptyDev,
      JKBOX_CEC_CTL_BIN: path.join(tmp, 'missing-cec-ctl'),
      JKBOX_CEC_CLIENT_BIN: mockCecClient,
      JKBOX_XSET_BIN: mockXset,
    };

    const status = await execFileAsync('bash', [DISPLAY_SCRIPT, 'status', '--dry-run'], { env });
    expect(JSON.parse(status.stdout)).toEqual({
      backend: 'cec',
      tvPower: 'on',
      dpms: 'on',
    });

    await execFileAsync('bash', [DISPLAY_SCRIPT, 'off'], { env });
    await execFileAsync('bash', [DISPLAY_SCRIPT, 'on'], { env });

    const cecCalls = fs.readFileSync(cecLog, 'utf8');
    expect(cecCalls).toContain('ARGS:-s -d 1|STDIN:standby 0');
    expect(cecCalls).toContain('ARGS:-s -d 1|STDIN:on 0;as');
    expect(fs.readFileSync(xsetLog, 'utf8')).toContain('dpms force off');
    expect(fs.readFileSync(xsetLog, 'utf8')).toContain('dpms force on');
  });

  it('supports dpms-only backend when no CEC hardware/tools are available', async () => {
    const tmp = makeTempDir('jkbox-display-dpms-');
    const emptyDev = path.join(tmp, 'dev');
    fs.mkdirSync(emptyDev, { recursive: true });

    const mockXset = writeExecutable(
      path.join(tmp, 'mock-xset'),
      `
if [ "\${1:-}" = "q" ]; then
  printf 'DPMS (Energy Star):\\n  DPMS is Enabled\\n  Monitor is Off\\n'
  exit 0
fi
`,
    );

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      DISPLAY: ':0',
      JKBOX_DEV_DIR: emptyDev,
      JKBOX_CEC_CTL_BIN: path.join(tmp, 'missing-cec-ctl'),
      JKBOX_CEC_CLIENT_BIN: path.join(tmp, 'missing-cec-client'),
      JKBOX_XSET_BIN: mockXset,
    };

    const status = await execFileAsync('bash', [DISPLAY_SCRIPT, 'status'], { env });
    expect(JSON.parse(status.stdout)).toEqual({
      backend: 'dpms',
      tvPower: 'unknown',
      dpms: 'off',
    });

    const dryOff = await execFileAsync('bash', [DISPLAY_SCRIPT, 'off', '--dry-run'], { env });
    expect(dryOff.stdout).toContain(`${mockXset} +dpms`);
    expect(dryOff.stdout).toContain(`${mockXset} dpms force off`);
  });

  it('supports none backend and survives CEC timeouts without failing fatally', async () => {
    const tmp = makeTempDir('jkbox-display-none-');
    const emptyDev = path.join(tmp, 'dev');
    fs.mkdirSync(emptyDev, { recursive: true });

    const noneEnv: NodeJS.ProcessEnv = {
      ...process.env,
      DISPLAY: ':0',
      JKBOX_DEV_DIR: emptyDev,
      JKBOX_CEC_CTL_BIN: path.join(tmp, 'missing-cec-ctl'),
      JKBOX_CEC_CLIENT_BIN: path.join(tmp, 'missing-cec-client'),
      JKBOX_XSET_BIN: path.join(tmp, 'missing-xset'),
    };

    const status = await execFileAsync('bash', [DISPLAY_SCRIPT, 'status'], { env: noneEnv });
    expect(JSON.parse(status.stdout)).toEqual({
      backend: 'none',
      tvPower: 'unknown',
      dpms: 'on',
    });

    await expect(execFileAsync('bash', [DISPLAY_SCRIPT, 'off'], { env: noneEnv })).resolves.toBeDefined();
    await expect(execFileAsync('bash', [DISPLAY_SCRIPT, 'on'], { env: noneEnv })).resolves.toBeDefined();

    // Timeout resilience with cec-ctl returning 124
    const devWithCec = path.join(tmp, 'dev-cec');
    fs.mkdirSync(devWithCec, { recursive: true });
    fs.writeFileSync(path.join(devWithCec, 'cec0'), '');
    const xsetLog = path.join(tmp, 'xset-timeout.log');

    const timeoutCecCtl = writeExecutable(path.join(tmp, 'timeout-cec-ctl'), 'exit 124');
    const mockXset = writeExecutable(
      path.join(tmp, 'mock-xset'),
      `printf '%s\\n' "$*" >> "${xsetLog}"`,
    );

    const timeoutRes = await execFileAsync('bash', [DISPLAY_SCRIPT, 'off'], {
      env: {
        ...noneEnv,
        JKBOX_DEV_DIR: devWithCec,
        JKBOX_CEC_CTL_BIN: timeoutCecCtl,
        JKBOX_XSET_BIN: mockXset,
      },
    });
    expect(timeoutRes.stderr).toContain('AVISO');
    expect(fs.readFileSync(xsetLog, 'utf8')).toContain('dpms force off');

    await expect(execFileAsync('bash', [DISPLAY_SCRIPT, 'invalid-action'], { env: noneEnv })).rejects.toThrow();
  });
});

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { YtdlpError } from '../src/lib/ytdlpErrors.js';
import { YtDlp } from '../src/services/ytdlp.js';

const BOT_CHECK = "ERROR: [youtube] abc: Sign in to confirm you’re not a bot. Use --cookies-from-browser or --cookies";
const dirs: string[] = [];

/** Fake yt-dlp: fails with `stderr` for the first `failures` calls, then prints `stdout`. Counts calls in a file. */
function fakeYtdlp(failures: number, stderr: string, stdout = '{"entries":[]}'): { bin: string; calls: () => number } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jkbox-fake-ytdlp-'));
  dirs.push(dir);
  const counter = path.join(dir, 'count');
  const bin = path.join(dir, 'yt-dlp');
  fs.writeFileSync(
    bin,
    `#!/bin/sh
n=$(cat "${counter}" 2>/dev/null || echo 0)
n=$((n+1))
echo $n > "${counter}"
if [ "$n" -le ${failures} ]; then echo '${stderr}' >&2; exit 1; fi
echo '${stdout}'
`,
    { mode: 0o755 },
  );
  return { bin, calls: () => Number(fs.readFileSync(counter, 'utf8')) };
}

afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe('YtDlp: bot check transitório (#106)', () => {
  it('tenta de novo após bot check e resolve quando o YouTube libera', async () => {
    const fake = fakeYtdlp(2, BOT_CHECK);
    const ytdlp = new YtDlp(fake.bin, 'm4a', [], { botCheckRetryDelaysMs: [1, 1], minSpacingMs: 0 });
    await expect(ytdlp.search('qualquer')).resolves.toEqual([]);
    expect(fake.calls()).toBe(3);
  });

  it('desiste após esgotar as tentativas e propaga o bot_check classificado', async () => {
    const fake = fakeYtdlp(99, BOT_CHECK);
    const ytdlp = new YtDlp(fake.bin, 'm4a', [], { botCheckRetryDelaysMs: [1, 1], minSpacingMs: 0 });
    const err = await ytdlp.search('qualquer').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(YtdlpError);
    expect((err as YtdlpError).kind).toBe('bot_check');
    expect(fake.calls()).toBe(3);
  });

  it('não repete erros que não são bot check', async () => {
    const fake = fakeYtdlp(99, 'ERROR: [youtube] abc: Video unavailable');
    const ytdlp = new YtDlp(fake.bin, 'm4a', [], { botCheckRetryDelaysMs: [1, 1], minSpacingMs: 0 });
    const err = await ytdlp.search('qualquer').catch((e: unknown) => e);
    expect((err as YtdlpError).kind).toBe('unavailable');
    expect(fake.calls()).toBe(1);
  });

  it('espaça o início de chamadas consecutivas', async () => {
    const fake = fakeYtdlp(0, '');
    const ytdlp = new YtDlp(fake.bin, 'm4a', [], { minSpacingMs: 120 });
    const startedAt = Date.now();
    await Promise.all([ytdlp.search('a'), ytdlp.search('b'), ytdlp.search('c')]);
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(220);
    expect(fake.calls()).toBe(3);
  });
});

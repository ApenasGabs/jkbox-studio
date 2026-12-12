import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AlexaRequestVerifier,
  AlexaVerificationError,
  validateCertChainUrl,
  verifyTimestamp,
} from '../src/lib/alexaVerify.js';

const hasOpenssl = (() => {
  try {
    execFileSync('openssl', ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

const CHAIN_URL = 'https://s3.amazonaws.com/echo.api/echo-api-cert.pem';
const SKILL_ID = 'amzn1.ask.skill.test';

describe('validateCertChainUrl', () => {
  it.each([
    'https://s3.amazonaws.com/echo.api/echo-api-cert.pem',
    'https://s3.amazonaws.com:443/echo.api/echo-api-cert.pem',
    'https://s3.amazonaws.com/echo.api/../echo.api/echo-api-cert.pem',
    'HTTPS://s3.AmazonAws.com/echo.api/echo-api-cert.pem',
  ])('accepts %s', (url) => {
    expect(validateCertChainUrl(url)).toMatch(/^https:\/\/s3\.amazonaws\.com\/echo\.api\//);
  });

  it.each([
    undefined,
    'http://s3.amazonaws.com/echo.api/echo-api-cert.pem',
    'https://notamazon.com/echo.api/echo-api-cert.pem',
    'https://s3.amazonaws.com/EcHo.aPi/echo-api-cert.pem',
    'https://s3.amazonaws.com:563/echo.api/echo-api-cert.pem',
    'https://s3.amazonaws.com/invalid.path/echo-api-cert.pem',
    'https://s3.amazonaws.com/echo.api/../invalid.path/cert.pem',
    'https://s3.amazonaws.com/echo.api/%E0%A4%A.pem',
    'https://s3.amazonaws.com/echo.api/echo-api-cert.pem?x=1',
    'https://s3.amazonaws.com/echo.api/echo-api-cert.pem#frag',
    'https://user:pw@s3.amazonaws.com/echo.api/echo-api-cert.pem',
    'https://s3.amazonaws.com/echo.api/..%5C..%5Cevil%5Ccert.pem',
    'https://s3.amazonaws.com/echo.api/a%3Fx=1',
    'https://s3.amazonaws.com/echo.api/a%23frag',
    'https://s3.amazonaws.com/echo.api/a%2525.pem',
  ])('rejects %s', (url) => {
    expect(() => validateCertChainUrl(url)).toThrow(AlexaVerificationError);
  });
});

it('normalizes accepted URLs to one canonical cache key', () => {
  expect(validateCertChainUrl('HTTPS://s3.AmazonAws.com:443/echo.api/../echo.api/echo-api-cert.pem')).toBe(
    'https://s3.amazonaws.com/echo.api/echo-api-cert.pem',
  );
});

describe('verifyTimestamp', () => {
  const now = Date.parse('2026-12-12T12:00:00Z');
  it('accepts within 150 s and rejects outside or invalid', () => {
    expect(() => verifyTimestamp('2026-12-12T11:58:00Z', now)).not.toThrow();
    expect(() => verifyTimestamp('2026-12-12T11:57:00Z', now)).toThrow(AlexaVerificationError);
    expect(() => verifyTimestamp(undefined, now)).toThrow(AlexaVerificationError);
  });
});

describe.skipIf(!hasOpenssl)('AlexaRequestVerifier (certificados gerados com openssl)', () => {
  let dir = '';
  let caPem = '';
  let goodChain = '';
  let wrongSanChain = '';
  let wildcardChain = '';
  let wildcardKey: crypto.KeyObject;
  let nonCaChain = '';
  let nonCaKey: crypto.KeyObject;
  let leafKey: crypto.KeyObject;
  let wrongKey: crypto.KeyObject;

  const ssl = (...args: string[]) => execFileSync('openssl', args, { cwd: dir, stdio: 'pipe' });
  const makeLeaf = (name: string, san: string, issuer = 'ca') => {
    ssl('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', `${name}.key`, '-out', `${name}.csr`, '-subj', `/CN=${name}`);
    fs.writeFileSync(path.join(dir, `${name}.ext`), `subjectAltName=DNS:${san}\nbasicConstraints=CA:FALSE\n`);
    ssl('x509', '-req', '-in', `${name}.csr`, '-CA', `${issuer}.pem`, '-CAkey', `${issuer}.key`, '-CAcreateserial',
      '-out', `${name}.pem`, '-days', '2', '-sha256', '-extfile', `${name}.ext`);
    return {
      pem: fs.readFileSync(path.join(dir, `${name}.pem`), 'utf8'),
      key: crypto.createPrivateKey(fs.readFileSync(path.join(dir, `${name}.key`))),
    };
  };

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jkbox-alexa-'));
    ssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'ca.key', '-out', 'ca.pem', '-days', '2',
      '-subj', '/CN=JKBox Test Root', '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign');
    caPem = fs.readFileSync(path.join(dir, 'ca.pem'), 'utf8');
    const good = makeLeaf('good', 'echo-api.amazon.com');
    const wrong = makeLeaf('wrong', 'evil.example.com');
    goodChain = good.pem + caPem;
    wrongSanChain = wrong.pem + caPem;
    leafKey = good.key;
    wrongKey = wrong.key;
    const wildcard = makeLeaf('wild', '*.amazon.com');
    wildcardChain = wildcard.pem + caPem;
    wildcardKey = wildcard.key;
    // "Intermediate" that is a plain leaf (CA:FALSE) illegitimately issuing an echo-api certificate.
    const forged = makeLeaf('forged', 'echo-api.amazon.com', 'wrong');
    nonCaChain = forged.pem + wrong.pem + caPem;
    nonCaKey = forged.key;
  });

  afterAll(() => {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  const body = (overrides: Record<string, unknown> = {}) =>
    Buffer.from(
      JSON.stringify({
        version: '1.0',
        context: { System: { application: { applicationId: SKILL_ID } } },
        request: { type: 'LaunchRequest', timestamp: new Date().toISOString() },
        ...overrides,
      }),
    );
  const sign = (raw: Buffer, key: crypto.KeyObject) => crypto.sign('sha256', raw, key).toString('base64');
  const verifier = (chainPem: string, roots: string[] = []) => {
    let fetches = 0;
    const fetchFn = (async () => {
      fetches += 1;
      return new Response(chainPem, { status: 200 });
    }) as typeof fetch;
    const v = new AlexaRequestVerifier({ skillId: SKILL_ID, verifySignature: true, fetchFn, trustedRootsPem: roots });
    return { v, fetches: () => fetches };
  };

  it('accepts a correctly signed request and caches the certificate chain', async () => {
    const { v, fetches } = verifier(goodChain, [caPem]);
    const raw = body();
    const envelope = await v.verify(raw, { certChainUrl: CHAIN_URL, signature256: sign(raw, leafKey) });
    expect((envelope.request as { type: string }).type).toBe('LaunchRequest');
    const raw2 = body();
    await v.verify(raw2, { certChainUrl: CHAIN_URL, signature256: sign(raw2, leafKey) });
    expect(fetches()).toBe(1);
  });

  it('rejects a tampered body', async () => {
    const { v } = verifier(goodChain, [caPem]);
    const raw = body();
    const signature256 = sign(raw, leafKey);
    const tampered = Buffer.from(raw.toString().replace('LaunchRequest', 'IntentRequest'));
    await expect(v.verify(tampered, { certChainUrl: CHAIN_URL, signature256 })).rejects.toThrow('assinatura inválida');
  });

  it('rejects a missing signature header', async () => {
    const { v } = verifier(goodChain, [caPem]);
    await expect(v.verify(body(), { certChainUrl: CHAIN_URL })).rejects.toThrow('Signature-256 ausente');
  });

  it('rejects a certificate without echo-api.amazon.com in the SAN', async () => {
    const { v } = verifier(wrongSanChain, [caPem]);
    const raw = body();
    await expect(v.verify(raw, { certChainUrl: CHAIN_URL, signature256: sign(raw, wrongKey) })).rejects.toThrow('SAN');
  });

  it('rejects a wildcard SAN (exact echo-api.amazon.com required)', async () => {
    const { v } = verifier(wildcardChain, [caPem]);
    const raw = body();
    await expect(v.verify(raw, { certChainUrl: CHAIN_URL, signature256: sign(raw, wildcardKey) })).rejects.toThrow('SAN');
  });

  it('rejects a chain whose intermediate is not a CA', async () => {
    const { v } = verifier(nonCaChain, [caPem]);
    const raw = body();
    await expect(v.verify(raw, { certChainUrl: CHAIN_URL, signature256: sign(raw, nonCaKey) })).rejects.toThrow(
      'cadeia de certificados quebrada',
    );
  });

  it('de-duplicates concurrent certificate downloads', async () => {
    const { v, fetches } = verifier(goodChain, [caPem]);
    const a = body();
    const b = body();
    await Promise.all([
      v.verify(a, { certChainUrl: CHAIN_URL, signature256: sign(a, leafKey) }),
      v.verify(b, { certChainUrl: CHAIN_URL, signature256: sign(b, leafKey) }),
    ]);
    expect(fetches()).toBe(1);
  });

  it('rejects a chain that does not end at a trusted root', async () => {
    const { v } = verifier(goodChain, []);
    const raw = body();
    await expect(v.verify(raw, { certChainUrl: CHAIN_URL, signature256: sign(raw, leafKey) })).rejects.toThrow(
      'CA confiável',
    );
  });

  it('rejects a foreign skill id and a stale timestamp', async () => {
    const { v } = verifier(goodChain, [caPem]);
    const foreign = body({ context: { System: { application: { applicationId: 'amzn1.ask.skill.other' } } } });
    await expect(v.verify(foreign, { certChainUrl: CHAIN_URL, signature256: sign(foreign, leafKey) })).rejects.toThrow(
      'applicationId',
    );
    const stale = body({ request: { type: 'LaunchRequest', timestamp: '2020-01-01T00:00:00Z' } });
    await expect(v.verify(stale, { certChainUrl: CHAIN_URL, signature256: sign(stale, leafKey) })).rejects.toThrow(
      'timestamp',
    );
  });

  it('still checks timestamp and skill id when signature verification is disabled', async () => {
    const v = new AlexaRequestVerifier({ skillId: SKILL_ID, verifySignature: false });
    await expect(v.verify(body(), {})).resolves.toBeTruthy();
    const foreign = body({ context: { System: { application: { applicationId: 'x' } } } });
    await expect(v.verify(foreign, {})).rejects.toThrow('applicationId');
  });
});

import crypto, { X509Certificate } from 'node:crypto';
import path from 'node:path';
import tls from 'node:tls';

/**
 * Verification required for self-hosted Alexa skill endpoints (#157):
 * https://developer.amazon.com/en-US/docs/alexa/custom-skills/host-a-custom-skill-as-a-web-service.html
 * Implemented with node:crypto only (no ask-sdk dependency).
 */

export class AlexaVerificationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AlexaVerificationError';
  }
}

export const ALEXA_SAN = 'echo-api.amazon.com';
export const ALEXA_TIMESTAMP_TOLERANCE_MS = 150_000;

/** Validates `SignatureCertChainUrl` per Amazon's rules; returns the normalized URL. */
export function validateCertChainUrl(raw: string | undefined): string {
  if (!raw) throw new AlexaVerificationError('SignatureCertChainUrl ausente');
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new AlexaVerificationError('SignatureCertChainUrl inválida');
  }
  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(url.pathname);
  } catch {
    throw new AlexaVerificationError('SignatureCertChainUrl inválida');
  }
  // Decoded backslashes/`?`/`#`/`%` would be re-interpreted by the URL parser (`\` → `/`) and escape /echo.api/.
  if (/[\\?#%]/.test(decodedPath)) throw new AlexaVerificationError('SignatureCertChainUrl inválida');
  const normalizedPath = path.posix.normalize(decodedPath);
  if (
    url.protocol !== 'https:' ||
    url.hostname.toLowerCase() !== 's3.amazonaws.com' ||
    (url.port !== '' && url.port !== '443') ||
    url.search !== '' ||
    url.hash !== '' ||
    url.username !== '' ||
    url.password !== '' ||
    !normalizedPath.startsWith('/echo.api/')
  ) {
    throw new AlexaVerificationError('SignatureCertChainUrl fora do domínio da Amazon');
  }
  // Canonical cache key: no port/query/fragment variations can create new entries.
  const canonical = new URL(normalizedPath, 'https://s3.amazonaws.com');
  if (canonical.search !== '' || canonical.hash !== '' || !canonical.pathname.startsWith('/echo.api/')) {
    throw new AlexaVerificationError('SignatureCertChainUrl fora do domínio da Amazon');
  }
  return canonical.toString();
}

export function parsePemChain(pem: string): X509Certificate[] {
  const blocks = pem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? [];
  return blocks.map((block) => new X509Certificate(block));
}

function withinValidity(cert: X509Certificate, nowMs: number): boolean {
  return Date.parse(cert.validFrom) <= nowMs && nowMs <= Date.parse(cert.validTo);
}

/** Validates the leaf + chain up to a trusted root. Returns the leaf certificate. */
export function validateChain(chain: X509Certificate[], trustedRoots: X509Certificate[], nowMs: number): X509Certificate {
  const leaf = chain[0];
  if (!leaf) throw new AlexaVerificationError('cadeia de certificados vazia');
  if (!leaf.checkHost(ALEXA_SAN, { subject: 'never', wildcards: false })) {
    throw new AlexaVerificationError(`certificado não contém ${ALEXA_SAN} no SAN`);
  }
  for (const cert of chain) {
    if (!withinValidity(cert, nowMs)) throw new AlexaVerificationError('certificado fora da validade');
  }
  for (let i = 0; i < chain.length - 1; i += 1) {
    const cert = chain[i]!;
    const issuer = chain[i + 1]!;
    if (!issuer.ca || !cert.checkIssued(issuer) || !cert.verify(issuer.publicKey)) {
      throw new AlexaVerificationError('cadeia de certificados quebrada');
    }
  }
  const top = chain[chain.length - 1]!;
  const anchored = trustedRoots.some(
    (root) =>
      root.ca &&
      withinValidity(root, nowMs) &&
      (root.fingerprint256 === top.fingerprint256 || (top.checkIssued(root) && top.verify(root.publicKey))),
  );
  if (!anchored) throw new AlexaVerificationError('cadeia não termina em uma CA confiável');
  return leaf;
}

export function verifyBodySignature(leaf: X509Certificate, rawBody: Buffer, signatureB64: string | undefined): void {
  if (!signatureB64) throw new AlexaVerificationError('cabeçalho Signature-256 ausente');
  const signature = Buffer.from(signatureB64, 'base64');
  if (signature.length === 0 || !crypto.verify('sha256', rawBody, leaf.publicKey, signature)) {
    throw new AlexaVerificationError('assinatura inválida');
  }
}

export function verifyTimestamp(timestamp: unknown, nowMs: number): void {
  const at = typeof timestamp === 'string' ? Date.parse(timestamp) : Number.NaN;
  if (!Number.isFinite(at) || Math.abs(nowMs - at) > ALEXA_TIMESTAMP_TOLERANCE_MS) {
    throw new AlexaVerificationError('timestamp fora da janela de 150 s');
  }
}

/** applicationId lives in `context.System.application` (always) and `session.application` (sessions). */
export function extractApplicationId(envelope: unknown): string | null {
  const env = envelope as {
    context?: { System?: { application?: { applicationId?: unknown } } };
    session?: { application?: { applicationId?: unknown } };
  } | null;
  const id = env?.context?.System?.application?.applicationId ?? env?.session?.application?.applicationId;
  return typeof id === 'string' ? id : null;
}

export interface AlexaVerifierOptions {
  skillId: string;
  verifySignature: boolean;
  fetchFn?: typeof fetch;
  now?: () => number;
  /** PEM roots; defaults to Node's bundled Mozilla CA store. */
  trustedRootsPem?: readonly string[];
}

export interface AlexaHeaders {
  certChainUrl?: string;
  signature256?: string;
}

/** Amazon uses a single chain URL; a small cap keeps memory bounded even under abuse. */
const CERT_CACHE_MAX = 8;

export class AlexaRequestVerifier {
  private readonly cache = new Map<string, { leaf: X509Certificate; expiresAt: number }>();
  private readonly inflight = new Map<string, Promise<X509Certificate>>();
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private roots: X509Certificate[] | null = null;

  constructor(private readonly options: AlexaVerifierOptions) {
    this.fetchFn = options.fetchFn ?? fetch;
    this.now = options.now ?? Date.now;
  }

  /** Verifies the raw request and returns the parsed envelope. Throws AlexaVerificationError. */
  async verify(rawBody: Buffer, headers: AlexaHeaders): Promise<Record<string, unknown>> {
    const nowMs = this.now();
    if (this.options.verifySignature) {
      const leaf = await this.leafFor(validateCertChainUrl(headers.certChainUrl), nowMs);
      verifyBodySignature(leaf, rawBody, headers.signature256);
    }
    let envelope: Record<string, unknown>;
    try {
      envelope = JSON.parse(rawBody.toString('utf8')) as Record<string, unknown>;
    } catch {
      throw new AlexaVerificationError('corpo JSON inválido');
    }
    if (!envelope || typeof envelope !== 'object') throw new AlexaVerificationError('corpo JSON inválido');
    verifyTimestamp((envelope.request as { timestamp?: unknown } | undefined)?.timestamp, nowMs);
    if (extractApplicationId(envelope) !== this.options.skillId) {
      throw new AlexaVerificationError('applicationId não corresponde a ALEXA_SKILL_ID');
    }
    return envelope;
  }

  private trustedRoots(): X509Certificate[] {
    if (!this.roots) {
      const pems = this.options.trustedRootsPem ?? tls.rootCertificates;
      this.roots = pems.flatMap((pem) => {
        try {
          return [new X509Certificate(pem)];
        } catch {
          return [];
        }
      });
    }
    return this.roots;
  }

  private leafFor(url: string, nowMs: number): Promise<X509Certificate> {
    const cached = this.cache.get(url);
    if (cached && nowMs < cached.expiresAt) return Promise.resolve(cached.leaf);
    const pending = this.inflight.get(url);
    if (pending) return pending;
    const job = this.fetchLeaf(url, nowMs).finally(() => this.inflight.delete(url));
    this.inflight.set(url, job);
    return job;
  }

  private async fetchLeaf(url: string, nowMs: number): Promise<X509Certificate> {
    let pem: string;
    try {
      const res = await this.fetchFn(url, { signal: AbortSignal.timeout(5_000), redirect: 'error' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      pem = await res.text();
    } catch (err) {
      throw new AlexaVerificationError(`falha ao baixar certificado: ${(err as Error).message}`);
    }
    const chain = parsePemChain(pem);
    const leaf = validateChain(chain, this.trustedRoots(), nowMs);
    const expiresAt = Math.min(...chain.map((cert) => Date.parse(cert.validTo)));
    if (this.cache.size >= CERT_CACHE_MAX) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    this.cache.set(url, { leaf, expiresAt });
    return leaf;
  }
}

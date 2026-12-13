import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as asn1js from 'asn1js';
import * as x509 from '@peculiar/x509';
import { timingSafeEqual } from 'node:crypto';

import { AttestationRejectedError } from './attestation.errors';
import type { VerifiedAttestation } from './attestation.interface';
import { compressP256 } from './app-attest.verifier';
import { GOOGLE_ATTESTATION_ROOTS } from './roots';

/** Android's key attestation extension. */
const KEY_ATTESTATION_OID = '1.3.6.1.4.1.11129.2.1.17';

/**
 * The app the attested key must belong to, as the device reports it in the
 * attestationApplicationId authorization. A genuine Google-rooted chain from
 * any other app on the phone would otherwise pass every check here.
 */
export const ANDROID_PACKAGE_NAME = 'xyz.entrypointlabs.prydd';

/**
 * SHA-256 of the certificate that signs Prydd's release APK. A package name is
 * free for anyone to claim; this is what only our builds carry.
 *
 * ANDROID_SIGNING_CERT_SHA256 replaces it for local and preview builds. The
 * React Native debug key is public, so never list it in production.
 */
export const RELEASE_SIGNING_CERT =
  '3ac185bcd0d1d118b6940cb46954e697aa1e350b0a6930569f9db4d58e037e49';

/** Tags inside an AuthorizationList. */
const NO_AUTH_REQUIRED_TAG = 503;
const USER_AUTH_TYPE_TAG = 504;
const AUTH_TIMEOUT_TAG = 505;
const ATTESTATION_APPLICATION_ID_TAG = 709;

/** HardwareAuthenticatorType is a bit set. */
const AUTH_PASSWORD = 1n;
const AUTH_BIOMETRIC = 2n;

/** The app's AUTH_VALIDITY_SECONDS. */
const MAX_AUTH_TIMEOUT_SECONDS = 5n;

/**
 * SecurityLevel from the attestation schema. Software (0) means the key is not
 * in hardware at all, which is exactly the case this whole check exists to
 * reject.
 */
const SECURITY_LEVEL = { software: 0, trustedEnvironment: 1, strongBox: 2 };

/**
 * Verifies an Android hardware key attestation.
 *
 * The chain proves the leaf was issued by Google's attestation CA, and the
 * extension says what the device actually did. Both halves are needed: a valid
 * chain with `securityLevel: software` is a genuine Google-signed statement
 * that the key is *not* in hardware, and reading only the chain would treat
 * that as a pass.
 */
@Injectable()
export class KeyAttestationVerifier {
  constructor(private readonly config: ConfigService) {}

  private get signingCerts(): string[] {
    const configured = this.config.get<string>('ANDROID_SIGNING_CERT_SHA256');
    return (configured || RELEASE_SIGNING_CERT)
      .split(',')
      .map((digest) => digest.replace(/[:\s]/g, '').toLowerCase());
  }

  async verify(
    attestation: string,
    nonce: string,
  ): Promise<VerifiedAttestation> {
    const chain = parseChain(attestation);
    await assertChainToGoogleRoot(chain);

    const leaf = chain[0];
    const record = parseAttestationExtension(leaf);

    assertChallenge(record.challenge, nonce);
    assertApplication(record.packageNames, ANDROID_PACKAGE_NAME);
    assertSignedBy(record.signingCerts, this.signingCerts);
    assertFingerprintBound(record);

    const security = readSecurityLevel(record.keymasterSecurityLevel);
    return {
      hardwarePublicKey: compressP256(uncompressedKey(leaf)).toString('hex'),
      security,
    };
  }
}

/** Base64 of a JSON array of PEM strings, leaf first. */
function parseChain(attestation: string): x509.X509Certificate[] {
  let pems: unknown;
  try {
    pems = JSON.parse(Buffer.from(attestation, 'base64').toString('utf8'));
  } catch {
    throw new AttestationRejectedError('attestation chain is not valid JSON');
  }

  if (!Array.isArray(pems) || pems.length === 0) {
    throw new AttestationRejectedError('attestation chain is empty');
  }

  try {
    return pems.map((pem) => new x509.X509Certificate(String(pem)));
  } catch (cause) {
    throw new AttestationRejectedError(
      `attestation chain did not parse: ${describe(cause)}`,
    );
  }
}

async function assertChainToGoogleRoot(
  chain: x509.X509Certificate[],
): Promise<void> {
  const roots = GOOGLE_ATTESTATION_ROOTS.map(
    (pem) => new x509.X509Certificate(pem),
  );
  const builder = new x509.X509ChainBuilder({
    certificates: [...chain, ...roots],
  });

  let built: x509.X509Certificate[];
  try {
    built = await builder.build(chain[0]);
  } catch (cause) {
    throw new AttestationRejectedError(
      `certificate chain did not build: ${describe(cause)}`,
    );
  }

  const anchor = built[built.length - 1];
  if (!anchor || !roots.some((root) => anchor.equal(root))) {
    throw new AttestationRejectedError(
      'certificate chain does not terminate at a Google attestation root',
    );
  }

  const now = new Date();
  for (const cert of built) {
    if (cert.notBefore > now || cert.notAfter < now) {
      throw new AttestationRejectedError(
        'certificate chain contains an expired certificate',
      );
    }
  }
}

export interface AttestationRecord {
  challenge: Buffer;
  keymasterSecurityLevel: number;
  /** Every package the attestationApplicationId names. */
  packageNames: string[];
  /** SHA-256 of each certificate the app was signed with, lowercase hex. */
  signingCerts: string[];
  /** Whether either list lets the key sign with nobody present. */
  noAuthRequired: boolean;
  /** Read from the hardware-enforced list only. */
  userAuthType: bigint | null;
  authTimeoutSeconds: bigint | null;
}

function parseAttestationExtension(
  leaf: x509.X509Certificate,
): AttestationRecord {
  const extension = leaf.getExtension(KEY_ATTESTATION_OID);
  if (!extension) {
    throw new AttestationRejectedError(
      'leaf certificate carries no key attestation extension, so the key is not attested',
    );
  }
  return parseKeyDescription(extension.value);
}

/**
 * KeyDescription ::= SEQUENCE {
 *   attestationVersion INTEGER, attestationSecurityLevel ENUMERATED,
 *   keymasterVersion INTEGER, keymasterSecurityLevel ENUMERATED,
 *   attestationChallenge OCTET_STRING, uniqueId OCTET_STRING,
 *   softwareEnforced AuthorizationList, teeEnforced AuthorizationList }
 *
 * The device enforces what the authorization lists say, so they are how we
 * learn what it will demand before signing. A key that demands nothing can be
 * driven by a script.
 */
export function parseKeyDescription(der: ArrayBuffer): AttestationRecord {
  const parsed = asn1js.fromBER(der);
  if (parsed.offset === -1) {
    throw new AttestationRejectedError(
      'key attestation extension is malformed',
    );
  }

  const values = (parsed.result as asn1js.Sequence).valueBlock.value;
  const securityLevel = values[3];
  const challenge = values[4];

  if (
    !(securityLevel instanceof asn1js.Enumerated) ||
    !(challenge instanceof asn1js.OctetString)
  ) {
    throw new AttestationRejectedError(
      'key attestation extension has an unexpected shape',
    );
  }

  return {
    keymasterSecurityLevel: securityLevel.valueBlock.valueDec,
    challenge: Buffer.from(challenge.valueBlock.valueHexView),
    ...readApplication([values[6], values[7]]),
    noAuthRequired: [values[6], values[7]].some(
      (list) => authorization(list, NO_AUTH_REQUIRED_TAG) !== undefined,
    ),
    userAuthType: readInteger(values[7], USER_AUTH_TYPE_TAG),
    authTimeoutSeconds: readInteger(values[7], AUTH_TIMEOUT_TAG),
  };
}

/** The value under an explicit tag of an AuthorizationList. */
function authorization(
  list: asn1js.AsnType | undefined,
  tag: number,
): asn1js.AsnType | undefined {
  if (!(list instanceof asn1js.Sequence)) return undefined;
  const tagged = list.valueBlock.value.find(
    (entry) => entry.idBlock.tagClass === 3 && entry.idBlock.tagNumber === tag,
  );
  return tagged instanceof asn1js.Constructed
    ? tagged.valueBlock.value[0]
    : undefined;
}

function readInteger(
  list: asn1js.AsnType | undefined,
  tag: number,
): bigint | null {
  const value = authorization(list, tag);
  return value instanceof asn1js.Integer ? value.toBigInt() : null;
}

/**
 * AttestationApplicationId ::= SEQUENCE {
 *   package_infos SET OF SEQUENCE { package_name OCTET_STRING, version INTEGER },
 *   signature_digests SET OF OCTET_STRING }
 *
 * Carried inside an explicitly tagged OCTET STRING in the authorization list.
 */
function readApplication(
  lists: (asn1js.AsnType | undefined)[],
): Pick<AttestationRecord, 'packageNames' | 'signingCerts'> {
  const packageNames: string[] = [];
  const signingCerts: string[] = [];

  for (const list of lists) {
    const wrapped = authorization(list, ATTESTATION_APPLICATION_ID_TAG);
    if (!(wrapped instanceof asn1js.OctetString)) continue;

    const inner = asn1js.fromBER(wrapped.valueBlock.valueHexView);
    if (inner.offset === -1 || !(inner.result instanceof asn1js.Sequence)) {
      throw new AttestationRejectedError(
        'attestation application id is malformed',
      );
    }

    const [packageInfos, digests] = inner.result.valueBlock.value;
    if (packageInfos instanceof asn1js.Set) {
      for (const info of packageInfos.valueBlock.value) {
        const name =
          info instanceof asn1js.Sequence
            ? info.valueBlock.value[0]
            : undefined;
        if (name instanceof asn1js.OctetString) {
          packageNames.push(
            Buffer.from(name.valueBlock.valueHexView).toString('utf8'),
          );
        }
      }
    }
    if (digests instanceof asn1js.Set) {
      for (const digest of digests.valueBlock.value) {
        if (digest instanceof asn1js.OctetString) {
          signingCerts.push(
            Buffer.from(digest.valueBlock.valueHexView).toString('hex'),
          );
        }
      }
    }
  }

  return { packageNames, signingCerts };
}

export function assertApplication(
  packageNames: string[],
  expected: string,
): void {
  if (packageNames.length === 0) {
    throw new AttestationRejectedError('attestation names no application');
  }
  if (!packageNames.includes(expected)) {
    throw new AttestationRejectedError(
      'attestation was produced for a different app',
    );
  }
}

export function assertSignedBy(certs: string[], allowed: string[]): void {
  if (!certs.some((cert) => allowed.includes(cert))) {
    throw new AttestationRejectedError(
      'attestation was produced by a build we did not sign',
    );
  }
}

export function assertFingerprintBound(
  record: Pick<
    AttestationRecord,
    'noAuthRequired' | 'userAuthType' | 'authTimeoutSeconds'
  >,
): void {
  const { noAuthRequired, userAuthType, authTimeoutSeconds } = record;
  if (
    noAuthRequired ||
    userAuthType === null ||
    (userAuthType & AUTH_BIOMETRIC) === 0n ||
    (userAuthType & AUTH_PASSWORD) !== 0n ||
    (authTimeoutSeconds ?? 0n) > MAX_AUTH_TIMEOUT_SECONDS
  ) {
    throw new AttestationRejectedError(
      'key does not require a biometric for each use',
    );
  }
}

function assertChallenge(challenge: Buffer, nonce: string): void {
  const expected = Buffer.from(nonce, 'utf8');
  if (
    challenge.length !== expected.length ||
    !timingSafeEqual(challenge, expected)
  ) {
    throw new AttestationRejectedError(
      'attestation was not produced for this nonce',
    );
  }
}

function readSecurityLevel(level: number): 'strongbox' | 'tee' {
  if (level === SECURITY_LEVEL.strongBox) return 'strongbox';
  if (level === SECURITY_LEVEL.trustedEnvironment) return 'tee';

  // StrongBox falls back to TEE silently, which is acceptable. Falling back to
  // software is not: the key would be extractable and S2 would be decorative.
  throw new AttestationRejectedError(
    `key is not hardware-backed (security level ${level})`,
  );
}

function uncompressedKey(leaf: x509.X509Certificate): Buffer {
  const spki = Buffer.from(leaf.publicKey.rawData);
  const point = spki.subarray(spki.length - 65);
  if (point.length !== 65 || point[0] !== 0x04) {
    throw new AttestationRejectedError(
      'leaf certificate does not carry an uncompressed P-256 key',
    );
  }
  return point;
}

function describe(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

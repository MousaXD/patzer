import { createHash } from 'node:crypto';
import { statSync, fstatSync, openSync, readSync, closeSync, constants, realpathSync, type BigIntStats } from 'node:fs';
import { basename, isAbsolute } from 'node:path';
import type { LocalEngineIdentity, UciSpinOption } from '../types.js';

// Bounded memory, bounded reads even if a file grows during hashing, and
// stat-keyed caching. Never read device files, FIFOs or unbounded executables.
const MAX_FILE_BYTES = 256 * 1024 * 1024;
const digests = new Map<string, string>();
const stamp = (s: BigIntStats) =>
  s.isFile() && s.size > 0n && s.size <= BigInt(MAX_FILE_BYTES)
    ? [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join('|') : null;
export function fileStamp(path: string): string | null {
  try { return stamp(statSync(path, { bigint: true })); } catch { return null; }
}
export function digestFile(path: string): string | null {
  let fd: number | undefined;
  try {
    const before = fileStamp(path);
    if (!before) return null;
    const cached = digests.get(before);
    if (cached) return cached;
    fd = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    if (stamp(fstatSync(fd, { bigint: true })) !== before) return null;
    const hash = createHash('sha256');
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    let total = 0;
    let n: number;
    while ((n = readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      total += n;
      if (total > MAX_FILE_BYTES) return null;
      hash.update(buffer.subarray(0, n));
    }
    if (stamp(fstatSync(fd, { bigint: true })) !== before || fileStamp(path) !== before) return null;
    const digest = hash.digest('hex');
    digests.set(before, digest);
    if (digests.size > 8) digests.delete(digests.keys().next().value!);
    return digest;
  } catch { return null; }
  finally { if (fd !== undefined) closeSync(fd); }
}

export function safeNetworkName(value: string): string | null {
  // Never expose raw UCI paths, including Windows path separators on POSIX.
  const name = basename(value.replaceAll('\\', '/'));
  return /^[a-zA-Z0-9._-]{1,128}\.nnue$/i.test(name) ? name : null;
}

export function explicitNetworkPath(value: string | undefined): string | null {
  if (!value || !isAbsolute(value) || /[\r\n\0]/.test(value)) return null;
  try {
    const path = realpathSync(value);
    return safeNetworkName(path) && !/[\r\n\0]/.test(path) && fileStamp(path) ? path : null;
  } catch { return null; }
}

export interface LocalFingerprint {
  binary_sha256: string;
  eval_file_sha256: string;
  eval_file_small_sha256: string;
}

export function explicitNetworkPaths() {
  return { eval_file: explicitNetworkPath(process.env.STOCKFISH_EVAL_FILE),
    eval_file_small: explicitNetworkPath(process.env.STOCKFISH_EVAL_FILE_SMALL) };
}

export function localFingerprint(binary: string): LocalFingerprint | null {
  const paths = explicitNetworkPaths();
  if (!paths.eval_file || !paths.eval_file_small) return null;
  const files = [binary, paths.eval_file, paths.eval_file_small];
  const before = files.map(fileStamp);
  if (before.some(s => s === null) || new Set(before).size !== files.length) return null;
  const binary_sha256 = digestFile(binary);
  const eval_file_sha256 = digestFile(paths.eval_file);
  const eval_file_small_sha256 = digestFile(paths.eval_file_small);
  return binary_sha256 && eval_file_sha256 && eval_file_small_sha256
    && eval_file_sha256 !== eval_file_small_sha256
    && files.every((path, i) => fileStamp(path) === before[i])
    ? { binary_sha256, eval_file_sha256, eval_file_small_sha256 } : null;
}

export function sameLocalIdentity(a: LocalEngineIdentity | null, b: LocalEngineIdentity | null): boolean {
  // Constructed from bounded fixed-shape UCI observations.
  return a !== null && b !== null && JSON.stringify(a) === JSON.stringify(b);
}

const supported = (option: UciSpinOption | null, value: number) =>
  option !== null && value >= option.min && value <= option.max;
export function reusableLocalIdentity(id: LocalEngineIdentity | null, fingerprint: LocalFingerprint | null,
  options: LocalEngineIdentity['options_sent'], multipv: number): boolean {
  const obs = id?.uci_observations;
  // Unknown default network origin cannot be equated with external or
  // embedded bytes. Old descriptors remain readable, but not reusable.
  return !!id?.uci_name && !!fingerprint && !!obs && !obs.other_options_sent
    && fingerprint.eval_file_sha256 !== fingerprint.eval_file_small_sha256
    && /^[a-zA-Z0-9 ._+()-]{1,128}$/.test(id.uci_name)
    && id.binary_sha256 === fingerprint.binary_sha256
    && obs.eval_file.explicit_file_sha256 === fingerprint.eval_file_sha256
    && obs.eval_file_small.explicit_file_sha256 === fingerprint.eval_file_small_sha256
    && !!obs.eval_file.reported_name && !!obs.eval_file_small.reported_name
    && id.options_sent.threads === options.threads && options.threads !== null
    && id.options_sent.hash_mb === options.hash_mb && options.hash_mb !== null
    && id.options_sent.skill_level === options.skill_level
    && supported(obs.spin_options.threads, options.threads)
    && supported(obs.spin_options.hash_mb, options.hash_mb)
    && supported(obs.spin_options.skill_level, options.skill_level ?? 20)
    && (options.skill_level !== null || obs.spin_options.skill_level?.default === 20)
    && supported(obs.spin_options.multipv, multipv)
    && obs.threads_reported === options.threads && obs.limit_strength_default === false;
}

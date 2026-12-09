import { accessSync, constants, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

const PRLIMIT = '/usr/bin/prlimit';
const MIB = 1024 * 1024;

/** Opt-in per-process Linux RLIMIT_AS, distinct from configured UCI Hash.
 * prlimit sets both soft and hard limits before exec, retaining the direct
 * child PID. This is not a process-tree, cgroup or aggregate RSS budget. */
export function nativeEngineLaunch(path: string, raw = process.env.STOCKFISH_MAX_ADDRESS_SPACE_MB) {
  if (raw === undefined || raw === '') return { command: path, args: [] as string[], addressSpaceBytes: null };
  const mb = Number(raw);
  if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(mb) || mb < 128 || mb > 32768)
    throw Error('engine_invalid_address_space_limit');
  if (process.platform !== 'linux') throw Error('engine_address_space_limit_unavailable');
  try {
    const st = statSync(PRLIMIT);
    if (!st.isFile() || st.uid !== 0 || (st.mode & 0o022) !== 0) throw Error('untrusted_prlimit');
    accessSync(PRLIMIT, constants.X_OK);
  } catch { throw Error('engine_address_space_limit_unavailable'); }
  const bytes = mb * MIB;
  return { command: PRLIMIT, args: [`--as=${bytes}:${bytes}`, '--', resolve(path)], addressSpaceBytes: bytes };
}

/** Verify the kernel's actual limit after the child's UCI handshake, before
 * the engine can accept work. A missing /proc or mismatched cap fails closed. */
export function verifyNativeAddressSpace(pid: number | undefined, expected: number | null): void {
  if (expected === null) return;
  if (!Number.isSafeInteger(pid) || pid! < 1) throw Error('engine_address_space_limit_unverified');
  try {
    const limits = readFileSync(`/proc/${pid}/limits`, 'utf8');
    const match = /^Max address space\s+(\d+)\s+(\d+)\s+bytes\s*$/m.exec(limits);
    if (match && Number(match[1]) === expected && Number(match[2]) === expected) return;
  } catch { /* No kernel proof: do not enter service. */ }
  throw Error('engine_address_space_limit_unverified');
}

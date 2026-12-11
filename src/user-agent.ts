import os from 'os';
import { version } from '../package.json';
import { name } from './library';
import { ApplicationId } from './application-id';

const OS_TYPES: Partial<Record<NodeJS.Platform, string>> = {
  win32: 'Windows',
  linux: 'Linux',
  darwin: 'macOS',
  freebsd: 'FreeBSD'
};

// Matches .NET's RuntimeInformation.ProcessArchitecture names used by SqlClient.
const ARCHITECTURES: Partial<Record<NodeJS.Architecture, string>> = {
  ia32: 'X86',
  x64: 'X64',
  arm: 'Arm',
  arm64: 'Arm64',
  s390x: 'S390x',
  loong64: 'LoongArch64',
  riscv64: 'RiscV64'
};

function getArchitecture(): string {
  if (process.arch === 'ppc64' && os.endianness() === 'LE') {
    return 'Ppc64le';
  }
  return ARCHITECTURES[process.arch] ?? process.arch;
}

// Matches the shape of .NET's RuntimeInformation.OSDescription used by SqlClient.
function getOsInfo(): string {
  if (process.platform === 'win32') {
    return `Microsoft Windows ${os.release()}`;
  }
  return `${os.type()} ${os.release()} ${os.version()}`;
}

function sanitize(value: string, maxLength: number): string {
  return value.trim().replace(/[^A-Za-z0-9 .+_-]/g, '_').slice(0, maxLength) || 'Unknown';
}

export default function createUserAgent(applicationId: number = ApplicationId.Unknown): string {
  return [
    '2',
    sanitize(name, 12),
    sanitize(version, 24),
    sanitize(getArchitecture(), 10),
    OS_TYPES[process.platform] ?? 'Unknown',
    sanitize(getOsInfo(), 44),
    sanitize(`Node.js ${process.versions.node}`, 44),
    applicationId.toString(16).toUpperCase(),
    '0' // No Tedious-owned driver property flags are currently defined.
  ].join('|');
}

import os from 'os';
import { version } from '../package.json';
import { name } from './library';
import { RegisteredApplication } from './registered-application';

const OS_TYPES: Partial<Record<NodeJS.Platform, string>> = {
  win32: 'Windows',
  linux: 'Linux',
  darwin: 'macOS',
  freebsd: 'FreeBSD',
  android: 'Android'
};

function sanitize(value: string, maxLength: number): string {
  return value.replace(/[^A-Za-z0-9 .+_-]/g, '_').trim().slice(0, maxLength) || 'Unknown';
}

export default function createUserAgent(registeredApplication: number = RegisteredApplication.Unknown): string {
  return [
    '2',
    sanitize(name, 12),
    sanitize(version, 24),
    sanitize(process.arch, 10),
    OS_TYPES[process.platform] ?? 'Unknown',
    sanitize(`${os.type()} ${os.release()}`, 44),
    sanitize(`Node.js ${process.version}`, 44),
    registeredApplication.toString(16).toUpperCase(),
    '0'
  ].join('|');
}

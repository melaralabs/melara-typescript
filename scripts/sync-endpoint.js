import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const localPath = new URL('../endpoints.json', import.meta.url);
const sharedPath = new URL('../../endpoints.json', import.meta.url);
const { baseUrl } = JSON.parse(readFileSync(localPath, 'utf8'));
if (existsSync(sharedPath)) {
  const shared = JSON.parse(readFileSync(sharedPath, 'utf8'));
  if (shared.baseUrl !== baseUrl) {
    throw new Error('endpoints.json differs from shared endpoints.json');
  }
}
const parsed = new URL(baseUrl);
if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) throw new Error('Invalid endpoint configuration');
const target = new URL('../src/lib/endpoints.ts', import.meta.url);
const output = 'export const DEFAULT_BASE_URL = ' + JSON.stringify(baseUrl) + ';\n';
if (process.argv.includes('--check')) {
  if (readFileSync(target, 'utf8') !== output) throw new Error('Run node scripts/sync-endpoint.js');
} else {
  writeFileSync(target, output);
}

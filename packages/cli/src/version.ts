import { readFileSync } from 'node:fs';

/** The CLI's version. From src/ in the tests and dist/ when built, the package file is one folder up. */
export const version = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version;

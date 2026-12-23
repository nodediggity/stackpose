// Makes a starter project from the packed packages in the folder given, for CI to
// run the GitHub Action on. The project is that folder's `app`.
//
//   npm run build && node scripts/make-starter.ts <folder>

import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { makeStarterProject } from './starter-project.ts';

const [folder] = process.argv.slice(2);
if (folder === undefined) throw new Error('usage: node scripts/make-starter.ts <folder>');
const work = resolve(folder);
await mkdir(work, { recursive: true });
console.log(`\n✓ made ${await makeStarterProject(work)}`);

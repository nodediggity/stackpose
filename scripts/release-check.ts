// usage: node scripts/release-check.ts <tag>
// Exits 1, listing each problem, when the tag can't be released from this checkout.

import { fileURLToPath } from 'node:url';
import { releaseProblems } from './release.ts';

const tag = process.argv[2] ?? '';
const problems = releaseProblems(tag, fileURLToPath(new URL('..', import.meta.url)));
for (const problem of problems) console.error(`::error::${problem}`);
process.exitCode = problems.length > 0 ? 1 : 0;

// usage: node scripts/npm-check.ts "$(npm --version)"
// Exits 1 unless this npm can stage packages, so a release never falls back to publishing them.

import { npmCanStage } from './release.ts';

const version = process.argv[2] ?? '';
if (!npmCanStage(version)) console.error(`::error::npm ${version || '(unknown)'} can't stage packages: it needs 11.15.0 or later`);
process.exitCode = npmCanStage(version) ? 0 : 1;

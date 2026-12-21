import type { Problem } from './problems.ts';
import { json, list, literal, object, record, type Json } from './schema.ts';

export type Config = {
  readonly version: 1;
  readonly upstreams: { readonly [name: string]: Json };
  readonly routes: readonly Json[];
};

export type ConfigResult = { readonly ok: true; readonly config: Config } | { readonly ok: false; readonly problems: readonly Problem[] };

const configSchema = object({
  version: literal(1),
  upstreams: record(json(), 'upstream'),
  routes: list(json(), 'route'),
});

export function validateConfig(input: unknown): ConfigResult {
  const problems: Problem[] = [];
  const config = configSchema.read(input, [], problems);
  return config === undefined || problems.length > 0 ? { ok: false, problems } : { ok: true, config };
}

import { writeFileSync } from 'node:fs';
import { jsonSchema } from '@stackpose/core';

writeFileSync(new URL('../packages/core/schema/stackpose.schema.json', import.meta.url), `${JSON.stringify(jsonSchema(), null, 2)}\n`);

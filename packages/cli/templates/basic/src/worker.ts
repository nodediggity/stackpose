import { createWorker } from '@stackpose/cloudflare';
// Written from stackpose.yaml by `stackpose build`, which `npm run dev` and `npm run deploy` run for you.
import config from '../.stackpose/config.json';

export default createWorker(config);

# Security

stackpose runs in front of your APIs, in your own Cloudflare account. It holds their credentials as Worker secrets and passes your users' requests on to them. If you find a way a config, a request or an upstream response could make it leak a secret, reach a URL it shouldn't, or return data it shouldn't, please report it privately rather than in an issue.

## Reporting a vulnerability

Use [Report a vulnerability](https://github.com/nodediggity/stackpose/security/advisories/new) on the repository's Security tab. Include what you found, how to reproduce it (the smallest `stackpose.yaml` and request that show it), and the versions of stackpose, Node and Wrangler.

You'll get a reply within a week. Fixes are released as soon as they're ready, and the advisory is published with them, crediting you unless you'd rather not be.

## Supported versions

Only the latest release is supported.

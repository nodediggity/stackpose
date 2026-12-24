# App versions

An app can't be hotfixed: old versions stay installed. A route can answer each app version differently, by giving it `versions` in place of `steps` and `respond`:

```yaml
routes:
  - path: /home
    versions:
      - range: ">=4.2.0"
        steps: { user: { upstream: users, path: /v3/me } }
        respond: { name: $user.displayName }
      - range: "<4.2.0"
        steps: { user: { upstream: users, path: /v2/me } }
        respond: { name: $user.name }
```

The app sends its version, such as `4.2.7` or `4.2`, in `x-app-version`. A `-beta.1` or `+123` suffix is ignored. The first range that matches answers, so write the ranges in order. Ranges use npm's syntax: `>=4.2.0 <5`, `4.x`, `^4.2`, `~4.2.1`, `4.x || 5.x`. `stackpose validate` refuses a range that matches nothing, or that the ranges above it already cover.

| Setting | What it does | Default |
|---|---|---|
| `versionHeader` | The header the app sends its version in. | `x-app-version` |
| `missingVersion` | When the header is missing or isn't a version: `reject` answers 400 `invalid_app_version`; `default` uses `defaultVersion`. | `reject` |
| `defaultVersion` | The version used with `missingVersion: default`. Every versioned route needs a range for it. | none |

A version no range matches is answered 400 `unsupported_app_version`. Responses to a versioned route carry `vary` with the header's name, so a cache keeps each version's answer apart, and metrics name the range that answered as `version`.

The header is a hint, not a security check: anyone can send any version. An old version's steps must never expose more than a new one's.

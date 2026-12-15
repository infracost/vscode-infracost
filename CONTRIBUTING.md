# Contributing

See the [README](README.md#contributing) for setting up a development environment.

## Releasing

Bump `version` in `package.json` and merge to `master`, then run the release workflow on that commit:

```sh
gh workflow run release.yml -f version=vX.Y.Z -f sha=$(git rev-parse origin/master)
```

For a pre-release, run `pre-release.yml` with `-f version=X.Y.Z-rc.N -f lspVersion=X.Y.Z`.

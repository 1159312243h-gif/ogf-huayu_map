#!/bin/sh
# Updates production through GitHub Actions; never uploads the local site directory.
exec node "$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)/scripts/update-online-data.mjs" "$@"

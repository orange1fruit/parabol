#!/bin/sh
set -eu

case "${1:-web}" in
  web)
    exec node dist/web.js
    ;;
  predeploy)
    exec node dist/preDeploy.js
    ;;
  migrate)
    exec node dist/migrate.js
    ;;
  embedder)
    exec node dist/embedder.js
    ;;
  *)
    exec "$@"
    ;;
esac

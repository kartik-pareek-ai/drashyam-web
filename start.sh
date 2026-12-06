#!/bin/sh
set -e
PORT=8080 HOST=127.0.0.1 /usr/local/bin/drashyam-web-backend &
exec npm run start -- -p "${PORT:-3000}" -H 0.0.0.0

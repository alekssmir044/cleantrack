#!/bin/zsh
set -eu
cd -- "${0:A:h}"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v node >/dev/null 2>&1; then
  echo 'Для запуска нужен Node.js 22.18+ или 24+. См. README.md.'
  exit 1
fi
if [[ ! -f node_modules/vite/bin/vite.js && ! -f dist/sw.js ]]; then
  echo 'Сначала выполните npm ci в папке приложения, как указано в README.md.'
  exit 1
fi
exec node scripts/serve.mjs --open

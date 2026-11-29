#!/usr/bin/env bash
# Cloudflare の環境構築・アプリのデプロイ・削除(macOS / Linux)。
#
#   bash deploy/setup-cloudflare.sh              メニューを表示する
#   bash deploy/setup-cloudflare.sh --check-only Node.js とビルド済み一式の確認だけ(Cloudflare に接続しない)
#
# 引数はそのまま scripts/cf-deploy-wizard.js に渡す(--help で一覧)。

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd) || exit 1

# shellcheck source=lib/ensure-node.sh
. "$root/deploy/lib/ensure-node.sh" || exit 1
node=$(ensure_node "$root/.tools") || {
  printf '%s\n' "Node.js を用意できませんでした" >&2
  exit 1
}
# npm / npx も同じ Node.js のものを使う
PATH="$(dirname "$node"):$PATH"
export PATH

cd "$root" || exit 1
# --no-pause は Windows 版だけの指定なので、受け付けて無視する
count=$#
while [ "$count" -gt 0 ]; do
  [ "$1" = "--no-pause" ] || set -- "$@" "$1"
  shift
  count=$((count - 1))
done
exec "$node" "$root/scripts/cf-deploy-wizard.js" "$@"

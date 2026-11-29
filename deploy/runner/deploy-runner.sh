#!/usr/bin/env bash
# データ投入の本体。起動スクリプトが <アプリの URL>/tools/ からこのファイルを取得して実行する。
#
# 入力(環境変数): OCTOPUS_APP_URL(末尾の / なし)・OCTOPUS_DEPLOY_DIR(deploy フォルダ)・OCTOPUS_DATA_DIR(その親)
# 引数はそのままアップローダー(upload-data.mjs)の末尾に渡す。パスワードは扱わない(アップローダーが聞く)。
#
# 配布済みの起動スクリプトはこの契約だけに頼るので、環境変数と引数の扱いは変えないこと。

octopus_fail() {
  printf '%s\n' "$*" >&2
  exit 1
}

# 取得したスクリプトを実行するので、https か、このパソコン上の http だけ(ホスト名は完全一致。user@host は不可)。
# 成功したらオリジン(scheme://ホスト:ポート)を標準出力に書く。
octopus_app_origin() {
  local url=$1 scheme rest authority
  case "$url" in
    [Hh][Tt][Tt][Pp][Ss]://*) scheme=https ;;
    [Hh][Tt][Tt][Pp]://*) scheme=http ;;
    *) return 1 ;;
  esac
  rest=${url#*://}
  authority=${rest%%[/\\?#]*}
  [[ "$authority" =~ ^(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9._-]+)(:[0-9]{1,5})?$ ]] || return 1
  if [ "$scheme" = http ]; then
    [[ "$authority" =~ ^([Ll][Oo][Cc][Aa][Ll][Hh][Oo][Ss][Tt]|127\.0\.0\.1)(:[0-9]{1,5})?$ ]] || return 1
  fi
  printf '%s://%s\n' "$scheme" "$authority"
}

for octopus_name in OCTOPUS_APP_URL OCTOPUS_DEPLOY_DIR OCTOPUS_DATA_DIR; do
  [ -n "${!octopus_name:-}" ] || octopus_fail "環境変数 $octopus_name がありません。出力フォルダの deploy の起動スクリプトから実行してください"
done
octopus_origin=$(octopus_app_origin "$OCTOPUS_APP_URL") ||
  octopus_fail "アプリの URL が使えません。https:// で始まる URL を指定してください(http:// は http://localhost と http://127.0.0.1 だけ)"
command -v curl >/dev/null 2>&1 || octopus_fail "curl がありません"

octopus_tools="$OCTOPUS_DEPLOY_DIR/.tools"
mkdir -p "$octopus_tools" || octopus_fail "フォルダを作れません: $octopus_tools"

# 毎回上書きする。リダイレクトは追わない(200 以外は失敗)
for octopus_file in ensure-node.sh node-version.txt upload-data.mjs; do
  octopus_part="$octopus_tools/$octopus_file.part"
  if octopus_code=$(curl -sS --connect-timeout 30 -o "$octopus_part" -w '%{http_code}' "$octopus_origin/tools/$octopus_file") &&
    [ "$octopus_code" = "200" ] && mv -f "$octopus_part" "$octopus_tools/$octopus_file"; then
    continue
  fi
  octopus_fail "アプリから $octopus_file を取得できませんでした。アプリの URL とインターネット接続を確認してください($octopus_origin)"
done

# shellcheck source=/dev/null
. "$octopus_tools/ensure-node.sh" || octopus_fail "ensure-node.sh を読み込めませんでした"
octopus_node=$(ensure_node "$octopus_tools") || octopus_fail "Node.js を用意できませんでした"
PATH="$(dirname "$octopus_node"):$PATH"

"$octopus_node" "$octopus_tools/upload-data.mjs" --url "$octopus_origin" --dir "$OCTOPUS_DATA_DIR" --config "$OCTOPUS_DEPLOY_DIR/config.json" "$@"
exit $?

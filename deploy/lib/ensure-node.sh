#!/usr/bin/env bash
# 使う Node.js を用意する(source して ensure_node を呼ぶ)。管理者権限は要らない。
#
#   node=$(ensure_node <ツールを置くフォルダ>) || exit 1
#
# 標準出力は使う node の絶対パスの1行だけ。案内は標準エラーに出す。
# 順序: システムの node が必要な版以上ならそれを使う → <フォルダ>/node/ の取得済みを使う → 公式の配布物を取得して SHA256 を照合する。
# 取得する版は、このファイルと同じフォルダの node-version.txt。
#
# 環境変数(テスト用):
#   OCTOPUS_NODE_DIST_BASE     取得元(既定 https://nodejs.org/dist。https か http://localhost / 127.0.0.1 だけ)
#   OCTOPUS_FORCE_PORTABLE_NODE=1  システムの node を使わない

OCTOPUS_ENSURE_NODE_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)

octopus_node_say() { printf '%s\n' "$*" >&2; }

# node の版が 22.12.0 以上なら成功する
octopus_node_is_new_enough() {
  local version major minor
  version=$("$1" --version 2>/dev/null) || return 1
  version=${version#v}
  major=${version%%.*}
  minor=${version#*.}
  minor=${minor%%.*}
  case "$major$minor" in '' | *[!0-9]*) return 1 ;; esac
  [ "$major" -gt 22 ] || { [ "$major" -eq 22 ] && [ "$minor" -ge 12 ]; }
}

# 取得元は https か、このパソコン上の http だけ(ホスト名は完全一致。user@host は不可)
octopus_node_base_allowed() {
  local url=$1 authority
  case "$url" in
    https://*) authority=${url#https://} ;;
    http://*) authority=${url#http://} ;;
    *) return 1 ;;
  esac
  authority=${authority%%[/\\?#]*}
  case "$authority" in '' | *@*) return 1 ;; esac
  case "$url" in https://*) return 0 ;; esac
  [[ "$authority" =~ ^(localhost|127\.0\.0\.1)(:[0-9]+)?$ ]]
}

# リダイレクトは追わない(200 以外は失敗)
octopus_node_download() {
  local code
  code=$(curl -sS --connect-timeout 30 -o "$2" -w '%{http_code}' "$1") || return 1
  [ "$code" = "200" ]
}

octopus_node_sha256() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  else
    shasum -a 256 "$1" | awk '{print $1}'
  fi
}

# 本体はサブシェルで動かす(trap と変数を呼び出し元に残さない)
ensure_node() (
  tools_dir=$1
  if [ -z "$tools_dir" ]; then
    octopus_node_say "ensure_node: ツールを置くフォルダを指定してください"
    exit 1
  fi

  if [ "${OCTOPUS_FORCE_PORTABLE_NODE:-}" != "1" ]; then
    system_node=$(command -v node 2>/dev/null)
    if [ -n "$system_node" ] && octopus_node_is_new_enough "$system_node"; then
      printf '%s\n' "$system_node"
      exit 0
    fi
  fi

  mkdir -p "$tools_dir" || exit 1
  tools_dir=$(cd "$tools_dir" && pwd) || exit 1
  installed="$tools_dir/node/bin/node"
  if [ -x "$installed" ] && octopus_node_is_new_enough "$installed"; then
    printf '%s\n' "$installed"
    exit 0
  fi

  version=$(tr -d ' \r\n' <"$OCTOPUS_ENSURE_NODE_DIR/node-version.txt") || exit 1
  case "$(uname -s)" in
    Linux) os=linux ;;
    Darwin) os=darwin ;;
    *)
      octopus_node_say "この OS には対応していません。Windows では deploy の .bat を使ってください"
      exit 1
      ;;
  esac
  case "$(uname -m)" in
    x86_64 | amd64) arch=x64 ;;
    arm64 | aarch64) arch=arm64 ;;
    *)
      octopus_node_say "この CPU には対応していません: $(uname -m)"
      exit 1
      ;;
  esac
  base=${OCTOPUS_NODE_DIST_BASE:-https://nodejs.org/dist}
  base=${base%/}
  if ! octopus_node_base_allowed "$base"; then
    octopus_node_say "Node.js の取得元には https の URL を指定してください"
    exit 1
  fi
  if ! command -v curl >/dev/null 2>&1; then
    octopus_node_say "curl がありません。curl を入れるか、Node.js 22.12 以上を入れてから実行してください"
    exit 1
  fi

  name="node-v$version-$os-$arch"
  archive="$name.tar.gz"
  work=$(mktemp -d "$tools_dir/.node-download.XXXXXX") || exit 1
  trap 'rm -rf -- "${work:?}"' EXIT
  trap 'exit 1' INT TERM

  octopus_node_say "Node.js $version を取得しています(初回だけです。数分かかることがあります)"
  if ! octopus_node_download "$base/v$version/SHASUMS256.txt" "$work/SHASUMS256.txt" ||
    ! octopus_node_download "$base/v$version/$archive" "$work/$archive"; then
    octopus_node_say "Node.js を取得できませんでした。インターネット接続を確認して、もう一度実行してください"
    exit 1
  fi
  expected=$(tr -d '\r' <"$work/SHASUMS256.txt" | awk -v file="$archive" '$2 == file { print tolower($1) }')
  if [ -z "$expected" ]; then
    octopus_node_say "SHASUMS256.txt に $archive の行がありません。取得物は使いません"
    exit 1
  fi
  actual=$(octopus_node_sha256 "$work/$archive")
  if [ "$actual" != "$expected" ]; then
    octopus_node_say "取得した Node.js の SHA256 が一致しません。取得物は使いません。もう一度実行してください"
    exit 1
  fi

  # 照合してから一時フォルダに展開し、最後に node/ へ移す(途中で止まったものを取得済みと扱わない)
  mkdir "$work/extract" && tar -xzf "$work/$archive" -C "$work/extract" || exit 1
  if [ ! -x "$work/extract/$name/bin/node" ]; then
    octopus_node_say "展開した Node.js に node がありません"
    exit 1
  fi
  if [ -e "$tools_dir/node" ]; then
    mv "$tools_dir/node" "$work/old-node" || exit 1
  fi
  mv "$work/extract/$name" "$tools_dir/node" || exit 1
  if ! octopus_node_is_new_enough "$installed"; then
    octopus_node_say "取得した Node.js を実行できませんでした"
    exit 1
  fi
  printf '%s\n' "$installed"
)

#!/bin/sh
set -eu
umask 077

fail() {
  printf '%s\n' "$2" >&2
  exit "$1"
}

with_report=false
if [ "${1:-}" = '--report' ]; then
  with_report=true
  shift
fi
if [ "$#" -gt 1 ]; then
  printf '使用方法は %s [--report] [出力ディレクトリ] です。\n' "$0" >&2
  exit 2
fi

output_dir=${1:-./backups}
case "$output_dir" in
  /*) ;;
  *) output_dir="./$output_dir" ;;
esac
mkdir -p "$output_dir" || fail "$?" 'バックアップの保存先を作成できませんでした。'
output_dir=$(CDPATH= cd -P "$output_dir" && pwd -P) || fail "$?" 'バックアップの保存先を開けませんでした。'

temporary=$(mktemp -d "$output_dir/.chat-backup.XXXXXXXX") || fail "$?" 'バックアップの作業領域を作成できませんでした。'
report=
cleanup() {
  if [ -n "$report" ] && [ "$report" -ef "$output_dir/${report##*/}" ] \
      && ! [ "$snapshot" -ef "$output_dir/$name" ]; then
    if rm -f "$output_dir/${report##*/}"; then
      sync_backup "$output_dir" || printf '%s\n' '検証結果を取り除いた後の保存先の同期に失敗しました。' >&2
    fi
  fi
  rm -rf "$temporary"
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

timestamp=$(date -u '+%Y%m%dT%H%M%SZ')
name="chat-$timestamp-${temporary##*.}.sqlite"
snapshot="$temporary/$name"

docker compose exec -T chat node database.js backup > "$snapshot" \
  || fail "$?" 'バックアップの作成に失敗しました。コンテナの稼働状態と保存先・一時領域の空き容量を確認してください。'
if [ "$with_report" = true ]; then
  report="$temporary/$name.report.json"
  docker compose exec -T chat node database.js verify --sha256 < "$snapshot" > "$report" \
    || fail "$?" 'バックアップの検証に失敗しました。'
  cat "$report" >&2
else
  docker compose exec -T chat node database.js verify < "$snapshot" >&2 \
    || fail "$?" 'バックアップの検証に失敗しました。'
fi
chmod 600 "$snapshot" || fail "$?" 'バックアップのアクセス権限を設定できませんでした。'

# GNU sync accepts individual paths. Other hosts can use their system sync.
sync_paths=false
if sync --version >/dev/null 2>&1; then
  sync_paths=true
fi
sync_backup() {
  if [ "$sync_paths" = true ]; then
    sync "$@"
  else
    sync
  fi
}
if [ "$with_report" = true ]; then
  sync_backup "$snapshot" "$report" || fail "$?" 'バックアップと検証結果の同期に失敗しました。'
else
  sync_backup "$snapshot" || fail "$?" 'バックアップの同期に失敗しました。'
fi

# Same filesystem, with no replacement of an existing archive.
# Publish the report first so the archive path marks completion.
if [ "$with_report" = true ]; then
  ln "$report" "$output_dir/" || fail "$?" 'バックアップの検証結果を保存先に配置できませんでした。'
  sync_backup "$output_dir" || fail "$?" '検証結果を配置した後の保存先の同期に失敗しました。'
fi
ln "$snapshot" "$output_dir/" || fail "$?" '検証済みバックアップを保存先に配置できませんでした。'
sync_backup "$output_dir" || fail "$?" "バックアップを配置しましたが、保存先の同期に失敗しました。 $output_dir/$name"
printf '%s\n' "$output_dir/$name"

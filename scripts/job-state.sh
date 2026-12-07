#!/usr/bin/env bash
# Durable upload record: slim job records + daily upload count per channel live on the `spectrum-state` branch,
# so a channel re-run never uploads a video twice even after the Actions cache is evicted (merge rules: job-records.mjs).
#   job-state.sh load|save <CHANNEL> <DATA_DIR>    (needs REPO_URL, e.g. https://x-access-token:TOKEN@github.com/o/r.git)
set -euo pipefail
cmd=$1 channel=$2 data=$3
branch=${STATE_BRANCH:-spectrum-state}
records="$(cd "$(dirname "$0")" && pwd)/job-records.mjs"
[[ $channel =~ ^[A-Z0-9_]+$ ]] || { echo "bad channel $channel" >&2; exit 2; }
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
git -C "$tmp" init -q
git -C "$tmp" remote add origin "$REPO_URL"

# 0 = checked out, 1 = branch does not exist yet; any other git failure aborts (never run without the records).
checkout() {
  local rc=0
  git -C "$tmp" ls-remote --exit-code --heads origin "$branch" >/dev/null || rc=$?
  [ "$rc" = 2 ] && return 1
  [ "$rc" = 0 ] || { echo "cannot read $branch (git exit $rc)" >&2; exit 1; }
  git -C "$tmp" fetch -q --depth 1 origin "$branch"
  git -C "$tmp" checkout -q -B "$branch" FETCH_HEAD
}

case $cmd in
  load)
    checkout || { echo "no $branch branch yet"; exit 0; }
    [ -d "$tmp/$channel" ] || { echo "no saved state for $channel"; exit 0; }
    node "$records" load "$tmp/$channel" "$data"
    ;;
  save)
    [ -d "$data/jobs" ] || { echo "nothing to save"; exit 0; }
    git -C "$tmp" config user.name "github-actions[bot]"
    git -C "$tmp" config user.email "41898282+github-actions[bot]@users.noreply.github.com"
    for attempt in 1 2 3 4 5; do
      checkout || git -C "$tmp" checkout -q --orphan "$branch"
      node "$records" save "$data" "$tmp/$channel"
      git -C "$tmp" add -A "$channel"
      git -C "$tmp" diff --cached --quiet && { echo "state unchanged"; exit 0; }
      git -C "$tmp" commit -q -m "state: $channel"
      git -C "$tmp" push -q origin "HEAD:refs/heads/$branch" && { echo "saved state for $channel"; exit 0; }
      echo "push raced another channel, retrying ($attempt)"
      git -C "$tmp" reset -q --hard
      sleep $((attempt * 3))
    done
    echo "could not save state" >&2; exit 1
    ;;
  *) echo "usage: $0 load|save CHANNEL DATA_DIR" >&2; exit 2 ;;
esac

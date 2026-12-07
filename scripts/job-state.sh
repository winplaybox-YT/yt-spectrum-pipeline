#!/usr/bin/env bash
# Durable upload record: job JSONs + daily upload count per channel live on the `spectrum-state` branch,
# so a channel re-run never uploads a video twice even after the Actions cache is evicted.
#   job-state.sh load|save <CHANNEL> <DATA_DIR>    (needs REPO_URL, e.g. https://x-access-token:TOKEN@github.com/o/r.git)
set -euo pipefail
cmd=$1 channel=$2 data=$3
branch=${STATE_BRANCH:-spectrum-state}
[[ $channel =~ ^[A-Z0-9_]+$ ]] || { echo "bad channel $channel" >&2; exit 2; }
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
git -C "$tmp" init -q
git -C "$tmp" remote add origin "$REPO_URL"
fetch() { git -C "$tmp" fetch -q --depth 1 origin "$branch" 2>/dev/null && git -C "$tmp" checkout -q -B "$branch" FETCH_HEAD; }

case $cmd in
  load)
    fetch || { echo "no $branch branch yet"; exit 0; }
    [ -d "$tmp/$channel" ] || { echo "no saved state for $channel"; exit 0; }
    mkdir -p "$data/jobs"
    # The branch is the source of truth; cache-only jobs (not on the branch yet) are kept.
    cp "$tmp/$channel"/jobs/*.json "$data/jobs/" 2>/dev/null || true
    [ -f "$tmp/$channel/upload-quota.json" ] && cp "$tmp/$channel/upload-quota.json" "$data/"
    echo "loaded $(ls "$tmp/$channel/jobs" 2>/dev/null | wc -l) jobs for $channel"
    ;;
  save)
    [ -d "$data/jobs" ] || { echo "nothing to save"; exit 0; }
    git -C "$tmp" config user.name "github-actions[bot]"
    git -C "$tmp" config user.email "41898282+github-actions[bot]@users.noreply.github.com"
    for attempt in 1 2 3 4 5; do
      fetch || git -C "$tmp" checkout -q --orphan "$branch"
      mkdir -p "$tmp/$channel/jobs"
      cp "$data"/jobs/*.json "$tmp/$channel/jobs/" 2>/dev/null || true
      [ -f "$data/upload-quota.json" ] && cp "$data/upload-quota.json" "$tmp/$channel/"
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

#!/bin/sh
# Build an ordinary two-commit repository for local checks and stage rehearsals.
set -eu
case ${1:-} in "") echo 'Usage: create-repository.sh <new-directory>' >&2; exit 2;; esac
case $1 in -*) exit 2;; esac
fixture=$(cd "$(dirname "$0")" && pwd)
mkdir "$1"
repo=$(cd "$1" && pwd)
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null
export GIT_AUTHOR_NAME='Fixture Maintainer' GIT_COMMITTER_NAME='Fixture Maintainer'
export GIT_AUTHOR_EMAIL='fixture@example.invalid' GIT_COMMITTER_EMAIL='fixture@example.invalid'
export GIT_AUTHOR_DATE="2026-01-01T00:00:00Z" GIT_COMMITTER_DATE="2026-01-01T00:00:00Z"
git -C "$repo" init -q --initial-branch=main --template= --object-format=sha1
for revision in base head; do
  cp -R "$fixture/$revision/." "$repo/"
  git -C "$repo" add -- docs src
  git -C "$repo" -c core.hooksPath=/dev/null -c commit.gpgSign=false -c i18n.commitEncoding=UTF-8 \
    -c user.useConfigOnly=true commit -q -m "$revision" --date="2026-01-01T00:00:00Z"
done
git -C "$repo" log --format='%H %s' -2

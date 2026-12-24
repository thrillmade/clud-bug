#!/usr/bin/env bash
# The full check, on a laptop and on GitHub (.github/workflows/ci.yml). Add new
# checks here, not there. Runs all of them, then names the ones that failed.
# Needs Node with npm, shellcheck, and the network for `npm ci`.
#
#   scripts/check.sh              every part
#   scripts/check.sh tests ...    only the named parts, after an earlier full run

unset CDPATH # or this cd could land in another folder, whose files are then deleted
cd "$(dirname "$0")/.." || exit 1

set -o pipefail
asked=("$@")
names=()
failed=()
has() {
  local x want=$1
  shift
  for x; do [ "$x" = "$want" ] && return 0; done
  return 1
}
check() {
  local name=$1
  shift
  names+=("$name")
  [ ${#asked[@]} -eq 0 ] || has "$name" "${asked[@]}" || return 0
  echo "== $name"
  "$@" || { echo "FAILED: $name"; failed+=("$name"); }
}

# dist/ is removed first: a laptop keeps it between runs, and a deleted source
# file would still pass against it.
build() { rm -rf dist && npm run build; }

# The site is installed and built in a copy outside the repo, as Vercel sees it.
# In place, it would also find packages in the root node_modules.
site=
trap 'rm -rf "$site"' EXIT
site_install() {
  [ -n "$site" ] && return 0
  local dir
  dir=$(mktemp -d) && dir=$(cd "$dir" && pwd -P) || return 1
  if ! { (cd site && tar -cf - --exclude=./node_modules --exclude=./.next \
    --exclude=./next-env.d.ts --exclude='*.tsbuildinfo' .) | tar -xf - -C "$dir" &&
    npm --prefix "$dir" ci; }; then
    rm -rf "$dir"
    return 1
  fi
  site=$dir
}
site_run() { site_install && npm --prefix "$site" run "$1"; }

# Sets $actionlint to the pinned version: the installed one if it matches, else a
# copy from a checksummed download in the git-ignored .tools/.
pin=1.7.12
find_actionlint() {
  # Without shellcheck, actionlint skips every `run:` block and still passes.
  command -v shellcheck >/dev/null ||
    { echo "shellcheck is not installed (brew install shellcheck)"; return 1; }
  actionlint=$(command -v actionlint) &&
    [ "$("$actionlint" -version | head -n 1)" = "$pin" ] && return 0

  local platform sum
  case "$(uname -s) $(uname -m)" in
    "Darwin arm64") platform=darwin_arm64 sum=aba9ced2dee8d27fecca3dc7feb1a7f9a52caefa1eb46f3271ea66b6e0e6953f ;;
    "Darwin x86_64") platform=darwin_amd64 sum=5b44c3bc2255115c9b69e30efc0fecdf498fdb63c5d58e17084fd5f16324c644 ;;
    "Linux x86_64") platform=linux_amd64 sum=8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8 ;;
    "Linux aarch64") platform=linux_arm64 sum=325e971b6ba9bfa504672e29be93c24981eeb1c07576d730e9f7c8805afff0c6 ;;
    *) echo "no pinned actionlint for this platform: install $pin"; return 1 ;;
  esac
  local dir=.tools/actionlint-$pin tarball=actionlint_${pin}_$platform.tar.gz
  actionlint=$dir/actionlint
  # Unpacked afresh each time, so a half-written or swapped binary is never run.
  if ! echo "$sum  $dir/$tarball" | shasum -a 256 -c - >/dev/null 2>&1; then
    echo "fetching actionlint $pin into $dir"
    mkdir -p "$dir" &&
      curl -fsSL -o "$dir/$tarball" \
        "https://github.com/rhysd/actionlint/releases/download/v$pin/$tarball" &&
      echo "$sum  $dir/$tarball" | shasum -a 256 -c - || return 1
  fi
  rm -f "$actionlint" && tar -xzf "$dir/$tarball" -C "$dir" actionlint
}

# The workflows we ship to other repos, rendered as `clud-bug init` would.
lint_templates() {
  find_actionlint && rm -rf .ci-rendered && node scripts/render-ci.mjs &&
    "$actionlint" .ci-rendered/*.yml
}

# Our own workflows, plus the strict-mode-gate action's metadata (#291).
# actionlint reads a local action only through a `uses: ./...` step, so a
# throwaway workflow supplies one. It does not check the action's `run:` steps;
# test/strict-mode-gate-base-ref.test.js covers those.
# Workflows installed by logmind are linted upstream, not here.
lint_workflows() {
  find_actionlint && mkdir -p .ci-rendered &&
    printf '%s\n' \
      'name: strict-mode-gate metadata probe (made by check.sh, not a real workflow)' \
      'on: push' \
      'jobs:' \
      '  probe:' \
      '    runs-on: ubuntu-latest' \
      '    steps:' \
      '      - uses: ./.github/actions/strict-mode-gate' \
      '        with:' \
      '          github-token: lint-only-placeholder' \
      >.ci-rendered/strict-mode-gate-probe.yml &&
    "$actionlint" \
      .github/workflows/ci.yml \
      .github/workflows/benchmark.yml \
      .ci-rendered/strict-mode-gate-probe.yml
}

check version node scripts/check-version.mjs
check benchmark-claims node scripts/check-benchmark-claims.mjs
check install npm ci
check build build
check tests npm test
check fixtures npm run test:fixtures
check site-install site_install
check site-typecheck site_run typecheck
check site-build site_run build
check lint-templates lint_templates
check lint-workflows lint_workflows

# A misspelled part must not pass by running nothing.
for arg in "${asked[@]}"; do
  has "$arg" "${names[@]}" || failed+=("no part named '$arg'")
done
if [ ${#failed[@]} -ne 0 ]; then
  printf 'check.sh FAILED: %s' "${failed[0]}"
  [ ${#failed[@]} -gt 1 ] && printf ', %s' "${failed[@]:1}"
  echo
  exit 1
fi
echo "check.sh passed"

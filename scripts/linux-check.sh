#!/bin/bash
# Run the "Debian x64" job of .github/workflows/check.yml on this Mac, in a
# throwaway Debian 12 container (Apple `container`, macOS 26 on Apple
# Silicon), so Linux is checked before a tag rather than by the tag run.
#
#   scripts/linux-check.sh [--arm64] [--cpus N] [--memory SIZE]
#
# It checks the committed HEAD (uncommitted changes are not included), from
# a git bundle, so unpushed commits can be checked too. The default is amd64
# under Rosetta, like the release package: about 70 minutes with 4 CPUs.
# --arm64 runs natively and is faster, but differs from what ships. The
# container is deleted afterwards; the log and the .deb stay in the printed
# output directory. Needs about 20 GiB of free disk and network access.
#
# Keep the steps below in step with the Debian job in check.yml.
set -uo pipefail
# shellcheck disable=SC2329 # step functions are called through step/must

if [ "${1:-}" = --inside ]; then
  export CI=true CSC_IDENTITY_AUTO_DISCOVERY=false DEBIAN_FRONTEND=noninteractive
  AIRWOLF_JOBS=$(nproc)
  export AIRWOLF_JOBS CMAKE_BUILD_PARALLEL_LEVEL=$AIRWOLF_JOBS
  summary=/host/summary.txt
  failed=0
  step() {
    local name=$1 start=$SECONDS rc
    shift
    echo "=== $(date -u +%H:%M:%S) $name"
    "$@"
    rc=$?
    printf '%-26s %s %5ss\n' "$name" "$([ $rc = 0 ] && echo ok || echo "FAILED ($rc)")" $((SECONDS - start)) | tee -a $summary
    [ $rc = 0 ] || failed=1
    return $rc
  }
  # Steps the rest depend on stop the run when they fail.
  must() { step "$@" || { echo "stopped after $1" | tee -a $summary; exit 1; }; }

  debian_dependencies() {
    sed -i 's/Types: deb$/Types: deb deb-src/' /etc/apt/sources.list.d/debian.sources &&
      apt-get update &&
      apt-get install -y ca-certificates git curl xz-utils build-essential cmake pkg-config libhackrf-dev libusb-1.0-0-dev libfftw3-dev hackrf python3 python3-numpy python3-scipy xvfb xauth rpm libarchive-tools ninja-build flex bison libglib2.0-dev libgcrypt20-dev libc-ares-dev libpcre2-dev libxml2-dev libzstd-dev patchelf
  }
  # actions/setup-node with node-version 24: the newest 24.x, checksum-verified.
  node_24() {
    local arch dist=https://nodejs.org/dist/latest-v24.x file
    arch=$(dpkg --print-architecture | sed 's/amd64/x64/')
    cd /tmp &&
      curl -fsSLO "$dist/SHASUMS256.txt" &&
      file=$(grep -o "node-v24\.[0-9.]*-linux-$arch\.tar\.xz" SHASUMS256.txt | head -1) &&
      curl -fsSLO "$dist/$file" &&
      grep " $file\$" SHASUMS256.txt | sha256sum -c &&
      tar -xJf "$file" -C /usr/local --strip-components=1 &&
      node --version
  }
  checkout() { git -c advice.detachedHead=false clone -q /host/source.bundle /work/airwolf && git -C /work/airwolf log --oneline -1; }

  : >$summary
  must debian-dependencies debian_dependencies
  must node-24 node_24
  must checkout checkout
  cd /work/airwolf || exit 1
  must npm-ci npm ci
  step format-check npm run format:check
  step lint npm run lint
  must native-build npm run native:build
  step receive-benchmark bash -c 'native/build/airwolf-receive-benchmark || true'
  step ctest-iio ctest --test-dir native/build -C Release --output-on-failure -R '^native-iio'
  step ctest ctest --test-dir native/build -C Release --output-on-failure -E '^native-iio'
  step vitest npm test
  must playwright-install npx playwright install --with-deps chromium
  step test-ui npm run test:ui -- --workers=1
  must package node scripts/package-release.mjs --linux deb "--$(dpkg --print-architecture | sed 's/amd64/x64/')"
  must deb-install bash -c 'apt-get install -y ./release/*.deb'
  step smoke-installed-deb env DEBUG=pw:browser xvfb-run -a npm run package:smoke -- --installed-deb
  step desktop-xvfb xvfb-run -a npm run test:desktop
  step gps-realtime-xvfb env AIRWOLF_GPS_REALTIME=1 xvfb-run -a node tests/desktop/gps.mjs
  cp release/*.deb /host/ 2>/dev/null
  exit $failed
fi

arch=amd64 cpus=4 memory=8G
while [ $# -gt 0 ]; do
  case $1 in
    --arm64) arch=arm64 ;;
    --cpus) cpus=$2; shift ;;
    --memory) memory=$2; shift ;;
    *) echo "usage: $0 [--arm64] [--cpus N] [--memory SIZE]" >&2; exit 2 ;;
  esac
  shift
done
command -v container >/dev/null || { echo 'Apple container is not installed: brew install container' >&2; exit 2; }
container system status >/dev/null 2>&1 || container system start || exit 2

repo=$(git rev-parse --show-toplevel) || exit 2
[ -z "$(git -C "$repo" status --porcelain --untracked-files=no)" ] ||
  echo 'Note: uncommitted changes are not checked; this checks HEAD.' >&2
out=$(mktemp -d "${TMPDIR:-/tmp}/airwolf-linux-check.XXXXXX")
git -C "$repo" bundle create -q "$out/source.bundle" HEAD --tags || exit 2
cp "$0" "$out/linux-check.sh"
name=airwolf-linux-check-$$
rosetta=()
[ $arch = amd64 ] && rosetta=(--rosetta)
trap 'container delete --force $name >/dev/null 2>&1' EXIT
echo "Checking $(git -C "$repo" log --oneline -1) on Debian 12 $arch; log in $out/log.txt"
container run --rm --name $name --arch $arch "${rosetta[@]}" -c "$cpus" -m "$memory" \
  -v "$out:/host" debian:12 bash /host/linux-check.sh --inside >"$out/log.txt" 2>&1
rc=$?
echo
cat "$out/summary.txt" 2>/dev/null
echo
[ $rc = 0 ] && echo "Linux check passed. Output: $out" || echo "Linux check FAILED. Log: $out/log.txt"
exit $rc

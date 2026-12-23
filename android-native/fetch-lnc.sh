#!/bin/bash
# Downloads the official LNC engine (Lightning Labs, unmodified, 107 MB: too big for git)
# into libs/ and checks that it is the exact file Lampo is built and tested with.
set -euo pipefail
cd "$(dirname "$0")"
VERSION=v0.3.2-alpha
SHA256=66cb8cb9adfee23edca549b6aa9503546bfef63a5375204501248270d7d892c7
check() { echo "$SHA256  libs/lnc-mobile.aar" | shasum -a 256 -c - >/dev/null 2>&1; }

check && { echo "LNC $VERSION is already in place."; exit 0; }
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
echo "Downloading LNC $VERSION…"
curl -fL --progress-bar -o "$tmp/lnc.zip" \
  "https://github.com/lightninglabs/lightning-node-connect/releases/download/$VERSION/lnc-$VERSION-android.zip"
unzip -q "$tmp/lnc.zip" -d "$tmp"
mkdir -p libs
mv "$(find "$tmp" -name lnc-mobile.aar | head -1)" libs/
check || { rm libs/lnc-mobile.aar; echo "The downloaded file is not the expected one: nothing was kept." >&2; exit 1; }
echo "Ready."

#!/usr/bin/env bash

set -euo pipefail

EXTENSION_NAME="master-tab"
SRC_DIR="chrome-src"
BUILD_DIR="builds"
VERSION="${1:-}"

if [[ -z "${VERSION}" ]]; then
  echo "Usage: ./build-extension.sh <version>"
  exit 1
fi

ZIP_NAME="${EXTENSION_NAME}-${VERSION}.zip"

mkdir -p "${BUILD_DIR}"
rm -f "${BUILD_DIR}/${ZIP_NAME}"

cd "${SRC_DIR}"

zip -r "../${BUILD_DIR}/${ZIP_NAME}" . \
  -x ".git/*" \
  -x ".gitignore"

echo "Created ../${BUILD_DIR}/${ZIP_NAME}"


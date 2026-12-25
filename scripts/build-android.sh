#!/usr/bin/env bash
# Builds the signed Android bundle: android-twa/app-release-bundle.aab
# The key password comes from NEXTBUS_KEYSTORE_PASSWORD or is asked for; it is never written to disk.
# UNSIGNED=1 builds without a signature, only to check that the project compiles.
set -euo pipefail
cd "$(dirname "$0")/../android-twa"
export JAVA_HOME="${JAVA_HOME:-/opt/homebrew/opt/openjdk@21}"
export ANDROID_HOME="${ANDROID_HOME:-/opt/homebrew/share/android-commandlinetools}"

./gradlew --quiet bundleRelease
bundle=app/build/outputs/bundle/release/app-release.aab
if [[ "${UNSIGNED:-}" == 1 ]]; then echo "Unsigned: android-twa/$bundle"; exit 0; fi

if [[ -z "${NEXTBUS_KEYSTORE_PASSWORD:-}" ]]; then
  read -rsp 'Password of the nextBus key: ' NEXTBUS_KEYSTORE_PASSWORD; echo
fi
export NEXTBUS_KEYSTORE_PASSWORD
"$JAVA_HOME/bin/jarsigner" -keystore ../.keystore/nextbus-release.keystore \
  -storepass:env NEXTBUS_KEYSTORE_PASSWORD -keypass:env NEXTBUS_KEYSTORE_PASSWORD \
  -signedjar app-release-bundle.aab "$bundle" nextbus >/dev/null
"$JAVA_HOME/bin/jarsigner" -verify app-release-bundle.aab | grep -q 'jar verified'
echo "Signed: android-twa/app-release-bundle.aab"

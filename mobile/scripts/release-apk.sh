#!/usr/bin/env bash
# Release pipeline for the employee app — replaces the manual
# bump → build → scp → publish dance.
#
#   mobile/scripts/release-apk.sh [--notes "..."] [--name X.Y.Z] [--optional]
#
# Reads the next version from android/version.properties, builds the release
# APK with gradle, drops it into the nginx-served /apk/ directory as
# wavixa-v<vc>-<name>.apk, publishes it via `crm:apk-publish` (which walls all
# old installs over the realtime channel), then auto-bumps version.properties
# so the following run can never collide on versionCode.
set -euo pipefail

ROOT=/var/www/WavixaCRM
MOBILE="$ROOT/mobile"
ANDROID="$MOBILE/android"
VPROPS="$ANDROID/version.properties"
APK_DIR="$ROOT/apk"
ARTISAN="$ROOT/backend/artisan"
OUT_DIR="$ANDROID/app/build/outputs/apk/release"

export JAVA_HOME=/opt/jdk-17.0.21.1+2
export PATH="$JAVA_HOME/bin:$PATH"

NOTES=""
NAME_OVERRIDE=""
EXTRA_ARGS=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --notes)     NOTES="$2"; shift 2 ;;
    --notes=*)   NOTES="${1#*=}"; shift ;;
    --name)      NAME_OVERRIDE="$2"; shift 2 ;;
    --name=*)    NAME_OVERRIDE="${1#*=}"; shift ;;
    --optional)  EXTRA_ARGS+=(--optional); shift ;;
    --force)     EXTRA_ARGS+=(--force); shift ;;
    *) echo "Unknown arg: $1" >&2; exit 2 ;;
  esac
done

VC=$(grep -E '^VERSION_CODE=' "$VPROPS" | cut -d= -f2 | tr -d '[:space:]')
VN=$(grep -E '^VERSION_NAME=' "$VPROPS" | cut -d= -f2 | tr -d '[:space:]')
[[ -n "$NAME_OVERRIDE" ]] && VN="$NAME_OVERRIDE"
[[ "$VC" =~ ^[0-9]+$ ]] || { echo "Bad VERSION_CODE in $VPROPS" >&2; exit 2; }

# Signing key safety net — `expo prebuild` regenerates android/ and wipes
# upload.keystore (burned 2026-12-18). The canonical copy lives OUTSIDE the
# generated tree; restore it before every build and refuse to sign with a
# freshly-generated key silently.
KEYSTORE_BACKUP="$ROOT/secure-keys/upload.keystore"
KEYSTORE_APP="$ANDROID/app/upload.keystore"
if [[ ! -f "$KEYSTORE_APP" ]]; then
  if [[ -f "$KEYSTORE_BACKUP" ]]; then
    cp "$KEYSTORE_BACKUP" "$KEYSTORE_APP"
    echo "==> upload.keystore restored from secure-keys backup"
  else
    echo "FATAL: upload.keystore missing in both android/app/ and secure-keys/" >&2
    exit 1
  fi
fi

# Stale-output race guard (burned 2026-12-19, owner-reported): with
# org.gradle.parallel=true the APK packaging tasks can consume LEFTOVER
# artifacts from the previous build while the fresh JS bundle is still being
# written — the result is a franken-APK stamped with the new versionCode but
# containing the OLD bundle. Worse, those outputs appear mid-build, so any
# copy/publish step runs against bytes that predate this build entirely.
# Deleting the outputs + generated bundle first makes that race impossible
# to win silently — packaging either waits for the fresh bundle or fails the
# build loudly, never ships stale bits.
rm -rf "$ANDROID/app/build/outputs/apk" \
       "$ANDROID/app/build/generated/assets/react/release"
BUILD_STARTED_AT=$(date +%s)

echo "==> Building v$VN (vc $VC)…"
cd "$ANDROID"
./gradlew --quiet assembleRelease

SRC_APK="$OUT_DIR/app-universal-release.apk"
ARM64_APK="$OUT_DIR/app-arm64-v8a-release.apk"
ARMV7_APK="$OUT_DIR/app-armeabi-v7a-release.apk"
[[ -f "$SRC_APK" ]] || { echo "Build output missing: $SRC_APK" >&2; exit 1; }

# Freshness verification gate — the publish step must never fire on bytes
# the current build did not produce. Two independent proofs:
#   1. the bundle embedded in the APK hashes EXACTLY like the bundle the
#      build just wrote to disk (catches stale-input packaging), and
#   2. both artifacts were written after this script started (catches any
#      leftover-file scenario the cleanup above might have missed).
BUNDLE_FILE="$ANDROID/app/build/generated/assets/react/release/index.android.bundle"
[[ -f "$BUNDLE_FILE" ]] || { echo "FATAL: fresh JS bundle missing after build" >&2; exit 1; }
[[ $(stat -c %Y "$BUNDLE_FILE") -ge $((BUILD_STARTED_AT - 5)) ]] \
  || { echo "FATAL: JS bundle predates this build — refusing to publish stale output" >&2; exit 1; }
[[ $(stat -c %Y "$SRC_APK") -ge $((BUILD_STARTED_AT - 5)) ]] \
  || { echo "FATAL: APK output predates this build — refusing to publish stale output" >&2; exit 1; }
TMPX=$(mktemp -d)
( cd "$TMPX" && unzip -o -q "$SRC_APK" "assets/index.android.bundle" )
EMBEDDED_SHA=$(sha256sum "$TMPX/assets/index.android.bundle" | cut -d' ' -f1)
DISK_SHA=$(sha256sum "$BUNDLE_FILE" | cut -d' ' -f1)
rm -rf "$TMPX"
[[ "$EMBEDDED_SHA" == "$DISK_SHA" ]] \
  || { echo "FATAL: APK embeds a DIFFERENT JS bundle than this build produced (stale-input race) — refusing to publish" >&2; exit 1; }
echo "==> freshness gate passed — APK embeds this build's exact bundle"

DEST="$APK_DIR/wavixa-v${VC}-${VN}.apk"
# Atomic staging — copy beside the final name then rename, so nginx never
# serves a half-written file to a device that started downloading early.
cp "$SRC_APK" "$DEST.tmp" && mv "$DEST.tmp" "$DEST"
echo "==> APK staged at $DEST"

# ABI splits — staged beside the universal file under the <name>-arm64.apk /
# <name>-armv7.apk conventions; /app-release/latest exposes them as
# apk_url_arm64/apk_url_armv7 and devices pull the ~3x smaller binary.
# Old versions' splits are dropped so only the current release keeps siblings.
rm -f "$APK_DIR"/wavixa-v*-*-arm64.apk "$APK_DIR"/wavixa-v*-*-armv7.apk
if [[ -f "$ARM64_APK" ]]; then
  cp "$ARM64_APK" "$APK_DIR/wavixa-v${VC}-${VN}-arm64.apk.tmp" \
    && mv "$APK_DIR/wavixa-v${VC}-${VN}-arm64.apk.tmp" "$APK_DIR/wavixa-v${VC}-${VN}-arm64.apk"
  echo "==> arm64 APK staged at $APK_DIR/wavixa-v${VC}-${VN}-arm64.apk"
fi
if [[ -f "$ARMV7_APK" ]]; then
  cp "$ARMV7_APK" "$APK_DIR/wavixa-v${VC}-${VN}-armv7.apk.tmp" \
    && mv "$APK_DIR/wavixa-v${VC}-${VN}-armv7.apk.tmp" "$APK_DIR/wavixa-v${VC}-${VN}-armv7.apk"
  echo "==> armv7 APK staged at $APK_DIR/wavixa-v${VC}-${VN}-armv7.apk"
fi

PUBLISH_ARGS=("$DEST")
[[ -n "$NOTES" ]] && PUBLISH_ARGS+=(--notes="$NOTES")
php "$ARTISAN" crm:apk-publish "${PUBLISH_ARGS[@]}" "${EXTRA_ARGS[@]}"

# Retention — keep ONLY the newest 4 versioned releases (owner rule
# 2026-12-19). Each versioned APK is ~150MB and devices only ever pull the
# latest, so older archives are pure disk weight (they filled the server
# once already). The always-latest pointers (wavixa-latest.apk /
# carebot-latest.apk) don't match the wavixa-v* glob and are never touched.
KEEP=4
mapfile -t ALL_VCS < <(ls "$APK_DIR"/wavixa-v*.apk 2>/dev/null | grep -oP 'wavixa-v\K[0-9]+' | sort -rn | uniq)
if (( ${#ALL_VCS[@]} > KEEP )); then
  for OLD_VC in "${ALL_VCS[@]:$KEEP}"; do
    rm -f "$APK_DIR"/wavixa-v"${OLD_VC}"-*.apk
    echo "==> retention: dropped v$OLD_VC artifacts (keeping newest $KEEP releases)"
  done
fi

# Only reached when publish succeeded — bump for the next release.
NEXT_VC=$((VC + 1))
if [[ -n "$NAME_OVERRIDE" ]]; then
  NEXT_VN="$VN"
else
  NEXT_VN=$(awk -F. -v OFS=. '{$NF = $NF + 1; print}' <<<"$VN")
fi
sed -i \
  -e "s/^VERSION_CODE=.*/VERSION_CODE=$NEXT_VC/" \
  -e "s/^VERSION_NAME=.*/VERSION_NAME=$NEXT_VN/" \
  "$VPROPS"

echo "==> Done. Next build will be vc $NEXT_VC / $NEXT_VN"
echo "==> URL: https://crm.wavixa.net/apk/wavixa-v${VC}-${VN}.apk"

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

echo "==> Building v$VN (vc $VC)…"
cd "$ANDROID"
./gradlew --quiet assembleRelease

SRC_APK="$OUT_DIR/app-universal-release.apk"
ARM64_APK="$OUT_DIR/app-arm64-v8a-release.apk"
ARMV7_APK="$OUT_DIR/app-armeabi-v7a-release.apk"
[[ -f "$SRC_APK" ]] || { echo "Build output missing: $SRC_APK" >&2; exit 1; }

DEST="$APK_DIR/wavixa-v${VC}-${VN}.apk"
cp "$SRC_APK" "$DEST"
echo "==> APK staged at $DEST"

# ABI splits — staged beside the universal file under the <name>-arm64.apk /
# <name>-armv7.apk conventions; /app-release/latest exposes them as
# apk_url_arm64/apk_url_armv7 and devices pull the ~3x smaller binary.
# Old versions' splits are dropped so only the current release keeps siblings.
rm -f "$APK_DIR"/wavixa-v*-*-arm64.apk "$APK_DIR"/wavixa-v*-*-armv7.apk
if [[ -f "$ARM64_APK" ]]; then
  cp "$ARM64_APK" "$APK_DIR/wavixa-v${VC}-${VN}-arm64.apk"
  echo "==> arm64 APK staged at $APK_DIR/wavixa-v${VC}-${VN}-arm64.apk"
fi
if [[ -f "$ARMV7_APK" ]]; then
  cp "$ARMV7_APK" "$APK_DIR/wavixa-v${VC}-${VN}-armv7.apk"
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

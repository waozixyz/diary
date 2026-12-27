#!/bin/sh
set -eu
cd "$(dirname "$0")/../../../ziran/ziran"
case "${ZIRAN_ANDROID_EDITION:-standard}" in
    standard) distribution=direct ;;
    fdroid|gplay) distribution=$ZIRAN_ANDROID_EDITION ;;
    *) echo 'ZIRAN_ANDROID_EDITION must be standard, fdroid or gplay' >&2; exit 1 ;;
esac
ZIRAN_DISTRIBUTION=$distribution ./ziran build ../../waozi/diary/app.tsx \
    --target zx -o ../../waozi/diary/build/diary.zx
ZIRAN_ANDROID_MANIFEST=../../waozi/diary/android/AndroidManifest.xml \
ZIRAN_ANDROID_PACKAGE=xyz.waozi.diary \
ZIRAN_ANDROID_VERSION_CODE=${ZIRAN_ANDROID_VERSION_CODE:-7} \
ZIRAN_ANDROID_APK=../../waozi/diary/build/diary.apk \
    android/build.sh "${1:-build}" ../../waozi/diary/build/diary.zx

#!/bin/sh
set -eu
cd "$(dirname "$0")/../../../ziran"
ZIRAN_ANDROID_MANIFEST=../waozi/diary/android/AndroidManifest.xml \
ZIRAN_ANDROID_PACKAGE=xyz.waozi.diary \
ZIRAN_ANDROID_VERSION_CODE=${ZIRAN_ANDROID_VERSION_CODE:-7} \
ZIRAN_ANDROID_APK=../waozi/diary/build/diary.apk \
    android/build.sh "${1:-build}" ../waozi/diary/app.tsx

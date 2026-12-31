#!/bin/sh
#builds VacuumTube.app for macos 15 and later into webkit/build/macos, on a mac with node and xcode 26
#usage: npm install && macos/build.sh        (ARCHS="x86_64" for one kind of processor, VERSION=... for another version number)
set -e
cd "$(dirname "$0")/.."

app=build/macos/VacuumTube.app
rm -rf build/macos
mkdir -p build/macos/obj "$app/Contents/MacOS" "$app/Contents/Resources"

node bundle.js "$app/Contents/Resources" macos
mv "$app/Contents/Resources/Info.plist" "$app/Contents/Info.plist"
[ -z "$VERSION" ] || for key in CFBundleShortVersionString CFBundleVersion; do plutil -replace $key -string "$VERSION" "$app/Contents/Info.plist"; done
cp ../assets/icon.icns "$app/Contents/Resources/icon.icns"
cp ../LICENSE "$app/Contents/Resources/LICENSE-VacuumTube.txt"

for arch in ${ARCHS:-x86_64 arm64}; do
    xcrun -sdk macosx swiftc -swift-version 5 -O -target "$arch-apple-macosx15.0" macos/main.swift -o "build/macos/obj/$arch"
done
lipo -create build/macos/obj/* -output "$app/Contents/MacOS/VacuumTube"
codesign --force --sign - "$app"

echo "built webkit/$app"

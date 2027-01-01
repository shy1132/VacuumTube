#!/bin/sh
#builds VacuumTube.app for os x 10.9 to 10.11 into webkit/build, on any mac with node and xcode's command line tools
#usage: npm install && ./build.sh
set -e
cd "$(dirname "$0")"

app=build/VacuumTube.app
rm -rf build/obj "$app"
mkdir -p build/obj "$app/Contents/MacOS" "$app/Contents/Resources"

node bundle.js "$app/Contents/Resources"
mv "$app/Contents/Resources/Info.plist" "$app/Contents/Info.plist"
printf 'APPL????' > "$app/Contents/PkgInfo"
cp ../assets/icon.icns "$app/Contents/Resources/icon.icns"
cp ../LICENSE "$app/Contents/Resources/LICENSE-VacuumTube.txt"

#program <name> <oldest system> <define> <extra link flags>
#arc is only switched on for the compile step: at link time it asks for libarclite, which newer versions of xcode no longer have
program() {
    clang -arch x86_64 -mmacosx-version-min="$2" -O2 -fobjc-arc -D"$3"=1 -c main.m -o "build/obj/$1.o"
    clang -arch x86_64 -mmacosx-version-min="$2" "build/obj/$1.o" -o "$app/Contents/MacOS/$1" \
        -framework Cocoa -framework WebKit -framework CoreAudio -framework CoreMedia -framework IOKit -framework Security -framework VideoToolbox $4
}

program VacuumTube 10.9 VT_EMBEDDED_WEBKIT
program VacuumTube-Safari 10.10 VT_SYSTEM_WEBKIT "-framework CFNetwork"

echo "built webkit/$app"

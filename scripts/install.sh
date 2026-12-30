#!/bin/sh
set -eu

target="/Applications/Tiny Mail.app"
if [ -e "$target" ] || [ -L "$target" ]; then
    if [ -L "$target" ] || [ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$target/Contents/Info.plist")" != com.mikhailangelov.tinymail ]; then
        echo "Refusing to replace an unrelated app at $target" >&2
        exit 1
    fi
    if pgrep -f "^$target/Contents/MacOS/tiny-mail( |$)" >/dev/null; then
        echo "Quit the installed Tiny Mail with Command-Q and retry." >&2
        exit 1
    fi
fi

stage=$(mktemp -d /Applications/.tiny-mail.XXXXXXXX)
cleanup() {
    if [ -d "$stage/previous.app" ] && [ ! -e "$target" ]; then
        mv "$stage/previous.app" "$target" || return 1
    fi
    rm -rf "$stage"
}
trap cleanup EXIT
ditto "dist/Tiny Mail.app" "$stage/Tiny Mail.app"
codesign --verify --deep --strict "$stage/Tiny Mail.app"
if [ -d "$target" ]; then
    mv "$target" "$stage/previous.app"
fi
mv "$stage/Tiny Mail.app" "$target"
echo "Installed $target"

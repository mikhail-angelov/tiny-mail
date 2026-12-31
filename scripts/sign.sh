#!/bin/sh
set -eu

app="dist/Tiny Mail.app"
identity="$HOME/.config/tiny-mail/signing-identity"
if [ -n "${TINYJS_SIGN_IDENTITY:-}" ] && [ "$TINYJS_SIGN_IDENTITY" != "-" ]; then
    codesign --force --sign "$TINYJS_SIGN_IDENTITY" --options runtime --timestamp --preserve-metadata=entitlements "$app"
elif [ -f "$identity" ]; then
    fingerprint=$(cat "$identity")
    if ! printf '%s\n' "$fingerprint" | grep -Eq '^[0-9a-fA-F]{40}$' || [ "${#fingerprint}" -ne 40 ]; then
        echo "Invalid signing certificate fingerprint in $identity" >&2
        exit 1
    fi
    # Pin the app identifier and local certificate. Keychain still checks the code hash.
    codesign --force --sign "$fingerprint" --timestamp=none --preserve-metadata=entitlements \
        -r="designated => identifier \"com.mikhailangelov.tinymail\" and certificate leaf = H\"$fingerprint\"" "$app"
else
    codesign --force --sign - --preserve-metadata=entitlements "$app"
fi
codesign --verify --deep --strict "$app"

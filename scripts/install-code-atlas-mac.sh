#!/bin/sh
set -eu

if ! command -v vp >/dev/null 2>&1; then
  vp() {
    npm exec --yes --package=vite-plus@1.4.0 -- vp "$@"
  }
fi

vp i --frozen-lockfile
export PATH="$PWD/node_modules/.bin:$PATH"

stage="$(mktemp -d "${TMPDIR:-/tmp}/code-atlas.XXXXXX")"
trap 'rm -rf "$stage"' EXIT
version="$(node -p "require('./apps/desktop/package.json').version.split('-')[0]")-pr.code-atlas"
vp run dist:desktop:artifact --platform mac --target dir --build-version "$version" --output-dir "$stage"

bundle="$(find "$stage" -maxdepth 3 -type d -name 'Code Atlas.app' -print -quit)"
test -n "$bundle"
test "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$bundle/Contents/Info.plist")" = com.neanogroup.codeatlas
codesign --force --deep --sign - --timestamp=none "$bundle"
codesign --verify --deep --strict "$bundle"

destination="/Applications/Code Atlas.app"
if [ -e "$destination" ]; then
  test "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$destination/Contents/Info.plist")" = com.neanogroup.codeatlas
  if /usr/bin/osascript -e 'application id "com.neanogroup.codeatlas" is running' | grep -q true; then
    /usr/bin/osascript -e 'tell application id "com.neanogroup.codeatlas" to quit'
    for attempt in $(seq 1 30); do
      if /usr/bin/osascript -e 'application id "com.neanogroup.codeatlas" is running' | grep -q false; then
        break
      fi
      sleep 1
    done
    /usr/bin/osascript -e 'application id "com.neanogroup.codeatlas" is running' | grep -q false
  fi
  rm -rf "$destination"
fi
mv "$bundle" "$destination"
env -u ELECTRON_RUN_AS_NODE open -a "$destination"

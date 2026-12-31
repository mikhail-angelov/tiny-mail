TJS ?= $(HOME)/.tinyjs/bin/tjs
TINY_TYPES ?= $(dir $(TJS))../template/types

.PHONY: build helper test lint typecheck coverage
build: helper
	tinyjs build
	cp THIRD_PARTY_NOTICES.md docs/AGENT.md "dist/Tiny Mail.app/Contents/Resources/"
	sh scripts/sign.sh

.PHONY: install logs
install: build
	sh scripts/install.sh

logs:
	tail -n 50 -F "$(HOME)/Library/Logs/com.mikhailangelov.tinymail/events.log"

helper:
	mkdir -p executables
	cd imap && go build -trimpath -ldflags="-s -w" -o ../executables/mail-sync .
	cd imap && go build -trimpath -ldflags="-s -w" -o ../executables/tiny-mail-mcp ./cmd/tiny-mail-mcp

typecheck:
	mkdir -p .tiny-types
	cp "$(TINY_TYPES)/tiny.d.ts" "$(TINY_TYPES)/tjs.d.ts" .tiny-types/
	./node_modules/.bin/tsc -p tsconfig.services.json
	./node_modules/.bin/tsc --noEmit

test: helper
	cd imap && go test ./...
	node --test tests/*.test.ts
	mkdir -p .build
	cd imap && go test -c -o ../.build/bridge-test .
	./node_modules/.bin/esbuild tests/storage.ts tests/backend.ts --bundle --platform=neutral --format=esm --external:tjs:* --outdir=.build --out-extension:.js=.mjs --footer:js='tjs.exit(0)'
	"$(TJS)" run .build/storage.mjs
	"$(TJS)" run .build/backend.mjs

coverage:
	TJS="$(TJS)" node scripts/coverage.mjs

lint:
	cd imap && go vet ./...
	./node_modules/.bin/eslint src tests scripts eslint.config.js

.PHONY: test-webkit
test-webkit:
	node scripts/check-webkit.mjs

# Run on a Mac with a graphical session before distributing the app.
.PHONY: release-check
release-check: typecheck lint coverage build test-webkit
	codesign --verify --deep --strict "dist/Tiny Mail.app"

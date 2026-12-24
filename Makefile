PREFIX ?= $(HOME)/.local
# Some Command Line Tools linkers cannot read the macOS 27 SDK. Prefer the 26 one.
SDK26 := $(lastword $(sort $(wildcard /Library/Developer/CommandLineTools/SDKs/MacOSX26*.sdk)))
ifneq ($(SDK26),)
export SDKROOT ?= $(SDK26)
endif
PYTHON ?= python3

.PHONY: build deps test bench install

build: deps
	blood build --release -o git-sap

# Blood checks the locked test dependency even for a release build.
deps:
	blood pkg fetch

test: deps
	blood check
	blood lint sap
	blood test
	blood build --release -o git-sap
	$(PYTHON) -m unittest -v test_sap

bench: build
	$(PYTHON) bench.py

install: build
	install -d "$(PREFIX)/bin"
	install -m 755 git-sap "$(PREFIX)/bin/git-sap"

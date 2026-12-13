.PHONY: build check dev format install lint quality ratchet test

install:
	npm ci

format:
	npm run format

lint:
	npm run lint

quality:
	npm run quality

test:
	npm test

build:
	npm run build

check:
	npm run check

dev:
	npm run dev

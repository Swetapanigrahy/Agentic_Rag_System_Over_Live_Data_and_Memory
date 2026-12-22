.PHONY: install dev build lint test test-unit test-integration eval-ci seed-sandbox mcp-gmail mcp-notion mcp-jira docker-up docker-down

install:
	npm install

dev:
	npm run dev

build:
	npm run build

lint:
	npm run lint

test-unit:
	npm run test:unit

test-integration:
	npm run test:integration

test:
	npm test

eval-ci:
	npm run eval:ci

seed-sandbox:
	npm run seed:sandbox

mcp-gmail:
	npm run mcp:gmail

mcp-notion:
	npm run mcp:notion

mcp-jira:
	npm run mcp:jira

docker-up:
	docker compose up --build -d

docker-down:
	docker compose down

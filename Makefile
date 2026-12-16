.PHONY: up down logs lint test ci

up:
	./compose.sh up --build -d

down:
	./compose.sh down

logs:
	./compose.sh logs -f

lint:
	npm run lint
	npm run typecheck

test:
	npm test

ci:
	npm ci
	$(MAKE) lint
	$(MAKE) test
	npm run build
	docker build --target api .
	docker build --target worker .

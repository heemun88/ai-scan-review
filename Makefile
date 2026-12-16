.PHONY: up down logs lint test ci demo-test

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
	$(MAKE) demo-test

demo-test:
	docker build --target demo -t ai-scan-review-demo-test .
	docker run --rm -i --network none --read-only --tmpfs /tmp:size=128m,mode=1777 ai-scan-review-demo-test node --input-type=module < tests/demo-smoke.mjs

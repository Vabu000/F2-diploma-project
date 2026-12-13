# 3. Реалізація, запуск і перевірка

## Реалізовані серверні сценарії

Початковий runnable backend slice доступний у `src/server.js`. API використовує Node.js HTTP adapter, модуль `pg` для PostgreSQL та схему `src/db/schema.sql`. При старті схема створюється ідемпотентно.

Реалізовані маршрути:

- `GET/POST /api/v1/products` та `PUT /api/v1/products/{productId}` — каталог;
- `GET/PUT /api/v1/products/{productId}/recipe` — версіонування рецептів;
- `GET/POST /api/v1/inventory/lots` — перегляд і надходження партій;
- `POST /api/v1/inventory/lots/{lotId}/transitions` — контрольований перехід стану;
- `POST /api/v1/sales` — FEFO-списання в транзакції з idempotency key;
- `GET /api/v1/reports/inventory` та `GET /api/v1/reports/write-offs` — сторінкові звіти;
- `GET /health` — health probe.

Кожен запит, крім health probe, потребує OIDC bearer token. Під час старту сервер завантажує OpenID discovery metadata, а під час запиту перевіряє JWT через JWKS. Ролі беруться із `roles` або `realm_access.roles`. API обмежує швидкість до 120 запитів на хвилину на користувача за замовчуванням (`API_RATE_LIMIT_PER_MINUTE`); невдалі автентифікації рахуються за IP. Ліміт process-local, отже production deployment має додатково налаштувати централізований rate limit на reverse proxy. Немає fallback-режиму з вимкненою автентифікацією.

## Локальний запуск

1. Створити локальну PostgreSQL базу: `docker compose up -d postgres`.
2. Скопіювати `.env.example` у `.env` та вказати робочі `OIDC_ISSUER`, `OIDC_AUDIENCE` і дозволені `CORS_ORIGINS`.
3. Встановити залежності: `npm ci`.
4. Завантажити змінні середовища й запустити сервер: `npm start`.

Скрипт `npm start` завантажує `.env` через Node.js `--env-file`. Сервер слухає порт `3000` за замовчуванням. Клієнт має передавати `Authorization: Bearer <access-token>`. Route errors повертаються як Problem Details із correlation ID. Scheduler перевіряє прострочені DISPLAY-партії щохвилини; кожна пачка списує залишок, рух, write-off, lifecycle event і audit event у транзакції.

## Runtime-тести

`npm test` запускає Node test runner проти PGlite, PostgreSQL-сумісної in-process бази. Тести проходять повний HTTP шлях і перевіряють OIDC signature/issuer/audience/expiry, доступ за ролями, per-user rate limit і `Retry-After`, створення продуктів/рецепту/партій, FEFO-розподіл, повторний idempotent запит, конфлікт ключа з іншим payload, відмову без часткового списання, перехід у DISPLAY, заборону зворотного переходу та ідемпотентне списання простроченої партії. Окремий тест перевіряє цілісність StarUML `.mdj` структури.

`npm run test:postgres` запускає конкурентний integration test проти PostgreSQL URL з `.env`. GitHub Actions піднімає окремий PostgreSQL 16 service і запускає цей тест у складі `npm test`; три паралельні продажі конкурують за дві FEFO-партії, рівно два успішні списання комітяться, третє повертає 409 без від'ємного залишку.

Ці тести не підміняють перевірку на окремому production PostgreSQL cluster, навантаження 500 RPS, браузерний тест OIDC провайдера або security scan.

## Інженерні межі поточної версії

- Backend зараз є runnable Node.js slice, не завершеним NestJS modular monolith.
- Реалізовано bearer token validation, але немає frontend sign-in/session flow чи refresh-cookie/CSRF механізму.
- API є single-installation; object-level tenant isolation для кількох закладів не реалізовано.
- TLS, secrets management, резервне копіювання й deployment reverse proxy мають бути налаштовані окремо.
- GitHub Actions запускає integration tests, повторно збирає Word-розділ і лінтує Markdown; статичний аналіз, secret/dependency scanning та image scan ще не додані.
- Значення 500 RPS і p95 < 200 ms є ціллю SRS. Вимірювання не виконувалося.

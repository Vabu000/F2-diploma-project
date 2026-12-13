# Розділ 2. Обґрунтування архітектурних рішень та проєктування системи

## 2.1 Архітектурний стиль і патерни проєктування

Для першої версії обрано модульний моноліт. Такий стиль зберігає транзакційну цілісність між продажем, складськими партіями, рухами та списанням і не додає брокер, розподілені транзакції та незалежні процеси розгортання без виміряної потреби. Модулі `Catalog`, `Inventory`, `Lifecycle`, `Sales`, `Reporting` і `Identity/Audit` мають визначені application interfaces та не звертаються напряму до внутрішніх сховищ інших модулів. Рішення та альтернативи зафіксовано в [ADR-001](adr/0001-choice-of-technology.md).

Цільовий сервісний стек зафіксовано в ADR як NestJS/TypeScript, REST/HTTPS та PostgreSQL. Виконаний runtime vertical slice наразі використовує Node.js HTTP adapter, параметризований PostgreSQL і OIDC bearer validation; формальне розбиття коду на NestJS модулі ще не зроблено. React SPA спілкується лише з API. Схема відповідності вимог подана в [SRS](srs.md).

Патерни: State Machine для життєвого циклу партії; Repository для ізоляції persistence; Unit of Work/транзакція PostgreSQL для продажу; RBAC guard для доступу; transactional audit event для журналу змін. Event bus або message broker не вводиться до першої версії: фонове списання запускається повторюваним scheduler job із блокуванням кандидатів і ідемпотентним записом у тій самій транзакції.

## 2.2 Контекстне та контейнерне моделювання системи (C4 Levels 1–2)

### Рівень 1: System Context

```mermaid
C4Context
    title Контекст системи обліку ресурсів кав'ярні
    Person(barista, "Бариста", "Реєструє продажі, працює з партіями та вітриною")
    Person(admin, "Адміністратор", "Керує товарами, рецептурами, запасами та звітами")
    System(erp, "Coffee Shop Resource System", "Облік партій, динамічних станів, FEFO, продажів і списань")
    System_Ext(idp, "OIDC Identity Provider", "Автентифікація користувачів та видача підписаних токенів")
    Rel(barista, erp, "Працює з вітриною та продажами", "HTTPS")
    Rel(admin, erp, "Налаштовує довідники й переглядає звіти", "HTTPS")
    Rel(erp, idp, "OIDC Authorization Code + PKCE; перевірка JWT/JWKS", "HTTPS")
```

![C4 рівень 1: контекст системи обліку ресурсів кав’ярні](diagrams/c4-context.png)

Зовнішні актори й межі відповідають [System Context та вимогам SRS](srs.md#1-призначення-та-межі-системи). Платіжні й фіскальні інтеграції виключені з першого релізу; продаж фіксується як внутрішня облікова подія.

### Рівень 2: Containers

```mermaid
C4Container
    title Контейнери системи обліку кав'ярні
    Person(barista, "Бариста", "Операції вітрини та продажу")
    Person(admin, "Адміністратор", "Довідники, склад і звітність")
    System_Ext(idp, "OIDC Provider", "Ідентифікація та JWKS")
    System_Boundary(sys, "Coffee Shop Resource System") {
        Container(web, "Web SPA", "React, TypeScript", "Інтерфейс баристи та адміністратора")
        Container(api, "Application API", "Node.js HTTP adapter, PostgreSQL", "REST API, role checks, business flows and scheduler")
        ContainerDb(db, "Transactional Database", "PostgreSQL 16", "Користувачі/ролі, рецептури, партії, продажі, рухи й аудит")
    }
    Rel(barista, web, "Користується", "HTTPS")
    Rel(admin, web, "Користується", "HTTPS")
    Rel(web, api, "JSON, versioned resource API", "REST/HTTPS; Bearer JWT")
    Rel(api, db, "SQL із транзакціями та row locks", "PostgreSQL protocol over TLS")
    Rel(api, idp, "Authorization Code + PKCE, OIDC discovery/JWKS", "HTTPS")
```

![C4 рівень 2: контейнери системи](diagrams/c4-containers.png)

Зв'язок SPA → API визначено [контрактом OpenAPI](openapi.yaml), API → PostgreSQL — [моделлю даних у §2.7](#27-моделювання-та-документування-моделей-даних). API перевіряє підпис і claims JWT; браузер не має прямого доступу до БД. Протоколи та контейнерні межі відображені на кожній стрілці. Трасування зовнішнього OIDC і ролей задано у [§2.4 AppSec](#24-контур-безпеки-application-security).

## 2.3 Компонентна модель критичного сервісу та серверне ядро (C4 Level 3)

Критичний контейнер — `Application API`; центральний сценарій — транзакційна реєстрація продажу з композитним списанням за FEFO. Контролер не звертається безпосередньо до БД.

```mermaid
C4Component
    title Компоненти Application API
    Container_Boundary(api, "Application API — target modular monolith") {
        Component(http, "SalesController", "Inbound adapter", "HTTP DTO, статус-коди та межа API")
        Component(auth, "JwtAuthGuard + RolesGuard", "Security adapter", "Перевірка JWT, ролей і доступу до ресурсу")
        Component(validation, "ValidationPipe", "Input adapter", "Whitelist, типи, межі та відмова від зайвих полів")
        Component(usecase, "RegisterSale", "Application use case", "Координує продаж і Unit of Work")
        Component(fefo, "FefoAllocationPolicy", "Domain service", "Упорядковує придатні партії й обчислює списання")
        Component(lifecycle, "LifecycleStateMachine", "Domain service", "Перевіряє дозволені переходи та строки придатності")
        Component(ports, "Inventory/Sales/Audit Ports", "Application interfaces", "Порти репозиторіїв і транзакцій")
        Component(pg, "Postgres Repositories + UnitOfWork", "Infrastructure adapter", "Блокування рядків, зміни залишку, продаж і аудит")
        Component(error, "GlobalExceptionFilter", "Cross-cutting adapter", "Нормалізовані помилки API та кореляційний ID")
        Component(telemetry, "StructuredLogger", "Cross-cutting adapter", "Структуровані логи без секретів і персональних надлишків")
    }
    ContainerDb(db, "PostgreSQL", "PostgreSQL 16", "Транзакційне джерело істини")
    Rel(http, auth, "HTTP pipeline / DI")
    Rel(auth, validation, "після автентифікації та до use case")
    Rel(validation, usecase, "DTO, виклик через DI")
    Rel(usecase, fefo, "виклик domain policy")
    Rel(usecase, lifecycle, "виклик правил стану")
    Rel(usecase, ports, "залежність від інтерфейсів")
    Rel(ports, pg, "DI adapter implements ports")
    Rel(pg, db, "SQL transaction / row locks", "PostgreSQL protocol")
    Rel(usecase, telemetry, "correlation-scoped events")
    Rel(http, error, "uncaught exception boundary")
```

![C4 рівень 3: компоненти Application API](diagrams/c4-components.png)

**Обов'язки компонентів:** `SalesController` перетворює HTTP запит на DTO та викликає use case; `JwtAuthGuard` перевіряє identity й RBAC; `ValidationPipe` відсікає некоректні DTO; `RegisterSale` створює транзакційну межу; `FefoAllocationPolicy` обирає партії за `best_before`, `received_at`, `id`; `LifecycleStateMachine` перевіряє переходи; порти ізолюють домен від SQL; `Postgres Repositories + UnitOfWork` блокують рядки партій і записують усі зміни; `GlobalExceptionFilter` формує спільну структуру помилки; `StructuredLogger` додає correlation ID та маскує чутливі поля. Авторизація описана у [§2.4](#24-контур-безпеки-application-security), API-сигнатури — у [§2.5](#25-api-contracts-та-топологія-маршрутів), транзакційний алгоритм — у [§2.7](#27-моделювання-та-документування-моделей-даних).

Ця C4 Component діаграма є цільовим поділом відповідальності. Поточний runnable slice ще зібраний в `src/server.js`; окремі NestJS контролери, guards і repositories не заявляються як реалізовані.

## 2.4 Контур безпеки (Application Security)

### Автентифікація та авторизація

- Вхід: OIDC Authorization Code Flow з PKCE через довірений провайдер; дозволені issuer та audience фіксуються конфігурацією.
- Цільова production-модель: API перевіряє підпис за JWKS, `iss`, `aud`, `exp`, `nbf` і дозволений алгоритм; відхиляє `none` та невідомі ключі. Access token має короткий строк життя (ціль 15 хв); refresh token обертається та зберігається у `Secure`, `HttpOnly`, `SameSite=Lax` cookie. Для cookie-запитів застосовується CSRF token/origin validation. У поточному runtime реалізовано перевірку OIDC bearer JWT та ролей; frontend sign-in, refresh-cookie і CSRF flow ще не реалізовані.
- Роль `ADMIN` має доступ до довідників, рецептів, надходжень і звітів; `BARISTA` — до доступних операцій вітрини та продажу. Об'єктна авторизація перевіряє належність ресурсу до закладу навіть після перевірки ролі (захист від BOLA/IDOR).
- Якщо в майбутньому додається локальна автентифікація, паролі зберігаються виключно як Argon2id hash з індивідуальним salt і налаштованою вартістю; поточне рішення делегує пароль OIDC provider і не зберігає пароль у застосунку.

### Валідація, межі та захист даних

- DTO whitelist + forbid unknown fields; числові межі, enum, UUID та формат UTC перевіряються до виклику доменного шару. SQL виконується параметризованими запитами через ORM/query builder; довільні фрагменти SQL та масове присвоєння полів заборонені.
- Максимальний JSON body — 1 MiB. Загальний rate limit — 120 запитів/хв на користувача; OIDC callback — 10 запитів/хв/IP. Rate limit повертає 429 і `Retry-After`; довгі звіти мають жорсткий ліміт періоду та сторінкову видачу.
- TLS завершується на reverse proxy; внутрішнє з'єднання API–PostgreSQL використовує TLS у віддаленому середовищі. CORS дозволяє лише перелік довірених origin. Секрети подаються через середовище секретів, `.env` не комітиться.
- Кількості та гроші мають серверну валідацію і DB constraints; списання ніколи не покладається на розрахунок клієнта. Кожен маршрут із персональними/рольовими даними має RBAC та перевірку власника/закладу.

### Журналювання та ланцюг постачання

Реалізований API перевіряє OIDC bearer signature через discovery/JWKS, issuer, audience, expiry, not-before та дозволені алгоритми; ролі читаються із `roles` або `realm_access.roles`. JSON body обмежено 1 MiB, невідомі DTO поля відхиляються, SQL параметризований, а схема має database checks. Process-local API rate limit рахується за автентифікованим користувачем і налаштовується через `API_RATE_LIMIT_PER_MINUTE` (за замовчуванням 120/хв); невдалі автентифікації обмежуються за IP тим самим лімітом. Це обмеження діє лише в одному процесі й не замінює централізований ліміт на production reverse proxy. TLS має налаштовуватись на deployment reverse proxy; у цій гілці TLS termination не розгорнуто. Refresh-cookie/CSRF flow, object-level tenant policies для multi-tenant deployment та захист DB audit tables від DELETE ще не реалізовані. GitHub Actions перевіряє runtime tests і Markdown; dependency audit, secret scanning та image scanning не налаштовані.

### AI Disclosure: AppSec review

- Перевірений контекст: архітектурна модель, вимоги SRS та runnable backend slice у `src/server.js`.
- Виявлені ризики в початковій схемі: рольова перевірка без перевірки доступу до конкретного lot/sale створювала б BOLA; токен у `localStorage` збільшував би наслідки XSS; довільні DTO поля створювали б mass assignment; конкурентний sale міг би від'ємити залишок; логи запиту могли б розкрити bearer token.
- Реалізовано: перевірку OIDC bearer JWT/claims, role allowlist, відхилення невідомих DTO-полів, параметризовані SQL-запити, транзакційні блокування партій, обмеження тіла запиту, rate limits і маскування секретів у логах. Не реалізовано: frontend sign-in/session, refresh-cookie/CSRF і object-level tenant policies. Останні є вимогами до наступного production-hardening етапу, а не результатами виконаної роботи.
- Відкладено: конкретний Argon2id параметр, бо локальні паролі не зберігаються; реальні ZAP/SAST результати, бо застосунку ще немає. Ці інструменти зазначені як критерії майбутньої перевірки, не як пройдений аудит.

## 2.5 API contracts та топологія маршрутів

Канонічна специфікація — [OpenAPI 3.0.3](openapi.yaml). Контракт розділяє каталог, рецептури, надходження партій, FEFO, переходи стану, продажі та звіти. Кожна операція має bearer JWT security, DTO schema, pagination де доречно, і відповіді 400/401/403/404/409/413/429/500.

| Метод і маршрут | Роль | Вхід/вихід | Сценарій і вимоги |
|---|---|---|---|
| `GET /api/v1/products` | ADMIN, BARISTA | `page`, `pageSize`, `active`; сторінка товарів | Каталог; SRS-FUN-01 |
| `POST /api/v1/products` | ADMIN | Product DTO; 201 + Product | Створення довідника; SRS-FUN-01 |
| `PUT /api/v1/products/{productId}` | ADMIN | Product DTO; 200 | Заміна конфігурації; SRS-FUN-01 |
| `GET /api/v1/products/{productId}/recipe` | ADMIN, BARISTA | Recipe | Технологічна карта; SRS-FUN-02 |
| `PUT /api/v1/products/{productId}/recipe` | ADMIN | items; Recipe | Оновлення рецептури; SRS-FUN-02 |
| `POST /api/v1/inventory/lots` | ADMIN | ReceiveLot DTO; 201 + Lot | Приймання нової партії; SRS-FUN-03 |
| `GET /api/v1/inventory/lots` | ADMIN, BARISTA | фільтри, сторінка | Залишки та FEFO-кандидати; SRS-FUN-07 |
| `POST /api/v1/inventory/lots/{lotId}/transitions` | ADMIN, BARISTA | targetState, reason; 200 + Lot | Перехід State Machine; SRS-FUN-04/05 |
| `POST /api/v1/sales` | BARISTA, ADMIN | idempotency key + items; 201 + Sale | Транзакційне FEFO-списання; SRS-FUN-08 |
| `GET /api/v1/reports/inventory` | ADMIN | date range, productId, page | Агрегований стан запасів; SRS-FUN-10 |
| `GET /api/v1/reports/write-offs` | ADMIN | date range, page | Втрати за собівартістю; SRS-FUN-06/10 |

**Мережеві обмеження:** тільки HTTPS; JSON body до 1 MiB; CORS allowlist; collections paginated (default 50, max 100); клієнт передає `Idempotency-Key` для створення продажу; API повертає `X-Correlation-Id`; rate limits відповідають §2.4. Повні request/response/error schemas є у YAML-контракті.

### AI Disclosure: API review

- Початковий каркас для рев'ю: базові маршрути без узгодженого формату помилок, меж payload, пагінації та ідемпотентності продажу.
- Аудит цього каркаса виявив ризик повторного продажу при retry, масового присвоєння у DTO, відсутність 401/403/409/429, відсутність меж для списків і неявне трактування часових полів.
- Прийняті зміни: ресурсні множинні маршрути, OpenAPI schema constraints, Bearer JWT, cursor-independent page/pageSize з максимумом, `Idempotency-Key`, RFC 7807-подібний error object і кореляційний ID. Сигнатури в таблиці відповідають файлу `openapi.yaml`.
- Не заявляється: production deployment, frontend/session security, окремий penetration test або навантажувальні результати; OpenAPI/Postman-Newman live contract test ще не налаштований.

## 2.6 Моделювання користувацьких прецедентів і транзакційних сценаріїв

Джерела діаграми: [PlantUML](diagrams/use-cases.puml) і [нативний StarUML project](diagrams/use-cases.mdj). MDJ містить трьох акторів, сім бізнес-прецедентів, спільний прецедент перевірки автентифікації/ролі, одинадцять actor associations і сім `<<include>>` зв'язків. PNG для пояснювальної записки генерується зі структури MDJ, тому його можна відтворити командою `npm run build:use-cases-png` без StarUML trial watermark.

![Діаграма UML Use Case системи керування ресурсами кав'ярні](diagrams/use-cases.png)

### UC-01. Зареєструвати продаж

| Поле | Специфікація |
|---|---|
| Актори | Основний — бариста; підтримувальний — OIDC Provider. |
| Передумови | JWT дійсний; користувач має `BARISTA` або `ADMIN`; рецептура активна; усі складники мають придатний запас. |
| Тригер | Бариста надсилає `POST /api/v1/sales` з `Idempotency-Key` та переліком product/quantity. |
| Основний сценарій | 1) API перевіряє token, role та DTO. 2) `RegisterSale` відкриває транзакцію. 3) Завантажує незмінний snapshot рецептури. 4) Для кожного інгредієнта блокує доступні партії в FEFO порядку. 5) Перевіряє сумарний запас. 6) Зменшує `quantity_on_hand`, додає `stock_movements`, `sale_items`, `sales` та `audit_events`. 7) Комітить транзакцію й повертає 201 із sale ID та списаними партіями. |
| Postconditions | Рівно один продаж на idempotency key; усі кількості невід'ємні; кожен рух посилається на партію; повний audit event існує. |
| Альтернативні потоки | Повторний той самий ключ і payload повертає первісну відповідь; той самий ключ з іншим payload — 409. Зміна ціни рецептури після завантаження не змінює snapshot поточної операції. |
| Винятки/компенсація | Недостатній запас — 409, rollback усіх списань і відсутність sale. Втрата DB з'єднання до commit — rollback; клієнт може безпечно повторити з тим самим ключем. Помилка після commit, до відповіді клієнту — повтор повертає збережений результат. |

### UC-02. Перевести партію до DISPLAY

| Поле | Специфікація |
|---|---|
| Актори | Бариста або адміністратор; OIDC Provider. |
| Передумови | Користувач автентифікований; має доступ до закладу; партія у `THAWING` або у дозволеному `FROZEN` стані. |
| Основний сценарій | API перевіряє роль, ID та reason; у транзакції блокує рядок партії, перевіряє переходи та активний залишок, встановлює `state=DISPLAY`, `state_changed_at=nowUTC`, `expires_at=nowUTC + display_duration`, додає lifecycle та audit events і комітить. |
| Postconditions | Одна подія переходу; `expires_at` визначено сервером; історичні значення залишилися незмінними. |
| Альтернативні потоки | Недозволений перехід — 409 без змін; невідомий lot — 404; прострочена чи порожня партія не може бути виставлена. |
| Винятки | Помилка запису аудиту відкочує стан партії разом із транзакцією; API повертає 500 із correlation ID. |

### UC-03. Автоматично списати прострочені партії

| Поле | Специфікація |
|---|---|
| Актор | Внутрішній scheduler. |
| Передумови | DB доступна; scheduler виконується з окремим технічним principal; є партії DISPLAY з `expires_at <= nowUTC`. |
| Основний сценарій | Job бере обмежену пачку кандидатів під `FOR UPDATE SKIP LOCKED`; перевіряє строк і стан; у транзакції створює один write-off з причиною `EXPIRED`, stock movement та audit event, ставить `EXPIRED`, комітить; повторює до порожньої пачки. |
| Postconditions | Жоден lot не списаний двічі; кількість не стає від'ємною; усі зміни й причина записані атомарно. |
| Альтернативні потоки | Паралельні worker-и обробляють непересічні рядки; повторний job без нових кандидатів не створює подій. |
| Винятки | Помилка в одній пачці відкочує лише цю транзакцію; job пише alert без секретів і повторює згідно з backoff. Після граничної кількості спроб оператор отримує сигнал для ручної перевірки. |

### AI Disclosure: use case crash review

- Під час перевірки UC-01 виявлено два критичні крайові випадки: часткове списання при нестачі другого інгредієнта та повторне списання після мережевого timeout.
- Виправлення: усі інгредієнти обробляються в одній DB транзакції; idempotency key та збережений результат узгоджують retry; порядок блокування партій задається стабільно, щоб знизити ризик deadlock.
- Перевірено Node HTTP integration tests на PGlite та PostgreSQL 16: нестача запасу відкочує всю операцію, однаковий idempotency key повертає первісний результат, а паралельні продажі не від'ємлять залишок. Окремий тест з примусовим мережевим timeout після commit ще не додано.

## 2.7 Моделювання та документування моделей даних

Реляційне джерело істини — PostgreSQL 16. Нормалізовані сутності розділяють довідник, поточний залишок, історичні рухи й конфігурацію рецептури. Грошові поля — `NUMERIC`, час — `TIMESTAMPTZ` у UTC, ключі — UUID. Діаграма містить PK/FK та cardinality.

```mermaid
erDiagram
    APP_USERS ||--o{ AUDIT_EVENTS : creates
    APP_USERS ||--o{ SALES : records
    APP_USERS ||--o{ LIFECYCLE_EVENTS : changes
    APP_USERS ||--o{ STOCK_MOVEMENTS : performs
    APP_USERS ||--o{ WRITEOFFS : approves
    PRODUCTS ||--o{ PRODUCT_RECIPES : has
    PRODUCTS ||--o{ INVENTORY_LOTS : received_as
    PRODUCTS ||--o{ RECIPE_ITEMS : ingredient
    PRODUCT_RECIPES ||--|{ RECIPE_ITEMS : contains
    PRODUCTS ||--o{ RECIPE_ITEMS : used_by
    INVENTORY_LOTS ||--o{ LIFECYCLE_EVENTS : changes
    INVENTORY_LOTS ||--o{ STOCK_MOVEMENTS : moves
    SALES ||--|{ SALE_ITEMS : contains
    PRODUCTS ||--o{ SALE_ITEMS : sold_as
    PRODUCT_RECIPES ||--o{ SALE_ITEMS : recipe_snapshot
    INVENTORY_LOTS ||--o{ WRITEOFFS : written_off
    SALE_ITEMS ||--o{ STOCK_MOVEMENTS : fulfilled_by
    WRITEOFFS ||--|| STOCK_MOVEMENTS : creates

    APP_USERS {
        uuid id PK
        varchar oidc_subject UK
        varchar display_name
        varchar role
        timestamptz created_at
        timestamptz updated_at
        boolean active
    }
    PRODUCTS {
        uuid id PK
        varchar sku UK
        varchar name
        varchar unit
        integer display_duration_minutes
        boolean active
        timestamptz created_at
        timestamptz updated_at
    }
    PRODUCT_RECIPES {
        uuid id PK
        uuid product_id FK
        integer version
        timestamptz valid_from
        timestamptz valid_to
        timestamptz created_at
    }
    RECIPE_ITEMS {
        uuid id PK
        uuid recipe_id FK
        uuid ingredient_product_id FK
        numeric quantity
        varchar unit
    }
    INVENTORY_LOTS {
        uuid id PK
        uuid product_id FK
        varchar lot_code
        numeric quantity_received
        numeric quantity_on_hand
        numeric unit_cost
        char currency
        timestamptz received_at
        timestamptz best_before
        varchar state
        timestamptz state_changed_at
        timestamptz expires_at
        integer version
    }
    LIFECYCLE_EVENTS {
        uuid id PK
        uuid lot_id FK
        uuid actor_id FK
        varchar from_state
        varchar to_state
        varchar reason
        timestamptz occurred_at
    }
    SALES {
        uuid id PK
        uuid actor_id FK
        varchar idempotency_key UK
        char request_hash
        numeric total_cost
        char currency
        timestamptz occurred_at
    }
    SALE_ITEMS {
        uuid id PK
        uuid sale_id FK
        uuid product_id FK
        uuid recipe_id FK
        numeric quantity
        numeric unit_price_snapshot
        numeric unit_cost_snapshot
        numeric total_cost_snapshot
    }
    STOCK_MOVEMENTS {
        uuid id PK
        uuid lot_id FK
        uuid sale_item_id FK
        uuid writeoff_id FK
        varchar movement_type
        numeric quantity_delta
        numeric unit_cost_snapshot
        uuid actor_id FK
        timestamptz occurred_at
    }
    WRITEOFFS {
        uuid id PK
        uuid lot_id FK
        uuid actor_id FK
        varchar reason
        numeric quantity
        numeric unit_cost_snapshot
        timestamptz occurred_at
    }
    AUDIT_EVENTS {
        uuid id PK
        uuid actor_id FK
        varchar action
        varchar entity_type
        uuid entity_id
        uuid correlation_id
        jsonb details_redacted
        timestamptz occurred_at
    }
```

![ERD моделі даних PostgreSQL 16](diagrams/erd.png)

### Словник сутностей, обмеження й індекси

| Сутність | Ключові правила й індекси |
|---|---|
| `app_users` | `oidc_subject` unique; `role` обмежено `ADMIN/BARISTA`; деактивація не стирає історію. |
| `products` | Унікальний SKU; `display_duration_minutes > 0`; назва та одиниця виміру обов'язкові; пошук активного SKU індексується. |
| `product_recipes`, `recipe_items` | Унікальність `(product_id, version)`; `valid_to > valid_from`; уникальний інгредієнт у межах версії; `quantity > 0`; версія snapshot у sale зберігає відтворюваність розрахунку. |
| `inventory_lots` | `quantity_received > 0`, `0 <= quantity_on_hand <= quantity_received`, `unit_cost >= 0`, `version >= 0`; state enum/check; FEFO B-tree `(product_id, best_before, received_at, id) WHERE quantity_on_hand > 0`; індекс expiration `(expires_at, id) WHERE state='DISPLAY'`. |
| `lifecycle_events` | Append-only; індекси `(lot_id, occurred_at)` і `(actor_id, occurred_at)`; FK з `ON DELETE RESTRICT`. |
| `sales`, `sale_items` | Унікальність `(actor_id, idempotency_key)` або окремий scope інсталяції; `request_hash` дозволяє відрізнити однаковий retry від конфліктного; рядок продажу зберігає версію рецепта та snapshot цін/собівартості; кількості й snapshot cost невід'ємні; індекси часу продажу та FK. |
| `stock_movements` | Append-only ledger з додатною або від'ємною `quantity_delta`; індекс `(lot_id, occurred_at)`; `sale_item_id` заповнено для продажу, `writeoff_id` — для списання, а для надходження обидва nullable; не каскадити видалення. Один sale item може породити кілька списань із різних партій інгредієнтів. |
| `writeoffs` | Причина є enum/контрольованим рядком; кількість > 0; індекс `(occurred_at, lot_id)` для звіту. Запис і рух створюються атомарно. |
| `audit_events` | Append-only; індекси `(entity_type, entity_id, occurred_at)` і `(occurred_at)`; JSONB тільки для redacted metadata, не для полів, що беруть участь у транзакційних зв'язках. |

**Транзакційний інваріант:** `quantity_on_hand` є актуальною проєкцією рухів і змінюється лише разом із `stock_movements` у межах тієї самої транзакції. Для списання застосунок блокує партії `SELECT ... FOR UPDATE`, впорядковані FEFO, перевіряє достатність усіх інгредієнтів перед записом, а потім оновлює залишок та ledger. FK використовують `RESTRICT`; історія продажів/аудиту зберігається. Soft delete застосовується лише до довідникового `products` через `active=false`, не до транзакційних рядків.

**AI Disclosure: data review.** Первинний ескіз зводив залишок і рух до одного поля без ledger та зберігав грошові значення як невизначені числа. Перевірка виявила втрату аудиторської відтворюваності, помилки точності грошей і race condition під час двох продажів. Схему уточнено окремими `stock_movements`, `unit_cost NUMERIC`, `version`, FK/unique/check constraints, індексом FEFO та row locks. Денормалізоване `quantity_on_hand` залишено як транзакційно підтримувану проєкцію, оскільки кожен запит списання має низьку затримку; ledger лишається джерелом аудиту.

## 2.8 Інтеграційний аудит і готовність до реалізації

### Перевірка трасування

| Наскрізний потік | API/use case | Модель даних | Вимоги |
|---|---|---|---|
| Авторизація оператора | Bearer JWT, RolesGuard | `app_users`, `audit_events` | SRS-NFR-SEC-01, SRS-FUN-09 |
| Перехід до вітрини | `POST /inventory/lots/{id}/transitions` | `inventory_lots`, `lifecycle_events` | SRS-FUN-04/05 |
| Реєстрація продажу | `POST /sales`, `RegisterSale` | `sales`, `sale_items`, `stock_movements`, `inventory_lots` | SRS-FUN-07/08/09, SRS-NFR-DATA-01 |
| Прострочене списання | Scheduler use case | `writeoffs`, `stock_movements`, `inventory_lots`, `audit_events` | SRS-FUN-06/09 |
| Звіти | `/reports/*` | sales/writeoffs/movements | SRS-FUN-10, SRS-NFR-PERF-01 |

### AI Disclosure: інтеграційний audit

- Перехресне зіставлення цієї специфікації виявило, що первісна схема не пояснювала конкурентне списання, повторний запит після timeout і безпечне повторення scheduler job.
- Прийняті зміни: row-level locks і стабільний FEFO порядок; атомарний ledger + balance; idempotency key; `FOR UPDATE SKIP LOCKED` для пачок; унікальні ключі й append-only події; єдині error/status conventions у OpenAPI.
- Відкриті технічні ризики до реалізації: фактична продуктивність 500 RPS; deadlock-поведінка під конкурентними продажами; retention/backup policy; робоча доступність OIDC provider; тестова перевірка ERD/OpenAPI генератором. Це заплановані verification items, не результати виконаного runtime test.
- Формалізовані блок-схеми трьох алгоритмів ЛР №6 винесені до [окремого артефакту](algorithms.md), щоб їх можна було рендерити незалежно від тексту моделі даних.

### Висновки до розділу 2

Спроєктовано модульний моноліт із React SPA, REST API та PostgreSQL. Реалізовано core API flows для каталогу, рецептів, надходжень, переходів партій, FEFO-продажів, списань і звітів; OIDC bearer auth та scheduler працюють у backend процесі. SRS задає перевірювані вимоги; C4 показує цільові межі компонентів; ADR фіксує архітектурні компроміси; API описано в OpenAPI.

Модель даних відокремлює довідники, рецептури, партії, транзакції та історію рухів. Інтеграційні runtime tests перевіряють RBAC, FEFO, ідемпотентність, нестачу запасу, rollback і закінчення строку експозиції на PostgreSQL-сумісній PGlite базі. Немає production deployment чи навантажувального вимірювання 500 RPS/p95 < 200 ms; NestJS-модульна структура і низка deployment/security hardening tasks залишаються наступною інженерною роботою.

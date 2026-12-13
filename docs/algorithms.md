# Алгоритми критичних вузлів

Ці flowchart-и формалізують правила з [SRS](srs.md). Присвоювання позначені оператором `:=`, булеві операції записані як `AND`, `OR`, `NOT`. Усі часові значення порівнюються в UTC; записи, позначені як транзакційні, комітяться разом.

## A-01. FEFO-списання інгредієнта для продажу

```mermaid
flowchart TD
    A([Початок]) --> B[/Вхід: productId, q, nowUTC/]
    B --> C{q > 0 AND product.active?}
    C -- Ні --> X[/Помилка 400; rollback/]
    C -- Так --> D[Почати транзакцію READ COMMITTED]
    D --> E[Завантажити recipe snapshot та обчислити need_i := q * recipeQty_i]
    E --> F[Для кожного ingredientId отримати lots: qty > 0 AND state IN FROZEN, THAWING, DISPLAY AND best_before > nowUTC; ORDER BY best_before, received_at, id; FOR UPDATE]
    F --> G{Для всіх i: SUM(lot.qty) >= need_i?}
    G -- Ні --> H[ROLLBACK усіх змін]
    H --> Y[/409 INSUFFICIENT_STOCK/]
    G -- Так --> I[Для кожного i: rem_i := need_i]
    I --> J{rem_i > 0?}
    J -- Так --> K[lotTake := MIN(rem_i, lot.qty); lot.qty := lot.qty - lotTake; rem_i := rem_i - lotTake]
    K --> L[Додати stock_movement quantity_delta := -lotTake]
    L --> J
    J -- Ні --> M{Є наступний ingredient i?}
    M -- Так --> I
    M -- Ні --> N[Додати sale, sale_items, audit_event та зберегти idempotency result]
    N --> O[COMMIT]
    O --> P[/201 Sale та точні lot allocations/]
    X --> Q([Кінець])
    Y --> Q
    P --> Q
```

Якщо повторний `Idempotency-Key` має такий самий `request_hash`, повертається попередній результат без повторного руху; якщо hash відрізняється, API повертає 409. Блокування рядків завжди виконується у сталому порядку `(product_id, best_before, received_at, id)`.

## A-02. Перехід життєвого циклу партії

```mermaid
flowchart TD
    A([Початок]) --> B[/Вхід: lotId, target, actor, nowUTC/]
    B --> C[Почати транзакцію; SELECT lot FOR UPDATE]
    C --> D{lot існує AND actor має доступ?}
    D -- Ні --> E[/404 або 403; ROLLBACK/]
    D -- Так --> F{Pair (state, target) дозволений?}
    F -- Ні --> G[/409 INVALID_TRANSITION; ROLLBACK/]
    F -- Так --> H{target = DISPLAY AND quantity_on_hand > 0 AND best_before > nowUTC?}
    H -- Ні, якщо DISPLAY --> I[/409 LOT_NOT_DISPLAYABLE; ROLLBACK/]
    H -- Так або target != DISPLAY --> J[state := target; state_changed_at := nowUTC]
    J --> K{target = DISPLAY?}
    K -- Так --> L[expires_at := nowUTC + product.display_duration]
    K -- Ні --> M{target термінальний?}
    L --> N[Додати lifecycle_event та audit_event]
    M -- Так --> O[expires_at := NULL]
    M -- Ні --> N
    O --> N
    N --> P[COMMIT]
    P --> R[/200 Lot/]
    E --> S([Кінець])
    G --> S
    I --> S
    R --> S
```

Термінальні стани: `CONSUMED`, `EXPIRED`, `WRITTEN_OFF`; з них переходи назад заборонені. Стан партії та lifecycle event пишуться атомарно.

## A-03. Автоматичне списання простроченої партії

```mermaid
flowchart TD
    A([Scheduler tick]) --> B[nowUTC := server clock; batchSize := configured limit]
    B --> C[BEGIN]
    C --> D[SELECT DISPLAY lots WHERE expires_at <= nowUTC AND quantity_on_hand > 0 ORDER BY expires_at, id LIMIT batchSize FOR UPDATE SKIP LOCKED]
    D --> E{Є кандидат?}
    E -- Ні --> F[COMMIT порожньої пачки]
    F --> Z([Кінець запуску])
    E -- Так --> G[Для кожного lot: q := quantity_on_hand; cost := q * unit_cost]
    G --> H[Створити writeoff reason := EXPIRED]
    H --> I[Додати stock_movement quantity_delta := -q]
    I --> J[quantity_on_hand := 0; state := EXPIRED; expires_at := NULL]
    J --> K[Додати lifecycle_event та audit_event]
    K --> L{Усі записи успішні?}
    L -- Ні --> M[ROLLBACK пачки; логувати correlationId; запланувати retry з backoff]
    M --> Z
    L -- Так --> N[COMMIT]
    N --> O{Є ще прострочені кандидати?}
    O -- Так --> C
    O -- Ні --> Z
```

Кожна пачка є окремою транзакцією; `SKIP LOCKED` розподіляє рядки між паралельними worker-ами. Унікальне обмеження списання за lot і причиною/циклом або атомарний термінальний перехід запобігає дублюванню.

## AI Disclosure: логічний аудит алгоритмів

- Ескіз A-01 було перевірено на нестачу одного з кількох інгредієнтів і повтор запиту після timeout; виявлено, що покрокове списання без попередньої перевірки загальної потреби лишало б частковий результат.
- Ескіз A-02 було перевірено на перезапис `expires_at` зміною стану та перехід із термінального стану; додано перевірку графа переходів, серверний UTC час і термінальність.
- Ескіз A-03 було перевірено на два scheduler worker-и, повторний tick і часткову помилку аудиту; додано `FOR UPDATE SKIP LOCKED`, пачки, rollback та ідемпотентність.
- Виправлені правила узгоджено з SRS-FUN-04–08 та OpenAPI маршрутом переходу й продажу. Runtime-тести перевіряють FEFO, rollback, повторний idempotency key і паралельні продажі на PostgreSQL 16; окремий fault-injection для timeout-after-commit ще не виконаний.

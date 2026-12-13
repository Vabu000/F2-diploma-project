# F2 Diploma Project

Веборієнтована система управління ресурсами кав'ярні з динамічним відстеженням життєвого циклу товарів та FEFO-обліком.

## Документація

- [Навігація проєкту](docs/README.md)
- [SRS](docs/srs.md)
- [Розділ 2: архітектура та проєктування](docs/2_design.md)
- [OpenAPI contract](docs/openapi.yaml)
- [ADR-001](docs/adr/0001-choice-of-technology.md)
- [Алгоритми критичних вузлів](docs/algorithms.md)
- [Use case diagram source](docs/diagrams/use-cases.puml)
- [StarUML use case project](docs/diagrams/use-cases.mdj)
- [Use Case diagram export (PNG)](docs/diagrams/use-cases.png)
- [Chapter 2 Word document](output/chapter-2-architecture.docx)
- [Combined introduction and chapters 1–2 Word document](output/chapters-1-2.docx)

Rebuild the Use Case figure with `npm run build:use-cases-png`; the renderer reads the native StarUML model and does not include the StarUML trial canvas watermark.

## Backend preview

Реалізовано API для каталогу, рецептур, надходження партій, переходів стану, продажів і звітів. Продажі списують інгредієнти FEFO в транзакції PostgreSQL; OIDC access tokens перевіряються за discovery/JWKS. Автоматичне списання прострочених партій запускається щохвилини.

Для локальної бази запустіть `docker compose up -d postgres`, скопіюйте `.env.example` до `.env`, укажіть реальні `OIDC_ISSUER` та `OIDC_AUDIENCE`, встановіть залежності через `npm ci` і запустіть `npm start`. Схема створюється автоматично при старті API. `npm test` виконує перевірки на PGlite; `npm run test:postgres` додатково проганяє FEFO-конкуренцію та захист від oversell на локальному PostgreSQL 16 з `.env`.

Поведінкові тести й конкурентні сценарії проходять на PGlite та PostgreSQL 16. Навантажувальне вимірювання 500 RPS/p95 < 200 ms ще не виконувалося. Розробницький REST adapter використовує Node.js `http`; перенесення його в NestJS модулі лишається технічною роботою. DOCX для вступу та розділів 1–2 генерується командою `npm run build:chapters12`.

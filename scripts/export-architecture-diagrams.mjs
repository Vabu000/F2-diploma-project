import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCanvas, loadImage } from '@napi-rs/canvas';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'docs/diagrams');
await fs.mkdir(outDir, { recursive: true });

const esc = (value) => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const colors = { ink: '#172b3a', muted: '#526778', blue: '#1769aa', blueLight: '#e8f3fb', blueMid: '#c6e1f5', gray: '#64717d', grayLight: '#eef1f4', line: '#526778', green: '#247a59', greenLight: '#e9f5ef', orange: '#a65a12', orangeLight: '#fff2e5' };

function text(x, y, value, size = 24, weight = 400, color = colors.ink, anchor = 'middle') {
  const lines = Array.isArray(value) ? value : [value];
  return `<text x="${x}" y="${y}" text-anchor="${anchor}" font-family="Arial, sans-serif" font-size="${size}px" font-weight="${weight}" fill="${color}">${lines.map((line, i) => `<tspan x="${x}" dy="${i ? size * 1.55 : 0}">${esc(line)}</tspan>`).join('')}</text>`;
}
function box(x, y, w, h, title, lines, kind = 'container', opts = {}) {
    const fill = opts.fill ?? (kind === 'person' ? colors.blue : kind === 'external' ? '#e3e8ed' : kind === 'component' ? colors.blueMid : colors.blue);
  const stroke = opts.stroke ?? (kind === 'external' ? '#78848e' : kind === 'person' ? '#0d4c80' : kind === 'component' ? '#6ca6d4' : '#0d4c80');
  const white = kind !== 'component' && kind !== 'external';
  const titleColor = white ? '#ffffff' : colors.ink;
  const bodyColor = white ? '#f5fbff' : colors.muted;
  const badge = opts.badge;
  const head = 46;
  let out = `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="18" fill="${fill}" stroke="${stroke}" stroke-width="3"/>`;
  if (badge) out += `<rect x="${x + 14}" y="${y + 12}" width="${Math.min(w - 28, badge.length * 13 + 28)}" height="30" rx="12" fill="${white ? '#ffffff26' : '#dcebf5'}"/><text x="${x + 28}" y="${y + 33}" font-family="Arial,sans-serif" font-size="17px" font-weight="700" fill="${titleColor}">${esc(badge)}</text>`;
  const titleLines = Array.isArray(title) ? title : [title];
  const titleY = y + (badge ? 76 : 48) + (titleLines.length > 1 ? 0 : 7);
  out += text(x + w / 2, titleY, titleLines, opts.titleSize ?? 29, 700, titleColor);
  const linesArr = Array.isArray(lines) ? lines : [lines];
  const contentY = titleY + titleLines.length * (opts.titleSize ?? 29) * 1.18 + 18;
  out += text(x + w / 2, contentY, linesArr, opts.bodySize ?? 21, 400, bodyColor);
  return out;
}
function edge(points, label, labelX, labelY, opts = {}) {
  const pts = points.map(([x, y]) => `${x},${y}`).join(' ');
  const dashes = opts.dashed ? ' stroke-dasharray="10 8"' : '';
  const marker = opts.arrow === false ? '' : ' marker-end="url(#arrow)"';
  let out = `<polyline points="${pts}" fill="none" stroke="${opts.color ?? colors.line}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"${dashes}${marker}/>`;
  if (label) {
    const lines = Array.isArray(label) ? label : [label];
    const width = Math.max(...lines.map((line) => String(line).length)) * 11 + 22;
    const height = lines.length * 27 + 12;
    out += `<rect x="${labelX - width / 2}" y="${labelY - 25}" width="${width}" height="${height}" rx="8" fill="#ffffff" opacity="0.96"/>`;
    out += text(labelX, labelY, lines, 20, 500, colors.muted);
  }
  return out;
}
function header(title, subtitle, width) {
  return `${text(width / 2, 55, title, 36, 700, colors.ink)}${text(width / 2, 92, subtitle, 20, 400, colors.muted)}`;
}
function rootSvg(width, height, title, subtitle, body) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><defs><marker id="arrow" markerWidth="12" markerHeight="12" refX="10" refY="6" orient="auto" markerUnits="strokeWidth"><path d="M 1 1 L 11 6 L 1 11 z" fill="${colors.line}"/></marker></defs><rect width="100%" height="100%" fill="#ffffff"/>${header(title, subtitle, width)}${body}</svg>`;
}

const diagrams = [];

// C4 Level 1: system context.
{
  const w = 2000, h = 900;
  let body = '';
  body += box(70, 260, 380, 205, 'Бариста', ['Реєструє продажі, працює з', 'партіями та вітриною'], 'person', { badge: 'PERSON' });
  body += box(70, 540, 380, 205, 'Адміністратор', ['Керує товарами, рецептами,', 'запасами та звітами'], 'person', { badge: 'PERSON' });
  body += box(730, 365, 520, 260, ['Coffee Shop Resource', 'System'], ['Облік партій і життєвих станів', 'FEFO, продажі та списання'], 'system', { badge: 'SOFTWARE SYSTEM', titleSize: 32, bodySize: 23 });
  body += box(1540, 385, 390, 220, 'OIDC Identity Provider', ['Автентифікація користувачів', 'та підписані токени'], 'external', { badge: 'EXTERNAL SYSTEM', titleSize: 25, bodySize: 20 });
  body += edge([[450, 360], [730, 430]], ['Продажі й партії', 'HTTPS'], 585, 340);
  body += edge([[450, 640], [730, 555]], ['Довідники й звіти', 'HTTPS'], 590, 620);
  body += edge([[1250, 490], [1540, 490]], ['OIDC / JWKS', 'HTTPS'], 1395, 460);
  diagrams.push(['c4-context', rootSvg(w, h, 'C4 · Рівень 1 — контекст системи', 'Зовнішні користувачі, межа продукту та провайдер ідентифікації', body)]);
}

// C4 Level 2: containers and external provider.
{
  const w = 2000, h = 1050;
  let body = '';
  body += `<rect x="430" y="225" width="1120" height="730" rx="20" fill="#f9fcff" stroke="#1769aa" stroke-width="4" stroke-dasharray="12 9"/>`;
  body += text(990, 270, 'Coffee Shop Resource System', 27, 700, colors.blue);
  body += box(50, 345, 300, 185, 'Бариста', ['Продажі та робота', 'з вітриною'], 'person', { badge: 'PERSON', titleSize: 27 });
  body += box(50, 640, 300, 185, 'Адміністратор', ['Довідники, склад', 'і звітність'], 'person', { badge: 'PERSON', titleSize: 25 });
  body += box(500, 430, 390, 255, 'Web SPA', ['React · TypeScript', 'Інтерфейс баристи', 'та адміністратора'], 'component', { badge: 'CONTAINER', titleSize: 31, bodySize: 22 });
  body += box(1100, 430, 400, 255, 'Application API', ['Node.js HTTP adapter', 'REST, перевірка ролей,', 'бізнес-процеси й scheduler'], 'component', { badge: 'CONTAINER', titleSize: 31, bodySize: 21 });
    body += box(1100, 750, 400, 190, 'Transactional Database', ['PostgreSQL 16 · TLS', 'партії, продажі та аудит'], 'component', { badge: 'CONTAINER · DATABASE', titleSize: 27, bodySize: 20 });
  body += box(1660, 445, 300, 220, 'OIDC Provider', ['Discovery metadata', 'JWKS та підписані JWT'], 'external', { badge: 'EXTERNAL SYSTEM', titleSize: 25, bodySize: 20 });
  body += edge([[350, 420], [500, 500]], 'HTTPS', 425, 435);
  body += edge([[350, 730], [425, 730], [425, 620], [500, 620]], 'HTTPS', 425, 700);
  body += edge([[890, 555], [1100, 555]], ['REST / HTTPS', 'Bearer JWT'], 995, 510);
  body += edge([[1300, 685], [1300, 750]], '', 0, 0);
  body += edge([[1500, 510], [1660, 510]], 'HTTPS', 1580, 475);
  diagrams.push(['c4-containers', rootSvg(w, h, 'C4 · Рівень 2 — контейнери', 'Клієнт, API, PostgreSQL і зовнішній OIDC провайдер', body)]);
}

// C4 Level 3: target modular-monolith components.
{
  const w = 1800, h = 1450;
  let body = '';
  body += `<rect x="45" y="185" width="1710" height="1085" rx="20" fill="#fbfdff" stroke="#1769aa" stroke-width="4" stroke-dasharray="12 9"/>`;
  body += text(900, 230, 'Application API · цільовий модульний моноліт', 28, 700, colors.blue);
  const boxes = [
    [95, 310, 310, 190, 'SalesController', ['HTTP DTO і статус-коди', 'межа REST API'], 'Inbound adapter'],
    [505, 310, 310, 190, ['JwtAuthGuard +', 'RolesGuard'], ['JWT, ролі та доступ', 'до ресурсу'], 'Security adapter'],
    [915, 310, 310, 190, 'ValidationPipe', ['Whitelist, типи та межі', 'відмова від зайвих полів'], 'Input adapter'],
    [1325, 310, 340, 190, 'RegisterSale', ['Координує продаж', 'і Unit of Work'], 'Application use case'],
    [485, 650, 360, 205, 'FefoAllocationPolicy', ['Упорядковує придатні партії', 'та розподіляє списання'], 'Domain service'],
    [930, 650, 360, 205, 'LifecycleStateMachine', ['Перевіряє дозволені переходи', 'та строки придатності'], 'Domain service'],
    [475, 1000, 370, 190, ['Inventory / Sales /', 'Audit Ports'], ['Інтерфейси репозиторіїв', 'і транзакцій'], 'Application interfaces'],
    [930, 1000, 370, 190, ['Postgres Repositories', '+ UnitOfWork'], ['Блокування рядків, продаж,', 'залишок і аудит'], 'Infrastructure adapter'],
    [95, 1000, 310, 190, 'GlobalExceptionFilter', ['Єдина форма помилок', 'і correlation ID'], 'Cross-cutting adapter'],
    [1370, 1000, 320, 190, 'StructuredLogger', ['Структуровані логи', 'без секретів'], 'Cross-cutting adapter'],
  ];
  for (const [x, y, bw, bh, title, lines, badge] of boxes) body += box(x, y, bw, bh, title, lines, 'component', { badge, titleSize: 24, bodySize: 19 });
  body += box(1080, 1320, 370, 100, 'PostgreSQL 16', ['Транзакційне джерело істини'], 'external', { badge: 'DATABASE', titleSize: 23, bodySize: 17 });
  body += edge([[405, 405], [505, 405]], '', 0, 0);
  body += edge([[815, 405], [915, 405]], '', 0, 0);
  body += edge([[1225, 405], [1325, 405]], '', 0, 0);
  body += edge([[1495, 500], [1495, 570], [665, 570], [665, 650]], '', 0, 0);
  body += edge([[1495, 570], [1110, 570], [1110, 650]], '', 0, 0);
  body += edge([[1495, 500], [1495, 905], [660, 905], [660, 1000]], '', 0, 0);
  body += edge([[845, 1095], [930, 1095]], '', 0, 0);
  body += edge([[1115, 1190], [1115, 1320]], '', 0, 0);
  body += edge([[250, 500], [250, 1000]], '', 0, 0);
  body += edge([[1495, 500], [1495, 700], [1530, 700], [1530, 1000]], '', 0, 0);
  diagrams.push(['c4-components', rootSvg(w, h, 'C4 · Рівень 3 — компоненти Application API', 'Від HTTP-запиту до доменної політики, портів і транзакційного сховища', body)]);
}

// ERD overview: entities retain key attributes; full Mermaid ERD and dictionary remain in the report.
{
  const w = 1900, h = 1390;
  let body = '';
  // Route the principal foreign-key relationships through the open gutters between entity cards.
  const relations = [
    [[910, 255], [970, 255]],                         // PRODUCTS -> PRODUCT_RECIPES
    [[1370, 255], [1430, 255]],                       // PRODUCT_RECIPES -> RECIPE_ITEMS
    [[450, 300], [470, 300], [470, 600], [510, 600]], // APP_USERS -> LIFECYCLE_EVENTS
    [[450, 320], [490, 320], [490, 815], [710, 815], [710, 830]], // APP_USERS -> WRITEOFFS
    [[450, 285], [920, 285], [920, 600], [970, 600]], // APP_USERS -> SALES
    [[450, 330], [460, 330], [460, 780], [1170, 780], [1170, 830]], // APP_USERS -> AUDIT_EVENTS
    [[50, 280], [25, 280], [25, 800], [250, 800], [250, 830]],      // APP_USERS -> STOCK_MOVEMENTS
    [[710, 345], [710, 430], [250, 430], [250, 500]], // PRODUCTS -> INVENTORY_LOTS
    [[910, 300], [940, 300], [940, 400], [1400, 400], [1400, 270], [1430, 270]], // PRODUCTS -> RECIPE_ITEMS
    [[1170, 345], [1170, 430], [1630, 430], [1630, 500]], // PRODUCT_RECIPES -> SALE_ITEMS
    [[450, 600], [510, 600]],                         // INVENTORY_LOTS -> LIFECYCLE_EVENTS
    [[250, 705], [250, 830]],                          // INVENTORY_LOTS -> STOCK_MOVEMENTS
    [[450, 680], [480, 680], [480, 930], [510, 930]], // INVENTORY_LOTS -> WRITEOFFS
    [[1370, 600], [1430, 600]],                        // SALES -> SALE_ITEMS
    [[1630, 705], [1630, 780], [250, 780], [250, 830]], // SALE_ITEMS -> STOCK_MOVEMENTS
    [[510, 930], [450, 930]],                          // WRITEOFFS -> STOCK_MOVEMENTS
  ];
  for (const points of relations) body += edge(points, '', 0, 0, { color: '#71869b' });
  const entities = [
    [50, 170, 'APP_USERS', ['PK id · UK oidc_subject', 'role · active · created_at'], 'identity'],
    [510, 170, 'PRODUCTS', ['PK id · UK sku', 'name · unit · active'], 'catalog'],
    [970, 170, 'PRODUCT_RECIPES', ['PK id · FK product_id', 'version · valid_from/to'], 'catalog'],
    [1430, 170, 'RECIPE_ITEMS', ['PK id · FK recipe_id', 'FK ingredient_product_id', 'quantity · unit'], 'catalog'],
    [50, 500, 'INVENTORY_LOTS', ['PK id · FK product_id', 'lot_code · best_before', 'quantity_on_hand · state'], 'inventory'],
    [510, 500, 'LIFECYCLE_EVENTS', ['PK id · FK lot_id', 'FK actor_id · from/to_state', 'reason · occurred_at'], 'inventory'],
    [970, 500, 'SALES', ['PK id · FK actor_id', 'UK idempotency_key', 'total_cost · occurred_at'], 'sales'],
    [1430, 500, 'SALE_ITEMS', ['PK id · FK sale_id', 'FK product_id · recipe_id', 'quantity · cost snapshots'], 'sales'],
    [50, 830, 'STOCK_MOVEMENTS', ['PK id · FK lot_id', 'FK sale_item_id / writeoff_id', 'quantity_delta · actor_id'], 'ledger'],
    [510, 830, 'WRITEOFFS', ['PK id · FK lot_id / actor_id', 'reason · quantity', 'unit_cost_snapshot'], 'ledger'],
    [970, 830, 'AUDIT_EVENTS', ['PK id · FK actor_id', 'action · entity_type/id', 'correlation_id · details'], 'identity'],
  ];
  const groupColors = { identity: [colors.blue, colors.blueLight], catalog: [colors.green, colors.greenLight], inventory: [colors.orange, colors.orangeLight], sales: ['#7b4aa1', '#f3eafa'], ledger: ['#26718a', '#e7f4f7'] };
  for (const [x, y, name, lines, group] of entities) {
    const [stroke, fill] = groupColors[group];
    const height = lines.length > 2 ? 205 : 175;
    body += `<rect x="${x}" y="${y}" width="400" height="${height}" rx="12" fill="${fill}" stroke="${stroke}" stroke-width="3"/>`;
    body += `<path d="M ${x + 12} ${y} h 376 a 12 12 0 0 1 12 12 v 42 h -400 v -42 a 12 12 0 0 1 12 -12 z" fill="${stroke}"/>`;
    body += text(x + 200, y + 36, name, 24, 700, '#ffffff');
    body += text(x + 200, y + 82, lines, 19, 500, colors.ink);
  }
  body += `<rect x="50" y="1180" width="1800" height="150" rx="14" fill="#f7f9fb" stroke="#b9c5ce" stroke-width="2"/>`;
  body += text(950, 1218, 'Зв’язки та кардинальність', 23, 700, colors.ink);
  body += text(950, 1250, ['Користувач 1→N: продажі, події стану, рухи запасу, списання та аудит. Товар 1→N: версії рецептів, партії, складники й позиції продажу.', 'Рецепт 1→N: складники та позиції продажу. Продаж 1→N: позиції. Партія 1→N: події, рухи й списання.', 'Позиція продажу 1→N: рухи. Списання 1→1: рух запасу. Ключі та зовнішні ключі позначені в картках сутностей.'], 17, 400, colors.muted);
  diagrams.push(['erd', rootSvg(w, h, 'ERD · модель даних PostgreSQL 16', 'Ключові сутності та поля; повна кардинальність і типи наведені в текстовій моделі нижче', body)]);
}

for (const [name, svg] of diagrams) {
  const svgPath = path.join(outDir, `${name}.svg`);
  const pngPath = path.join(outDir, `${name}.png`);
  await fs.writeFile(svgPath, svg, 'utf8');
  const image = await loadImage(Buffer.from(svg));
  const scale = 2;
  const canvas = createCanvas(image.width * scale, image.height * scale);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  await fs.writeFile(pngPath, canvas.toBuffer('image/png'));
  console.log(`Rendered ${path.relative(root, pngPath)} (${image.width}×${image.height} SVG; 2× PNG).`);
}

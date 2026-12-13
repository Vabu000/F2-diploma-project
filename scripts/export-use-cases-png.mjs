import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCanvas, loadImage } from '@napi-rs/canvas';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const modelPath = path.join(root, 'docs/diagrams/use-cases.mdj');
const pngPath = path.join(root, 'docs/diagrams/use-cases.png');
const svgPath = path.join(root, 'docs/diagrams/use-cases.svg');
const project = JSON.parse(await fs.readFile(modelPath, 'utf8'));
const subsystem = project.ownedElements.find((item) => item._type === 'UMLSubsystem');
const model = subsystem?.ownedElements.find((item) => item._type === 'UMLModel');
if (!model) throw new Error('StarUML Use Case model not found.');

const elements = model.ownedElements;
const actors = elements.filter((item) => item._type === 'UMLActor');
const cases = elements.filter((item) => item._type === 'UMLUseCase');
const byId = new Map(elements.map((item) => [item._id, item]));
const associations = actors.flatMap((actor) => (actor.ownedElements ?? [])
  .filter((rel) => rel._type === 'UMLAssociation')
  .map((rel) => ({ actor, target: byId.get(rel.end2.reference.$ref) })));
const includes = cases.flatMap((useCase) => (useCase.ownedElements ?? [])
  .filter((rel) => rel._type === 'UMLInclude')
  .map((rel) => ({ source: byId.get(rel.source.$ref), target: byId.get(rel.target.$ref) })));

const layout = new Map([
  ['Переглянути каталог і партії', { x: 690, y: 245, column: 'left' }],
  ['Перевести партію до DISPLAY', { x: 690, y: 445, column: 'left' }],
  ['Зареєструвати продаж', { x: 690, y: 645, column: 'left' }],
  ['Переглянути FEFO-рекомендацію', { x: 690, y: 845, column: 'left' }],
  ['Керувати товарами й рецептами', { x: 1270, y: 245, column: 'right' }],
  ['Прийняти партію', { x: 1270, y: 445, column: 'right' }],
  ['Переглянути звіт про списання', { x: 1270, y: 645, column: 'right' }],
  ['Автентифікувати запит і перевірити роль', { x: 1270, y: 845, column: 'right' }],
]);
const caseSequence = [
  'Переглянути каталог і партії',
  'Перевести партію до DISPLAY',
  'Зареєструвати продаж',
  'Переглянути FEFO-рекомендацію',
  'Керувати товарами й рецептами',
  'Прийняти партію',
  'Переглянути звіт про списання',
  'Автентифікувати запит і перевірити роль',
];
const missing = caseSequence.filter((name) => !cases.some((item) => item.name === name) || !layout.has(name));
if (missing.length) throw new Error(`Unexpected Use Case content: ${missing.join(', ')}`);
if (actors.length !== 3 || cases.length !== 8 || associations.length !== 11 || includes.length !== 7) {
  throw new Error(`Unexpected model counts: ${actors.length} actors, ${cases.length} use cases, ${associations.length} associations, ${includes.length} includes.`);
}
if (associations.some((rel) => !rel.target) || includes.some((rel) => !rel.source || !rel.target)) {
  throw new Error('The StarUML model contains a broken relationship reference.');
}

const esc = (value) => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const actorLayout = new Map([
  ['Бариста', { x: 145, y: 465, anchor: { x: 235, y: 465 } }],
  ['Адміністратор', { x: 145, y: 825, anchor: { x: 235, y: 825 } }],
  ['OIDC Provider', { x: 1790, y: 845, anchor: { x: 1700, y: 845 } }],
]);
if (actors.some((actor) => !actorLayout.has(actor.name))) throw new Error('Unknown actor in the StarUML model.');

const wrap = (text, limit = 31) => {
  const words = text.split(/\s+/);
  const lines = [];
  let current = '';
  for (const word of words) {
    const next = current ? `${current} ${word}` : word;
    if (next.length > limit && current) { lines.push(current); current = word; }
    else current = next;
  }
  if (current) lines.push(current);
  return lines;
};

const parts = [];
parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1120" viewBox="0 0 1920 1120">`);
parts.push(`<defs>
  <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#62758a"/></marker>
  <filter id="shadow" x="-15%" y="-20%" width="130%" height="145%"><feDropShadow dx="0" dy="4" stdDeviation="6" flood-color="#19324a" flood-opacity="0.09"/></filter>
  <style>text{font-family:Aptos,Arial,sans-serif;fill:#1d3042}.title{font-size:34px;font-weight:700}.subtitle{font-size:19px;fill:#566b80}.usecase{font-size:23px;font-weight:600}.id{font-size:14px;font-weight:700;fill:#5a748d}.actor-label{font-size:19px;font-weight:600}.relation-label{font-size:15px;fill:#52677c}</style>
</defs>`);
parts.push('<rect width="1920" height="1120" fill="#ffffff"/>');
parts.push('<text x="960" y="52" text-anchor="middle" class="title">Coffee Shop Resource System</text>');
parts.push('<text x="960" y="82" text-anchor="middle" class="subtitle">Діаграма прецедентів: актори, бізнес-операції та обов’язкова автентифікація</text>');
parts.push('<rect x="300" y="112" width="1320" height="960" rx="12" fill="#fbfdff" stroke="#67809a" stroke-width="2.5"/>');
parts.push('<rect x="300" y="112" width="1320" height="58" rx="12" fill="#edf3f8"/>');
parts.push('<path d="M300 170H1620" stroke="#d3dee8" stroke-width="1.5"/>');
parts.push('<text x="960" y="149" text-anchor="middle" font-size="21" font-weight="700" fill="#31506c">МЕЖА СИСТЕМИ</text>');

const caseCenter = (item) => layout.get(item.name);
for (const rel of associations) {
  const actor = actorLayout.get(rel.actor.name);
  const target = caseCenter(rel.target);
  const endX = target.column === 'left' ? target.x - 235 : target.x - 235;
  const endY = target.y;
  const startX = actor.anchor.x;
  const startY = actor.anchor.y;
  const controlX = rel.actor.name === 'OIDC Provider' ? startX - 80 : Math.min(startX + 190, endX - 30);
  parts.push(`<path d="M${startX} ${startY} C${controlX} ${startY}, ${controlX} ${endY}, ${endX} ${endY}" fill="none" stroke="#7d90a4" stroke-width="1.7" opacity="0.62"/>`);
}
for (const rel of includes) {
  if (rel.target.name !== 'Автентифікувати запит і перевірити роль') throw new Error('Unexpected include target in model.');
  const start = caseCenter(rel.source);
  const end = caseCenter(rel.target);
  const sx = start.column === 'left' ? start.x + 235 : start.x;
  const sy = start.y + 34;
  const ex = end.x - 235;
  const ey = end.y - 34;
  const mid = (sx + ex) / 2;
  parts.push(`<path d="M${sx} ${sy} C${mid} ${sy + 25}, ${mid} ${ey - 20}, ${ex} ${ey}" fill="none" stroke="#71869b" stroke-width="1.8" stroke-dasharray="7 7" marker-end="url(#arrow)" opacity="0.74"/>`);
}

const drawActor = (actor) => {
  const { x, y } = actorLayout.get(actor.name);
  const leftSide = actor.name !== 'OIDC Provider';
  const lineEnd = leftSide ? x + 74 : x - 74;
  const labelX = x;
  parts.push(`<g stroke="#31506c" stroke-width="4" stroke-linecap="round" fill="none">
    <circle cx="${x}" cy="${y - 50}" r="18" fill="#ffffff"/>
    <path d="M${x} ${y - 31}V${y + 26} M${x - 31} ${y - 7}H${x + 31} M${x} ${y + 26}L${x - 24} ${y + 61} M${x} ${y + 26}L${x + 24} ${y + 61}"/>
  </g>`);
  parts.push(`<text x="${labelX}" y="${y + 91}" text-anchor="middle" class="actor-label">${esc(actor.name)}</text>`);
  if (leftSide) parts.push(`<path d="M${x + 35} ${y - 2}H${lineEnd}" stroke="#31506c" stroke-width="3"/>`);
  else parts.push(`<path d="M${lineEnd} ${y - 2}H${x - 35}" stroke="#31506c" stroke-width="3"/>`);
};
actors.forEach(drawActor);

for (const item of cases) {
  const { x, y } = caseCenter(item);
  parts.push(`<g filter="url(#shadow)"><ellipse cx="${x}" cy="${y}" rx="235" ry="72" fill="#ffffff" stroke="#41627f" stroke-width="2.4"/></g>`);
  const lines = wrap(item.name, 31);
  const startY = y - (lines.length - 1) * 14;
  parts.push(`<text x="${x}" y="${startY}" text-anchor="middle" class="usecase">${lines.map((line, i) => `<tspan x="${x}" dy="${i === 0 ? 0 : 30}">${esc(line)}</tspan>`).join('')}</text>`);
}

parts.push('<rect x="1370" y="1040" width="210" height="1" fill="none"/>');
parts.push('<line x1="1310" y1="1090" x2="1370" y2="1090" stroke="#71869b" stroke-width="1.8" stroke-dasharray="7 7" marker-end="url(#arrow)"/>');
parts.push('<text x="1380" y="1095" class="relation-label">«include» — обов’язкова перевірка</text>');
parts.push('</svg>');

const svg = parts.join('\n');
await fs.writeFile(svgPath, svg, 'utf8');
const image = await loadImage(Buffer.from(svg));
const canvas = createCanvas(image.width, image.height);
const ctx = canvas.getContext('2d');
ctx.fillStyle = '#ffffff';
ctx.fillRect(0, 0, image.width, image.height);
ctx.drawImage(image, 0, 0);
await fs.writeFile(pngPath, canvas.toBuffer('image/png'));
console.log(`Rendered ${cases.length} use cases, ${associations.length} actor associations, and ${includes.length} includes to ${path.relative(root, pngPath)}.`);

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { marked } from 'marked';
import { imageParagraphs, isDiagramSource, plainMarkdown } from './docx-diagrams.mjs';
import {
  AlignmentType,
  BorderStyle,
  Document,
  HeadingLevel,
  Packer,
  Paragraph,
  PageOrientation,
  SectionType,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const markdown = await fs.readFile(path.join(root, 'docs/2_design.md'), 'utf8');
const tokens = marked.lexer(markdown);

function paragraph(text, opts = {}) {
  return new Paragraph({
    spacing: { after: 100, line: 290 },
    ...opts,
    children: [new TextRun({ text: plainMarkdown(text), font: 'Aptos', size: 21 })],
  });
}

const sections = [];
let children = [];
function finishSection(orientation = PageOrientation.PORTRAIT) {
  if (!children.length) return;
  sections.push({
    properties: {
      type: SectionType.NEXT_PAGE,
      page: orientation === PageOrientation.LANDSCAPE
        ? { size: { orientation }, margin: { top: 600, right: 600, bottom: 600, left: 600 } }
        : { size: { orientation }, margin: { top: 1134, right: 1134, bottom: 1134, left: 1417 } },
    },
    children,
  });
  children = [];
}
children.push(new Paragraph({
  heading: HeadingLevel.TITLE,
  alignment: AlignmentType.CENTER,
  spacing: { before: 1200, after: 250 },
  children: [new TextRun({ text: 'РОЗДІЛ 2', bold: true, font: 'Aptos Display', size: 36, color: '17365D' })],
}));
children.push(new Paragraph({
  alignment: AlignmentType.CENTER,
  spacing: { after: 650 },
  children: [new TextRun({ text: 'Обґрунтування архітектурних рішень та проєктування системи', font: 'Aptos Display', size: 28, color: '17365D' })],
}));
children.push(paragraph('Проєкт: система управління ресурсами кав’ярні з FEFO-обліком. Цей документ об’єднує архітектурні рішення, API, модель даних, безпеку та транзакційні сценарії для переходу до реалізації.', { alignment: AlignmentType.CENTER, spacing: { after: 900 } }));
children.push(new Paragraph({ text: 'Версія документа: 1.0, 10 грудня 2026 року', alignment: AlignmentType.CENTER, spacing: { after: 1000 } }));
children.push(new Paragraph({ text: 'Статус: проєктна архітектура з реалізованим Node.js/PostgreSQL runtime slice; ціль 500 RPS і p95 < 200 ms ще не вимірювалася.', alignment: AlignmentType.CENTER, spacing: { after: 1000 } }));
children.push(new Paragraph({ text: 'Розділ 2. Архітектура та проєктування', heading: HeadingLevel.HEADING_1, pageBreakBefore: true }));

for (let index = 0; index < tokens.length; index += 1) {
  const token = tokens[index];
  const figure = await imageParagraphs(root, token);
  if (figure) {
    const href = token.tokens?.[0]?.href;
    if (href === 'diagrams/c4-components.png') {
      const intro = children.pop();
      const heading = children.pop();
      if (heading) figure.unshift(heading);
      if (intro) figure.splice(1, 0, intro);
    }
    let previousContent = index - 1;
    while (previousContent >= 0 && ['space', 'code'].includes(tokens[previousContent].type)) previousContent -= 1;
    if (tokens[previousContent]?.type === 'heading' && children.length) figure.unshift(children.pop());
    finishSection(PageOrientation.PORTRAIT);
    children.push(...figure);
    let nextContent = index + 1;
    while (tokens[nextContent]?.type === 'space') nextContent += 1;
    if (/diagrams\/c4-(context|containers)\.png$/.test(href ?? '') && tokens[nextContent]?.type === 'paragraph') {
      children.push(paragraph(tokens[nextContent].text));
      index = nextContent;
    }
    finishSection(PageOrientation.LANDSCAPE);
    continue;
  }
  if (isDiagramSource(token)) continue;
  if (token.type === 'heading' && token.depth === 1) continue;
  if (token.type === 'heading') {
    const level = token.depth === 2 ? HeadingLevel.HEADING_2 : token.depth === 3 ? HeadingLevel.HEADING_3 : HeadingLevel.HEADING_4;
    children.push(new Paragraph({ text: plainMarkdown(token.text), heading: level, keepNext: true }));
  } else if (token.type === 'paragraph' || token.type === 'blockquote') {
    children.push(paragraph(token.text));
  } else if (token.type === 'list') {
    for (const item of token.items) {
      children.push(new Paragraph({
        bullet: token.ordered ? undefined : { indent: 360 },
        numbering: token.ordered ? { reference: 'steps', level: 0 } : undefined,
        spacing: { after: 60, line: 270 },
        children: [new TextRun({ text: plainMarkdown(item.text), font: 'Aptos', size: 20 })],
      }));
    }
  } else if (token.type === 'table') {
    const rows = [token.header, ...token.rows].map((cells, rowIndex) => new TableRow({
      tableHeader: rowIndex === 0,
      cantSplit: true,
      children: cells.map((cell) => new TableCell({
        width: { size: Math.floor(9360 / cells.length), type: WidthType.DXA },
        margins: { top: 80, bottom: 80, left: 100, right: 100 },
        shading: rowIndex === 0 ? { type: ShadingType.CLEAR, fill: 'D9EAF7' } : undefined,
        children: [new Paragraph({ spacing: { after: 0, line: 250 }, children: [new TextRun({ text: plainMarkdown(cell.text), bold: rowIndex === 0, font: 'Aptos', size: 18 })] })],
      })),
    }));
    children.push(new Table({
      width: { size: 9360, type: WidthType.DXA },
      columnWidths: token.header.map(() => Math.floor(9360 / token.header.length)),
      rows,
      borders: Object.fromEntries(['top', 'bottom', 'left', 'right', 'insideHorizontal', 'insideVertical'].map((side) => [side, { style: BorderStyle.SINGLE, size: 4, color: 'B7C9D6' }])),
    }));
    children.push(new Paragraph({ text: '', spacing: { after: 90 } }));
  } else if (token.type === 'code') {
    children.push(new Paragraph({
      shading: { type: ShadingType.CLEAR, fill: 'F2F5F7' },
      spacing: { before: 60, after: 120 },
      children: [new TextRun({ text: token.text.trim(), font: 'Consolas', size: 15, color: '263746' })],
    }));
  } else if (token.type === 'hr') {
    children.push(new Paragraph({ thematicBreak: true }));
  }
}

const doc = new Document({
  creator: 'F2 Diploma Project',
  title: 'Розділ 2. Обґрунтування архітектурних рішень та проєктування системи',
  subject: 'Система управління ресурсами кав’ярні',
  styles: {
    default: { document: { run: { font: 'Aptos', size: 21, color: '202A33' }, paragraph: { spacing: { after: 100, line: 290 } } } },
    paragraphStyles: [
      { id: 'Heading1', name: 'Heading 1', basedOn: 'Normal', next: 'Normal', run: { font: 'Aptos Display', size: 30, bold: true, color: '17365D' }, paragraph: { spacing: { before: 360, after: 180 }, keepNext: true } },
      { id: 'Heading2', name: 'Heading 2', basedOn: 'Normal', next: 'Normal', run: { font: 'Aptos Display', size: 25, bold: true, color: '24527A' }, paragraph: { spacing: { before: 280, after: 140 }, keepNext: true } },
      { id: 'Heading3', name: 'Heading 3', basedOn: 'Normal', next: 'Normal', run: { font: 'Aptos Display', size: 22, bold: true, color: '24527A' }, paragraph: { spacing: { before: 200, after: 100 }, keepNext: true } },
    ],
  },
  numbering: { config: [{ reference: 'steps', levels: [{ level: 0, format: 'decimal', text: '%1.', alignment: AlignmentType.START, style: { paragraph: { indent: { left: 720, hanging: 360 } } } }] }] },
  sections: (finishSection(PageOrientation.PORTRAIT), sections),
});

const outDir = path.join(root, 'output');
await fs.mkdir(outDir, { recursive: true });
const outPath = path.join(outDir, 'chapter-2-architecture.docx');
await fs.writeFile(outPath, await Packer.toBuffer(doc));
console.log(outPath);

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { marked } from 'marked';
import { imageParagraphs, isDiagramSource, plainMarkdown } from './docx-diagrams.mjs';
import { AlignmentType, BorderStyle, Document, HeadingLevel, PageOrientation, Packer, Paragraph, SectionType, ShadingType, Table, TableCell, TableRow, TextRun, WidthType } from 'docx';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const files = [
  ['Вступ', 'docs/0_intro.md'],
  ['Розділ 1. Аналіз предметної області та вимоги', 'docs/1_analysis.md'],
  ['Розділ 2. Архітектура та проєктування', 'docs/2_design.md'],
];
const sections = [];
let children = [
  new Paragraph({ heading: HeadingLevel.TITLE, alignment: AlignmentType.CENTER, spacing: { before: 1200, after: 300 }, children: [new TextRun({ text: 'ВСТУП І РОЗДІЛИ 1–2', bold: true, font: 'Aptos Display', size: 34, color: '17365D' })] }),
  new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 700 }, children: [new TextRun({ text: 'Система управління ресурсами кав’ярні з FEFO-обліком', font: 'Aptos Display', size: 25, color: '17365D' })] }),
  new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 500 }, children: [new TextRun({ text: 'Зведений документ на основі матеріалів проєкту. Ціль 500 RPS і p95 < 200 ms не вимірювалася.', font: 'Aptos', size: 20 })] }),
];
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
for (const [section, file] of files) {
  const markdown = await fs.readFile(path.join(root, file), 'utf8');
  children.push(new Paragraph({ text: section, heading: HeadingLevel.HEADING_1, pageBreakBefore: true }));
  const tokens = marked.lexer(markdown);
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
        children.push(new Paragraph({ spacing: { after: 100, line: 290 }, children: [new TextRun({ text: plainMarkdown(tokens[nextContent].text), font: 'Aptos', size: 21 })] }));
        index = nextContent;
      }
      finishSection(PageOrientation.LANDSCAPE);
      continue;
    }
    if (isDiagramSource(token)) continue;
    if (token.type === 'heading' && token.depth === 1) continue;
    if (token.type === 'heading') children.push(new Paragraph({ text: plainMarkdown(token.text), heading: token.depth === 2 ? HeadingLevel.HEADING_2 : token.depth === 3 ? HeadingLevel.HEADING_3 : HeadingLevel.HEADING_4, keepNext: true }));
    else if (token.type === 'paragraph' || token.type === 'blockquote') children.push(new Paragraph({ spacing: { after: 100, line: 290 }, children: [new TextRun({ text: plainMarkdown(token.text), font: 'Aptos', size: 21 })] }));
    else if (token.type === 'list') for (const item of token.items) children.push(new Paragraph({ bullet: token.ordered ? undefined : { indent: 360 }, numbering: token.ordered ? { reference: 'steps', level: 0 } : undefined, spacing: { after: 60, line: 270 }, children: [new TextRun({ text: plainMarkdown(item.text), font: 'Aptos', size: 20 })] }));
    else if (token.type === 'table') {
      const rows = [token.header, ...token.rows].map((cells, ri) => new TableRow({ tableHeader: ri === 0, cantSplit: true, children: cells.map(cell => new TableCell({ width: { size: Math.floor(9360 / cells.length), type: WidthType.DXA }, margins: { top: 70, bottom: 70, left: 80, right: 80 }, shading: ri === 0 ? { type: ShadingType.CLEAR, fill: 'D9EAF7' } : undefined, children: [new Paragraph({ spacing: { after: 0, line: 240 }, children: [new TextRun({ text: plainMarkdown(cell.text), bold: ri === 0, font: 'Aptos', size: 17 })] })] })) }));
      children.push(new Table({ width: { size: 9360, type: WidthType.DXA }, columnWidths: token.header.map(() => Math.floor(9360 / token.header.length)), rows, borders: Object.fromEntries(['top','bottom','left','right','insideHorizontal','insideVertical'].map(side => [side, { style: BorderStyle.SINGLE, size: 4, color: 'B7C9D6' }])) }));
      children.push(new Paragraph({ text: '', spacing: { after: 90 } }));
    } else if (token.type === 'code') children.push(new Paragraph({ shading: { type: ShadingType.CLEAR, fill: 'F2F5F7' }, spacing: { before: 60, after: 120 }, children: [new TextRun({ text: token.text.trim(), font: 'Consolas', size: 15, color: '263746' })] }));
    else if (token.type === 'hr') children.push(new Paragraph({ thematicBreak: true }));
  }
}
const doc = new Document({
  creator: 'F2 Diploma Project', title: 'Вступ і розділи 1–2', subject: 'Система управління ресурсами кав’ярні',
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
const outPath = path.join(outDir, 'chapters-1-2.docx');
await fs.writeFile(outPath, await Packer.toBuffer(doc));
console.log(outPath);

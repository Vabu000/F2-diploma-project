import fs from 'node:fs/promises';
import path from 'node:path';
import { loadImage } from '@napi-rs/canvas';
import { AlignmentType, ImageRun, Paragraph, TextRun } from 'docx';

const details = {
  'diagrams/c4-context.png': ['Рисунок 2.1 — Контекст системи (C4, рівень 1)', 'C4 diagram showing barista, administrator, system boundary and OIDC provider'],
  'diagrams/c4-containers.png': ['Рисунок 2.2 — Контейнери системи (C4, рівень 2)', 'C4 diagram showing Web SPA, Application API, PostgreSQL and OIDC provider'],
  'diagrams/c4-components.png': ['Рисунок 2.3 — Компоненти Application API (C4, рівень 3)', 'C4 component diagram for the target modular monolith and PostgreSQL'],
  'diagrams/use-cases.png': ['Рисунок 2.4 — Діаграма прецедентів системи', 'UML Use Case diagram showing actors and business use cases'],
  'diagrams/erd.png': ['Рисунок 2.5 — ERD моделі даних PostgreSQL 16', 'Entity relationship overview of the coffee shop resource system'],
};

export async function imageParagraphs(root, token) {
  if (token.type !== 'paragraph' || token.tokens?.length !== 1 || token.tokens[0].type !== 'image') return null;
  const imageToken = token.tokens[0];
  const caption = details[imageToken.href];
  if (!caption) return null;

  const pngPath = path.join(root, 'docs', imageToken.href);
  const svgPath = pngPath.replace(/\.png$/i, '.svg');
  const [png, svg] = await Promise.all([fs.readFile(pngPath), fs.readFile(svgPath)]);
  const source = await loadImage(svg);
  const maxHeight = imageToken.href === 'diagrams/c4-components.png' ? 570 : 590;
  const ratio = Math.min(840 / source.width, maxHeight / source.height);
  const width = Math.round(source.width * ratio);
  const height = Math.round(source.height * ratio);
  return [
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { before: 160, after: 80 },
      keepNext: true,
      children: [new ImageRun({
        data: svg,
        type: 'svg',
        fallback: { data: png, type: 'png' },
        transformation: { width, height },
        altText: { title: caption[0], description: imageToken.text || caption[1] },
      })],
    }),
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 220 },
      keepLines: true,
      children: [new TextRun({ text: caption[0], font: 'Aptos', size: 18, italics: true })],
    }),
  ];
}

export function isDiagramSource(token) {
  if (token.type !== 'code') return false;
  return /^(?:C4Context|C4Container|C4Component|erDiagram)\b/.test(token.text.trim());
}

export function plainMarkdown(value = '') {
  return value
    .replace(/<[^>]*>/g, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/```[\s\S]*?```/g, (match) => match.replace(/^```[^\n]*\n?|```$/g, ''))
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/(^|[^*])\*([^*]+)\*(?!\*)/g, '$1$2')
    .replace(/(^|[^_])_([^_]+)_(?!_)/g, '$1$2')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
}

import { unzipSync } from 'fflate';

const documentPart = 'word/document.xml';
const xmlLimit = 2 * 1024 ** 2;
const namespaces = new Set([
  'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
  'http://purl.oclc.org/ooxml/wordprocessingml/main',
]);

function paragraph(node, ns) {
  const parts = [];
  for (const child of node.getElementsByTagNameNS(ns, '*')) {
    if (child.localName === 't') parts.push(child.textContent);
    else if (child.localName === 'tab') parts.push('\t');
    else if (child.localName === 'br' || child.localName === 'cr') parts.push('\n');
  }
  return parts.join('');
}

function table(node, ns) {
  return [...node.children].filter((row) => row.localName === 'tr').map((row) =>
    [...row.children].filter((cell) => cell.localName === 'tc').map((cell) =>
      [...cell.children].filter((child) => child.localName === 'p').map((child) => paragraph(child, ns)).join('\n'),
    ),
  );
}

export function parseDocx(bytes) {
  let selected = false;
  const entries = unzipSync(bytes, { filter: ({ name, originalSize }) => {
    if (name !== documentPart || selected) return false;
    if (originalSize > xmlLimit) throw new Error('这份 Word 文档的正文过大，请下载查看。');
    selected = true;
    return true;
  } });
  if (!entries[documentPart]) throw new Error('未找到 Word 正文，请下载查看。');
  const text = new TextDecoder().decode(entries[documentPart]);
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(text)) throw new Error('这份 Word 文档的正文格式无法预览。');
  const xml = new DOMParser().parseFromString(text, 'application/xml');
  const ns = xml.documentElement.namespaceURI;
  const body = namespaces.has(ns) && xml.getElementsByTagNameNS(ns, 'body')[0];
  if (!body) throw new Error('这份 Word 文档的正文格式无法预览。');

  const blocks = [];
  let truncated = false;
  for (const node of body.children) {
    if (node.namespaceURI !== ns) continue;
    if (blocks.length >= 500) {
      truncated = true;
      break;
    }
    if (node.localName === 'p') {
      const style = node.getElementsByTagNameNS(ns, 'pStyle')[0]?.getAttributeNS(ns, 'val') ?? '';
      const value = paragraph(node, ns);
      if (value.trim()) blocks.push({ kind: /^(Title|Heading[1-9])$/i.test(style) ? 'heading' : 'paragraph', value });
    } else if (node.localName === 'tbl') {
      const rows = table(node, ns);
      if (rows.length) blocks.push({ kind: 'table', rows: rows.slice(0, 100) });
      if (rows.length > 100) truncated = true;
    }
  }
  return { blocks, truncated };
}

export function docxThumbnail(bytes) {
  let selected = false;
  const entries = unzipSync(bytes, { filter: ({ name, originalSize }) => {
    if (selected || originalSize > 192 * 1024 || !/^docProps\/thumbnail\.(?:png|jpe?g)$/i.test(name)) return false;
    selected = true;
    return true;
  } });
  const entry = Object.entries(entries)[0];
  if (entry) return { image: new Blob([entry[1]], { type: /\.png$/i.test(entry[0]) ? 'image/png' : 'image/jpeg' }) };
  const text = parseDocx(bytes).blocks.filter((block) => block.kind !== 'table').slice(0, 3)
    .map((block) => block.value.slice(0, 160)).join('\n').trim();
  return text ? { text } : null;
}

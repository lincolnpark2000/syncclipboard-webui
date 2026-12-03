const textExtensions = new Set([
  'txt', 'text', 'log', 'md', 'markdown', 'csv', 'tsv', 'json', 'jsonl', 'yaml', 'yml',
  'ini', 'toml', 'xml', 'html', 'htm', 'css', 'js', 'ts', 'py', 'sh', 'sql', 'srt', 'vtt',
]);

const nativeFormats = new Map(Object.entries({
  pdf: ['pdf', 'application/pdf'],
  mp4: ['video', 'video/mp4'],
  m4v: ['video', 'video/mp4'],
  mov: ['video', 'video/quicktime'],
  webm: ['video', 'video/webm'],
  ogv: ['video', 'video/ogg'],
  mp3: ['audio', 'audio/mpeg'],
  m4a: ['audio', 'audio/mp4'],
  aac: ['audio', 'audio/aac'],
  wav: ['audio', 'audio/wav'],
  ogg: ['audio', 'audio/ogg'],
  opus: ['audio', 'audio/ogg'],
  flac: ['audio', 'audio/flac'],
  png: ['image', 'image/png'],
  jpg: ['image', 'image/jpeg'],
  jpeg: ['image', 'image/jpeg'],
  gif: ['image', 'image/gif'],
  webp: ['image', 'image/webp'],
  avif: ['image', 'image/avif'],
  heic: ['image', 'image/heic'],
  heif: ['image', 'image/heif'],
  bmp: ['image', 'image/bmp'],
  ico: ['image', 'image/x-icon'],
}));

const nativePreviewTypes = new Set([...nativeFormats.values()].map((format) => format[1]));

const mimeAliases = new Map([
  ['audio/x-wav', 'audio/wav'], ['audio/x-m4a', 'audio/mp4'], ['audio/x-flac', 'audio/flac'],
  ['audio/x-aac', 'audio/aac'], ['video/x-m4v', 'video/mp4'], ['image/jpg', 'image/jpeg'],
  ['image/vnd.microsoft.icon', 'image/x-icon'],
]);

export function nativePreviewMime(value = '') {
  const type = value.split(';')[0].trim().toLowerCase();
  return nativePreviewTypes.has(type) ? type : mimeAliases.get(type);
}

export function filePreviewFormat(filename) {
  const extension = /\.([a-z\d]{1,12})$/i.exec(filename.trim())?.[1].toLowerCase();
  if (extension === 'docx') return { kind: 'docx' };
  if (textExtensions.has(extension)) return { kind: 'text' };
  const format = nativeFormats.get(extension);
  return format && { kind: format[0], mime: format[1] };
}

export function groupPreviewFormat(filename) {
  if (filename.startsWith('__MACOSX/') || /(?:^|\/)\._/.test(filename)) return null;
  const format = filePreviewFormat(filename);
  return format?.kind === 'text' || format?.kind === 'image' ? format : null;
}

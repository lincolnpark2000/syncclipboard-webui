import { filePreviewFormat } from '../server/preview-formats.mjs';

export const imageSources = [
  { value: 'screenshot', label: '截图', badge: '疑似截图' },
  { value: 'clipboard', label: '剪贴板图片', badge: '剪贴板图片' },
  { value: 'unknown', label: '来源未知' },
];

const screenshotName = /^(?:screen[ _-]?(?:shot|capture)|snipaste|cleanshot|屏幕快照|屏幕截图|截图|截屏|截圖|螢幕快照)(?=$|[^a-z\u4e00-\u9fff])/i;

export function imageSource(record) {
  if (record.type !== 'Image' && record.type !== 'File') return '';
  const filename = record.text.split(/[\\/]/).pop().trim();
  if (record.type === 'File' && filePreviewFormat(filename)?.kind !== 'image') return '';
  for (const { value, label } of imageSources) {
    if (record.tags.includes(label)) return value;
  }
  const basename = filename.replace(/\.[^.]+$/, '');
  if (screenshotName.test(basename)) return 'screenshot';
  if (record.type === 'Image' && /^Image_[a-f0-9]{32}\.png$/i.test(filename)) return 'clipboard';
  // The mobile client names clipboard bitmaps with a prefix of the content hash.
  if (record.type === 'Image' && /^[a-f0-9]{16}\.(?:png|jpe?g|webp|gif)$/i.test(filename)
    && record.hash.toLowerCase().startsWith(basename.toLowerCase())) return 'clipboard';
  return 'unknown';
}

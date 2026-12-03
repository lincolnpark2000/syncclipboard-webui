import assert from 'node:assert/strict';
import test from 'node:test';
import { imageSource } from '../src/image-source.js';

const hash = 'a1b2c3d4e5f61234'.repeat(4);
function record(text, type = 'Image', tags = []) {
  return { text, type, tags, hash };
}

test('image source uses the original filename and leaves ambiguous images unknown', () => {
  for (const filename of ['Screenshot 2026-12-03.png', 'Screen Shot 2026-12-03.png', '截屏 2026-12-03.png', 'Snipaste_2026.png']) {
    assert.equal(imageSource(record(filename)), 'screenshot');
  }
  assert.equal(imageSource(record('C:\\Photos\\Screenshot_2026.heic', 'File')), 'screenshot');
  assert.equal(imageSource(record('Image_' + 'a'.repeat(32) + '.png')), 'clipboard');
  assert.equal(imageSource(record(hash.slice(0, 16) + '.jpg')), 'clipboard');
  for (const filename of ['1796261766475_d.png', 'ios_1796260117055.jpg', 'IMG_1234.PNG', 'holiday.png', '1234567890abcdef.jpg']) {
    assert.equal(imageSource(record(filename)), 'unknown');
  }
  assert.equal(imageSource(record('Screenshot_setup.docx', 'File')), '');
  assert.equal(imageSource(record('截图说明', 'Text', ['截图'])), '');
});

test('existing source tags can classify images with generic names', () => {
  assert.equal(imageSource(record('photo.jpg', 'Image', ['截图'])), 'screenshot');
  assert.equal(imageSource(record('Screenshot_2026.png', 'Image', ['剪贴板图片'])), 'clipboard');
  assert.equal(imageSource(record('Screenshot_2026.png', 'Image', ['来源未知'])), 'unknown');
});

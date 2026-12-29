import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFeedPayload } from './feed-core';
import { normalizeFeedImageUrl, feedImagePayloadSuffix } from './feed-image';

test('accepts a public https image URL', () => {
  const r = normalizeFeedImageUrl('https://cdn.example.com/photo.PNG?size=large');
  assert.equal(r.ok, true);
  if (r.ok) assert.equal(r.url, 'https://cdn.example.com/photo.PNG?size=large');
});

test('treats missing or blank image as absent', () => {
  assert.deepEqual(normalizeFeedImageUrl(undefined), { ok: true, url: null });
  assert.deepEqual(normalizeFeedImageUrl('   '), { ok: true, url: null });
});

test('rejects non-https, script, data, and private hosts', () => {
  for (const bad of [
    'http://cdn.example.com/a.png',
    'javascript:alert(1)',
    'data:image/png;base64,aaaa',
    'https://localhost/a.png',
    'https://127.0.0.1/a.png',
    'https://10.0.0.8/a.png',
    'https://192.168.1.4/a.png',
    'https://172.16.0.2/a.png',
    'https://169.254.169.254/a.png',
    'https://[::1]/a.png',
    'https://user:pass@cdn.example.com/a.png',
    'https://cdn.example.com/a.svg',
    'https://cdn.example.com/page',
  ]) {
    const r = normalizeFeedImageUrl(bad);
    assert.equal(r.ok, false, bad);
  }
});

test('rejects overly long URLs', () => {
  const r = normalizeFeedImageUrl('https://cdn.example.com/' + 'a'.repeat(2100) + '.png');
  assert.equal(r.ok, false);
});

test('post payload stays unchanged when no image is attached', () => {
  assert.equal(buildFeedPayload('post', { text: 'hello' }), 'Post: hello');
  assert.equal(buildFeedPayload('post', { text: 'hello', imageUrl: '' }), 'Post: hello');
  assert.equal(buildFeedPayload('comment', { postId: 'abc', text: 'hi', imageUrl: 'https://cdn.example.com/a.png' }), 'Comment on abc: hi');
});

test('post payload includes the image only when present', () => {
  assert.equal(
    buildFeedPayload('post', { text: 'hello', imageUrl: 'https://cdn.example.com/a.png' }),
    'Post: hello' + String.fromCharCode(10) + 'Image: https://cdn.example.com/a.png',
  );
  assert.equal(feedImagePayloadSuffix(null), '');
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeFeedImageUrl } from './feed-image';
import {
  HUB_UPLOAD_MAX_BYTES,
  HUB_UPLOAD_TYPES,
  hubUploadPathOk,
  verifyHubUploadPayload,
} from './hub-upload';

test('accepts a public Vercel Blob image URL', () => {
  const r = normalizeFeedImageUrl('https://abc123.public.blob.vercel-storage.com/hub/photo-xyz.png');
  assert.equal(r.ok, true);
  if (r.ok) assert.match(r.url ?? '', /public\.blob\.vercel-storage\.com/);
});

test('still rejects non-image and private URLs', () => {
  assert.equal(normalizeFeedImageUrl('https://abc123.public.blob.vercel-storage.com/hub/photo').ok, false);
  assert.equal(normalizeFeedImageUrl('https://127.0.0.1/hub/photo.png').ok, false);
  assert.equal(normalizeFeedImageUrl('javascript:alert(1)').ok, false);
});

test('upload constraints allow image types up to 5 MB under hub/', () => {
  assert.deepEqual([...HUB_UPLOAD_TYPES], ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif']);
  assert.equal(HUB_UPLOAD_MAX_BYTES, 5 * 1024 * 1024);
  assert.equal(hubUploadPathOk('hub/photo.png'), true);
  assert.equal(hubUploadPathOk('hub/photo.jpg'), true);
  assert.equal(hubUploadPathOk('other/photo.png'), false);
  assert.equal(hubUploadPathOk('hub/photo.pdf'), false);
  assert.equal(hubUploadPathOk('hub/../secret.png'), false);
});

test('upload requires a connected wallet payload', async () => {
  const missing = await verifyHubUploadPayload(null);
  assert.equal(missing.ok, false);
  const bad = await verifyHubUploadPayload(JSON.stringify({ address: 'not-a-wallet' }));
  assert.equal(bad.ok, false);
});

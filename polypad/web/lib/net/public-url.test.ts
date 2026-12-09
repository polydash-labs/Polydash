import { test } from 'node:test';
import assert from 'node:assert/strict';
import { UrlNotAllowed, assertPublicHttpsUrl, isPublicIp } from './public-url';

const fakeDns = (addrs: string[]) => (async () => addrs.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }))) as never;

test('isPublicIp blocks private, loopback, link-local and metadata ranges', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1']) {
    assert.equal(isPublicIp(ip), false, ip);
  }
  for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111']) assert.equal(isPublicIp(ip), true, ip);
});

test('assertPublicHttpsUrl refuses http, localhost, private literals and private DNS answers', async () => {
  await assert.rejects(assertPublicHttpsUrl('http://example.com/x', fakeDns(['93.184.216.34'])), UrlNotAllowed);
  await assert.rejects(assertPublicHttpsUrl('https://localhost/x', fakeDns(['127.0.0.1'])), UrlNotAllowed);
  await assert.rejects(assertPublicHttpsUrl('https://169.254.169.254/latest', fakeDns([])), UrlNotAllowed);
  await assert.rejects(assertPublicHttpsUrl('https://evil.example/x', fakeDns(['10.0.0.5'])), UrlNotAllowed);
  const u = await assertPublicHttpsUrl('https://polypad.family/api/x402/products/fund-nav', fakeDns(['76.76.21.21']));
  assert.equal(u.hostname, 'polypad.family');
});

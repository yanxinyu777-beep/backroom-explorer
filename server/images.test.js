import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';

process.env.IMAGE_REMOTE_CACHE_MAX_ENTRIES = '2';
process.env.IMAGE_REMOTE_CACHE_TTL_MS = '60000';

const { fetchRemoteImage, resolveSceneImage } = await import(`./images.js?test=${Date.now()}`);

const publicLookup = async () => [{ address: '8.8.8.8', family: 4 }];

test('specific retained sandbox file origins share transport policy; public redirect does not permit private DNS or arbitrary domains', async () => {
  const { publicArchiveImageUrl } = await import('./images/source-asset-acquirer.js');
  for (const host of ['brsandbox-mini.wdfiles.com', 'brsandbox-pro.wdfiles.com', 'backroomssandboxcn.wdfiles.com']) {
    const url = `https://${host}/local--files/level-example/test.png`;
    assert.equal(publicArchiveImageUrl(url), url);
    const image = await fetchRemoteImage(url, 1000, 1, { diskCache: { read: async () => null, write: async () => {} },
      fetchImpl: async () => imageResponse(), lookupImpl: publicLookup });
    assert.equal(image.buffer.length, 3);
  }
  assert.equal(publicArchiveImageUrl('https://unlisted-wiki.wdfiles.com/private.png'), null);
  let calls = 0;
  await assert.rejects(fetchRemoteImage('https://brsandbox-mini.wikidot.com/local--files/public/test.png', 1000, 1, {
    diskCache: { read: async () => null, write: async () => {} },
    fetchImpl: async () => { calls++; return new Response(null, { status: 302,
      headers: { location: 'https://brsandbox-mini.wdfiles.com/local--files/public/test.png' } }); },
    lookupImpl: async (host) => [{ address: host.endsWith('wdfiles.com') ? '127.0.0.1' : '8.8.8.8', family: 4 }],
  }), /image_private_host/u);
  assert.equal(calls, 1);
});

function imageResponse(bytes = [1, 2, 3], headers = {}) {
  return new Response(Uint8Array.from(bytes), {
    status: 200,
    headers: {
      'content-type': 'image/png',
      ...headers,
    },
  });
}

test('rejects localhost and private IP targets before fetch', async () => {
  let fetchCalled = false;
  const fetchImpl = async () => {
    fetchCalled = true;
    return imageResponse();
  };

  await assert.rejects(
    fetchRemoteImage('http://127.0.0.1/private.png', 1000, 1, {
      fetchImpl,
      lookupImpl: publicLookup,
    }),
    /image_private_host/,
  );
  await assert.rejects(
    fetchRemoteImage('https://images.unsplash.com/private-dns-test', 1000, 1, {
      fetchImpl,
      lookupImpl: async () => [{ address: '10.0.0.8', family: 4 }],
    }),
    /image_private_host/,
  );

  assert.equal(fetchCalled, false);
});

test('rejects unsupported protocols and non-standard ports', async () => {
  const options = {
    fetchImpl: async () => imageResponse(),
    lookupImpl: publicLookup,
  };

  await assert.rejects(
    fetchRemoteImage('file:///etc/passwd', 1000, 1, options),
    /invalid_image_protocol/,
  );
  await assert.rejects(
    fetchRemoteImage('https://images.unsplash.com:22/image.png', 1000, 1, options),
    /invalid_image_port/,
  );
});

test('validates every redirect hop and rejects redirects to private IPs', async () => {
  let fetchCalls = 0;

  await assert.rejects(
    fetchRemoteImage('https://images.unsplash.com/redirect-private-test', 1000, 1, {
      fetchImpl: async () => {
        fetchCalls += 1;
        return new Response(null, {
          status: 302,
          headers: { location: 'http://169.254.169.254/latest/meta-data' },
        });
      },
      lookupImpl: publicLookup,
    }),
    /image_private_host/,
  );

  assert.equal(fetchCalls, 1);
});

test('rejects non-image responses and does not cache failures', async () => {
  let fetchCalls = 0;
  const fetchImpl = async () => {
    fetchCalls += 1;
    return new Response('not an image', {
      status: 200,
      headers: { 'content-type': 'text/plain' },
    });
  };
  const url = 'https://images.unsplash.com/non-image-test';

  await assert.rejects(
    fetchRemoteImage(url, 1000, 1, { fetchImpl, lookupImpl: publicLookup }),
    /invalid_image_type/,
  );
  await assert.rejects(
    fetchRemoteImage(url, 1000, 1, { fetchImpl, lookupImpl: publicLookup }),
    /invalid_image_type/,
  );

  assert.equal(fetchCalls, 2);
});

test('rejects images larger than the configured byte limit', async () => {
  await assert.rejects(
    fetchRemoteImage('https://images.unsplash.com/oversize-test', 1000, 1, {
      fetchImpl: async () => imageResponse([1, 2, 3, 4, 5]),
      lookupImpl: publicLookup,
      maxBytes: 4,
    }),
    /image_too_large/,
  );
});

test('permanent HTTP failures are not mechanically retried and keep safe phase evidence', async () => {
  let calls = 0;
  await assert.rejects(fetchRemoteImage('https://backrooms-wiki.wdfiles.com/local--files/not-found/image.jpg', 1000, 3, {
    fetchImpl: async () => { calls++; return new Response(null, { status: 404 }); }, lookupImpl: publicLookup,
  }), (error) => {
    assert.equal(error.message, 'upstream_404');
    assert.equal(error.transfer.phase, 'http');
    assert.equal(error.transfer.attempts, 1);
    assert.equal(error.transfer.host, 'backrooms-wiki.wdfiles.com');
    return true;
  });
  assert.equal(calls, 1);
});

test('DNS does not evade the transfer deadline; connect errors retain sanitized causes', async () => {
  let fetchCalls = 0;
  await assert.rejects(fetchRemoteImage('https://images.unsplash.com/dns-deadline', 15, 1, {
    lookupImpl: async () => new Promise(() => {}), fetchImpl: async () => { fetchCalls++; return imageResponse(); },
  }), (error) => error.transfer.phase === 'timeout');
  assert.equal(fetchCalls, 0);
  await assert.rejects(fetchRemoteImage('https://images.unsplash.com/network-cause?token=must-not-be-reported', 1000, 1, {
    lookupImpl: publicLookup,
    fetchImpl: async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } }); },
  }), (error) => {
    assert.deepEqual(error.transfer, { phase: 'fetch', causeCode: 'ECONNRESET', host: 'images.unsplash.com', attempts: 1 });
    assert.doesNotMatch(JSON.stringify(error.transfer), /must-not-be-reported/u);
    return true;
  });
});

test('persistent original reuse makes no network request, but never bypasses initial URL authority', async () => {
  let fetchCalls = 0; let reads = 0;
  const options = {
    lookupImpl: publicLookup, fetchImpl: async () => { fetchCalls++; return imageResponse(); },
    diskCache: { read: async () => { reads++; return { buffer: Buffer.from('verified-cache-bytes'), contentType: 'image/png' }; } },
  };
  const asset = await fetchRemoteImage('https://backrooms-wiki.wdfiles.com/local--files/test/cached.jpg', 1000, 1, options);
  assert.equal(asset.buffer.toString(), 'verified-cache-bytes');
  assert.equal(reads, 1); assert.equal(fetchCalls, 0);
  await assert.rejects(fetchRemoteImage('http://127.0.0.1/private.png', 1000, 1, options), /image_private_host/u);
  assert.equal(reads, 1); assert.equal(fetchCalls, 0);
});

test('isolated transport cannot join or replace another operation URL-only pending promise', async (t) => {
  const url = `https://images.unsplash.com/isolated-pending-${crypto.randomUUID()}`;
  let releaseLegacy; let legacyStarted;
  const started = new Promise((resolve) => { legacyStarted = resolve; });
  const held = new Promise((resolve) => { releaseLegacy = resolve; });
  t.after(() => releaseLegacy());
  let legacyCalls = 0; let isolatedCalls = 0;
  const legacy = fetchRemoteImage(url, 1000, 1, { lookupImpl: publicLookup,
    fetchImpl: async () => { legacyCalls++; legacyStarted(); await held; return imageResponse([7]); } });
  await started;
  const isolated = await fetchRemoteImage(url, 1000, 1, { isolateContext: true, lookupImpl: publicLookup,
    fetchImpl: async () => { isolatedCalls++; return imageResponse([9]); } });
  assert.equal(isolated.buffer[0], 9); assert.equal(isolatedCalls, 1);
  releaseLegacy();
  const original = await legacy;
  assert.equal(original.buffer[0], 7); assert.equal(legacyCalls, 1);
  const cached = await fetchRemoteImage(url, 1000, 1, { lookupImpl: publicLookup,
    fetchImpl: async () => assert.fail('Isolated work must not replace the shared original cache.') });
  assert.strictEqual(cached, original);
});

test('isolated transport still reads a caller-supplied verified disk original without a live HTTP hop', async () => {
  let reads = 0; let calls = 0;
  const url = `https://backrooms-wiki.wdfiles.com/local--files/isolated-test/${crypto.randomUUID()}.png`;
  const stored = { buffer: Buffer.from('caller-verified-disk-fixture'), sourceUrl: url, contentType: 'image/png' };
  const image = await fetchRemoteImage(url, 1000, 1, { isolateContext: true, lookupImpl: publicLookup,
    diskCache: { read: async () => { reads++; return stored; } },
    fetchImpl: async () => { calls++; assert.fail('Verified disk reuse must not request the source.'); } });
  assert.strictEqual(image, stored); assert.equal(reads, 1); assert.equal(calls, 0);
});

test('ordinary same-context pending and completed memory caching remain effective', async () => {
  const url = `https://images.unsplash.com/same-context-cache-${crypto.randomUUID()}`;
  let calls = 0;
  const options = { lookupImpl: publicLookup, fetchImpl: async () => {
    calls++; await new Promise((resolve) => setTimeout(resolve, 5)); return imageResponse([5]);
  } };
  const [first, second] = await Promise.all([fetchRemoteImage(url, 1000, 1, options), fetchRemoteImage(url, 1000, 1, options)]);
  assert.equal(calls, 1); assert.strictEqual(first, second);
  assert.strictEqual(await fetchRemoteImage(url, 1000, 1, options), first); assert.equal(calls, 1);
});

test('remote image cache enforces capacity and LRU recency', async () => {
  let fetchCalls = 0;
  const options = {
    fetchImpl: async () => {
      fetchCalls += 1;
      return imageResponse([fetchCalls]);
    },
    lookupImpl: publicLookup,
  };
  const first = 'https://images.unsplash.com/cache-a';
  const second = 'https://images.unsplash.com/cache-b';
  const third = 'https://images.unsplash.com/cache-c';

  await fetchRemoteImage(first, 1000, 1, options);
  await fetchRemoteImage(second, 1000, 1, options);
  await fetchRemoteImage(first, 1000, 1, options);
  await fetchRemoteImage(third, 1000, 1, options);
  await fetchRemoteImage(second, 1000, 1, options);

  assert.equal(fetchCalls, 4);
});

test('remote image cache expires entries after its TTL', async () => {
  const previousTtl = process.env.IMAGE_REMOTE_CACHE_TTL_MS;
  process.env.IMAGE_REMOTE_CACHE_TTL_MS = '30';
  const { fetchRemoteImage: fetchWithShortTtl } = await import(`./images.js?ttl=${Date.now()}`);
  if (previousTtl === undefined) {
    delete process.env.IMAGE_REMOTE_CACHE_TTL_MS;
  } else {
    process.env.IMAGE_REMOTE_CACHE_TTL_MS = previousTtl;
  }

  let fetchCalls = 0;
  const options = {
    fetchImpl: async () => {
      fetchCalls += 1;
      return imageResponse([fetchCalls]);
    },
    lookupImpl: publicLookup,
  };
  const url = 'https://images.unsplash.com/cache-ttl';

  await fetchWithShortTtl(url, 1000, 1, options);
  await new Promise((resolve) => setTimeout(resolve, 60));
  await fetchWithShortTtl(url, 1000, 1, options);

  assert.equal(fetchCalls, 2);
});

test('unknown levels do not fall back to cross-level scene images', () => {
  assert.throws(
    () => resolveSceneImage({ levelSlug: 'level-unknown', key: 'unknown-level-test' }),
    /scene_image_not_found/,
  );
});

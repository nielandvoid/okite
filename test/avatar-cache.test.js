const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createAvatarCache, AVATAR_OPTS } = require('../avatar-cache');
const url = id => 'https://cdn.discordapp.com/avatars/1/' + id + '.png?size=256';

test('warm global and guild avatars survive removal and use the requested name', async () => {
    let calls = 0;
    const seenOpts = [];
    const cache = createAvatarCache(async () => ++calls <= 2 ? new Response('original') : new Response(null, { status: 404 }));
    cache.warm(
        { avatar: 'a', displayAvatarURL: (o) => { seenOpts.push(o); return url('a'); } },
        { avatar: 'b', avatarURL: (o) => { seenOpts.push(o); return url('b'); } }
    );
    assert.deepEqual(seenOpts, [AVATAR_OPTS, AVATAR_OPTS]);
    assert.equal((await cache.picture(url('a'), 'before')).name, 'before.png');
    assert.equal((await cache.picture(url('a'), 'avatar')).buffer.toString(), 'original');
    assert.equal((await cache.picture(url('b'), 'before')).buffer.toString(), 'original');
    assert.equal(calls, 2);
});

test('concurrent misses share a request and 404s are briefly cached', async t => {
    t.mock.timers.enable({ apis: ['Date'], now: 0 });
    let calls = 0;
    const { picture } = createAvatarCache(async () => ++calls === 1 ? new Response(null, { status: 404 }) : new Response('recovered'));
    assert.deepEqual(await Promise.all([picture(url(1), 'before'), picture(url(1), 'avatar')]), [null, null]);
    assert.equal(await picture(url(1), 'avatar'), null);
    t.mock.timers.tick(30001);
    assert.equal((await picture(url(1), 'avatar')).buffer.toString(), 'recovered');
    assert.equal(calls, 2);
});

test('evicts least recently used images and expires old entries', async t => {
    t.mock.timers.enable({ apis: ['Date'], now: 0 });
    let calls = 0;
    const { picture } = createAvatarCache(async () => new Response(String(++calls)), { maxBytes: 2, ttl: 100 });
    for (const id of [1, 2, 1, 3, 1, 2]) await picture(url(id), 'avatar');
    assert.equal(calls, 4);
    t.mock.timers.tick(101);
    await picture(url(2), 'avatar');
    assert.equal(calls, 5);
});

test('disk-backed cache survives restart and queues warm bursts without dropping', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'okite-av-'));
    try {
        let calls = 0;
        const first = createAvatarCache(async () => new Response(`img-${++calls}`), { dir, maxBytes: 16 });
        for (let i = 1; i <= 6; i++) {
            first.warm({ avatar: `h${i}`, displayAvatarURL: () => url(`h${i}`) });
        }
        await new Promise(r => setTimeout(r, 80));
        first.flush();
        assert.equal(calls, 6);

        const second = createAvatarCache(async () => new Response(null, { status: 404 }), { dir });
        const hit = await second.picture(url('h1'), 'before');
        assert.ok(hit);
        assert.equal(hit.name, 'before.png');
        assert.match(hit.buffer.toString(), /^img-\d+$/);
        const last = await second.picture(url('h6'), 'before');
        assert.ok(last);
        assert.match(last.buffer.toString(), /^img-\d+$/);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

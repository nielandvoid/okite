'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createSentinel, findDangerousFiles } = require('../sentinel');

test('findDangerousFiles catches risky executables and ignores safe files', () => {
    const hits = findDangerousFiles([
        { name: 'photo.png' },
        { name: 'patch.EXE' },
        { name: 'notes.txt' },
        { name: 'dropper.bat' }
    ]);
    assert.deepEqual(hits, ['patch.EXE', 'dropper.bat']);
});

test('sentinel detects flood, duplicate, mention, wall, threads and vc churn', () => {
    const s = createSentinel();
    const base = { guildId: 'g1', channelId: 'c1', author: { id: 'u1' }, mentions: { users: new Map(), roles: new Map(), everyone: false }, attachments: [] };

    const fileHit = s.checkMessage({ ...base, id: 'm0', content: 'hi', attachments: [{ name: 'bad.scr' }] }, { enabled: true }, 1000);
    assert.equal(fileHit.kind, 'file');

    const mentionHit = s.checkMessage({ ...base, id: 'm1', author: { id: 'u2' }, content: 'yo', mentions: { users: new Map(), roles: new Map(), everyone: true } }, { enabled: true }, 1000);
    assert.equal(mentionHit.kind, 'mentions');

    const wallHit = s.checkMessage({ ...base, id: 'm2', author: { id: 'u3' }, content: '\n'.repeat(25) }, { enabled: true }, 1000);
    assert.equal(wallHit.kind, 'wall');

    let defaultFlood = null;
    for (let i = 0; i < 5; i++) {
        defaultFlood = s.checkMessage({ ...base, id: `df${i}`, author: { id: 'u13' }, content: `line ${i}` }, { enabled: true }, 1500 + i * 500);
    }
    assert.equal(defaultFlood.kind, 'flood');
    assert.equal(defaultFlood.ids.length, 5);

    let floodHit = null;
    for (let i = 0; i < 6; i++) {
        floodHit = s.checkMessage({ ...base, id: `f${i}`, author: { id: 'u4' }, content: `msg ${i}` }, { enabled: true, floodCount: 6, floodSeconds: 5 }, 2000 + i * 200);
    }
    assert.equal(floodHit.kind, 'flood');
    assert.equal(floodHit.ids.length, 6);
    assert.equal(floodHit.entries.length, 6);
    assert.equal(floodHit.entries[0].content, 'msg 0');

    let dupHit = null;
    for (let i = 0; i < 5; i++) {
        dupHit = s.checkMessage({ ...base, id: `d${i}`, author: { id: 'u5' }, content: 'same spam text' }, { enabled: true, floodCount: 10 }, 5000 + i * 500);
    }
    assert.equal(dupHit.kind, 'duplicate-payloads');
    assert.equal(dupHit.ids.length, 5);
    assert.equal(dupHit.entries.length, 5);
    assert.equal(dupHit.entries[4].content, 'same spam text');

    assert.equal(s.checkMessage({ ...base, id: 'dm0', author: { id: 'u8' }, content: 'wait' }, { enabled: true, dupCount: 2, dupMinLength: 10 }, 9000), null);
    assert.equal(s.checkMessage({ ...base, id: 'dm1', author: { id: 'u8' }, content: 'wait' }, { enabled: true, dupCount: 2, dupMinLength: 10 }, 9500), null);

    for (let i = 0; i < 5; i++) {
        assert.equal(s.checkMessage({ ...base, id: `dd${i}`, author: { id: 'u9' }, content: 'same spam text' }, { enabled: true, dupCount: 0, floodCount: 10 }, 10000 + i * 500), null);
    }
    assert.equal(s.checkMessage({ ...base, id: 'wl0', author: { id: 'u10' }, content: '\n'.repeat(40) }, { enabled: true, newlineLimit: 0 }, 12000), null);
    assert.equal(s.checkThreadCreate('g1', 'u11', { enabled: true, threadLimit: 0 }, 12000), null);
    assert.equal(s.checkVoiceJoin('g1', 'u12', { enabled: true, vcJoinLimit: 0 }, 12000), null);

    assert.equal(s.checkThreadCreate('g1', 'u6', { enabled: true, threadLimit: 3 }, 1000), null);
    assert.equal(s.checkThreadCreate('g1', 'u6', { enabled: true, threadLimit: 3 }, 2000), null);
    assert.equal(s.checkThreadCreate('g1', 'u6', { enabled: true, threadLimit: 3 }, 3000).kind, 'threads');

    for (let i = 0; i < 4; i++) assert.equal(s.checkVoiceJoin('g1', 'u7', { enabled: true, vcJoinLimit: 5 }, 1000 + i * 500), null);
    assert.equal(s.checkVoiceJoin('g1', 'u7', { enabled: true, vcJoinLimit: 5 }, 3500).kind, 'voice');
});

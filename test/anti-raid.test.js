'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDatabase } = require('../database');
const { evaluateWave, createAntiRaidController } = require('../anti-raid');

test('detects same-invite burst at threshold within window and ignores vanity / old joins', () => {
    const now = Date.now();
    const below = [
        { userId: 'u1', inviteCode: 'abc', inviterId: 'inv1', source: 'invite', joinedAtMs: now - 10_000 },
        { userId: 'u2', inviteCode: 'abc', inviterId: 'inv1', source: 'invite', joinedAtMs: now - 5_000 },
        { userId: 'u3', inviteCode: 'abc', inviterId: 'inv1', source: 'invite', joinedAtMs: now - 1_000 }
    ];
    assert.equal(evaluateWave(below, { threshold: 4, windowMs: 60_000, now }), null);

    const vanityBurst = [1, 2, 3, 4, 5].map(i => ({
        userId: `v${i}`, inviteCode: 'r-jee', inviterId: null, source: 'vanity', joinedAtMs: now - i * 1000
    }));
    assert.equal(evaluateWave(vanityBurst, { threshold: 4, windowMs: 60_000, now }), null);

    const withOld = [
        { userId: 'old', inviteCode: 'abc', inviterId: 'inv1', source: 'invite', joinedAtMs: now - 120_000 },
        ...below
    ];
    assert.equal(evaluateWave(withOld, { threshold: 4, windowMs: 60_000, now }), null);

    const burst = [
        ...below,
        { userId: 'u4', inviteCode: 'abc', inviterId: 'inv1', source: 'invite', joinedAtMs: now - 500 }
    ];
    const hit = evaluateWave(burst, { threshold: 4, windowMs: 60_000, now });
    assert.ok(hit);
    assert.equal(hit.kind, 'same_invite');
    assert.deepEqual(hit.users, ['u1', 'u2', 'u3', 'u4']);
    assert.deepEqual(hit.codes, ['abc']);
});

test('detects multi-hop invite link chain and ignores simple 2-user friend invite', () => {
    const now = Date.now();
    const twoUsers = [
        { userId: 'u1', inviteCode: 'A', inviterId: 'mod', source: 'invite', joinedAtMs: now - 30_000 },
        { userId: 'u2', inviteCode: 'B', inviterId: 'u1', source: 'invite', joinedAtMs: now - 10_000 }
    ];
    assert.equal(evaluateWave(twoUsers, { threshold: 4, windowMs: 60_000, chainEnabled: true, now }), null);

    const chain = [
        { userId: 'u1', inviteCode: 'A', inviterId: 'mod', source: 'invite', joinedAtMs: now - 180_000 },
        { userId: 'u2', inviteCode: 'A', inviterId: 'mod', source: 'invite', joinedAtMs: now - 150_000 },
        { userId: 'u3', inviteCode: 'B', inviterId: 'u2', source: 'invite', joinedAtMs: now - 30_000 }
    ];
    const hit = evaluateWave(chain, { threshold: 4, windowMs: 60_000, chainEnabled: true, now });
    assert.ok(hit);
    assert.equal(hit.kind, 'invite_chain');
    assert.equal(hit.chainDepth, 2);
    assert.deepEqual(hit.users, ['u1', 'u2', 'u3']);
    assert.deepEqual(hit.codes, ['A', 'B']);

    assert.equal(evaluateWave(chain, { threshold: 4, windowMs: 60_000, chainEnabled: false, now }), null);
});

test('persists waves and slowmode backups in SQLite and reads recentJoins from member_invites', () => {
    const db = openDatabase(':memory:');
    const nowIso = new Date().toISOString();
    const insertJoin = db.db.prepare(
        'INSERT INTO member_invites (guild_id, user_id, invite_code, inviter_id, inviter_name, source, joined_at, left_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)'
    );
    insertJoin.run('g1', 'u1', 'A', 'mod', 'mod', 'invite', nowIso);
    insertJoin.run('g1', 'u2', 'A', 'mod', 'mod', 'invite', nowIso);
    insertJoin.run('g1', 'u3', 'B', 'u2', 'u2', 'invite', nowIso);
    insertJoin.run('g1', 'v1', 'myvanity', null, null, 'vanity', nowIso);

    const ctrl = createAntiRaidController({ getDatabase: () => db });
    const recent = ctrl.recentJoins('g1', 600_000);
    assert.equal(recent.length, 3);
    const wave = evaluateWave(recent, { threshold: 4, windowMs: 60_000, chainEnabled: true });
    assert.ok(wave);
    assert.equal(wave.kind, 'invite_chain');

    const saved = ctrl.saveWave({
        guildId: 'g1',
        kind: wave.kind,
        summary: wave.summary,
        userIds: wave.users,
        inviteCodes: wave.codes,
        bannedIds: ['u1', 'u2', 'u3'],
        revokedCodes: ['A', 'B'],
        slowmodeBackup: [{ id: 'c1', prev: 0 }, { id: 'c2', prev: 15 }],
        slowmodeSeconds: 20,
        invitesPausedUntil: new Date(Date.now() + 86400e3).toISOString()
    });
    assert.ok(saved.id);

    const restarted = createAntiRaidController({ getDatabase: () => db });
    const loaded = restarted.getWave(saved.id);
    assert.deepEqual(loaded.banned_ids, ['u1', 'u2', 'u3']);
    assert.deepEqual(loaded.slowmode_backup, [{ id: 'c1', prev: 0 }, { id: 'c2', prev: 15 }]);
    assert.equal(restarted.getActiveSlowmodeWave('g1').id, saved.id);

    restarted.updateWave(saved.id, { slowmode_backup: [], status: 'lifted' });
    assert.equal(restarted.getActiveSlowmodeWave('g1'), null);

    restarted.markHandled('g1', ['u1', 'u2']);
    assert.deepEqual(restarted.filterUnhandled('g1', ['u1', 'u2', 'u3']), ['u3']);
    db.close();
});

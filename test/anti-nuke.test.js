'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { openDatabase } = require('../database');
const {
    createWindowTracker,
    isProtectedChannel,
    hasModRole,
    removableRoles,
    createSuspensionStore
} = require('../anti-nuke');

test('window tracker enforces rolling per-mod limits and resets cleanly', () => {
    const tracker = createWindowTracker();
    const base = 1_000_000;
    assert.equal(tracker.check('g1', 'u1', 'ban', { limit: 2, windowMs: 60_000, now: base }).ok, true);
    assert.equal(tracker.check('g1', 'u1', 'softban', { limit: 2, windowMs: 60_000, now: base + 10_000 }).ok, true);
    const hit = tracker.check('g1', 'u1', 'unban', { limit: 2, windowMs: 60_000, now: base + 20_000 });
    assert.equal(hit.ok, false);
    assert.equal(hit.bucket, 'ban');
    assert.equal(hit.count, 3);
    assert.equal(tracker.check('g1', 'u2', 'ban', { limit: 2, windowMs: 60_000, now: base + 20_000 }).ok, true);
    assert.equal(tracker.check('g1', 'u1', 'ban', { limit: 2, windowMs: 60_000, now: base + 61_000 }).ok, true);
    tracker.reset('g1', 'u1');
    assert.equal(tracker.check('g1', 'u1', 'ban', { limit: 2, windowMs: 60_000, now: base + 62_000 }).count, 1);

    for (let i = 0; i < 10; i++) {
        assert.equal(tracker.check('g1', 'u1', 'mute', { limit: 10, windowMs: 30 * 60_000, now: base + i * 1000 }).ok, true);
    }
    const muteHit = tracker.check('g1', 'u1', 'mute', { limit: 10, windowMs: 30 * 60_000, now: base + 15_000 });
    assert.equal(muteHit.ok, false);
    assert.equal(muteHit.bucket, 'mute');
    assert.equal(muteHit.count, 11);
    assert.equal(tracker.check('g1', 'u1', 'kick', { limit: 7, windowMs: 10 * 60_000, now: base + 15_000 }).ok, true);
});

test('isProtectedChannel matches configured log channel ids', () => {
    const cfg = { logChannelId: '100', moderationChannelId: '200', honeypotLogChannelId: '300' };
    const keys = ['logChannelId', 'moderationChannelId', 'honeypotLogChannelId'];
    assert.equal(isProtectedChannel('100', cfg, keys), true);
    assert.equal(isProtectedChannel('300', cfg, keys), true);
    assert.equal(isProtectedChannel('999', cfg, keys), false);
    assert.equal(isProtectedChannel('100', null, keys), false);
});

test('hasModRole and removableRoles respect hierarchy and managed roles', () => {
    const modRole = { id: 'mod', managed: false, position: 5, permissions: { has: () => false } };
    const banRole = { id: 'banr', managed: false, position: 4, permissions: { has: f => f === 'BAN' } };
    const highRole = { id: 'high', managed: false, position: 10, permissions: { has: f => f === 'BAN' } };
    const botRole = { id: 'bot', managed: true, position: 3, permissions: { has: f => f === 'BAN' } };
    const everyone = { id: 'g1', managed: false, position: 0, permissions: { has: () => false } };
    const roles = new Map([modRole, banRole, highRole, botRole, everyone].map(r => [r.id, r]));
    const member = { roles: { cache: roles } };
    const guild = { id: 'g1', members: { me: { roles: { highest: { position: 8 } } } } };

    assert.equal(hasModRole(member, 'mod'), true);
    assert.equal(hasModRole(member, 'missing'), false);
    const removed = removableRoles(member, guild, 'mod', ['BAN']);
    assert.deepEqual(removed.sort(), ['banr', 'mod']);
});

test('suspension store persists active and resolved records in SQLite', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'okite-nuke-'));
    const dbFile = path.join(dir, 'okite.sqlite');
    const database = openDatabase(dbFile);
    try {
        const store = createSuspensionStore(() => database);
        const rec = store.create({
            guild_id: 'g1',
            user_id: 'u1',
            reason: 'ban threshold exceeded (6/5 in 10m)',
            action: 'ban',
            count: 6,
            limit_val: 5,
            window_seconds: 600,
            removed_roles: ['r1', 'r2'],
            source: 'proxy'
        });
        assert.equal(store.getActiveForUser('g1', 'u1').id, rec.id);
        assert.deepEqual(store.get(rec.id).removed_roles, ['r1', 'r2']);
        assert.equal(store.listActive('g1').length, 1);
        store.resolve(rec.id, 'restored', 'owner1');
        assert.equal(store.getActiveForUser('g1', 'u1'), null);
        assert.equal(store.get(rec.id).status, 'restored');
        assert.equal(store.get(rec.id).resolved_by, 'owner1');
    } finally {
        database.db.close();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

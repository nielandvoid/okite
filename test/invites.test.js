'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDatabase } = require('../database');
const { createInviteTracker } = require('../invites');

function makeGuild(id, initialInvites, vanity = null) {
    let invites = initialInvites.map(i => ({ ...i }));
    let currentVanity = vanity ? { ...vanity } : null;
    return {
        id,
        get vanityURLCode() { return currentVanity?.code ?? null; },
        invites: {
            fetch: async () => new Map(invites.map(i => [i.code, { ...i }]))
        },
        fetchVanityData: async () => currentVanity ? { ...currentVanity } : null,
        setInvites(next) { invites = next.map(i => ({ ...i })); },
        setVanity(next) { currentVanity = next ? { ...next } : null; }
    };
}

test('tracks normal invite join, stats, leave, and persists across restart', async () => {
    const db = openDatabase(':memory:');
    const tracker = createInviteTracker({ getDatabase: () => db });
    const inviter = { id: 'inv1', username: 'deleted_user_cb25db10f5e1' };
    const guild = makeGuild('g1', [
        { code: 'abc123', uses: 10, maxUses: 0, channelId: 'c1', inviterId: inviter.id, inviter },
        { code: 'xyz999', uses: 2, maxUses: 0, channelId: 'c1', inviterId: 'inv2', inviter: { id: 'inv2', username: 'other' } }
    ]);

    const warm = await tracker.warmGuild(guild);
    assert.equal(warm.ok, true);
    assert.equal(warm.count, 2);

    guild.setInvites([
        { code: 'abc123', uses: 11, maxUses: 0, channelId: 'c1', inviterId: inviter.id, inviter },
        { code: 'xyz999', uses: 2, maxUses: 0, channelId: 'c1', inviterId: 'inv2', inviter: { id: 'inv2', username: 'other' } }
    ]);
    const joined = await tracker.resolveJoin(guild, { id: 'u1' });
    assert.equal(joined.source, 'invite');
    assert.equal(joined.code, 'abc123');
    assert.equal(joined.inviterId, 'inv1');
    assert.deepEqual(joined.stats, { joins: 1, left: 0, net: 1 });
    assert.equal(tracker.formatInviter(joined), '<@inv1> (deleted\\_user\\_cb25db10f5e1 / `inv1`)');

    const restarted = createInviteTracker({ getDatabase: () => db });
    const src = restarted.getJoinSource('g1', 'u1');
    assert.equal(src.invite_code, 'abc123');
    assert.equal(src.inviter_id, 'inv1');
    assert.equal(src.left_at, null);

    const left = restarted.recordLeave('g1', 'u1');
    assert.ok(left.row.left_at);
    assert.deepEqual(left.stats, { joins: 1, left: 1, net: 0 });
    db.close();
});

test('tracks vanity URL joins and max-use exhausted invites', async () => {
    const db = openDatabase(':memory:');
    const tracker = createInviteTracker({ getDatabase: () => db });
    const guild = makeGuild('g2', [
        { code: 'oneuse', uses: 0, maxUses: 1, channelId: 'c1', inviterId: 'inv1', inviter: { id: 'inv1', username: 'mod' } }
    ], { code: 'myserver', uses: 50 });

    await tracker.warmGuild(guild);

    guild.setVanity({ code: 'myserver', uses: 51 });
    const viaVanity = await tracker.resolveJoin(guild, { id: 'u1' });
    assert.equal(viaVanity.source, 'vanity');
    assert.equal(viaVanity.code, 'myserver');
    assert.equal(tracker.formatInviter(viaVanity), 'vanity');
    assert.equal(tracker.formatInviteCode(viaVanity), 'discord.gg/myserver');

    guild.setInvites([]);
    const viaExhausted = await tracker.resolveJoin(guild, { id: 'u2' });
    assert.equal(viaExhausted.source, 'invite');
    assert.equal(viaExhausted.code, 'oneuse');
    assert.equal(viaExhausted.inviterId, 'inv1');
    assert.deepEqual(viaExhausted.stats, { joins: 1, left: 0, net: 1 });
    db.close();
});

test('rejoin updates single row without double-counting and orders leaderboard', async () => {
    const db = openDatabase(':memory:');
    const tracker = createInviteTracker({ getDatabase: () => db });
    const guild = makeGuild('g3', [
        { code: 'a', uses: 0, maxUses: 0, inviterId: 'i1', inviter: { id: 'i1', username: 'alice' } },
        { code: 'b', uses: 0, maxUses: 0, inviterId: 'i2', inviter: { id: 'i2', username: 'bob' } }
    ]);
    await tracker.warmGuild(guild);

    guild.setInvites([
        { code: 'a', uses: 1, maxUses: 0, inviterId: 'i1', inviter: { id: 'i1', username: 'alice' } },
        { code: 'b', uses: 0, maxUses: 0, inviterId: 'i2', inviter: { id: 'i2', username: 'bob' } }
    ]);
    await tracker.resolveJoin(guild, { id: 'm1' });
    tracker.recordLeave('g3', 'm1');

    guild.setInvites([
        { code: 'a', uses: 2, maxUses: 0, inviterId: 'i1', inviter: { id: 'i1', username: 'alice' } },
        { code: 'b', uses: 0, maxUses: 0, inviterId: 'i2', inviter: { id: 'i2', username: 'bob' } }
    ]);
    await tracker.resolveJoin(guild, { id: 'm1' });
    assert.deepEqual(tracker.getStats('g3', 'i1'), { joins: 1, left: 0, net: 1 });

    guild.setInvites([
        { code: 'a', uses: 2, maxUses: 0, inviterId: 'i1', inviter: { id: 'i1', username: 'alice' } },
        { code: 'b', uses: 1, maxUses: 0, inviterId: 'i2', inviter: { id: 'i2', username: 'bob' } }
    ]);
    await tracker.resolveJoin(guild, { id: 'm2' });

    guild.setInvites([
        { code: 'a', uses: 2, maxUses: 0, inviterId: 'i1', inviter: { id: 'i1', username: 'alice' } },
        { code: 'b', uses: 2, maxUses: 0, inviterId: 'i2', inviter: { id: 'i2', username: 'bob' } }
    ]);
    await tracker.resolveJoin(guild, { id: 'm3' });

    const lb = tracker.getLeaderboard('g3', 10);
    assert.equal(lb.length, 2);
    assert.equal(lb[0].inviterId, 'i2');
    assert.equal(lb[0].net, 2);
    assert.equal(lb[1].inviterId, 'i1');
    assert.equal(lb[1].net, 1);
    db.close();
});

test('onCreate, onDelete, concurrent joins, and missing permissions behave safely', async () => {
    const db = openDatabase(':memory:');
    const tracker = createInviteTracker({ getDatabase: () => db });
    const guild = makeGuild('g4', []);
    await tracker.warmGuild(guild);

    tracker.onCreate({ code: 'new1', uses: 0, maxUses: 5, channelId: 'c1', inviterId: 'i9', inviter: { id: 'i9', username: 'carol' }, guild });
    const deleted = tracker.onDelete({ code: 'new1', guild });
    assert.equal(deleted.inviterId, 'i9');
    assert.equal(deleted.maxUses, 5);

    let call = 0;
    const raceGuild = {
        id: 'g5',
        vanityURLCode: null,
        invites: {
            fetch: async () => {
                call++;
                const map = new Map();
                map.set('r1', { code: 'r1', uses: call === 1 ? 0 : call === 2 ? 1 : 2, maxUses: 0, inviterId: 'i1', inviter: { id: 'i1', username: 'a' } });
                map.set('r2', { code: 'r2', uses: 0, maxUses: 0, inviterId: 'i2', inviter: { id: 'i2', username: 'b' } });
                return map;
            }
        }
    };
    await tracker.warmGuild(raceGuild);
    const [j1, j2] = await Promise.all([
        tracker.resolveJoin(raceGuild, { id: 'u1' }),
        tracker.resolveJoin(raceGuild, { id: 'u2' })
    ]);
    assert.equal(j1.code, 'r1');
    assert.equal(j2.code, 'r1');
    assert.deepEqual(tracker.getStats('g5', 'i1'), { joins: 2, left: 0, net: 2 });

    const blockedGuild = {
        id: 'g6',
        invites: { fetch: async () => { throw new Error('Missing Permissions'); } }
    };
    const w = await tracker.warmGuild(blockedGuild);
    assert.equal(w.ok, false);
    const u = await tracker.resolveJoin(blockedGuild, { id: 'u9' });
    assert.equal(u.source, 'unknown');
    db.close();
});

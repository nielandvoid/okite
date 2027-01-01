'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { diffAddedPerms, diffEveryoneOverwrite, diffGuildSettings, matchWebhookCreateEntry } = require('../vanguard-integrity');

const FLAGS = {
    Administrator: 1n << 3n,
    ManageGuild: 1n << 5n,
    ManageRoles: 1n << 28n,
    ManageChannels: 1n << 4n,
    BanMembers: 1n << 2n,
    KickMembers: 1n << 1n,
    ManageWebhooks: 1n << 29n,
    MentionEveryone: 1n << 17n,
    ModerateMembers: 1n << 40n
};

const perms = (...list) => ({ has: (bit) => list.includes(bit) });

test('diffAddedPerms detects only newly granted dangerous perms', () => {
    const added = diffAddedPerms(perms(FLAGS.KickMembers), perms(FLAGS.KickMembers, FLAGS.Administrator, FLAGS.ManageWebhooks), FLAGS);
    assert.deepEqual(added, ['Administrator', 'ManageWebhooks']);
});

test('diffEveryoneOverwrite catches @everyone grants', () => {
    const oldCh = { permissionOverwrites: { cache: new Map([['g1', { allow: perms() }]]) } };
    const newCh = { permissionOverwrites: { cache: new Map([['g1', { allow: perms(FLAGS.MentionEveryone) }]]) } };
    assert.deepEqual(diffEveryoneOverwrite(oldCh, newCh, 'g1', FLAGS), ['MentionEveryone']);
});

test('diffGuildSettings flags server identity and verification changes', () => {
    const changes = diffGuildSettings(
        { name: 'Old', icon: 'a', vanityURLCode: 'old', verificationLevel: 1 },
        { name: 'New', icon: 'b', vanityURLCode: 'old', verificationLevel: 0 }
    );
    assert.deepEqual(changes, ['name: Old -> New', 'icon changed', 'verification: 1 -> 0']);
});

test('matchWebhookCreateEntry matches recent entry by channel id', () => {
    const now = 100000;
    const stale = { createdTimestamp: now - 15000, target: { id: 'w1', channelId: 'c1' }, changes: [] };
    const other = { createdTimestamp: now - 2000, target: { id: 'w2', channelId: 'c2' }, changes: [] };
    const match = { createdTimestamp: now - 2000, target: { id: 'w3' }, changes: [{ key: 'channel_id', new: 'c1' }] };
    assert.equal(matchWebhookCreateEntry([stale, other, match], 'c1', now), match);
    assert.equal(matchWebhookCreateEntry([stale, other], 'c1', now), null);
});

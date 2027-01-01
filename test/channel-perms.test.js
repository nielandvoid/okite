'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { ChannelType, OverwriteType, PermissionFlagsBits: P, PermissionsBitField, Routes } = require('discord.js');
const { buildPlan, createPermissionTools, describePermission, snapshot } = require('../channel-perms');

const overwrite = (id, allow = 0n, deny = 0n, type = OverwriteType.Role) => ({
    id, type, allow: new PermissionsBitField(allow), deny: new PermissionsBitField(deny)
});
const channel = (id, parentId, entries = []) => ({
    id, name: `channel-${id}`, parentId, rawPosition: Number(id), type: parentId ? ChannelType.GuildText : ChannelType.GuildCategory,
    permissionOverwrites: { cache: new Map(entries.map(entry => [entry.id, entry])) }
});

test('plans full and role-only sync and copies the destination category last', () => {
    const source = channel('10', null, [overwrite('20', P.SendMessages)]);
    const target = channel('11', null, [overwrite('20', 0n, P.SendMessages)]);
    const child = channel('12', '11', [overwrite('20', P.SendMessages), overwrite('30', P.ViewChannel, 0n, OverwriteType.Member)]);
    const list = new Map([source, target, child].map(item => [item.id, item]));
    const role = { id: '20', type: OverwriteType.Role };
    const user = { id: '30', type: OverwriteType.Member };
    assert.equal(buildPlan(list, source, target, null, false).changes.length, 1);
    assert.equal(buildPlan(list, source, target, role, false).changes.length, 0);
    assert.deepEqual(buildPlan(list, source, target, user, false).changes[0].after, []);
    const copy = buildPlan(list, source, target, role, true);
    assert.deepEqual(copy.changes.map(change => change.id), ['11']);
    assert.deepEqual(copy.desired, snapshot(source, role));
    child.permissionOverwrites.cache.delete('20');
    assert.deepEqual(buildPlan(list, source, target, role, true).changes.map(change => change.id), ['12', '11']);
});

test('explains role precedence, a member override, and the owner bypass', () => {
    const guild = { id: '1', ownerId: '99' };
    const roles = new Map([
        ['1', { id: '1', permissions: new PermissionsBitField([P.ViewChannel, P.SendMessages]) }],
        ['20', { id: '20', permissions: new PermissionsBitField() }],
        ['30', { id: '30', permissions: new PermissionsBitField() }]
    ]);
    const member = { id: '40', roles: { cache: roles } };
    const parent = channel('2', '10', [
        overwrite('20', 0n, P.SendMessages), overwrite('30', P.SendMessages),
        overwrite('40', 0n, P.SendMessages, OverwriteType.Member)
    ]);
    const target = { guild, type: ChannelType.PublicThread, isThread: () => true, parent };
    const result = describePermission(target, member, 'SendMessages');
    assert.match(result, /^\*\*denied:\*\*/);
    assert.match(result, /inherits overrides from <#2>/);
    assert.match(result, /among role overrides, allow wins/);
    parent.permissionOverwrites.cache.delete('40');
    assert.match(describePermission(target, member, 'SendMessages'), /^\*\*allowed:\*\*/);
    assert.match(describePermission(target, { ...member, id: '99' }, 'SendMessages'), /owner bypasses/);
});

const testScopedSync = (type) => test(`scoped sync (${type}) preserves other overrides and undo skips changed targets`, async () => {
    const selected = (allow, deny = 0n) => overwrite('20', allow, deny, type);
    const source = channel('10', null, [selected(P.SendMessages)]);
    const first = channel('11', '10', [selected(0n, P.SendMessages), overwrite('30', P.ViewChannel)]);
    const second = channel('12', '10', [selected(0n, P.SendMessages)]);
    const all = new Map([source, first, second].map(item => [item.id, item]));
    const writes = [];
    const guild = {
        id: '1', ownerId: '99', channels: { fetch: async (id) => id ? all.get(id) : all },
        members: { cache: new Map(), me: { id: '99', roles: { cache: new Map() } } },
        roles: { cache: new Map() }
    };
    for (const target of all.values()) {
        target.permissionsFor = () => new PermissionsBitField(P.Administrator);
        target.client = { rest: { put: async (route, { body }) => {
            assert.equal(route, Routes.channelPermission(target.id, '20'));
            writes.push(target.id);
            assert.equal(body.type, type);
            target.permissionOverwrites.cache.set(body.id, selected(BigInt(body.allow), BigInt(body.deny)));
        } } };
    }
    let saved;
    const database = { from: () => ({
        select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: saved ? { value: structuredClone(saved) } : null }) }) }),
        upsert: async ({ value }) => { saved = structuredClone(value); return {}; }
    }) };
    const logs = [];
    const tools = createPermissionTools(database, (_, log) => logs.push(log));
    let update;
    const interaction = {
        guild, guildId: guild.id, user: { id: '55' }, memberPermissions: new PermissionsBitField(P.Administrator),
        options: {
            getSubcommand: () => 'sync', getChannel: () => source,
            getRole: () => type === OverwriteType.Role ? { id: '20' } : null,
            getUser: () => type === OverwriteType.Member ? { id: '20', bot: true } : null
        },
        deferReply: async () => {}, editReply: async (payload) => { update = payload; }, update: async () => {}
    };
    await tools.execute(interaction);
    assert.deepEqual(writes, []);
    assert.match(update.content, /2 differ \/ 0 already match/);
    assert.match(update.content, /`-` <@/);
    const sync = update.components.at(-1).toJSON().components[0].custom_id;
    second.permissionOverwrites.cache.set('20', selected(P.AddReactions));
    await tools.component({ ...interaction, customId: sync });
    assert.deepEqual(writes, ['11']);
    assert.match(update.content, /^1 updated \/ 1 skipped/);
    assert.equal(first.permissionOverwrites.cache.get('30').allow.bitfield, P.ViewChannel);
    const undo = logs[0].buttons[0].toJSON().custom_id;
    if (type === OverwriteType.Role) {
        delete saved[0].subject;
        saved[0].roleId = '20';
    }
    first.permissionOverwrites.cache.set('20', selected(P.AddReactions));
    await tools.component({ ...interaction, customId: undo });
    assert.match(update, /^0 restored/);
    first.permissionOverwrites.cache.set('20', selected(P.SendMessages));
    await tools.component({ ...interaction, customId: undo });
    assert.match(update, /^1 restored/);
    assert.equal(first.permissionOverwrites.cache.get('20').deny.bitfield, P.SendMessages);
    assert.equal(first.permissionOverwrites.cache.get('30').allow.bitfield, P.ViewChannel);
});
testScopedSync(OverwriteType.Role);
testScopedSync(OverwriteType.Member);

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PermissionFlagsBits: P, PermissionsBitField, ChannelType } = require('discord.js');
const { purgeArgs, channelIds, parentCategory, resolveCategory, canPurge, replyFilter, preview, rangePreview, fetchRange, collectScoped, confirm } = require('../scoped-purge');

test('channel options do not become part of the keyword or target', () => {
    const a = '123456789012345678';
    const b = '223456789012345678';
    const args = purgeArgs(`${a} --has two words --channels:<#${a}> ${b} -e -t 10m`);
    assert.equal(args.targets, a);
    assert.deepEqual(channelIds(args.channels), [a, b]);
    assert.equal(args.has, 'two words');
    assert.equal(args.since, '10m');
    assert.equal(args.exact, true);
    assert.deepEqual(purgeArgs('20 @user -c all -h link'), purgeArgs('20 @user --keyword link --channels:all'));
    assert.equal(channelIds('all bad'), null);
    assert.equal(channelIds('#general'), null);
    for (const text of ['10 --channels all -c all', '10 -e', '10 --unknown', '10 -h -c all', '10 --same --links', '1001']) {
        assert.ok(purgeArgs(text).error, text);
    }
});

test('category scope distinguishes -C from -c and resolves names, IDs, mentions and threads', () => {
    const id = '123456789012345678';
    const permissionsFor = () => new PermissionsBitField(P.ViewChannel);
    const category = { id, name: 'Study Rooms', type: ChannelType.GuildCategory, permissionsFor };
    const child = { id: '223456789012345678', parentId: id, isThread: () => false, permissionsFor };
    const thread = { parent: child, parentId: child.id, isThread: () => true, permissionsFor };
    const cache = new Map([[id, category], [child.id, child]]);
    const member = { guild: { channels: { cache } } };
    const find = input => resolveCategory(input, thread, member);
    const mention = `<#${child.id}>`;
    assert.equal(purgeArgs('20 -c').channels, 'here');
    assert.equal(purgeArgs('20 --channels').channels, 'here');
    assert.equal(purgeArgs('20 -C').category, 'here');
    assert.equal(purgeArgs('20 --Category').category, 'here');
    assert.deepEqual(channelIds('here'), []);
    assert.equal(purgeArgs(`20 -c ${mention}`).channels, mention);
    assert.equal(purgeArgs(`20 -C ${mention}`).category, mention);
    assert.equal(parentCategory(thread), id);
    for (const input of ['here', '"study rooms"', 'STUDY ROOMS', id, mention]) {
        const args = purgeArgs(`-h link --category ${input} -t 2h`);
        assert.equal(find(args.category).category, category);
    }
    assert.ok(find('study').error);
    assert.ok(find(child.id).error);
    assert.ok(purgeArgs('20 -C here --category study').error);
    cache.set('duplicate', { ...category, id: 'duplicate' });
    assert.match(find('study rooms').error, /multiple categories/);
    assert.equal(find(id).category, category);
    child.parentId = null;
    assert.ok(find('here').error);
    assert.match(preview({ users: [], category, count: 5 }, 5, 2), /category: `Study Rooms`; count: `5`/);
});

test('reply filters match the original text or full links, not similar links', () => {
    const msg = { content: 'try <https://example.org/Path> or discord.gg/code' };
    const links = replyFilter(msg, true);
    assert.ok(links.test('different caption https://example.org/Path'));
    assert.ok(links.test('discord.gg/code!'));
    assert.ok(!links.test('discord.gg/code2'));
    assert.ok(!links.test('https://example.org/path'));
    assert.ok(!replyFilter(msg, false).test('discord.gg/code'));
    assert.ok(replyFilter(msg, false).test(msg.content));
    assert.ok(replyFilter({ content: 'no links' }, true).error);
});

test('scope requires channel-specific permissions and private thread access', () => {
    const member = { id: 'mod', guild: { id: 'guild' } };
    const flags = new PermissionsBitField([P.ManageMessages, P.ReadMessageHistory, P.ViewChannel]);
    const channel = { guildId: 'guild', messages: { fetch() {} }, bulkDelete() {}, permissionsFor: () => flags };
    assert.ok(canPurge(channel, member));
    assert.ok(!canPurge(channel, { guild: { id: 'other' } }));
    channel.type = ChannelType.PrivateThread;
    channel.members = { cache: new Map() };
    assert.ok(!canPurge(channel, member));
    channel.members.cache.set(member.id, member);
    assert.ok(canPurge(channel, member));
    flags.remove(P.ManageMessages);
    assert.ok(!canPurge(channel, member));
});

test('count selects newest matches globally, excluding other authors, other text and later messages', async () => {
    const msg = (n, id = 'a', content = 'link') => ({ id: String(n), createdTimestamp: n, author: { id }, content });
    const channel = (...list) => ({ messages: { fetch: async () => list } });
    const channels = [channel(msg(5), msg(6, 'b'), msg(9)), channel(msg(7), msg(8, 'a', 'chat'), msg(10), msg(11))];
    const args = { users: [{ id: 'a' }], test: t => t === 'link', count: 2, beforeId: '10', sinceMs: 5 };
    const { messages } = await collectScoped(channels, args);
    assert.deepEqual(messages.map(m => m.id), ['7', '9']);
    assert.deepEqual((await collectScoped(channels, { ...args, sinceMs: 8 })).messages.map(m => m.id), ['9']);
    assert.ok((await collectScoped(channels, { ...args, deadline: 0 })).error);
});

test('plain confirmation accepts mixed case from the moderator once and stops both collectors', async () => {
    assert.equal(preview({ users: [{ id: '1' }], label: 'discord.gg/example', since: '24h' }, 7, 4),
        '7 matches across 4 channels. proceed? (Y/N)\n-# user: <@1>; filter: `discord.gg/example`; lookback: `24h`');
    for (const answer of ['Y', 'y', 'yEs', 'N', 'n', 'NO', 'button', 'timeout']) {
        const collectors = [];
        const create = ({ filter }) => {
            const c = new EventEmitter();
            c.send = obj => { if (!c.stopped && filter(obj)) c.emit('collect', obj); };
            c.stop = () => { c.stopped = true; c.emit('end'); };
            collectors.push(c);
            return c;
        };
        const actor = { id: 'mod' };
        const interaction = { user: actor, channel: { createMessageCollector: create }, channelId: '1' };
        const prompt = { id: '2', createMessageComponentCollector: create };
        const pending = confirm(interaction, prompt, 'purge_confirm');
        assert.ok((await confirm(interaction, prompt, 'purge_confirm')).busy);
        const [typed, pressed] = collectors;
        typed.send({ author: { id: 'other' }, content: 'yes' });
        typed.send({ author: actor, content: 'yes', reference: { messageId: 'other' } });
        typed.send({ author: actor, content: 'yes please' });
        assert.ok(!typed.stopped);
        if (answer === 'timeout') pressed.stop();
        else if (answer === 'button') pressed.send({ user: actor, customId: 'purge_confirm' });
        else typed.send({ author: actor, content: ` ${answer} ` });
        assert.ok(typed.stopped && pressed.stopped);
        const result = await pending;
        if (answer === 'timeout') assert.equal(result, null);
        else assert.equal(result.yes, answer === 'button' || /^y/i.test(answer));
    }
});

test('purgeArgs parses --users / -u alongside positional targets and rejects invalid combinations', () => {
    assert.deepEqual(purgeArgs('--users <@1> <@2> --has link'), { count: null, targets: '', users: '<@1> <@2>', has: 'link' });
    assert.deepEqual(purgeArgs('50 -u <@1>'), { count: 50, targets: '', users: '<@1>' });
    assert.deepEqual(purgeArgs('<@1> --user <@2>'), { count: null, targets: '<@1>', users: '<@2>' });
    for (const bad of ['--users', '-u', '--users <@1> -u <@2>', '--same -u <@1>', '--links --users <@1>']) {
        assert.ok(purgeArgs(bad).error, bad);
    }
    assert.equal(purgeArgs('<@1> -channels all --has https://').error, 'unknown purge option `-channels`. use `--channels`.');
    assert.equal(purgeArgs('<@1> -keyword test').error, 'unknown purge option `-keyword`. use `--keyword`.');
    assert.equal(purgeArgs('-foo').targets, '-foo');
});

test('fetchRange scans past 1000 messages from the upper endpoint and respects cap, missing endpoints and timeout', async () => {
    const all = Array.from({ length: 1400 }, (_, i) => ({ id: String(1000 + i), createdTimestamp: Date.now(), author: { id: String(i % 3) } }));
    const channel = {
        messages: {
            async fetch({ limit, before }) {
                const b = BigInt(before);
                const slice = all.filter(m => BigInt(m.id) < b).slice(-limit).reverse();
                return new Map(slice.map(m => [m.id, m]));
            }
        }
    };
    const res = await fetchRange(channel, '1050', '2299');
    assert.equal(res.startFound, true);
    assert.equal(res.endFound, true);
    assert.equal(res.messages.length, 1250);
    assert.equal(res.capped, undefined);

    const rev = await fetchRange(channel, '2299', '1050');
    assert.equal(rev.messages.length, 1250);
    assert.equal(rev.startFound, true);
    assert.equal(rev.endFound, true);

    const capped = await fetchRange(channel, '1050', '2299', { max: 500 });
    assert.equal(capped.capped, true);

    const missing = await fetchRange(channel, '999', '1100');
    assert.equal(missing.startFound, false);
    assert.equal(missing.endFound, true);

    const timedOut = await fetchRange(channel, '1050', '2299', { deadline: 0 });
    assert.equal(timedOut.timedOut, true);
});

test('rangePreview formats author count, optional filters and messages over 14 days old', () => {
    const now = Date.now();
    const old = now - 15 * 86400000;
    const msgs = [
        { author: { id: '1' }, createdTimestamp: now },
        { author: { id: '2' }, createdTimestamp: old },
        { author: { id: '1' }, createdTimestamp: old }
    ];
    assert.equal(rangePreview(msgs), 'purge 3 messages (unique authors: 2)? (Y/N)\n-# 2 over 14d old (deleted individually)');
    assert.equal(rangePreview(msgs, { users: [{ id: '1' }], has: 'spam', exact: true }),
        'purge 3 messages (unique authors: 2)? (Y/N)\n-# user: <@1>; filter: `spam` (exact); 2 over 14d old (deleted individually)');
    assert.equal(rangePreview([{ author: { id: '1' }, createdTimestamp: now }]),
        'purge 1 messages (unique authors: 1)? (Y/N)');
});

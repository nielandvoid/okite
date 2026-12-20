const test = require('node:test');
const assert = require('node:assert/strict');
const { Collection, ModalSubmitFields, PermissionFlagsBits, PermissionsBitField } = require('discord.js');
const { createReplies, replyModal } = require('../staff-reply');
const { createOutboundGuard } = require('../outbound-guard');

function setup(text, data, name = 'notes.txt', followUp = '', relay) {
    const events = [];
    const record = payload => {
        if (payload.content) {
            assert.deepEqual(payload.allowedMentions, { parse: ['users', 'roles', 'everyone'], repliedUser: true });
        }
        events.push(payload.content ?? payload);
    };
    const file = { name, size: data?.length, url: 'https://cdn.discordapp.com/attachments/example' };
    const fields = new ModalSubmitFields([
        { component: { customId: 'reply_text', type: 4, value: text } },
        { component: { customId: 'reply_followup', type: 4, value: followUp } },
        { component: { customId: 'reply_file', type: 19, attachments: data ? new Collection([['1', file]]) : null } }
    ]);
    const handler = createReplies({
        relay,
        check: createOutboundGuard({ DISCORD_TOKEN: 'fake-secret' }),
        request: async url => { assert.equal(url, file.url); return new Response(data); },
        log: (_, target, body, link, second) => events.push(['log', body, link, ...(second ? [second] : [])])
    });
    const perms = new PermissionsBitField(PermissionFlagsBits.AttachFiles);
    const i = {
        customId: 'reply_modal:4', fields, memberPermissions: perms, appPermissions: perms,
        deferReply: async p => assert.equal(p.flags, 64), editReply: p => p,
        channel: {
            messages: { fetch: async ({ message }) => {
                assert.equal(message, '4');
                return { reply: async payload => {
                    record(payload);
                    await Promise.resolve();
                    events.push('confirmed');
                    return { url: 'reply' };
                } };
            } },
            send: async payload => { record(payload); return { url: 'file' }; }
        }
    };
    return { events, record, i, run: () => handler(i) };
}

test('only the confirmed reply is dispatched, never a separate follow-up', async () => {
    const calls = [];
    const { run, i } = setup('!ping', null, undefined, '!ban someone', (...args) => calls.push(args));
    await run();
    assert.deepEqual(calls, [[i, { url: 'reply' }, '!ping']]);
});

test('optional text and one native attachment', () => {
    const rows = replyModal('4').toJSON().components;
    assert.deepEqual(rows.map(r => r.label), ['message (optional)', 'follow-up / GIF links / etc (optional)', 'attachment (optional)']);
    const [text, followUp, file] = rows.map(c => c.component);
    assert.equal(followUp.required, false);
    assert.equal(text.required, false);
    assert.equal(file.type, 19);
    assert.equal(file.required, false);
    assert.equal(file.max_values, 1);
});

test('text alone is a single reply', async () => {
    const { run, events } = setup('hello');
    assert.equal(await run(), 'reply sent.');
    assert.deepEqual(events, ['hello', 'confirmed', ['log', 'hello', undefined]]);
});

test('follow-up is sent separately before the attachment', async () => {
    const link = 'https://example.org/cat.gif';
    const { run, events } = setup('hi', 'abc', 'notes.txt', link);
    assert.equal(await run(), 'reply sent.');
    assert.deepEqual(events, ['hi', 'confirmed', link, { files: [{ attachment: Buffer.from('abc'), name: 'notes.txt' }] }, ['log', 'hi', 'file', link]]);
});

test('follow-up alone replies to the original', async () => {
    const { run, events } = setup(' ', null, undefined, 'hi');
    await run();
    assert.deepEqual(events, ['hi', 'confirmed', ['log', 'hi', undefined]]);
});

test('sensitive follow-up blocks the whole reply', async () => {
    const { run, events } = setup('hi', null, undefined, 'fake-secret');
    assert.equal(await run(), 'reply blocked.');
    assert.deepEqual(events, []);
});

test('failed follow-up skips attachment and logs only the original reply', async () => {
    const { run, events, i, record } = setup('hi', 'abc', undefined, 'second');
    i.channel.send = async payload => { record(payload); throw new Error(); };
    assert.match(await run(), /attachment skipped/);
    assert.deepEqual(events, ['hi', 'confirmed', 'second', ['log', 'hi', undefined]]);
});

test('file alone replies to the original message', async () => {
    const { run, events } = setup('', 'abc');
    await run();
    assert.deepEqual(events, [{ files: [{ attachment: Buffer.from('abc'), name: 'notes.txt' }] }, 'confirmed', ['log', '', 'reply']]);
});

test('text goes first and the upload follows confirmation', async () => {
    const { run, events } = setup('hello', 'abc', 'cat.gif');
    await run();
    assert.deepEqual(events, ['hello', 'confirmed', { files: [{ attachment: Buffer.from('abc'), name: 'cat.gif' }] }, ['log', 'hello', 'file']]);
});

test('empty, oversized, restricted and sensitive replies send nothing', async () => {
    const restricted = setup('hello', 'abc');
    restricted.i.memberPermissions = new PermissionsBitField();
    const oversized = setup('hello', 'abc');
    oversized.i.attachmentSizeLimit = 2;
    for (const mock of [setup(' '), restricted, oversized, setup('fake-secret'), setup('hello', 'fake-secret'), setup('hello', 'abc', 'fake-secret.txt')]) {
        await mock.run();
        assert.deepEqual(mock.events, []);
    }
});

test('reports a failed second send', async () => {
    const { run, events, i } = setup('hello', 'abc');
    i.channel.send = async () => { throw new Error(); };
    assert.equal(await run(), 'message sent. attachment failed.');
    assert.deepEqual(events, ['hello', 'confirmed', ['log', 'hello', undefined]]);
});

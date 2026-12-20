const test = require('node:test');
const assert = require('node:assert/strict');
const { createOutboundGuard } = require('../outbound-guard');

const token = 'synthetic.discord.credential';
const uri = 'mongodb://example.invalid/local';
const key = 'synthetic-service-key';
const check = createOutboundGuard({
    DISCORD_TOKEN: 'Bot ' + token,
    MONGODB_URI: uri,
    SUPABASE_SERVICE_KEY: key
});

test('blocks secrets in Discord messages, edits, callbacks and reasons without echoing them', () => {
    for (const request of [
        { body: { content: 'debug ' + token } },
        { body: { embeds: [{ fields: [{ value: uri }] }] } },
        { body: { type: 4, data: { components: [{ content: key }] } } },
        { body: { toJSON: () => ({ content: token }) } },
        { reason: token }
    ]) assert.throws(() => check(request), { message: 'blocked sensitive outbound data' });
});

test('checks names and bytes of every attachment', () => {
    for (const file of [
        { name: token + '.txt' },
        { data: Buffer.from('log ' + key) },
        { data: new Uint8Array(Buffer.from(token)) }
    ]) assert.throws(() => check({ files: [{ data: 'ok' }, file] }), /blocked sensitive/);
});

test('allows normal authentication and literal variable names', () => {
    check({ headers: { Authorization: 'Bot ' + token }, body: { content: 'process.env.DISCORD_TOKEN' } });
    check({ files: [{ name: 'ok.txt', data: Buffer.from(token + 'ok').subarray(token.length) }] });
    check({});
});

const test = require('node:test');
const assert = require('node:assert/strict');
const { PermissionFlagsBits, PermissionsBitField } = require('discord.js');
const { relayCommand } = require('../relay-command');

function setup(content = '!ban pichan', prefix = '!') {
    const user = { id: '7', bot: false };
    const member = { id: user.id, permissions: new PermissionsBitField(PermissionFlagsBits.Administrator) };
    const guild = { id: '1', members: { fetch: async ({ user, force }) => {
        assert.equal(user, member.id);
        assert.equal(force, true);
        return member;
    } } };
    const channel = { id: '2' };
    const sent = {
        author: { id: '3', bot: true }, channel, guildId: guild.id, channelId: channel.id, id: '4', content,
        reply: async function (payload) { assert.equal(this, sent); return payload; }
    };
    const interaction = {
        guild, guildId: guild.id, user, memberPermissions: member.permissions,
        options: { getChannel: () => channel },
        sourceMessage: { guildId: guild.id, author: user, content: prefix + 'sendmessage <#2> ' + content }
    };
    const calls = [];
    const aliases = new Map();
    const run = () => relayCommand({
        content, sent, interaction, botId: '3', commands: { ban: 'ban', ping: 'ping', say: 'sendmessage', sendmessage: 'sendmessage' },
        getPrefix: async () => prefix, getAliases: async () => aliases, dispatch: (msg, prefix) => calls.push({ msg, prefix })
    });
    return { run, sent, member, interaction, calls, aliases };
}

test('sm relays a literal command once only when configured as a direct sendmessage alias', async () => {
    const { run, sent, interaction, calls, aliases } = setup('!ban 1264872781393301557 reason');
    interaction.sourceMessage.content = `!sm <#2> ${sent.content}`;
    for (const template of ['ping', 'sendmessage $1 $*', 'sendmessage']) {
        aliases.set('sm', template);
        await run();
        assert.equal(calls.length, template === 'sendmessage' ? 1 : 0);
    }
    assert.equal(calls[0].msg.content, sent.content);
    assert.equal(calls[0].msg.author, interaction.user);
});

test('sm without explicit channel relays only in the same channel', async () => {
    const { run, sent, interaction, calls, aliases } = setup('!ban 1264872781393301557 reason');
    aliases.set('sm', 'sendmessage');
    interaction.sourceMessage.channelId = sent.channelId;
    interaction.sourceMessage.content = `!sm ${sent.content}`;
    await run();
    assert.equal(calls.length, 1);
    interaction.sourceMessage.channelId = '9';
    await run();
    assert.equal(calls.length, 1);
});

test('keeps confirmation and moderation identity with the administrator', async () => {
    const { run, sent, member, interaction, calls } = setup();
    await run();
    assert.equal(calls.length, 1);
    const { msg } = calls[0];
    assert.equal(msg.member, member);
    assert.equal(msg.author, interaction.user);
    assert.equal(msg.channel, sent.channel);
    assert.equal(msg.content, '!ban pichan');
    assert.equal(await msg.reply('confirm'), 'confirm');
    assert.equal(sent.author.bot, true);
});

test('slash and say use the configured prefix', async () => {
    for (const source of [undefined, '??say 2 ??ping']) {
        const { run, interaction, calls } = setup('??ping', '??');
        if (source) interaction.sourceMessage.content = source;
        else delete interaction.sourceMessage;
        await run();
        assert.equal(calls[0].prefix, '??');
    }
});

test('staff replies preserve the original target only for verified administrators', async () => {
    for (const change of ['none', 'target', 'channel', 'permission']) {
        const { run, sent, interaction, calls } = setup('!ban spam');
        delete interaction.sourceMessage;
        delete interaction.options;
        interaction.customId = 'reply_modal:81';
        interaction.channelId = change === 'channel' ? '9' : sent.channelId;
        sent.reference = { messageId: change === 'target' ? '82' : '81' };
        if (change === 'permission') interaction.memberPermissions = new PermissionsBitField(PermissionFlagsBits.ManageMessages);
        await run();
        assert.equal(calls.length, change === 'none' ? 1 : 0);
        if (calls.length) {
            assert.equal(calls[0].msg.reference.messageId, '81');
            assert.equal(calls[0].msg.author, interaction.user);
        }
    }
});

test('nested relays, typos, custom aliases, quotes and ordinary messages stay inert', async () => {
    for (const content of ['!say <#2> !ban pichan', '!SENDMESSAGE 2 !ping', '!baan pichan', '!custom', 'hello', '`!ban pichan`']) {
        const { run, calls } = setup(content);
        await run();
        assert.equal(calls.length, 0);
    }
});

test('refuses mismatched sources, changed payloads and missing or revoked permissions', async () => {
    for (const change of [
        o => o.interaction.memberPermissions = new PermissionsBitField(),
        o => o.member.permissions = new PermissionsBitField(),
        o => o.sent.author.id = '5',
        o => o.sent.guildId = '5',
        o => o.sent.channelId = '5',
        o => o.sent.webhookId = '5',
        o => o.sent.content = '!ban other',
        o => o.interaction.sourceMessage.content = '!custom',
        o => o.interaction.user.bot = true
    ]) {
        const o = setup();
        change(o);
        await o.run();
        assert.equal(o.calls.length, 0);
    }
});

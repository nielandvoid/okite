const test = require('node:test');
const assert = require('node:assert/strict');
const { banLogRef, updateBanLog } = require('../ban-log');

function fixture(message) {
    const edits = [];
    const rest = {
        get: async () => structuredClone(message),
        patch: async (route, { body }) => {
            edits.push({ route, body });
            Object.assign(message, body);
        }
    };
    const guild = { client: { user: { id: '1' }, rest }, channels: { cache: new Map(), fetch: async id => ({ id }) } };
    return { guild, edits };
}

test('archive decisions follow the original moderation log and preserve the thumbnail, controls and timestamp', async () => {
    const ref = await banLogRef(Promise.resolve({ channelId: '23', id: '45' }));
    const [, channel, id] = ref.split(':');
    const section = {
        type: 9, components: [{ type: 10, content: '> User: <@6>\n> Messages: retained\n> Mode: normal' }],
        accessory: { type: 11, media: { attachment_id: '7', url: 'https://cdn.discordapp.com/attachments/23/7/avatar.png?x=1' } }
    };
    const tail = [{ type: 10, content: 'Reason\n```\n> Messages: spam\n```' }, { type: 10, content: '-# <t:123:f>' }, { type: 1, components: [] }];
    const { guild, edits } = fixture({ author: { id: '1' }, components: [{ type: 17, components: [section, ...tail] }] });
    await updateBanLog(guild, channel, id, 'archived');
    assert.equal(edits[0].route, '/channels/23/messages/45');
    const { components, attachments } = edits[0].body;
    assert.deepEqual(attachments, [{ id: '7', filename: 'avatar.png' }]);
    assert.equal(components[0].components[0].components[0].content, '> User: <@6>\n> Messages: retained\n> Attachments: archived\n> Mode: normal');
    assert.deepEqual(components[0].components.slice(1), tail);
});

test('embed fallback replaces the decision rather than duplicating it', async () => {
    const { guild, edits } = fixture({ author: { id: '1' }, components: [], embeds: [{ description: '> **Messages:** retained\n\n**Reason**\nspam' }] });
    await updateBanLog(guild, '23', '45', 'archived');
    await updateBanLog(guild, '23', '45', 'erased');
    assert.equal(edits[1].body.embeds[0].description, '> **Messages:** retained\n> **Attachments:** erased\n\n**Reason**\nspam');
});

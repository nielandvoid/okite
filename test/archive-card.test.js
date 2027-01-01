const test = require('node:test');
const assert = require('node:assert/strict');
const { archiveCard, archiveEdit, archivePromptPing } = require('../archive-card');

const data = {
    title: 'Ban Transcript: Infraction #306', facts: '> User: <@123>', avatar: 'https://example.com/avatar.png',
    transcript: 'ban-306-123.txt', heading: 'Attachments: 2 files', deadline: 1797987786,
    files: [{ name: 'SPOILER_graph.png', image: true }, { name: 'SPOILER_notes.txt', image: false }]
};
const message = { attachments: [data.transcript, ...data.files.map(f => f.name)].map((name, i) => ({ name, id: String(100 + i) })) };

test('the decision is inside the transcript card and previews are spoilered', () => {
    const card = archiveCard(data, 'pending').toJSON();
    assert.equal(card.accent_color, undefined);
    assert.equal(card.components.find(c => c.type === 12).items[0].spoiler, true);
    assert.match(card.components.at(-3).content, /^-# ⓘ Do \*\*NOT\*\* archive .*hotline\. Unarchived files will be erased <t:1797987786:R>\.$/);
    assert.equal(card.components.at(-2).content, 'Archive attachments?');
    assert.deepEqual(card.components.at(-1).components.map(b => b.custom_id), ['ban_save:pending', 'ban_skip:pending']);
});

test('erase removes evidence from Discord while retaining the transcript and decision', () => {
    const edit = archiveEdit(message, data, { keep: false, label: 'Attachments erased after 24 hours' });
    assert.deepEqual(edit.attachments, [{ id: '100', filename: data.transcript }]);
    const card = JSON.stringify(edit.components);
    assert.match(card, /ban-306-123\.txt/);
    assert.match(card, /Attachments erased after 24 hours/);
    assert.doesNotMatch(card, /graph|notes|ban_save|ban_skip/);
});

test('archive keeps copied files and replaces temporary preview links', () => {
    const edit = archiveEdit(message, data, { keep: true, label: 'Attachments archived' });
    assert.equal(edit.attachments.length, 3);
    assert.match(JSON.stringify(edit.components), /attachment:\/\/SPOILER_graph\.png/);
    assert.doesNotMatch(JSON.stringify(edit.components), /ban_save|ban_skip/);
    assert.throws(() => archiveEdit({ attachments: [] }, data, { keep: false }), /Missing ban transcript/);
});

test('Discord V2 may return files only inside the container', () => {
    const card = { components: [
        { name: data.transcript, file: { attachment_id: '100' } },
        { items: [{ media: { attachment_id: '101', url: 'https://cdn.discordapp.com/attachments/1/101/SPOILER_graph.png?x=1' } }] },
        { name: 'SPOILER_notes.txt', file: { attachment_id: '102' } }
    ] };
    const received = { attachments: new Map(), components: [{ toJSON: () => card }] };
    for (const keep of [true, false]) {
        const decision = { keep, label: 'Decision' };
        assert.deepEqual(archiveEdit(received, data, decision).attachments, archiveEdit(message, data, decision).attachments);
    }
});

test('archiveEdit keeps the original modrole in the mention allowlist', () => {
    const card = { type: 17, components: [{ name: data.transcript, file: { attachment_id: '100' } }] };
    const received = {
        attachments: new Map(),
        components: [
            { toJSON: () => ({ type: 10, content: '<@&999888777>' }) },
            { toJSON: () => card }
        ]
    };
    for (const keep of [true, false]) {
        const edit = archiveEdit(received, data, { keep, label: 'Decision' });
        assert.equal(edit.components.length, 2);
        assert.equal(edit.components[0].toJSON().type, 10);
        assert.equal(edit.components[0].toJSON().content, '<@&999888777>');
        assert.deepEqual(edit.allowedMentions, { parse: [], roles: ['999888777'] });
    }
});

test('archive prompt edits do not enable mentions from the card body or decision', () => {
    const ping = archivePromptPing({ content: '<@&999888777>\n<@&333222111>' });
    assert.equal(ping.content, '<@&999888777>\n');
    assert.deepEqual(ping.allowedMentions, { parse: [], roles: ['999888777'] });
    assert.deepEqual(archivePromptPing({ components: [{ type: 17, components: [{ type: 10, content: '<@&333222111>' }] }] }).allowedMentions, { parse: [] });
});

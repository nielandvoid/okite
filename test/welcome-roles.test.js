'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { MessageFlags } = require('discord.js');
const {
    ordinal,
    parseHexColor,
    safeUrl,
    renderTemplate,
    resolveThumbnailUrl,
    createWelcomeBannerStore,
    buildWelcomeModal,
    buildWelcomePayload,
    exportWelcomeConfig,
    importWelcomeConfig
} = require('../welcome');
const {
    parseEmojiInput,
    isAssignableRole,
    buildPanelPayload,
    handleReactionRoleInteraction
} = require('../reaction-roles');

test('ordinal formats suffixes and commas accurately', () => {
    assert.equal(ordinal(1), '1st');
    assert.equal(ordinal(2), '2nd');
    assert.equal(ordinal(3), '3rd');
    assert.equal(ordinal(4), '4th');
    assert.equal(ordinal(11), '11th');
    assert.equal(ordinal(12), '12th');
    assert.equal(ordinal(13), '13th');
    assert.equal(ordinal(21), '21st');
    assert.equal(ordinal(6996), '6,996th');
});

test('parseHexColor and safeUrl validate input strictly', () => {
    assert.equal(parseHexColor('#5865f2'), 0x5865f2);
    assert.equal(parseHexColor('ff00aa'), 0xff00aa);
    assert.equal(parseHexColor('nope'), null);
    assert.equal(safeUrl('https://reddit.com/r/JEE'), 'https://reddit.com/r/JEE');
    assert.equal(safeUrl('javascript:alert(1)'), null);
    assert.equal(safeUrl('not-a-url'), null);
});

test('renderTemplate substitutes all supported placeholders', () => {
    const out = renderTemplate('{user} {username} {display} {server} {count} {ordinal} {rules}', {
        userId: '123',
        username: 'viv',
        display: 'Vivid',
        server: 'r/JEE',
        count: 6996,
        rulesChannelId: '456'
    });
    assert.equal(out, '<@123> viv Vivid r/JEE 6,996 6,996th <#456>');
});

test('buildWelcomePayload renders Opsis-style author row, separator, markdown body, optional thumbnail, footer, banner, and multi-row buttons', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'okite-wb-'));
    try {
        const store = createWelcomeBannerStore({ dataDir: dir });
        const saved = store.save('123456', Buffer.from([1, 2, 3, 4]), '.png');
        const banner = store.resolve('123456', saved.name);
        const guild = { name: 'r/JEE', memberCount: 6999, iconURL: () => 'https://cdn.discordapp.com/icons/1/a.png' };
        const member = {
            id: '999',
            displayName: 'Vivid',
            user: { id: '999', username: 'viv', createdTimestamp: 1700000000000 },
            displayAvatarURL: () => 'https://cdn.discordapp.com/avatars/999/abc.png'
        };
        assert.equal(resolveThumbnailUrl('none', guild, member), null);
        assert.equal(resolveThumbnailUrl('avatar', guild, member), 'https://cdn.discordapp.com/avatars/999/abc.png');
        assert.equal(resolveThumbnailUrl('servericon', guild, member), 'https://cdn.discordapp.com/icons/1/a.png');
        assert.equal(resolveThumbnailUrl('https://example.com/x.png', guild, member), 'https://example.com/x.png');

        const buttons = Array.from({ length: 7 }, (_, i) => ({ label: `Btn ${i + 1}`, url: `https://example.com/${i}` }));
        const payload = buildWelcomePayload(guild, member, {
            welcomeAuthor: '{display}',
            welcomeAuthorIcon: 'avatar',
            welcomeBody: 'welcome {user}; check **{rules}**',
            welcomeThumbnail: 'none',
            welcomeRulesChannelId: '111',
            welcomeFooterEnabled: true,
            welcomeFooterIcon: true,
            welcomePing: true,
            welcomeShowMeta: true,
            welcomeButtons: buttons
        }, { banner, authorEmoji: '<:av_999:111111>', footerEmoji: '<:sv_1:222222>', inviteCode: 'abc' });

        assert.equal(payload.flags, MessageFlags.IsComponentsV2);
        assert.deepEqual(payload.allowedMentions, { users: ['999'] });
        assert.equal(payload.files.length, 1);
        assert.equal(payload.components.length, 4);
        const cardJson = payload.components[1].toJSON();
        assert.equal(cardJson.accent_color, undefined);
        assert.equal(cardJson.components[0].type, 10);
        assert.match(cardJson.components[0].content, /<:av_999:111111>/);
        assert.equal(cardJson.components[1].type, 14);
        assert.equal(cardJson.components[2].type, 10);
        assert.match(cardJson.components[2].content, /check \*\*<#111>\*\*/);
        const lastText = cardJson.components.at(-1).content;
        assert.match(lastText, /<:sv_1:222222>/);
        assert.match(lastText, /6,999th member/);

        const withThumb = buildWelcomePayload(guild, member, {
            welcomeThumbnail: 'servericon',
            welcomeFooterEnabled: false,
            welcomeColor: 0x5865f2,
            welcomePing: false
        });
        assert.deepEqual(withThumb.allowedMentions, { parse: [] });
        assert.equal(withThumb.components[0].toJSON().accent_color, 0x5865f2);
        assert.equal(withThumb.components[0].toJSON().components[2].type, 9);
        assert.doesNotMatch(JSON.stringify(withThumb.components[0].toJSON()), /6,999th member/);

        const modal = buildWelcomeModal({ welcomeAuthor: '{username}', welcomeBody: '**hi**', welcomeColor: 0x112233 });
        assert.equal(modal.toJSON().custom_id, 'wl:modal');
        assert.equal(modal.toJSON().components.length, 5);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('welcome title weight and leading blank lines work with or without a thumbnail', () => {
    const body = '\nhey {user}\n\nwelcome in';
    const cfg = { welcomeTitle: 'Welcome!', welcomeBody: body, welcomeAuthor: '', welcomeFooterEnabled: false, welcomePing: false };
    const member = { id: '999', user: { username: 'viv' } };
    const expected = '\n\u2800\nhey <@999>\n\nwelcome in';
    const cases = [[undefined, '### Welcome!'], ['plain', 'Welcome!'], ['bold', '**Welcome!**'], ['small', '### Welcome!'], ['medium', '## Welcome!'], ['large', '# Welcome!']];
    for (const [weight, title] of cases) {
        for (const thumbnailUrl of [null, 'https://example.com/icon.png']) {
            const payload = buildWelcomePayload({}, member, { ...cfg, welcomeTitleWeight: weight }, { thumbnailUrl });
            const [block] = payload.components[0].toJSON().components;
            assert.equal((thumbnailUrl ? block.components[0] : block).content, title + expected);
        }
    }
    const modal = buildWelcomeModal({ ...cfg, welcomeTitleWeight: 'bold', welcomeTitleGap: true }).toJSON();
    assert.equal(modal.components.find(row => row.component.custom_id === 'body').component.value, body);
    const style = modal.components.find(row => row.component.custom_id === 'title-style').component;
    assert.equal(style.options.length, 10);
    assert.deepEqual(style.options.filter(option => option.default).map(option => option.value), ['bold-gap']);
    for (const welcomeBody of [body, body.trimStart()]) {
        const payload = buildWelcomePayload({}, member, { ...cfg, welcomeBody, welcomeTitleGap: true });
        assert.equal(payload.components[0].toJSON().components[0].content, '### Welcome!' + expected);
    }
    const withoutTitle = buildWelcomePayload({}, member, { ...cfg, welcomeTitle: '', welcomeBody: body.trimStart(), welcomeTitleGap: true });
    assert.equal(withoutTitle.components[0].toJSON().components[0].content, 'hey <@999>\n\nwelcome in');
});

test('welcome config carries portable settings and rejects server-specific fields', () => {
    const body = '\nhey {user}\n\nwelcome in';
    const exported = exportWelcomeConfig({
        welcomeTitle: 'Welcome!', welcomeTitleWeight: 'bold', welcomeTitleGap: true, welcomeBody: body,
        welcomeButtons: [{ label: 'Read more', url: 'https://example.com/', extra: 'ignored' }],
        welcomeChannelId: '123', welcomeRulesChannelId: '456', welcomeBannerFile: '789.png', welcomeEnabled: true
    });
    const imported = importWelcomeConfig(exported);
    assert.equal(imported.welcomeBody, body);
    assert.equal(imported.welcomeTitleWeight, 'bold');
    assert.equal(imported.welcomeTitleGap, true);
    assert.deepEqual(imported.welcomeButtons, [{ label: 'Read more', url: 'https://example.com/' }]);
    for (const key of ['welcomeChannelId', 'welcomeRulesChannelId', 'welcomeBannerFile', 'welcomeEnabled']) {
        assert.equal(Object.hasOwn(imported, key), false);
        assert.throws(() => importWelcomeConfig(JSON.stringify({ version: 1, settings: { [key]: '123' } })));
    }
    assert.throws(() => importWelcomeConfig('{"version":1,"settings":{"__proto__":{}}}'));
    assert.throws(() => importWelcomeConfig('{"version":1,"settings":{"welcomeButtons":[{"label":"x","url":"file:///tmp/x"}]}}'));
    assert.throws(() => importWelcomeConfig('{"version":2,"settings":{"welcomeTitle":"New"}}'));
});

test('parseEmojiInput and isAssignableRole enforce safety checks', () => {
    const guild = {
        id: '1',
        members: { me: { roles: { highest: { position: 10 } } } },
        emojis: { cache: [{ name: 'star', id: '123456789012345678', animated: false, available: true }] }
    };
    assert.deepEqual(parseEmojiInput('🔥', guild), { name: '🔥' });
    assert.deepEqual(parseEmojiInput('<a:spin:123456789012345678>', guild), { animated: true, name: 'spin', id: '123456789012345678' });
    assert.deepEqual(parseEmojiInput(':star:', guild), { animated: false, name: 'star', id: '123456789012345678' });
    assert.equal(parseEmojiInput('not-an-emoji', guild), null);

    assert.equal(isAssignableRole({ id: '1', position: 1, managed: false }, guild).ok, false);
    assert.equal(isAssignableRole({ id: '2', position: 1, managed: true }, guild).ok, false);
    assert.equal(isAssignableRole({ id: '3', position: 10, managed: false }, guild).ok, false);
    assert.equal(isAssignableRole({ id: '4', position: 5, managed: false }, guild).ok, true);
});

test('buildPanelPayload builds both button and select containers', () => {
    const guild = {
        roles: { cache: new Map([['100', { name: 'Math' }], ['200', { name: 'Physics' }]]) }
    };
    const base = {
        panelId: 'abc123',
        title: 'Pick subjects',
        body: 'choose roles',
        footer: 'toggle anytime',
        color: 0x00ff00,
        mode: 'buttons',
        multi: true,
        entries: [
            { roleId: '100', label: 'Math', emoji: '📐', style: 'primary' },
            { roleId: '200', description: 'mechanics + EM', style: 'secondary' }
        ]
    };
    const btnPayload = buildPanelPayload(base, guild);
    assert.equal(btnPayload.flags, MessageFlags.IsComponentsV2);
    assert.equal(btnPayload.components.length, 2);
    assert.match(JSON.stringify(btnPayload.components[1].toJSON()), /rr:btn:abc123:100/);

    const selPayload = buildPanelPayload({ ...base, mode: 'select', multi: false }, guild);
    const selJson = JSON.stringify(selPayload.components[1].toJSON());
    assert.match(selJson, /rr:sel:abc123/);
    assert.match(selJson, /mechanics \+ EM/);
    assert.equal(selPayload.components[1].components[0].data.max_values, 1);
});

test('handleReactionRoleInteraction toggles buttons, enforces exclusive mode, and diffs select menus', async () => {
    const roles = new Map([
        ['100', { id: '100', position: 2, managed: false }],
        ['200', { id: '200', position: 2, managed: false }]
    ]);
    const held = new Set(['100']);
    const member = {
        roles: {
            cache: { has: (id) => held.has(id) },
            add: async (id) => { held.add(id); },
            remove: async (id) => { held.delete(id); }
        }
    };
    const panel = {
        guildId: '1',
        panelId: 'abc123',
        multi: false,
        entries: [{ roleId: '100' }, { roleId: '200' }]
    };
    const Model = { findOne: () => ({ lean: async () => panel }) };
    const guild = { id: '1', members: { me: { roles: { highest: { position: 10 } } } }, roles: { cache: roles, fetch: async (id) => roles.get(id) } };

    let lastReply = null;
    await handleReactionRoleInteraction({
        guildId: '1',
        guild,
        member,
        customId: 'rr:btn:abc123:200',
        isButton: () => true,
        isStringSelectMenu: () => false,
        reply: async (p) => { lastReply = p.content; }
    }, Model);
    assert.deepEqual([...held], ['200']);
    assert.match(lastReply, /switched to <@&200>/);

    await handleReactionRoleInteraction({
        guildId: '1',
        guild,
        member,
        customId: 'rr:btn:abc123:999',
        isButton: () => true,
        isStringSelectMenu: () => false,
        reply: async (p) => { lastReply = p.content; }
    }, Model);
    assert.match(lastReply, /not part of this panel/);

    panel.multi = true;
    await handleReactionRoleInteraction({
        guildId: '1',
        guild,
        member,
        customId: 'rr:sel:abc123',
        values: ['100', '999'],
        isButton: () => false,
        isStringSelectMenu: () => true,
        reply: async (p) => { lastReply = p.content; }
    }, Model);
    assert.deepEqual([...held], ['100']);
    assert.match(lastReply, /added: <@&100>; removed: <@&200>/);
});

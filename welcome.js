'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {
    ActionRowBuilder,
    AttachmentBuilder,
    ButtonBuilder,
    ButtonStyle,
    ContainerBuilder,
    LabelBuilder,
    MediaGalleryBuilder,
    MediaGalleryItemBuilder,
    MessageFlags,
    ModalBuilder,
    SectionBuilder,
    SeparatorBuilder,
    SeparatorSpacingSize,
    StringSelectMenuBuilder,
    TextDisplayBuilder,
    TextInputBuilder,
    TextInputStyle,
    ThumbnailBuilder
} = require('discord.js');
const { ALLOWED_EXTS, MAX_BANNER_BYTES, bannerExtFromAttachment } = require('./security-banner');

const TITLE_HEADINGS = { small: '### ', medium: '## ', large: '# ' };
const MAX_WELCOME_CONFIG_BYTES = 128 * 1024;

function ordinal(n) {
    const num = Math.max(0, Math.floor(Number(n) || 0));
    const mod100 = num % 100;
    const mod10 = num % 10;
    const suffix = (mod100 >= 11 && mod100 <= 13) ? 'th'
        : mod10 === 1 ? 'st'
            : mod10 === 2 ? 'nd'
                : mod10 === 3 ? 'rd'
                    : 'th';
    return `${num.toLocaleString('en-US')}${suffix}`;
}

function parseHexColor(input) {
    if (!input) return null;
    const m = String(input).trim().match(/^#?([0-9a-f]{6})$/i);
    return m ? parseInt(m[1], 16) : null;
}

function safeUrl(input) {
    try {
        const u = new URL(String(input).trim());
        return ['http:', 'https:'].includes(u.protocol) ? u.href : null;
    } catch {
        return null;
    }
}

const optionalText = (limit) => (value) => value === null || (typeof value === 'string' && value.length <= limit);
const boolean = (value) => typeof value === 'boolean';
const portableUrl = (value) => typeof value === 'string' && value.length <= 2000 && safeUrl(value) !== null;
const imageSource = (...modes) => (value) => typeof value === 'string' && (modes.includes(value.toLowerCase()) || portableUrl(value));
const assetModes = ['avatar', '{avatar}', 'servericon', '{servericon}', 'none'];
const portableFields = {
    welcomeAuthor: [null, optionalText(200)],
    welcomeAuthorIcon: ['avatar', imageSource(...assetModes)],
    welcomeTitle: [null, optionalText(200)],
    welcomeTitleWeight: ['small', (value) => value === 'plain' || value === 'bold' || (typeof value === 'string' && Object.hasOwn(TITLE_HEADINGS, value))],
    welcomeTitleGap: [false, boolean],
    welcomeBody: [null, optionalText(2000)],
    welcomeThumbnail: ['none', imageSource(...assetModes)],
    welcomeFooter: [null, optionalText(200)],
    welcomeFooterEnabled: [true, boolean],
    welcomeFooterIcon: [true, boolean],
    welcomeColor: [null, (value) => value === null || (Number.isInteger(value) && value >= 0 && value <= 0xffffff)],
    welcomePing: [true, boolean],
    welcomeShowMeta: [false, boolean],
    welcomeButtons: [[], (value) => Array.isArray(value) && value.length <= 25 && value.every(
        (button) => typeof button?.label === 'string' && button.label.trim() && button.label.length <= 80 && portableUrl(button.url)
    )]
};

function exportWelcomeConfig(cfg) {
    const settings = Object.fromEntries(Object.entries(portableFields).map(([key, [fallback]]) => [key, cfg[key] ?? fallback]));
    settings.welcomeButtons = settings.welcomeButtons.map(({ label, url }) => ({ label, url }));
    return JSON.stringify({ version: 1, settings }, null, 2) + '\n';
}

function importWelcomeConfig(text) {
    const { version, settings } = JSON.parse(text) ?? {};
    if (version !== 1 || !settings || typeof settings !== 'object' || Array.isArray(settings) || !Object.keys(settings).length) {
        throw new Error('invalid welcome config');
    }
    const patch = {};
    for (const [key, value] of Object.entries(settings)) {
        if (!Object.hasOwn(portableFields, key) || !portableFields[key][1](value)) throw new Error('invalid welcome setting');
        patch[key] = key === 'welcomeButtons' ? value.map(({ label, url }) => ({ label, url })) : value;
    }
    return patch;
}

function renderTemplate(template, ctx) {
    if (!template) return '';
    return String(template).replace(/\{(user|username|display|author|authoravatar|server|count|ordinal|rules)\}/gi, (match, rawKey) => {
        const key = rawKey.toLowerCase();
        if (key === 'user') return ctx.userId ? `<@${ctx.userId}>` : match;
        if (key === 'username') return ctx.username ?? '';
        if (key === 'display' || key === 'author') return ctx.display ?? ctx.username ?? '';
        if (key === 'authoravatar') return ctx.authorEmoji ?? '';
        if (key === 'server') return ctx.server ?? '';
        if (key === 'count') return Number(ctx.count || 0).toLocaleString('en-US');
        if (key === 'ordinal') return ordinal(ctx.count || 0);
        if (key === 'rules') return ctx.rulesChannelId ? `<#${ctx.rulesChannelId}>` : 'rules';
        return match;
    });
}

function resolveThumbnailUrl(setting, guild, member) {
    const mode = String(setting ?? 'none').trim();
    if (!mode || mode.toLowerCase() === 'none') return null;
    if (mode.toLowerCase() === 'avatar' || mode.toLowerCase() === '{avatar}') {
        const user = member?.user ?? member;
        return typeof member?.displayAvatarURL === 'function'
            ? member.displayAvatarURL({ size: 256, extension: 'png' })
            : typeof user?.displayAvatarURL === 'function'
                ? user.displayAvatarURL({ size: 256, extension: 'png' })
                : null;
    }
    if (mode.toLowerCase() === 'servericon' || mode.toLowerCase() === '{servericon}') {
        return typeof guild?.iconURL === 'function'
            ? guild.iconURL({ size: 256, extension: 'png' })
            : null;
    }
    return safeUrl(mode);
}

function createWelcomeBannerStore({ dataDir }) {
    const dir = path.join(dataDir, 'welcome-banners');

    function safePath(filename) {
        if (!filename || typeof filename !== 'string') return null;
        const base = path.basename(filename);
        if (!ALLOWED_EXTS.has(path.extname(base).toLowerCase())) return null;
        const full = path.resolve(dir, base);
        if (!full.startsWith(path.resolve(dir) + path.sep)) return null;
        return fs.existsSync(full) ? { full, name: base } : null;
    }

    function resolve(guildId, storedName = null) {
        if (storedName) {
            const hit = safePath(storedName);
            if (hit) {
                const ext = path.extname(hit.name).toLowerCase();
                return { path: hit.full, name: `welcome-banner${ext}`, url: `attachment://welcome-banner${ext}` };
            }
        }
        if (!guildId || !fs.existsSync(dir)) return null;
        for (const ext of ALLOWED_EXTS) {
            const hit = safePath(`${guildId}${ext}`);
            if (hit) return { path: hit.full, name: `welcome-banner${ext}`, url: `attachment://welcome-banner${ext}` };
        }
        return null;
    }

    function clear(guildId) {
        if (!guildId || !fs.existsSync(dir)) return false;
        let removed = false;
        for (const ext of ALLOWED_EXTS) {
            const full = path.join(dir, `${guildId}${ext}`);
            if (fs.existsSync(full)) {
                fs.unlinkSync(full);
                removed = true;
            }
        }
        return removed;
    }

    function save(guildId, buffer, ext) {
        if (!guildId || !/^\d+$/.test(String(guildId))) throw new Error('invalid guild id');
        if (!ALLOWED_EXTS.has(ext)) throw new Error('unsupported image format');
        if (!Buffer.isBuffer(buffer) || !buffer.length) throw new Error('empty file');
        if (buffer.length > MAX_BANNER_BYTES) throw new Error('banner too large (max 8 MB)');
        fs.mkdirSync(dir, { recursive: true });
        clear(guildId);
        const name = `${guildId}${ext}`;
        const full = path.join(dir, name);
        fs.writeFileSync(full, buffer);
        return { path: full, name };
    }

    return { dir, resolve, save, clear };
}

function buildWelcomeModal(cfg = {}) {
    const input = (id, label, value, style = TextInputStyle.Short, length = 200) =>
        new LabelBuilder().setLabel(label).setTextInputComponent(
            new TextInputBuilder().setCustomId(id).setStyle(style).setRequired(false)
                .setMaxLength(length).setValue(String(value).slice(0, length))
        );
    const weights = { plain: 'plain', bold: 'bold', small: 'small heading', medium: 'medium heading', large: 'large heading' };
    const weight = Object.hasOwn(weights, cfg.welcomeTitleWeight) ? cfg.welcomeTitleWeight : 'small';
    const selected = `${weight}${cfg.welcomeTitleGap ? '-gap' : ''}`;
    const styles = Object.entries(weights).flatMap(([value, label]) => [
        { label, value, default: selected === value },
        { label: `${label} + gap`, value: `${value}-gap`, default: selected === `${value}-gap` }
    ]);
    const titleStyle = new LabelBuilder().setLabel('title style')
        .setDescription('gap adds a blank line before the body')
        .setStringSelectMenuComponent(new StringSelectMenuBuilder().setCustomId('title-style').setRequired(true).addOptions(styles));
    const body = cfg.welcomeBody ?? (cfg.welcomeRulesChannelId ? 'hey {user}; check {rules}' : 'hey {user}; welcome in');
    return new ModalBuilder().setCustomId('wl:modal').setTitle('customize welcome card').addLabelComponents(
        input('author', 'author ({display}, {username}, or none)', cfg.welcomeAuthor ?? '{display}'),
        input('title', 'title (none to hide)', cfg.welcomeTitle ?? ''),
        titleStyle,
        input('body', 'body (markdown supported)', body, TextInputStyle.Paragraph, 2000),
        input('footer', 'footer ({ordinal} member; none to hide)', cfg.welcomeFooter ?? '{ordinal} member')
    );
}

function buildWelcomePayload(guild, member, cfg, { banner = null, inviteCode = null, authorEmoji = '', footerEmoji = '', thumbnailUrl } = {}) {
    const user = member.user ?? member;
    const display = member.displayName ?? user.globalName ?? user.username ?? 'member';
    const username = user.username ?? display;
    const count = guild.memberCount ?? 0;
    const ctx = {
        userId: member.id ?? user.id,
        username,
        display,
        authorEmoji: authorEmoji || '',
        server: guild.name ?? 'server',
        count,
        rulesChannelId: cfg?.welcomeRulesChannelId ?? null
    };

    const rawAuthor = cfg?.welcomeAuthor;
    const authorTemplate = rawAuthor === '' ? '' : (rawAuthor ?? '{display}');
    const authorText = authorTemplate ? renderTemplate(authorTemplate, ctx).trim().slice(0, 256) : '';
    const hasAuthorEmoji = Boolean(authorEmoji) && String(cfg?.welcomeAuthorIcon ?? 'avatar').toLowerCase() !== 'none';
    const authorLine = [hasAuthorEmoji && !/\{authoravatar\}/i.test(authorTemplate) ? authorEmoji : '', authorText].filter(Boolean).join('\u00a0\u00a0').trim();

    const title = cfg?.welcomeTitle ? renderTemplate(cfg.welcomeTitle, ctx).trim().slice(0, 256) : '';
    const weight = cfg?.welcomeTitleWeight ?? 'small';
    const heading = Object.hasOwn(TITLE_HEADINGS, weight) ? TITLE_HEADINGS[weight] : '';
    const titleLine = weight === 'bold' ? `**${title}**` : `${heading}${title}`;
    const defaultBody = cfg?.welcomeRulesChannelId
        ? 'hey {user}; check {rules}'
        : 'hey {user}; welcome in';
    const renderedBody = renderTemplate(cfg?.welcomeBody || defaultBody, ctx).slice(0, 3000).replace(/\r\n?/g, '\n');
    const leading = /^(?:[ \t]*\n)+/.exec(renderedBody)?.[0] ?? '';
    const gap = leading || (title && cfg?.welcomeTitleGap && renderedBody ? '\n' : '');
    const body = gap.replace(/[ \t]*\n/g, '\u2800\n') + renderedBody.slice(leading.length);
    const bodyBlock = [title ? titleLine : '', body].filter(Boolean).join('\n');

    const thumb = thumbnailUrl !== undefined ? thumbnailUrl : resolveThumbnailUrl(cfg?.welcomeThumbnail ?? 'none', guild, member);

    const card = new ContainerBuilder();
    if (typeof cfg?.welcomeColor === 'number') card.setAccentColor(cfg.welcomeColor);

    if (authorLine) {
        card.addTextDisplayComponents(new TextDisplayBuilder().setContent(authorLine));
        card.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
    }

    if (bodyBlock) {
        if (thumb) {
            card.addSectionComponents(
                new SectionBuilder()
                    .addTextDisplayComponents(new TextDisplayBuilder().setContent(bodyBlock))
                    .setThumbnailAccessory(new ThumbnailBuilder().setURL(thumb))
            );
        } else {
            card.addTextDisplayComponents(new TextDisplayBuilder().setContent(bodyBlock));
        }
    }

    const files = [];
    if (bodyBlock && ((banner?.url && banner?.path) || cfg?.welcomeShowMeta)) {
        card.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
    }
    if (banner?.url && banner?.path) {
        card.addMediaGalleryComponents(
            new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(banner.url))
        );
        files.push(new AttachmentBuilder(banner.path, { name: banner.name }));
    }

    if (cfg?.welcomeShowMeta) {
        const metaParts = [];
        if (user.createdTimestamp) metaParts.push(`account created <t:${Math.floor(user.createdTimestamp / 1000)}:R>`);
        if (inviteCode) metaParts.push(`invite \`${inviteCode}\``);
        if (metaParts.length) {
            card.addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${metaParts.join(' / ')}`));
        }
    }

    const footerEnabled = cfg?.welcomeFooterEnabled !== false;
    const footerTemplate = cfg?.welcomeFooter === '' ? '' : (cfg?.welcomeFooter ?? '{ordinal} member');
    const footerText = footerEnabled && footerTemplate ? renderTemplate(footerTemplate, ctx).trim().slice(0, 256) : '';
    if (footerText) {
        const fIcon = cfg?.welcomeFooterIcon !== false && footerEmoji ? `${footerEmoji}\u00a0\u00a0` : '';
        card.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
        card.addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${fIcon}${footerText}`));
    }

    const buttons = Array.isArray(cfg?.welcomeButtons)
        ? cfg.welcomeButtons.filter((b) => b?.label && safeUrl(b.url)).slice(0, 25)
        : [];
    const components = [card];
    for (let i = 0; i < buttons.length; i += 5) {
        components.push(
            new ActionRowBuilder().addComponents(
                buttons.slice(i, i + 5).map((b) => new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(b.label.slice(0, 80)).setURL(safeUrl(b.url)))
            )
        );
    }

    const ping = cfg?.welcomePing !== false && ctx.userId;
    if (ping) components.unshift(new TextDisplayBuilder().setContent(`<@${ctx.userId}>`));

    return {
        flags: MessageFlags.IsComponentsV2,
        components,
        files,
        allowedMentions: ping ? { users: [ctx.userId] } : { parse: [] }
    };
}

module.exports = {
    ALLOWED_EXTS,
    MAX_BANNER_BYTES,
    bannerExtFromAttachment,
    ordinal,
    parseHexColor,
    safeUrl,
    renderTemplate,
    resolveThumbnailUrl,
    createWelcomeBannerStore,
    buildWelcomeModal,
    buildWelcomePayload,
    MAX_WELCOME_CONFIG_BYTES,
    exportWelcomeConfig,
    importWelcomeConfig
};

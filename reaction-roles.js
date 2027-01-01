'use strict';

const crypto = require('node:crypto');
const {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    ContainerBuilder,
    MessageFlags,
    SeparatorBuilder,
    SeparatorSpacingSize,
    StringSelectMenuBuilder,
    TextDisplayBuilder
} = require('discord.js');

const STYLE_MAP = {
    primary: ButtonStyle.Primary,
    secondary: ButtonStyle.Secondary,
    success: ButtonStyle.Success,
    danger: ButtonStyle.Danger
};

function makePanelId() {
    return crypto.randomBytes(3).toString('hex');
}

function parseEmojiInput(raw, guild = null) {
    const s = String(raw ?? '').trim();
    if (!s) return null;
    const custom = s.match(/^<(a)?:([a-zA-Z0-9_]{2,32}):(\d{15,22})>$/);
    if (custom) return { animated: Boolean(custom[1]), name: custom[2], id: custom[3] };
    const named = s.match(/^:([a-zA-Z0-9_]{2,32}):$/);
    if (named && guild?.emojis?.cache) {
        const hit = guild.emojis.cache.find((e) => e.name?.toLowerCase() === named[1].toLowerCase() && e.available !== false);
        if (hit) return { animated: Boolean(hit.animated), name: hit.name, id: hit.id };
    }
    if (/\p{Extended_Pictographic}/u.test(s) && s.length <= 16) return { name: s };
    return null;
}

function isAssignableRole(role, guild) {
    if (!role) return { ok: false, reason: 'role not found' };
    if (role.id === guild.id) return { ok: false, reason: 'cannot use @everyone' };
    if (role.managed) return { ok: false, reason: 'cannot assign managed role' };
    const me = guild.members?.me;
    if (me && role.position >= me.roles.highest.position) {
        return { ok: false, reason: `role <@&${role.id}> is above or equal to Okité's highest role` };
    }
    return { ok: true };
}

function formatEmojiForComponent(emojiStr, guild) {
    if (!emojiStr) return null;
    return parseEmojiInput(emojiStr, guild);
}

function buildPanelPayload(panel, guild = null) {
    const card = new ContainerBuilder();
    if (typeof panel.color === 'number') card.setAccentColor(panel.color);

    const title = panel.title?.trim();
    const body = panel.body?.trim();
    const footer = panel.footer?.trim();
    const entries = Array.isArray(panel.entries) ? panel.entries.slice(0, 25) : [];

    if (title) {
        card.addTextDisplayComponents(new TextDisplayBuilder().setContent(`### ${title.slice(0, 256)}`));
        if (body || entries.length) card.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
    }
    if (body) card.addTextDisplayComponents(new TextDisplayBuilder().setContent(body.slice(0, 3000)));
    if (!entries.length) {
        card.addTextDisplayComponents(new TextDisplayBuilder().setContent('-# no roles added yet; use `/reactionroles add`'));
    }

    if (footer) {
        card.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
        card.addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${footer.slice(0, 256)}`));
    }

    const components = [card];
    if (entries.length) {
        if (panel.mode === 'select') {
            const max = panel.multi === false ? 1 : Math.min(entries.length, Math.max(1, Number(panel.max) || entries.length));
            const menu = new StringSelectMenuBuilder()
                .setCustomId(`rr:sel:${panel.panelId}`)
                .setPlaceholder(panel.multi === false ? 'pick a role' : 'pick roles')
                .setMinValues(0)
                .setMaxValues(max)
                .addOptions(entries.map((e) => {
                    const role = guild?.roles?.cache?.get(e.roleId);
                    const opt = {
                        label: (e.label || role?.name || e.roleId).slice(0, 100),
                        value: e.roleId
                    };
                    if (e.description) opt.description = e.description.slice(0, 100);
                    const emoji = formatEmojiForComponent(e.emoji, guild);
                    if (emoji) opt.emoji = emoji;
                    return opt;
                }));
            components.push(new ActionRowBuilder().addComponents(menu));
        } else {
            for (let i = 0; i < entries.length; i += 5) {
                const row = new ActionRowBuilder();
                for (const e of entries.slice(i, i + 5)) {
                    const role = guild?.roles?.cache?.get(e.roleId);
                    const btn = new ButtonBuilder()
                        .setCustomId(`rr:btn:${panel.panelId}:${e.roleId}`)
                        .setLabel((e.label || role?.name || e.roleId).slice(0, 80))
                        .setStyle(STYLE_MAP[e.style] ?? ButtonStyle.Secondary);
                    const emoji = formatEmojiForComponent(e.emoji, guild);
                    if (emoji) btn.setEmoji(emoji);
                    row.addComponents(btn);
                }
                components.push(row);
            }
        }
    }

    return {
        flags: MessageFlags.IsComponentsV2,
        components,
        allowedMentions: { parse: [] }
    };
}

async function handleReactionRoleInteraction(interaction, ReactionRole) {
    const reply = (content) => interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
    if (!interaction.guild || !interaction.member) return reply('server only');
    const parts = String(interaction.customId || '').split(':');
    const kind = parts[1];
    const panelId = parts[2];
    const panel = await ReactionRole.findOne({ guildId: interaction.guildId, panelId }).lean();
    if (!panel) return reply('this role panel no longer exists');

    const member = interaction.member;
    const allowedIds = new Set((panel.entries ?? []).map((e) => e.roleId));
    const guild = interaction.guild;

    if (kind === 'btn' && interaction.isButton()) {
        const roleId = parts[3];
        if (!allowedIds.has(roleId)) return reply('role is not part of this panel');
        const role = guild.roles.cache.get(roleId) ?? await guild.roles.fetch(roleId).catch(() => null);
        const check = isAssignableRole(role, guild);
        if (!check.ok) return reply(check.reason);

        const has = member.roles.cache.has(roleId);
        try {
            if (has) {
                await member.roles.remove(roleId, 'reaction role');
                return reply(`removed <@&${roleId}>`);
            }
            const removed = [];
            if (panel.multi === false) {
                for (const otherId of allowedIds) {
                    if (otherId !== roleId && member.roles.cache.has(otherId)) {
                        const other = guild.roles.cache.get(otherId);
                        if (isAssignableRole(other, guild).ok) {
                            await member.roles.remove(otherId, 'reaction role (exclusive)');
                            removed.push(`<@&${otherId}>`);
                        }
                    }
                }
            }
            await member.roles.add(roleId, 'reaction role');
            return reply(removed.length ? `switched to <@&${roleId}>; removed ${removed.join(' / ')}` : `added <@&${roleId}>`);
        } catch {
            return reply('failed to update roles; check Okité permissions and role hierarchy');
        }
    }

    if (kind === 'sel' && interaction.isStringSelectMenu()) {
        const wanted = new Set(interaction.values.filter((id) => allowedIds.has(id)));
        if (panel.multi === false && wanted.size > 1) return reply('only one role can be selected');
        const added = [];
        const removed = [];
        const failed = [];
        for (const roleId of allowedIds) {
            const has = member.roles.cache.has(roleId);
            const want = wanted.has(roleId);
            if (has === want) continue;
            const role = guild.roles.cache.get(roleId) ?? await guild.roles.fetch(roleId).catch(() => null);
            if (!isAssignableRole(role, guild).ok) { failed.push(`<@&${roleId}>`); continue; }
            try {
                if (want) { await member.roles.add(roleId, 'reaction role'); added.push(`<@&${roleId}>`); }
                else { await member.roles.remove(roleId, 'reaction role'); removed.push(`<@&${roleId}>`); }
            } catch {
                failed.push(`<@&${roleId}>`);
            }
        }
        const notes = [];
        if (added.length) notes.push(`added: ${added.join(' / ')}`);
        if (removed.length) notes.push(`removed: ${removed.join(' / ')}`);
        if (failed.length) notes.push(`failed: ${failed.join(' / ')}`);
        return reply(notes.length ? notes.join('; ') : 'no role changes');
    }

    return reply('unknown role panel action');
}

module.exports = {
    STYLE_MAP,
    makePanelId,
    parseEmojiInput,
    isAssignableRole,
    buildPanelPayload,
    handleReactionRoleInteraction
};

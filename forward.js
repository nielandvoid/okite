const { ActionRowBuilder, ChannelSelectMenuBuilder, ChannelType, ComponentType, LabelBuilder, MessageFlags, ModalBuilder, PermissionFlagsBits: P } = require('discord.js');

const types = [ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.PublicThread, ChannelType.PrivateThread, ChannelType.AnnouncementThread, ChannelType.GuildVoice, ChannelType.GuildStageVoice];
const maxChannels = 25;
const select = id => new ChannelSelectMenuBuilder().setCustomId(id).setPlaceholder('choose channels')
    .setChannelTypes(...types).setMinValues(1).setMaxValues(maxChannels);

function parseForward(message, args, prefix) {
    const tokens = args.trim().split(/[\s,]+/).filter(Boolean);
    const link = /^https?:\/\/(?:(?:canary|ptb|www)\.)?discord(?:app)?\.com\/channels\/(\d+)\/(\d+)\/(\d+)\/?(?:[?#].*)?$/.exec(tokens[0]?.replace(/^<|>$/g, '') ?? '');
    let channelId = message.channelId;
    let id = message.reference?.messageId;
    if (link) {
        if (link[1] !== message.guildId) return { error: 'use a message from this server.' };
        channelId = link[2];
        id = link[3];
        tokens.shift();
    } else if (!id && /^\d{17,20}$/.test(tokens[0])) {
        id = tokens.shift();
    }
    if (!id) return { error: `reply to a message or use \`${prefix}forward <message link or ID> #channel\`.` };
    const ids = tokens.map(t => /^<#(\d{17,20})>$/.exec(t)?.[1] ?? t);
    if (ids.some(t => !/^\d{17,20}$/.test(t))) return { error: 'mention each destination channel or use its ID.' };
    const destinations = [...new Set(ids)];
    if (destinations.length > maxChannels) return { error: 'choose up to 25 channels.' };
    return { channelId, id, destinations };
}

async function canAccess(channel, member, permissions) {
    const perms = channel.permissionsFor(member);
    if (!perms?.has([P.ViewChannel, ...permissions])) return false;
    if (channel.type !== ChannelType.PrivateThread || perms.has(P.ManageThreads)) return true;
    return !!await channel.members.fetch({ member: member.id, force: true }).catch(() => null);
}

async function forward(i, source, log, check) {
    const { guild, user } = i;
    const member = await guild.members.fetch({ user: user.id, force: true }).catch(() => null);
    if (!member?.permissions.has(P.Administrator)) return 'requires **Administrator**.';
    const bot = guild.members.me;
    const get = async id => {
        const channel = guild.channels.cache.get(id) ?? await guild.channels.fetch(id).catch(() => null);
        return channel?.guildId === guild.id && types.includes(channel.type) ? channel : null;
    };
    const from = await get(source.channelId);
    if (!from || !bot || !await canAccess(from, member, [P.ReadMessageHistory, P.ManageMessages]) ||
        !await canAccess(from, bot, [P.ReadMessageHistory])) return 'check access to the original channel.';
    const message = await from.messages.fetch({ message: source.id, force: true }).catch(() => null);
    if (!message) return 'original message not found.';
    const snapshots = [message, ...message.messageSnapshots.values()];
    try {
        check({ body: snapshots.map(m => ({
            content: m.content, embeds: m.embeds, components: m.components, files: [...m.attachments.values()].map(f => f.name)
        })) });
    } catch { return 'forward blocked.'; }
    const ids = [...new Set(source.destinations)];
    if (!ids.length || ids.length > maxChannels) return 'choose 1 to 25 channels.';
    const targets = [];
    for (const id of ids) {
        const channel = await get(id);
        if (!channel) return 'destination channel unavailable. nothing forwarded.';
        const required = [channel.isThread() ? P.SendMessagesInThreads : P.SendMessages];
        if (snapshots.some(m => m.attachments.size)) required.push(P.AttachFiles);
        if (!await canAccess(channel, member, required) || !await canAccess(channel, bot, required)) {
            return `check permissions in <#${id}>. nothing forwarded.`;
        }
        targets.push(channel);
    }
    const sent = [], failed = [];
    for (const channel of targets) {
        try { sent.push(await message.forward(channel)); }
        catch { failed.push(`<#${channel.id}>`); }
    }
    if (sent.length) log(guild, user, message, sent);
    const lines = [];
    if (sent.length) lines.push('forwarded to ' + sent.map(m => `<#${m.channelId}>`).join(', ') + '.');
    if (failed.length) lines.push('couldn’t forward to ' + failed.join(', ') + '.');
    return lines.join('\n');
}

function createForward({ log, check }) {
    return async (i, source) => {
        if (!i.memberPermissions?.has(P.Administrator)) return i.reply({ content: 'requires **Administrator**.', ephemeral: true });
        if (i.isMessageContextMenuCommand()) {
            return i.showModal(new ModalBuilder().setCustomId(`forward:${i.targetMessage.id}:${i.user.id}`).setTitle('forward as Okité')
                .addLabelComponents(new LabelBuilder().setLabel('destination channels').setChannelSelectMenuComponent(select('channels'))));
        }
        if (i.isModalSubmit()) {
            const [, id, owner] = i.customId.split(':');
            if (owner !== i.user.id) return i.reply({ content: 'this form belongs to another admin.', flags: MessageFlags.Ephemeral });
            await i.deferReply({ flags: MessageFlags.Ephemeral });
            const destinations = i.fields.fields.get('channels')?.values ?? [];
            return i.editReply(await forward(i, { channelId: i.channelId, id, destinations }, log, check));
        }
        if (!source.destinations.length) {
            const prompt = await i.reply({ components: [new ActionRowBuilder().addComponents(select('forwardpick:' + i.sourceMessage.id))] });
            const choice = await prompt.awaitMessageComponent({
                componentType: ComponentType.ChannelSelect, time: 90000,
                filter: c => {
                    if (c.user.id === i.user.id) return true;
                    c.reply({ content: 'only the admin who ran this can choose channels.', flags: MessageFlags.Ephemeral }).catch(() => null);
                    return false;
                }
            }).catch(() => null);
            if (!choice) return i.editReply({ content: 'forward cancelled.', components: [] });
            await choice.update({ content: 'forwarding…', components: [] });
            source = { ...source, destinations: choice.values };
        }
        return i.editReply({ content: await forward(i, source, log, check), components: [] });
    };
}

module.exports = { createForward, parseForward };

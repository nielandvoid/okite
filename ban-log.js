const { ComponentType, Routes } = require('discord.js');

async function banLogRef(log) {
    const message = await log;
    return message?.id ? `:${message.channelId}:${message.id}` : '';
}

function withDecision(content, decision) {
    const lines = content.split('\n');
    const messages = lines.findIndex(line => /^> (?:\*\*)?Messages:/.test(line));
    const at = messages < 0 ? lines.findLastIndex(line => line.startsWith('> ')) : messages;
    if (at < 0) return content;
    const label = lines[at].startsWith('> **') ? '**Attachments:**' : 'Attachments:';
    const replace = /^> (?:\*\*)?Attachments:/.test(lines[at + 1]);
    lines.splice(at + 1, replace ? 1 : 0, `> ${label} ${decision}`);
    return lines.join('\n');
}

async function updateBanLog(guild, channelId, messageId, decision) {
    if (!channelId || !messageId) return;
    try {
        const channel = guild.channels.cache.get(channelId) ?? await guild.channels.fetch(channelId);
        if (!channel) return;
        const route = Routes.channelMessage(channel.id, messageId);
        const message = await guild.client.rest.get(route);
        if (message.author.id !== guild.client.user.id) return;
        const card = message.components.find(c => c.type === ComponentType.Container);
        const body = { allowed_mentions: { parse: [] } };
        if (card) {
            const section = card.components.find(c => c.type === ComponentType.Section);
            const details = (section ?? card).components.find(c => c.type === ComponentType.TextDisplay && /^> /m.test(c.content));
            if (!details) return;
            details.content = withDecision(details.content, decision);
            body.components = message.components;
            const media = section?.accessory?.media;
            if (media?.attachment_id) {
                const filename = decodeURIComponent(new URL(media.url).pathname.split('/').pop());
                body.attachments = [{ id: media.attachment_id, filename }];
                section.accessory.media = { url: `attachment://${filename}` };
            }
        } else {
            const embed = message.embeds[0];
            if (!embed?.description) return;
            embed.description = withDecision(embed.description, decision);
            body.embeds = [embed];
        }
        await guild.client.rest.patch(route, { body });
    } catch (err) {
        console.error('ban log update error:', err.message);
    }
}

module.exports = { banLogRef, updateBanLog };

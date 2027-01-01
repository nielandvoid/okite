const { PermissionFlagsBits } = require('discord.js');

async function relayCommand({ interaction, sent, content, botId, commands, getPrefix, getAliases, dispatch }) {
    const { guild, guildId, sourceMessage, user } = interaction;
    const reply = /^reply_modal:(\d+)$/.exec(interaction.customId ?? '');
    const channelId = reply ? interaction.channelId : interaction.options?.getChannel('channel')?.id;
    if (!guildId || guild?.id !== guildId || sent.guildId !== guildId || !channelId || sent.channelId !== channelId) return;
    if (reply && sent.reference?.messageId !== reply[1]) return;
    if (!content || content !== sent.content || sent.author.id !== botId || sent.webhookId || user.bot) return;
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) return;
    const prefix = await getPrefix(guildId);
    if (!prefix || !content.startsWith(prefix)) return;
    const name = content.slice(prefix.length).trim().split(/\s+/, 1)[0].toLowerCase();
    if (!Object.hasOwn(commands, name) || commands[name] === 'sendmessage') return;
    if (sourceMessage) {
        if (sourceMessage.author.id !== user.id || sourceMessage.guildId !== guildId || !sourceMessage.content.startsWith(prefix)) return;
        const source = sourceMessage.content.slice(prefix.length).trim();
        const explicit = /^(\S+)\s+(?:<#(\d+)>|(\d+))\s+([\s\S]+)$/.exec(source);
        const implicit = /^(\S+)\s+([\s\S]+)$/.exec(source);
        const match = explicit && (explicit[2] || explicit[3]) === sent.channelId && explicit[4] === content
            ? explicit
            : implicit && sourceMessage.channelId === sent.channelId && implicit[2] === content
                ? implicit
                : null;
        if (!match) return;
        const invoked = match[1].toLowerCase();
        const command = Object.hasOwn(commands, invoked) ? invoked : (await getAliases(guildId)).get(invoked)?.trim().toLowerCase();
        if (!command || !Object.hasOwn(commands, command) || commands[command] !== 'sendmessage') return;
    }
    const member = await guild.members.fetch({ user: user.id, force: true }).catch(() => null);
    if (member?.id !== user.id || !member.permissions.has(PermissionFlagsBits.Administrator)) {
        return sent.reply({ content: 'command skipped. could not verify administrator access.', allowedMentions: { parse: [], repliedUser: false } });
    }
    return dispatch({
        id: sent.id, guild, guildId, channel: sent.channel, channelId: sent.channelId,
        author: user, member, content, attachments: sent.attachments,
        reference: reply ? sent.reference : null, url: sent.url,
        reply: payload => sent.reply(payload), delete: () => sent.delete()
    }, prefix);
}

module.exports = { relayCommand };

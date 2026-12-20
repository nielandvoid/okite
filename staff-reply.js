const { FileUploadBuilder, LabelBuilder, MessageFlags, ModalBuilder, PermissionFlagsBits, TextInputBuilder, TextInputStyle } = require('discord.js');

function replyModal(id) {
    const message = new TextInputBuilder().setCustomId('reply_text').setStyle(TextInputStyle.Paragraph)
        .setMaxLength(2000).setRequired(false).setPlaceholder('type your reply (use <@&role_id> to ping a role)');
    const followUp = new TextInputBuilder().setCustomId('reply_followup').setStyle(TextInputStyle.Paragraph)
        .setMaxLength(2000).setRequired(false).setPlaceholder('type a follow-up or paste a GIF link');
    const file = new FileUploadBuilder().setCustomId('reply_file').setRequired(false).setMinValues(0).setMaxValues(1);
    return new ModalBuilder().setCustomId('reply_modal:' + id).setTitle('reply as Okité').addLabelComponents(
        new LabelBuilder().setLabel('message (optional)').setTextInputComponent(message),
        new LabelBuilder().setLabel('follow-up / GIF links / etc (optional)').setTextInputComponent(followUp),
        new LabelBuilder().setLabel('attachment (optional)').setFileUploadComponent(file)
    );
}

async function download(file, request) {
    const response = await request(file.url, { redirect: 'error', signal: AbortSignal.timeout(30000) });
    if (!response.ok || !response.body) throw new Error('attachment unavailable');
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
        size += chunk.length;
        if (size > file.size) throw new Error('attachment too large');
        chunks.push(chunk);
    }
    if (size !== file.size) throw new Error('incomplete attachment');
    return Buffer.concat(chunks);
}

function replyPayload(content) {
    return { content, allowedMentions: { parse: ['users', 'roles', 'everyone'], repliedUser: true } };
}

function createReplies({ log, check, request, relay }) {
    return async i => {
        await i.deferReply({ flags: MessageFlags.Ephemeral });
        if (!i.fields.fields.has('reply_file')) return i.editReply('reopen reply to use the new form.');
        const read = key => {
            const value = i.fields.fields.get(key)?.value;
            return value?.trim() ? value : '';
        };
        const text = read('reply_text');
        const followUp = read('reply_followup');
        const first = text || followUp;
        const file = i.fields.getUploadedFiles('reply_file')?.first();
        if (!first && !file) return i.editReply('enter a message or attach a file.');
        let files;
        if (file) {
            if (!i.memberPermissions?.has(PermissionFlagsBits.AttachFiles)) return i.editReply("you can't attach files here.");
            if (!i.appPermissions?.has(PermissionFlagsBits.AttachFiles)) return i.editReply("i can't attach files here.");
            if (file.size > (i.attachmentSizeLimit ?? 10 * 1024 * 1024)) return i.editReply('file too large.');
            try {
                files = [{ attachment: await download(file, request), name: file.name }];
            } catch { return i.editReply('attachment load failed; nothing sent'); }
        }
        try {
            check({ body: { text, followUp }, files: files?.map(f => ({ name: f.name, data: f.attachment })) });
        } catch { return i.editReply('reply blocked.'); }
        const id = i.customId.split(':')[1];
        const target = await i.channel.messages.fetch({ message: id, force: true }).catch(() => null);
        if (!target) return i.editReply('original message not found.');
        let sent;
        try {
            sent = await target.reply(first ? replyPayload(first) : { files });
        } catch { return i.editReply('reply failed.'); }
        const finish = async status => {
            const response = await i.editReply(status);
            if (first && relay) await relay(i, sent, first);
            return response;
        };
        if (text && followUp) {
            try { await i.channel.send(replyPayload(followUp)); }
            catch {
                log(i, target, text);
                return finish(files ? 'message sent. follow-up failed. attachment skipped.' : 'message sent. follow-up failed.');
            }
        }
        let attachment = files && !first ? sent : null;
        if (files && first) attachment = await i.channel.send({ files }).catch(() => null);
        log(i, target, first, attachment?.url, text && followUp);
        return finish(files && !attachment ? (text && followUp ? 'both messages sent. attachment failed.' : 'message sent. attachment failed.') : 'reply sent.');
    };
}

module.exports = { replyModal, createReplies };

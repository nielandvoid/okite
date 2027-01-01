'use strict';

const { ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SectionBuilder, ThumbnailBuilder,
    MediaGalleryBuilder, MediaGalleryItemBuilder, FileBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');

const text = content => new TextDisplayBuilder().setContent(content);
const line = () => new SeparatorBuilder().setDivider(true).setSpacing(1);
const file = name => new FileBuilder().setURL(`attachment://${name}`);
function archiveWarning(deadline, retainOriginals = false) {
    const warning = '-# ⓘ Do **NOT** archive or save suspected CSAM / malware / malicious URLs / leaked credentials. Report to Discord and erase the archive. In case of CSAM or other problematic content, preferably also report to your national hotline.';
    if (!deadline) return warning;
    return `${warning} ${retainOriginals ? 'Expires:' : 'Unarchived files will be erased'} <t:${deadline}:R>.`;
}

function archiveCard({ title, facts, avatar, transcript, heading, files, deadline, retainOriginals }, pendingId, decision) {
    const card = new ContainerBuilder().addTextDisplayComponents(text(title)).addSeparatorComponents(line());
    if (avatar) card.addSectionComponents(new SectionBuilder().addTextDisplayComponents(text(facts))
        .setThumbnailAccessory(new ThumbnailBuilder().setURL(avatar)));
    else card.addTextDisplayComponents(text(facts));
    card.addFileComponents(file(transcript));
    if (!decision || decision.keep) {
        card.addSeparatorComponents(line().setSpacing(2)).addTextDisplayComponents(text(heading));
        const images = files.filter(f => f.image);
        if (images.length) card.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(...images.map(f =>
            new MediaGalleryItemBuilder().setURL(f.url || `attachment://${f.name}`).setSpoiler(true))));
        for (const f of files.filter(f => !f.image && !f.url)) card.addFileComponents(file(f.name));
        const names = files.filter(f => !f.image && f.url).map(f => f.name);
        if (names.length) card.addTextDisplayComponents(text('```\n' + names.join('\n').slice(0, 1000) + '\n```'));
    }
    card.addSeparatorComponents(line());
    if (decision) {
        card.addTextDisplayComponents(text(decision.label)).addSeparatorComponents(line())
            .addTextDisplayComponents(text(`-# <t:${Math.floor(Date.now() / 1000)}:f>`));
    } else {
        card.addTextDisplayComponents(text(archiveWarning(deadline, retainOriginals)), text('Archive attachments?'));
        card.addActionRowComponents(new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`ban_save:${pendingId}`).setLabel('Archive').setStyle(ButtonStyle.Primary),
            new ButtonBuilder().setCustomId(`ban_skip:${pendingId}`).setLabel('Erase').setStyle(ButtonStyle.Danger)
        ));
    }
    return card;
}

function archivePromptPing(message) {
    const first = message.components?.[0];
    const component = first?.toJSON?.() ?? first;
    const line = component?.type === 10 ? component.content : message.content?.split('\n', 1)[0];
    const role = /^<@&(\d+)>$/.exec(line?.trim() ?? '');
    if (!role) return { components: [], content: '', allowedMentions: { parse: [] } };
    return { components: [text(role[0])], content: `${role[0]}\n`, allowedMentions: { parse: [], roles: [role[1]] } };
}

function archiveEdit(message, data, decision, uploads = []) {
    const byId = new Map([...message.attachments.values()].map(a => [a.id, a]));
    const prefix = [];
    let seenContainer = false;
    for (const container of message.components ?? []) {
        const json = typeof container.toJSON === 'function' ? container.toJSON() : container;
        if (!seenContainer && json.type === 10 && json.content) {
            prefix.push(text(json.content));
            continue;
        }
        seenContainer = true;
        for (const part of json.components ?? []) {
            const media = part.file ? [part.file] : (part.items ?? []).map(item => item.media);
            for (const item of media) {
                if (!item.attachment_id) continue;
                const name = part.name || decodeURIComponent(new URL(item.url).pathname.split('/').pop());
                byId.set(item.attachment_id, { id: item.attachment_id, name });
            }
        }
    }
    const attachments = [...byId.values()];
    const transcript = attachments.find(a => a.name === data.transcript);
    if (!transcript) throw new Error('Missing ban transcript');
    const keep = decision.keep && !uploads.length ? attachments : [transcript];
    return {
        components: [...prefix, archiveCard(data, null, decision)],
        attachments: keep.map(a => ({ id: a.id, filename: a.name })),
        files: uploads, allowedMentions: archivePromptPing(message).allowedMentions
    };
}

module.exports = { archiveCard, archiveEdit, archivePromptPing, archiveWarning };

const { LabelBuilder, MessageFlags, ModalBuilder, StringSelectMenuBuilder, TextInputBuilder, TextInputStyle } = require('discord.js');

const { shortcodes } = require('./emoji-shortcodes.json');

const common = [
    ['👍', 'thumbs up'], ['👎', 'thumbs down'], ['❤️', 'heart'], ['😂', 'laughing'], ['💀', 'skull'],
    ['🔥', 'fire'], ['👀', 'eyes'], ['😭', 'crying'], ['🤣', 'rolling on the floor'], ['🫡', 'salute'],
    ['✅', 'check'], ['❌', 'cross'], ['🤝', 'handshake'], ['🙏', 'folded hands'], ['🫶', 'heart hands'],
    ['💯', 'hundred'], ['🎉', 'party'], ['🤔', 'thinking'], ['😐', 'neutral'], ['🗿', 'moai'],
    ['🤡', 'clown'], ['💔', 'broken heart'], ['✨', 'sparkles'], ['🙄', 'eye roll'], ['😔', 'pensive']
];

function dropdown(id, title, options) {
    const menu = new StringSelectMenuBuilder().setCustomId(id).setPlaceholder('pick an emoji')
        .setRequired(false).setMinValues(0).setMaxValues(1).addOptions(options);
    return new LabelBuilder().setLabel(title).setStringSelectMenuComponent(menu);
}

function picker(i) {
    const modal = new ModalBuilder().setTitle('react as Okité').setCustomId('react_modal:' + i.targetMessage.id + ':' + i.user.id);
    modal.addLabelComponents(dropdown('common', 'common emojis', common.map(([name, label]) => ({ label, value: name, emoji: { name } }))));
    const server = [...i.guild.emojis.cache.values()].filter(e => e.available !== false && e.name)
        .sort((a, b) => a.name.localeCompare(b.name)).slice(0, 50);
    for (let n = 0; n < server.length; n += 25) {
        const options = server.slice(n, n + 25).map(e => ({
            label: ':' + e.name + ':', value: e.id, emoji: { id: e.id, name: e.name, animated: !!e.animated }
        }));
        const range = server.length > 25 ? ' (' + (n + 1) + '–' + (n + options.length) + ')' : '';
        modal.addLabelComponents(dropdown('server_' + n, 'server emojis' + range, options));
    }
    const input = new TextInputBuilder().setCustomId('emoji').setStyle(TextInputStyle.Short)
        .setPlaceholder('white heart, 🤍 or :white_heart:').setMaxLength(100).setRequired(false);
    return modal.addLabelComponents(new LabelBuilder().setLabel('or type an emoji').setTextInputComponent(input));
}

const toneNames = ['light', 'medium light', 'medium', 'medium dark', 'dark'];
function searchEntry(name, emoji) {
    const words = name.toLowerCase().split('_');
    return { emoji, flat: words.join(''), words, sorted: words.slice().sort().join(' ') };
}

const searchNames = Object.entries(shortcodes)
    .filter(([name]) => /^[a-z0-9_]+$/.test(name) && !/(?:tone[1-5]|skin_tone)/.test(name))
    .map(([name, emoji]) => searchEntry(name, emoji));

function oneEdit(a, b) {
    if (a.length > b.length) return oneEdit(b, a);
    if (b.length - a.length > 1) return false;
    let i = 0;
    while (i < a.length && a[i] === b[i]) i++;
    if (a.length !== b.length) return a.slice(i) === b.slice(i + 1);
    return a.slice(i + 1) === b.slice(i + 1) ||
        (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
}

function searchEmoji(guild, input) {
    if (!/^[a-z0-9_+\s-]+$/i.test(input)) return;
    const query = input.toLowerCase().replace(/(?<=\w)-(?=\w)/g, ' ').replace(/[_\s]+/g, ' ').trim();
    if (!query) return;
    const exact = guild.emojis.cache.find(e => e.name?.toLowerCase() === query.replaceAll(' ', '_'));
    if (exact) return exact;
    const key = query.replace(/ (?:skin )?tone ?([1-5])$/, ' tone$1')
        .replace(/ (medium light|medium dark|light|medium|dark)(?: skin(?: tone)?)?$/, (_, tone) => ' tone' + (toneNames.indexOf(tone) + 1))
        .replaceAll(' ', '_');
    if (Object.hasOwn(shortcodes, key)) return shortcodes[key];
    const compact = query.replaceAll(' ', '');
    if (compact.length < 3 || /\d/.test(compact)) return;
    const words = query.split(' ');
    const sortedQuery = words.slice().sort().join(' ');
    let best = Infinity;
    const matches = new Set();
    function consider({ flat, words: parts, sorted, emoji }) {
        let score;
        if (flat === compact) score = 0;
        else if (words.length > 1 && sorted === sortedQuery) score = 1;
        else if (flat.startsWith(compact)) score = 2;
        else if (compact.length >= 5 && oneEdit(compact, flat)) score = 3;
        else if (words.length > 1 && words.every(w => parts.some(part => part.startsWith(w)))) score = 4;
        else return;
        if (score < best) matches.clear();
        if (score <= best) {
            best = score;
            matches.add(emoji);
        }
    }
    for (const entry of searchNames) consider(entry);
    for (const e of guild.emojis.cache.values()) {
        if (e.name && e.available !== false) consider(searchEntry(e.name, e));
    }
    if (matches.size > 1) return null;
    return matches.values().next().value;
}

function typedEmoji(guild, input) {
    if (/^\p{RGI_Emoji}$/v.test(input)) return input;
    if (/^\p{RGI_Emoji}$/v.test(input + '\uFE0F')) return input + '\uFE0F';
    const id = /^<a?:\w{2,32}:(\d{17,20})>$/.exec(input)?.[1];
    if (id) return guild.emojis.cache.get(id);
    const match = /^:([\w+-]{1,98}):(?::(?:skin[-_])?tone[-_]?([1-5]):?)?$/i.exec(input);
    if (!match) return searchEmoji(guild, input);
    const [, name, tone] = match;
    const normalized = name.replace(/(?<=\w)-(?=\w)/g, '_');
    for (const candidate of new Set([name, normalized])) {
        if (!tone) {
            const custom = guild.emojis.cache.find(e => e.name === candidate);
            if (custom) return custom;
        }
        const key = candidate.toLowerCase() + (tone ? '_tone' + tone : '');
        if (Object.hasOwn(shortcodes, key)) return shortcodes[key];
    }
}

async function handleReaction(i, log) {
    if (i.isMessageContextMenuCommand()) return i.showModal(picker(i));
    const [, targetId, owner] = i.customId.split(':');
    if (owner && owner !== i.user.id) return i.reply({ content: 'this form belongs to another moderator.', flags: MessageFlags.Ephemeral });
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    const input = i.fields.getTextInputValue('emoji')?.trim();
    const selections = ['common', 'server_0', 'server_25'].flatMap(id =>
        i.fields.fields.has(id) ? i.fields.getStringSelectValues(id) ?? [] : []);
    if (input && selections.length) return i.editReply('use the dropdowns or type an emoji.');
    if (!input && !selections.length) return i.editReply('pick or type an emoji.');
    const emojis = input ? [typedEmoji(i.guild, input)] : [...new Set(selections)].map(value =>
        common.some(([name]) => name === value) ? value : i.guild.emojis.cache.get(value));
    if (input && emojis[0] === null) return i.editReply('multiple matches. type a more specific emoji name.');
    if (input && !emojis[0]) return i.editReply('emoji unavailable.');
    const target = await i.channel.messages.fetch(targetId).catch(() => null);
    if (!target) return i.editReply('original message not found.');
    const added = [];
    let failure = 'emoji unavailable.';
    for (const emoji of emojis) {
        if (!emoji || emoji.available === false) continue;
        try {
            await target.react(emoji);
            added.push(String(emoji));
        } catch (err) {
            if (err.code === 50013) {
                failure = 'missing permission to react here.';
                break;
            }
            failure = err.code === 10014 ? 'emoji unavailable.' : 'reaction failed.';
        }
    }
    if (!added.length) return i.editReply(failure);
    log(i, target, added.join(' '));
    if (added.length < emojis.length) return i.editReply(`added ${added.length} of ${emojis.length} reactions. ${failure}`);
    return i.deleteReply().catch(() => i.editReply('done.'));
}

module.exports = { handleReaction };

const { ChannelType, PermissionFlagsBits: P } = require('discord.js');

const aliases = { c: 'channels', h: 'has', keyword: 'has', e: 'exact', t: 'since', u: 'users', user: 'users', s: 'same', l: 'links' };
const switches = new Set(['exact', 'same', 'links']);
const maxMessages = 1000;
const maxRangeMessages = 10000;

function purgeArgs(text) {
    const flags = [...text.matchAll(/(?:^|\s)(--[a-z][\w-]*|-[a-z])(?=[:\s]|$)/gi)];
    const head = text.slice(0, flags[0]?.index).trim();
    const typo = /(?:^|\s)-([a-z][\w-]{1,})(?=[:\s]|$)/i.exec(head);
    if (typo) {
        const name = typo[1].toLowerCase();
        const target = aliases[name] || name;
        if (switches.has(target) || ['channels', 'category', 'has', 'since', 'users'].includes(target)) {
            return { error: `unknown purge option \`-${typo[1]}\`. use \`--${name}\`.` };
        }
    }
    const number = /^(\d{1,16})(?=\s|$)/.exec(head);
    const args = { count: number ? Number(number[1]) : null, targets: head.slice(number?.[1].length || 0).trim() };
    for (const [i, flag] of flags.entries()) {
        const name = flag[1].replace(/^-+/, '').toLowerCase();
        const key = flag[1] === '-C' ? 'category' : aliases[name] || name;
        if (!switches.has(key) && !['channels', 'category', 'has', 'since', 'users'].includes(key)) return { error: 'unknown purge option.' };
        if (Object.hasOwn(args, key)) return { error: `specify \`--${key}\` only once.` };
        const value = text.slice(flag.index + flag[0].length, flags[i + 1]?.index).replace(/^:/, '').trim();
        if (switches.has(key) && value) return { error: `\`--${key}\` takes no value` };
        if (!switches.has(key) && !value) {
            if (key === 'channels' || key === 'category') {
                args[key] = 'here';
                continue;
            }
            return { error: `missing value for \`--${key}\`.` };
        }
        args[key] = value || true;
    }
    if (args.count !== null && (args.count < 1 || args.count > maxMessages)) return { error: 'pick a count between 1 and 1000.' };
    if (args.has?.length > 200) return { error: 'invalid keyword (1–200 chars)' };
    if (args.exact && !args.has) return { error: 'exact matching requires --has or --keyword.' };
    if ((args.links || args.same) && (args.targets || args.users || args.has || (args.links && args.same))) {
        return { error: 'use `--links` or `--same` on a reply without a user or keyword.' };
    }
    return args;
}

function channelIds(input) {
    if (!input || input.trim().toLowerCase() === 'here') return [];
    if (input.trim().toLowerCase() === 'all') return 'all';
    const ids = input.trim().split(/[\s,]+/).map(s => /^(?:<#(\d{17,20})>|(\d{17,20}))$/.exec(s)).map(m => m?.[1] || m?.[2]);
    return ids.every(Boolean) ? [...new Set(ids)] : null;
}

function parentCategory(channel) {
    return channel?.isThread() ? channel.parent?.parentId : channel?.parentId;
}

function resolveCategory(input, current, member) {
    const cache = member.guild.channels.cache;
    const visible = c => c?.permissionsFor(member)?.has(P.ViewChannel);
    const value = input.trim();
    const mention = /^<#(\d{17,20})>$/.exec(value);
    let category;
    if (mention || /^here$/i.test(value)) {
        const channel = mention ? cache.get(mention[1]) : current;
        if (visible(channel)) category = cache.get(parentCategory(channel));
    } else if (/^\d{17,20}$/.test(value)) {
        category = cache.get(value);
    } else {
        const name = value.replace(/^"(.+)"$/, '$1').toLowerCase();
        const matches = [...cache.values()].filter(c => c.type === ChannelType.GuildCategory && c.name.toLowerCase() === name && visible(c));
        if (matches.length > 1) return { error: 'multiple categories with that name. use the category ID.' };
        category = matches[0];
    }
    if (category?.type !== ChannelType.GuildCategory || !visible(category)) return { error: 'category not found. use a category name, ID, channel mention or `here`.' };
    return { category };
}

function canPurge(channel, member) {
    if (!channel?.messages?.fetch || !channel.bulkDelete || !member || member.guild.id !== channel.guildId) return false;
    const permissions = channel.permissionsFor(member);
    if (!permissions?.has([P.ViewChannel, P.ReadMessageHistory, P.ManageMessages])) return false;
    return channel.type !== ChannelType.PrivateThread || permissions.has(P.ManageThreads) || channel.members.cache.has(member.id);
}

function linksIn(text) {
    return (text.match(/(?:https?:\/\/|(?:www\.)?discord(?:\.gg|(?:app)?\.com\/invite)\/)[^\s<>"`]+/gi) || [])
        .map(link => link.replace(/[.,!?;:]+$/, ''))
        .map(link => link.endsWith(')') && !link.includes('(') ? link.slice(0, -1) : link);
}

function replyFilter(message, links) {
    const content = message?.content?.trim();
    if (!content) return { error: 'reply to a message with text.' };
    if (!links) return { label: 'same message', test: text => text.trim() === content };
    const urls = new Set(linksIn(content));
    if (!urls.size) return { error: 'no links found in that message.' };
    return { label: [...urls].join(', '), test: text => linksIn(text).some(url => urls.has(url)) };
}

function preview({ users, label, since, exact, count, category }, total, channels) {
    const details = [];
    if (users.length) details.push(`user: ${users.map(u => `<@${u.id}>`).join(', ')}`);
    if (category) details.push(`category: \`${category.name.replace(/[\r\n`]/g, ' ')}\``);
    if (label) details.push(`filter: \`${label.replace(/[\r\n`]/g, ' ').slice(0, 200)}\`${exact ? ' (exact)' : ''}`);
    if (since) details.push(`lookback: \`${since}\``);
    if (count) details.push(`count: \`${count}\``);
    return `${total} ${total === 1 ? 'match' : 'matches'} across ${channels} channel${channels === 1 ? '' : 's'}. proceed? (Y/N)\n-# ${details.join('; ')}`;
}

function rangePreview(messages, filter) {
    const authors = new Set(messages.map(m => m.author.id)).size;
    const cutoff = Date.now() - 14 * 86400000;
    const old = messages.filter(m => m.createdTimestamp <= cutoff).length;
    const details = [];
    if (filter?.users?.length) details.push(`user: ${filter.users.map(u => `<@${u.id}>`).join(', ')}`);
    if (filter?.has) details.push(`filter: \`${filter.has.replace(/[\r\n`]/g, ' ').slice(0, 200)}\`${filter.exact ? ' (exact)' : ''}`);
    if (old) details.push(`${old} over 14d old (deleted individually)`);
    const head = `purge ${messages.length} messages (unique authors: ${authors})? (Y/N)`;
    return details.length ? `${head}\n-# ${details.join('; ')}` : head;
}

async function fetchRange(channel, startId, endId, { max = maxRangeMessages, deadline = Date.now() + 60000 } = {}) {
    const a = BigInt(startId), b = BigInt(endId);
    const low = a <= b ? a : b, high = a <= b ? b : a;
    const collected = [];
    let before = String(high + 1n);
    let startFound = false, endFound = false;

    while (true) {
        if (Date.now() >= deadline) return { messages: collected, startFound, endFound, timedOut: true };
        const page = await channel.messages.fetch({ limit: 100, before, cache: false });
        const batch = [...page.values()];
        if (!batch.length) break;
        let oldest = BigInt(batch[0].id);
        for (const m of batch) {
            const id = BigInt(m.id);
            if (id < oldest) oldest = id;
            if (id < low || id > high) continue;
            collected.push(m);
            if (m.id === startId) startFound = true;
            if (m.id === endId) endFound = true;
        }
        if (collected.length > max) return { messages: collected, startFound, endFound, capped: true };
        if (oldest <= low || batch.length < 100) break;
        if (collected.length === max) return { messages: collected, startFound, endFound, capped: true };
        before = String(oldest);
    }

    return { messages: collected, startFound, endFound };
}

const awaiting = new Set();

async function withPrompt(channelId, userId, run, busy) {
    const key = `${channelId}:${userId}`;
    if (awaiting.has(key)) return busy();
    awaiting.add(key);
    try {
        return await run();
    } finally {
        awaiting.delete(key);
    }
}

function confirm(interaction, prompt, accept, time = 60000) {
    return withPrompt(interaction.channelId, interaction.user.id, () => new Promise(resolve => {
        const typed = interaction.channel.createMessageCollector({
            filter: m => m.author.id === interaction.user.id && !m.webhookId && (!m.reference || m.reference.messageId === prompt.id)
                && /^(y|yes|n|no)$/i.test(m.content.trim()), time
        });
        const pressed = prompt.createMessageComponentCollector({ filter: i => i.user.id === interaction.user.id, time });
        let done = false;
        const finish = result => {
            if (done) return;
            done = true;
            typed.stop();
            pressed.stop();
            resolve(result);
        };
        typed.on('collect', m => finish({ yes: /^y/i.test(m.content.trim()) }));
        pressed.on('collect', i => finish({ yes: i.customId === accept, component: i }));
        for (const collector of [typed, pressed]) collector.on('end', () => finish(null));
    }), () => ({ busy: true }));
}

const newest = (a, b) => a.id === b.id ? 0 : BigInt(a.id) > BigInt(b.id) ? -1 : 1;

async function collectScoped(channels, { beforeId, sinceMs, users, test, count, deadline }) {
    const ids = new Set(users.map(u => u.id));
    const matches = [];
    let next = 0;
    let error;
    async function worker() {
        while (next < channels.length && !error) {
            const channel = channels[next++];
            const lastId = channel.lastMessageId;
            if (lastId && Number(BigInt(lastId) >> 22n) + 1420070400000 < sinceMs) continue;
            if (lastId && count && matches.length === count && BigInt(lastId) < BigInt(matches.at(-1).id)) continue;
            let before = beforeId;
            while (!error) {
                if (Date.now() >= deadline) {
                    error = 'scan timed out. narrow the channel list or lookback.';
                    break;
                }
                const page = await channel.messages.fetch({ before, limit: 100, cache: false }).catch(() => null);
                if (!page) {
                    error = 'failed to read all selected channels. purge aborted.';
                    break;
                }
                const batch = [...page.values()].sort(newest);
                for (const m of batch) {
                    if (m.createdTimestamp < sinceMs || BigInt(m.id) >= BigInt(before)) continue;
                    if (ids.size && !ids.has(m.author.id)) continue;
                    if (test && !test(m.content || '')) continue;
                    if (m.deletable !== false) matches.push(m);
                }
                if (count && matches.length >= count) {
                    matches.sort(newest);
                    matches.length = count;
                }
                if (matches.length > maxMessages) {
                    error = 'over 1000 matches. narrow the filters or specify a count.';
                    break;
                }
                const last = batch.at(-1);
                if (batch.length < 100 || last.createdTimestamp < sinceMs || BigInt(last.id) >= BigInt(before)) break;
                if (count && matches.length === count && newest(last, matches.at(-1)) >= 0) break;
                before = last.id;
            }
        }
    }
    await Promise.all(Array.from({ length: Math.min(4, channels.length) }, worker));
    return error ? { error } : { messages: matches.sort(newest).reverse() };
}

module.exports = { purgeArgs, channelIds, parentCategory, resolveCategory, canPurge, replyFilter, preview, rangePreview, fetchRange, collectScoped, confirm, withPrompt };

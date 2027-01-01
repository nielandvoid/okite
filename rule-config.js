'use strict';

const { createHash } = require('node:crypto');
const {
    ActionRowBuilder, AttachmentBuilder, MessageFlags, ModalBuilder, TextInputBuilder, TextInputStyle
} = require('discord.js');

const RULE_LIMITS = { id: 100, label: 100, desc: 1000, text: 4000, group: 100 };
const MAX_RULE_CONFIG_BYTES = 1024 * 1024;

function ruleFields(rule) {
    const { id, label, desc, text, group } = rule;
    return { id, label, desc, text, ...(group ? { group } : {}) };
}

function validateRule(input, previous) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('expected a rule object.');
    const rule = { id: input.id, label: input.label, desc: input.desc ?? input.description, text: input.text, group: input.group };
    for (const [key, maxLength] of Object.entries(RULE_LIMITS)) {
        if (key === 'group' && rule[key] == null) continue;
        const limit = Math.max(maxLength, previous?.[key]?.length ?? 0);
        const value = rule[key];
        if (typeof value !== 'string' || (!value.trim() && key !== 'group') || value.trim().length > limit) {
            throw new Error(`${key} must be text up to ${limit} characters.`);
        }
        rule[key] = value.trim();
    }
    if (!previous && (/[\r\n]/.test(rule.id) || rule.id.toLowerCase() === 'all')) throw new Error('use a single-line ID other than `all`.');
    return ruleFields(rule);
}

function importRules(text) {
    const data = JSON.parse(text);
    const input = Array.isArray(data) ? data : data?.rules;
    if (!Array.isArray(input)) throw new Error('expected a rules array.');
    const ids = new Set();
    return input.map((row, index) => {
        try {
            const rule = validateRule(row);
            const key = rule.id.toLowerCase();
            if (ids.has(key)) throw new Error('duplicate ID.');
            ids.add(key);
            return rule;
        } catch (error) {
            throw new Error(`rule ${index + 1}: ${error.message}`);
        }
    });
}

const exportRules = (rules) => JSON.stringify(rules.map(ruleFields), null, 2) + '\n';

const effectiveRules = (config, defaults) => (config?.rulesConfigured || config?.rules?.length) ? (config.rules ?? []) : defaults;

const exactRuleId = (id) => new RegExp(`^${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');

const ruleRevision = (rule) => createHash('sha256').update(JSON.stringify(ruleFields(rule))).digest('hex');

function buildRuleModal(rule) {
    const modal = new ModalBuilder()
        .setCustomId(rule ? `rule_edit_modal:${ruleRevision(rule)}` : 'rule_add_modal')
        .setTitle(rule ? `edit rule ${rule.id.replace(/[\r\n]/g, ' ')}`.slice(0, 45) : 'add server rule');
    const input = (key, label, style = TextInputStyle.Short, required = true) => {
        const value = rule?.[key] ?? '';
        const field = new TextInputBuilder().setCustomId(`rule_${key}`).setLabel(label)
            .setStyle(style).setRequired(required).setMaxLength(Math.min(4000, Math.max(RULE_LIMITS[key], value.length)));
        if (value) field.setValue(value);
        return new ActionRowBuilder().addComponents(field);
    };
    if (!rule) modal.addComponents(input('id', 'rule ID (e.g. r1_1)'));
    modal.addComponents(input('label', 'title'), input('desc', 'short description'), input('text', 'rule text', TextInputStyle.Paragraph));
    if (rule) modal.addComponents(input('group', 'group (optional)', TextInputStyle.Short, false));
    return modal;
}

function groupRulesForChannel(rules) {
    const groups = new Map();
    for (const rule of rules) {
        const match = /^r?(\d+)((?:[._]\d+)*)$/i.exec(rule.id);
        const number = match ? match[1].replace(/^0+(?=\d)/, '') : null;
        const key = match ? `r${number}` : `id:${rule.id.toLowerCase()}`;
        if (!groups.has(key)) groups.set(key, { key, number, head: null, rules: [] });
        const group = groups.get(key);
        if (match && !match[2]) group.head = rule;
        group.rules.push(rule);
    }
    return [...groups.values()].sort((a, b) => (a.number ?? 'x').localeCompare(b.number ?? 'x', undefined, { numeric: true })).map(group => {
        const sortId = (rule) => rule.id.replace(/^r/i, '').replaceAll('.', '_');
        group.rules.sort((a, b) => sortId(a).localeCompare(sortId(b), undefined, { numeric: true }));
        if (group.head) group.rules = [group.head, ...group.rules.filter(rule => rule !== group.head)];
        const category = group.rules.find(rule => rule.group)?.group;
        const label = group.head?.label.replace(/^rule\s+[\w.]+\s*:\s*/i, '') ?? category;
        const title = group.number === null ? group.rules[0].label
            : [`Rule ${group.number}`, label].filter(Boolean).join(' / ');
        return { key: group.key, title: title.replace(/[\r\n]+/g, ' ').trim(), rules: group.rules };
    });
}

function rulePost(rule, titled) {
    const title = rule.label.replace(/[\r\n]+/g, ' ').trim();
    const body = String(rule.text || rule.desc || '').trim()
        .replace(/^\s*>>>\s?/, '')
        .replace(/^[ \t]*>[ \t]?/gm, '')
        .replace(/^\*\*rule\s+#?[\w.]+\s*:[^\n]*\*\*[ \t]*\n?/i, '')
        .replace(/^[ \t]*(?:[-*+][ \t]+|[•‣▪][ \t]*)(?=\S)/gm, '\n')
        .replace(/\n{3,}/g, '\n\n').trim();
    const content = titled && body ? `${title}\n>>> ${body}` : body || title;
    const payload = { content, allowedMentions: { parse: [] } };
    if (content.length <= 2000) return payload;
    return {
        ...payload,
        content: titled ? `${title}\nfull text attached.` : 'full rule text attached.',
        files: [new AttachmentBuilder(Buffer.from(titled ? `${title}\n\n${body}` : body), { name: 'rule.txt' })]
    };
}

async function findDiscordItem(fetch, id, missingCode) {
    if (!id) return null;
    try {
        return await fetch(id);
    } catch (error) {
        if (error.code === missingCode) return null;
        throw error;
    }
}

async function removeRulePost(thread, saved, botId) {
    for (const id of new Set([saved.id, saved.previousId])) {
        const message = await findDiscordItem(message => thread.messages.fetch({ message, force: true }), id, 10008);
        if (message?.author.id === botId) {
            await message.delete().catch(error => { if (error.code !== 10008) throw error; });
        }
    }
}

async function publishRuleGroups(channel, groups, board, save) {
    const botId = channel.client.user.id;
    let count = 0;
    const activeGroups = new Set(groups.map(group => group.key));
    for (const group of groups) {
        const record = board[group.key] ?? { messages: {} };
        const nonce = (key) => createHash('sha256').update(`${channel.id}:${group.key}:${key}`).digest('hex').slice(0, 24);
        const title = `## ${group.title}`;
        let starter = await findDiscordItem(id => channel.messages.fetch({ message: id, force: true }), record.starterId, 10008);
        if (!starter || starter.author.id !== botId) {
            starter = await channel.send({ content: title, nonce: nonce('starter'), enforceNonce: true, allowedMentions: { parse: [] } });
            board[group.key] = record;
            record.starterId = starter.id;
            record.messages = {};
            await save();
        } else if (starter.content !== title) {
            await starter.edit({ content: title, allowedMentions: { parse: [] } });
        }
        let thread = await findDiscordItem(id => channel.guild.channels.fetch(id, { force: true }), starter.id, 10003);
        const name = group.title.slice(0, 100);
        if (!thread) thread = await starter.startThread({ name });
        if (thread.parentId !== channel.id || !thread.isThread()) throw new Error('invalid rules thread');
        const openThread = async () => { if (thread.archived) await thread.setArchived(false); };
        if (thread.name !== name) {
            await openThread();
            await thread.setName(name);
        }
        if (record.retired) {
            delete record.retired;
            await save();
        }
        const activeMessages = new Set(group.rules.map(rule => `id:${rule.id.toLowerCase()}`));
        for (const [key, saved] of Object.entries(record.messages)) {
            if (activeMessages.has(key)) continue;
            await openThread();
            await removeRulePost(thread, saved, botId);
            delete record.messages[key];
            await save();
        }
        for (const rule of group.rules) {
            const key = `id:${rule.id.toLowerCase()}`;
            const saved = record.messages[key];
            const titled = group.rules.length > 1;
            const revision = `text:${titled}:${ruleRevision(rule)}`;
            const payload = rulePost(rule, titled);
            const message = await findDiscordItem(id => thread.messages.fetch({ message: id, force: true }), saved?.id, 10008);
            const owned = message?.author.id === botId;
            const card = owned && message.flags?.has(MessageFlags.IsComponentsV2);
            if (!owned || card) {
                await openThread();
                const posted = await thread.send({ ...payload, nonce: nonce(`${key}:text`), enforceNonce: true });
                record.messages[key] = { id: posted.id, revision, previousId: card ? message.id : saved?.previousId };
                await save();
            } else if (saved.revision !== revision) {
                await openThread();
                await message.edit({ ...payload, attachments: [] });
                record.messages[key].revision = revision;
                await save();
            }
            const current = record.messages[key];
            if (current.previousId) {
                const previous = await findDiscordItem(id => thread.messages.fetch({ message: id, force: true }), current.previousId, 10008);
                if (previous?.author.id === botId && previous.flags?.has(MessageFlags.IsComponentsV2)) {
                    await openThread();
                    await previous.delete().catch(error => { if (error.code !== 10008) throw error; });
                }
                delete current.previousId;
                await save();
            }
            count++;
        }
    }
    for (const [groupKey, record] of Object.entries(board)) {
        if (activeGroups.has(groupKey) || record.retired) continue;
        const starter = await findDiscordItem(id => channel.messages.fetch({ message: id, force: true }), record.starterId, 10008);
        const thread = await findDiscordItem(id => channel.guild.channels.fetch(id, { force: true }), record.starterId, 10003);
        if (thread) {
            if (thread.parentId !== channel.id || !thread.isThread()) throw new Error('invalid rules thread');
            if (thread.archived && Object.keys(record.messages).length) await thread.setArchived(false);
            for (const [key, saved] of Object.entries(record.messages)) {
                await removeRulePost(thread, saved, botId);
                delete record.messages[key];
                await save();
            }
            if (!thread.archived) await thread.setArchived(true);
        }
        if (starter?.author.id === botId) {
            const title = starter.content.split('\n', 1)[0];
            await starter.edit({ content: `${title}\n-# no longer in the rule list`, allowedMentions: { parse: [] } });
        }
        record.messages = {};
        record.retired = true;
        await save();
    }
    return count;
}

module.exports = {
    MAX_RULE_CONFIG_BYTES, validateRule, importRules, exportRules, effectiveRules, exactRuleId, ruleRevision, buildRuleModal,
    groupRulesForChannel, publishRuleGroups, rulePost
};

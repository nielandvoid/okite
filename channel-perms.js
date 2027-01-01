'use strict';

const { randomUUID } = require('node:crypto');
const {
    ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle, ChannelType, MessageFlags,
    OverwriteType, PermissionFlagsBits: P, PermissionsBitField, Routes, StringSelectMenuBuilder
} = require('discord.js');

const PAGE_SIZE = 25;
const PREVIEW_TTL = 10 * 60_000;
const UNDO_TTL = 7 * 86400_000;
const text = (value, size) => value.length <= size ? value : `${value.slice(0, size - 1)}…`;
const permissionName = (name) => name.replace(/([a-z])([A-Z])/g, '$1 $2');
const ephemeral = { flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } };
const canWrite = [P.ViewChannel, P.ManageChannels, P.ManageRoles];
const isCategory = (channel) => channel?.type === ChannelType.GuildCategory;
const unknownChannel = (error) => { if (error.code === 10003) return null; throw error; };

function snapshot(channel, subject) {
    return [...channel.permissionOverwrites.cache.values()]
        .filter(item => !subject || (item.type === subject.type && item.id === subject.id))
        .map(item => ({ id: item.id, type: item.type, allow: item.allow.bitfield.toString(), deny: item.deny.bitfield.toString() }))
        .sort((a, b) => a.type - b.type || a.id.localeCompare(b.id));
}

const equal = (before, after) => JSON.stringify(before) === JSON.stringify(after);
const children = (channels, id) => [...channels.values()].filter(c => c.parentId === id && c.permissionOverwrites)
    .sort((a, b) => a.rawPosition - b.rawPosition || a.id.localeCompare(b.id));

function buildPlan(channels, source, target, subject, copy) {
    const after = snapshot(source, subject);
    const targets = children(channels, target.id);
    if (copy) targets.push(target);
    const changes = [];
    for (const channel of targets) {
        const before = snapshot(channel, subject);
        if (!equal(before, after)) changes.push({ id: channel.id, name: channel.name, parentId: channel.parentId, before, after });
    }
    return { sourceId: source.id, desired: after, subject, copy, total: targets.length, changes };
}

function memberAccess(guild, member, overwrites) {
    const roles = [...member.roles.cache.values()];
    const base = roles.reduce((bits, role) => bits | role.permissions.bitfield, 0n);
    if (member.id === guild.ownerId || (base & P.Administrator)) return PermissionsBitField.All;
    const everyone = overwrites.find(item => item.id === guild.id);
    const memberOverwrite = overwrites.find(item => item.type === OverwriteType.Member && item.id === member.id);
    const roleIds = new Set(roles.map(role => role.id));
    const combined = overwrites.filter(item => item.type === OverwriteType.Role && item.id !== guild.id && roleIds.has(item.id))
        .reduce((bits, item) => ({ allow: bits.allow | BigInt(item.allow), deny: bits.deny | BigInt(item.deny) }), { allow: 0n, deny: 0n });
    const apply = (bits, overwrite) => overwrite ? (bits & ~BigInt(overwrite.deny)) | BigInt(overwrite.allow) : bits;
    return apply(apply(apply(base, everyone), combined), memberOverwrite);
}

function describePermission(channel, member, name) {
    const bit = P[name];
    const guild = channel.guild;
    const inherited = channel.isThread() ? channel.parent : channel;
    if (!inherited?.permissionOverwrites) return 'could not read the channel overrides.';
    const roles = [...member.roles.cache.values()];
    const grants = roles.filter(role => role.permissions.has(bit, false));
    const admins = roles.filter(role => role.permissions.has(P.Administrator, false));
    const overwrites = snapshot(inherited);
    const label = (type, id) => type === OverwriteType.Member ? `<@${id}>` : id === guild.id ? '@everyone' : `<@&${id}>`;
    const traces = [];
    if (channel.isThread()) traces.push(`inherits overrides from <#${inherited.id}>.`);
    if (member.id === guild.ownerId) return `**allowed:** server owner bypasses overrides.`;
    if (admins.length) return `**allowed:** ${admins.map(role => label(OverwriteType.Role, role.id)).join(', ')} grants Administrator.`;
    traces.push(grants.length ? `server roles grant it: ${grants.map(role => label(OverwriteType.Role, role.id)).join(', ')}.` : 'no server role grants it.');
    let roleAllows = false;
    let roleDenies = false;
    for (const item of overwrites) {
        if (item.type === OverwriteType.Role ? !member.roles.cache.has(item.id) : item.id !== member.id) continue;
        const action = BigInt(item.allow) & bit ? 'allows' : BigInt(item.deny) & bit ? 'denies' : null;
        if (action) traces.push(`${label(item.type, item.id)} override ${action} it.`);
        if (item.type === OverwriteType.Role && item.id !== guild.id) {
            roleAllows ||= action === 'allows';
            roleDenies ||= action === 'denies';
        }
    }
    if (roleAllows && roleDenies) traces.push('among role overrides, allow wins; a member override takes precedence.');
    const access = memberAccess(guild, member, overwrites);
    let allowed = Boolean(access & bit);
    if (allowed && !(access & P.ViewChannel)) {
        allowed = false;
        traces.push('View Channel is denied.');
    }
    if (allowed && member.isCommunicationDisabled?.() && ![P.ViewChannel, P.ReadMessageHistory].includes(bit)) {
        allowed = false;
        traces.push('the member is timed out.');
    }
    if (allowed && [P.EmbedLinks, P.AttachFiles, P.MentionEveryone, P.SendTTSMessages].includes(bit)) {
        const send = channel.isThread() ? P.SendMessagesInThreads : P.SendMessages;
        if (!(access & send)) {
            allowed = false;
            traces.push('sending messages is denied.');
        }
    }
    if (allowed && [P.Speak, P.Stream, P.UseVAD, P.PrioritySpeaker].includes(bit) && !(access & P.Connect)) {
        allowed = false;
        traces.push('Connect is denied.');
    }
    if (channel.isThread() && channel.archived) traces.push('this thread is archived.');
    if (channel.type === ChannelType.PrivateThread) traces.push('private thread membership can also limit access.');
    return [`**${allowed ? 'allowed' : 'denied'}:** ${permissionName(name)}`, ...traces].join('\n');
}

function detailLines(guild, changes, mentions = false) {
    const listBits = (mask) => new PermissionsBitField(BigInt(mask)).toArray(false).map(permissionName).join(', ') || 'none';
    const subject = (item) => {
        if (item.type === OverwriteType.Member) {
            return mentions ? `<@${item.id}>` : `${guild.members.cache.get(item.id)?.user.username ?? 'member'} (${item.id})`;
        }
        if (item.id === guild.id) return '@everyone';
        return mentions ? `<@&${item.id}>` : `${guild.roles.cache.get(item.id)?.name ?? 'role'} (${item.id})`;
    };
    return changes.flatMap(change => {
        const before = new Map(change.before.map(item => [item.id, item]));
        const after = new Map(change.after.map(item => [item.id, item]));
        const lines = [];
        for (const id of new Set([...before.keys(), ...after.keys()])) {
            const from = before.get(id);
            const to = after.get(id);
            if (equal(from, to)) continue;
            const describe = (item) => item ? `allow ${listBits(item.allow)}; deny ${listBits(item.deny)}` : 'no override';
            lines.push(`${mentions ? '`-`' : '-'} ${subject(to ?? from)}: ${describe(from)} → ${describe(to)}`);
        }
        return [mentions ? `<#${change.id}>` : `#${change.name} (${change.id})`, ...lines, ''];
    }).join('\n').trim();
}

function createPermissionTools(database, log) {
    const previews = new Map();
    const running = new Set();
    const reply = (interaction, content) => interaction.reply({ content, ...ephemeral });
    const button = (action, id, label, style = ButtonStyle.Secondary) =>
        new ButtonBuilder().setCustomId(`pc${action}:${id}`).setLabel(label).setStyle(style);

    function previewView(preview, guild, initial = false) {
        const { id, plan, page, selected } = preview;
        const offset = page * PAGE_SIZE;
        const entries = plan.changes.slice(offset, offset + PAGE_SIZE);
        const pages = Math.ceil(plan.changes.length / PAGE_SIZE);
        const subject = plan.subject && (plan.subject.type === OverwriteType.Role ? `<@&${plan.subject.id}>` : `<@${plan.subject.id}>`);
        const header = `${plan.copy ? 'copy' : 'sync'} ${subject ? `${subject}'s overrides` : 'all overrides'} from <#${plan.sourceId}>\n`
            + `${plan.changes.length} differ / ${plan.total - plan.changes.length} already match${plan.copy ? ' / includes the destination category' : ''}`;
        const rows = [];
        if (!plan.copy) {
            const picker = new StringSelectMenuBuilder().setCustomId(`pcpick:${id}`).setPlaceholder('pick channels')
                .setMinValues(0).setMaxValues(entries.length)
                .addOptions(entries.map(change => ({ label: text(`#${change.name}`, 100), value: change.id, default: selected.has(change.id) })));
            rows.push(new ActionRowBuilder().addComponents(picker));
        }
        const actions = [button('all', id, plan.copy ? 'Copy overrides' : 'Sync all', ButtonStyle.Primary)];
        if (!plan.copy) actions.push(button('apply', id, 'Sync selected').setDisabled(!selected.size));
        if (pages > 1) actions.push(button('prev', id, 'Previous').setDisabled(page === 0), button('next', id, 'Next').setDisabled(page + 1 === pages));
        actions.push(button('cancel', id, 'Cancel'));
        rows.push(new ActionRowBuilder().addComponents(actions));
        const details = detailLines(guild, entries, true);
        const footer = `page ${page + 1}/${pages}${plan.copy ? '' : ` / ${selected.size} selected`}`;
        const content = `${header}\n\n${text(details, 1450)}\n\n${footer}\nfull diff attached.`;
        const files = initial ? [new AttachmentBuilder(Buffer.from(detailLines(guild, plan.changes)), { name: 'permissions-diff.txt' })] : [];
        return { content, components: rows, ...(initial ? { files } : {}), allowedMentions: { parse: [] } };
    }

    async function readUndo(guildId) {
        const key = `perms_undo:${guildId}`;
        const { data, error } = await database.from('bot_state').select('value').eq('key', key).maybeSingle();
        if (error) throw error;
        const records = (data?.value ?? []).filter(row => Date.now() - row.at < UNDO_TTL);
        const save = async () => {
            const { error: failure } = await database.from('bot_state').upsert({
                key, value: records.slice(-20), updated_at: new Date().toISOString()
            }, { onConflict: 'key' });
            if (failure) throw failure;
        };
        return { records, save };
    }

    async function writeChange(guild, change, subject, reason) {
        const channel = await guild.channels.fetch(change.id, { force: true }).catch(unknownChannel);
        if (!channel?.permissionOverwrites || channel.parentId !== change.parentId || !equal(snapshot(channel, subject), change.before)) return false;
        const me = guild.members.me;
        if (!me || !channel.permissionsFor(me)?.has(canWrite)) return false;
        const current = snapshot(channel);
        const next = subject ? [...current.filter(item => item.id !== subject.id || item.type !== subject.type), ...change.after] : change.after;
        const access = new PermissionsBitField(memberAccess(guild, me, next));
        if (!access.has(canWrite)) return false;
        if (isCategory(channel)) {
            const all = await guild.channels.fetch();
            const original = all.get(channel.id);
            if (!original || !equal(snapshot(original), current)) return false;
            if (children(all, channel.id).some(child => equal(snapshot(child), current))) return false;
        }
        if (!subject) await channel.permissionOverwrites.set(next, reason);
        else if (change.after.length) {
            await channel.client.rest.put(Routes.channelPermission(channel.id, subject.id), { body: change.after[0], reason });
        } else {
            await channel.client.rest.delete(Routes.channelPermission(channel.id, subject.id), { reason });
        }
        return true;
    }

    async function apply(interaction, preview, selected) {
        const guild = interaction.guild;
        const { plan } = preview;
        const source = await guild.channels.fetch(plan.sourceId, { force: true }).catch(unknownChannel);
        if (!isCategory(source) || !equal(snapshot(source, plan.subject), plan.desired)) {
            return interaction.editReply({ content: 'the source permissions changed. open a new preview.', components: [], attachments: [] });
        }
        const { records, save } = await readUndo(guild.id);
        const record = { id: randomUUID(), at: Date.now(), subject: plan.subject, changes: [] };
        records.push(record);
        const changed = [];
        const skipped = [];
        for (const change of plan.changes.filter(item => !selected || selected.has(item.id))) {
            record.changes.push(change);
            await save();
            try {
                if (await writeChange(guild, change, plan.subject, `/perms ${plan.copy ? 'copy' : 'sync'} by ${interaction.user.id}`)) {
                    changed.push(change.id);
                    continue;
                }
                record.changes.pop();
                await save();
            } catch (error) {
                console.error('perms write error:', error.message);
            }
            skipped.push(change.id);
        }
        const undo = record.changes.length ? button('undo', record.id, 'Undo') : null;
        const result = `${changed.length} updated${skipped.length ? ` / ${skipped.length} skipped or failed: ${text(skipped.map(id => `<#${id}>`).join(' '), 1200)}` : ''}.`;
        if (undo) log(guild, {
            title: plan.copy ? 'permission overrides copied' : 'category permissions synced', kind: 'moderation',
            fields: [{ name: 'moderator', value: `<@${interaction.user.id}>` }, { name: 'result', value: result }],
            buttons: [undo]
        });
        return interaction.editReply({ content: result, components: undo ? [new ActionRowBuilder().addComponents(undo)] : [], attachments: [] });
    }

    async function undo(interaction, id) {
        const guild = interaction.guild;
        const { records, save } = await readUndo(guild.id);
        const record = records.find(row => row.id === id);
        if (!record?.changes.length) return interaction.editReply('nothing left to undo.');
        const subject = record.subject ?? (record.roleId ? { id: record.roleId, type: OverwriteType.Role } : null);
        let restored = 0;
        let skipped = 0;
        for (const change of [...record.changes]) {
            try {
                if (!(await writeChange(guild, { ...change, before: change.after, after: change.before }, subject, `/perms undo by ${interaction.user.id}`))) {
                    skipped++;
                    continue;
                }
                record.changes.splice(record.changes.indexOf(change), 1);
                await save();
                restored++;
            } catch (error) {
                console.error('perms undo error:', error.message);
                skipped++;
            }
        }
        const result = `${restored} restored${skipped ? ` / ${skipped} changed since then or could not be restored` : ''}.`;
        if (restored) log(guild, {
            title: 'permission changes undone', kind: 'moderation',
            fields: [{ name: 'moderator', value: `<@${interaction.user.id}>` }, { name: 'result', value: result }]
        });
        return interaction.editReply(result);
    }

    async function execute(interaction) {
        const { guild, options } = interaction;
        const sub = options.getSubcommand();
        await interaction.deferReply(ephemeral);
        if (sub === 'why') {
            const name = options.getString('permission', true);
            if (!Object.hasOwn(P, name)) return interaction.editReply('pick a permission from the suggestions.');
            const target = options.getChannel('channel', true);
            const channel = await guild.channels.fetch(target.id, { force: true }).catch(unknownChannel);
            const member = await guild.members.fetch({ user: options.getUser('user', true).id, force: true }).catch(error => {
                if (error.code === 10007) return null;
                throw error;
            });
            if (!channel || !member) return interaction.editReply('channel or member not found.');
            await guild.roles.fetch();
            if (channel.isThread() && channel.parentId) await guild.channels.fetch(channel.parentId, { force: true });
            return interaction.editReply({ content: text(describePermission(channel, member, name), 1950), allowedMentions: { parse: [] } });
        }
        const copy = sub === 'copy';
        const sourceId = options.getChannel(copy ? 'from' : 'category', true).id;
        const targetId = copy ? options.getChannel('to', true).id : sourceId;
        const role = options.getRole('role');
        const user = options.getUser('user');
        if (role && user) return interaction.editReply('choose either `role` or `user`.');
        if (copy && !role && !user) return interaction.editReply('choose a role or a user to copy.');
        const subject = role ? { id: role.id, type: OverwriteType.Role } : user ? { id: user.id, type: OverwriteType.Member } : null;
        if (copy && sourceId === targetId) return interaction.editReply('pick two different categories.');
        const all = await guild.channels.fetch();
        const source = all.get(sourceId);
        const target = all.get(targetId);
        if (!isCategory(source) || !isCategory(target)) return interaction.editReply('category not found.');
        const plan = buildPlan(all, source, target, subject, copy);
        if (!plan.changes.length) return interaction.editReply(plan.total ? 'all overrides already match.' : 'no channels in that category.');
        if (sub === 'diff') {
            const details = detailLines(guild, plan.changes, true);
            const header = `${plan.changes.length} differ / ${plan.total - plan.changes.length} already match`;
            return interaction.editReply({
                content: `${header}\n\n${text(details, 1550)}${details.length > 1550 ? '\nfull diff attached.' : ''}`,
                ...(details.length > 1550 ? { files: [new AttachmentBuilder(Buffer.from(detailLines(guild, plan.changes)), { name: 'permissions-diff.txt' })] } : {}),
                allowedMentions: { parse: [] }
            });
        }
        for (const [id, preview] of previews) if (Date.now() > preview.expires) previews.delete(id);
        const preview = { id: randomUUID(), guildId: guild.id, owner: interaction.user.id, plan, page: 0, selected: new Set(), expires: Date.now() + PREVIEW_TTL };
        previews.set(preview.id, preview);
        return interaction.editReply(previewView(preview, guild, true));
    }

    async function component(interaction) {
        if (!interaction.memberPermissions?.has(P.Administrator)) return reply(interaction, 'requires **Administrator**.');
        const [action, id] = interaction.customId.split(':');
        const preview = previews.get(id);
        const isUndo = action === 'pcundo';
        if (!isUndo && (!preview || preview.owner !== interaction.user.id || preview.guildId !== interaction.guildId || Date.now() > preview.expires)) {
            return reply(interaction, 'this preview expired or belongs to another admin.');
        }
        if (action === 'pccancel') {
            previews.delete(id);
            return interaction.update({ content: 'cancelled.', components: [], attachments: [] });
        }
        if (action === 'pcpick') {
            const visible = preview.plan.changes.slice(preview.page * PAGE_SIZE, (preview.page + 1) * PAGE_SIZE).map(change => change.id);
            for (const channelId of visible) {
                if (interaction.values.includes(channelId)) preview.selected.add(channelId);
                else preview.selected.delete(channelId);
            }
            return interaction.update(previewView(preview, interaction.guild));
        }
        if (action === 'pcnext' || action === 'pcprev') {
            const max = Math.ceil(preview.plan.changes.length / PAGE_SIZE) - 1;
            preview.page = Math.max(0, Math.min(max, preview.page + (action === 'pcnext' ? 1 : -1)));
            return interaction.update(previewView(preview, interaction.guild));
        }
        if (action === 'pcapply' && !preview.selected.size) return reply(interaction, 'pick at least one channel.');
        if (running.has(interaction.guildId)) return reply(interaction, 'another permission change is running.');
        running.add(interaction.guildId);
        try {
            if (isUndo) {
                await interaction.deferReply(ephemeral);
                return await undo(interaction, id);
            }
            previews.delete(id);
            await interaction.update({ content: 'applying permissions…', components: [], attachments: [] });
            return await apply(interaction, preview, action === 'pcapply' ? preview.selected : null);
        } catch (error) {
            console.error('permission operation error:', error.message);
            return interaction.editReply('could not finish the permission operation.').catch(() => null);
        } finally {
            running.delete(interaction.guildId);
        }
    }

    return { execute, component };
}

function autocompletePermission(interaction) {
    const search = interaction.options.getFocused().toLowerCase();
    return interaction.respond(Object.keys(P)
        .filter(name => name.toLowerCase().includes(search) || permissionName(name).toLowerCase().includes(search))
        .slice(0, 25).map(name => ({ name: permissionName(name), value: name })));
}

module.exports = { createPermissionTools, autocompletePermission, snapshot, buildPlan, describePermission };

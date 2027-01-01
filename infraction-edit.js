const { PermissionFlagsBits } = require('discord.js');
const { expandModerationOptions } = require('./prefix-target');

const editing = new Set();
const reasonKey = row => row.rule_id && row.rule_id !== 'custom' ? 'reason' : 'rule_text_snapshot';
const canEditDuration = row => ['mute', 'ban', 'manual'].includes(row.action_type) && row.status === 'active' &&
    !row.ended_at && (!row.expires_at || Date.parse(row.expires_at) > Date.now());

function editArgs(text) {
    text = expandModerationOptions(text);
    const flags = [...text.matchAll(/(?:^|\s)--(\S+)/g)];
    if (!flags.length || flags[0].index !== 0) return { error: 'use `--reason <text>` to change the reason.' };
    const result = {};
    for (const [i, flag] of flags.entries()) {
        const name = flag[1].toLowerCase();
        const key = name === 'r' ? 'rule' : name;
        if (!['duration', 'rule', 'reason'].includes(key)) return { error: 'use `--rule`, `--reason`, `--duration` or `--silent`.' };
        if (Object.hasOwn(result, key)) return { error: `specify \`--${key}\` only once.` };
        const value = text.slice(flag.index + flag[0].length, flags[i + 1]?.index).trim();
        if (!value) return { error: `missing value for \`--${key}\`.` };
        if (key === 'rule' && /\s/.test(value)) return { error: 'specify one rule ID. use `--reason` for the reason.' };
        result[key] = value;
    }
    return result;
}

async function applyEdit(database, interaction, row, reason, duration, maxTimeout, rule) {
    const key = reasonKey(row);
    const changes = {};
    if (reason?.length > 1000) return { error: 'reason too long (1000 chars)' };
    if (rule !== undefined) {
        const text = reason || row[key] || 'not specified';
        const next = {
            rule_id: rule?.id ?? null,
            rule_text_snapshot: rule ? (rule.text || rule.desc || rule.label) : text,
            reason: rule ? text : null
        };
        for (const [name, value] of Object.entries(next)) {
            if (value !== row[name]) changes[name] = value;
        }
    } else if (reason && reason !== row[key]) changes[key] = reason;
    const action = row.action_type;
    const { guild, memberPermissions } = interaction;
    let member;
    if (duration) {
        if (!canEditDuration(row)) return { error: 'only active mutes, bans and manual entries support duration edits.' };
        const mute = action === 'mute';
        if (action !== 'manual') {
            const flag = mute ? PermissionFlagsBits.ModerateMembers : PermissionFlagsBits.BanMembers;
            if (!memberPermissions?.has(flag)) return { error: `missing permission: **${mute ? 'Timeout Members' : 'Ban Members'}**` };
        }
        const end = duration.permanent ? null : Date.parse(row.created_at) + duration.ms;
        if (end !== null && (!Number.isFinite(end) || end > 253402300799999 || duration.ms < (mute ? 10000 : 1000))) {
            return { error: 'invalid duration.' };
        }
        if (end !== null && end <= Date.now()) return { error: 'that duration has already elapsed. durations count from the original infraction.' };
        if (end !== (row.expires_at ? Date.parse(row.expires_at) : null) || (duration.permanent && row.duration)) {
            changes.duration = duration.permanent ? null : duration.label;
            changes.expires_at = end === null ? null : new Date(end).toISOString();
        }
    }
    if (!Object.keys(changes).length) return { error: 'no changes. specify a new rule, reason or duration.' };
    if (editing.has(row.id)) return { error: 'this infraction is already being edited.' };
    editing.add(row.id);
    try {
        if ('duration' in changes && action !== 'manual') {
            const { data: active, error } = await database.from('infractions').select('id').eq('guild_id', guild.id)
                .eq('target_user_id', row.target_user_id).eq('action_type', action).is('ended_at', null);
            if (error || active.length !== 1 || active[0].id !== row.id) return { error: `could not identify a single active ${action} for this user.` };
            if (action === 'mute') {
                member = await guild.members.fetch({ user: row.target_user_id, force: true }).catch(() => null);
                if (!(member?.communicationDisabledUntilTimestamp > Date.now())) return { error: 'could not verify an active timeout.' };
                if (!member.moderatable) return { error: 'i can’t edit this timeout.' };
                if (guild.ownerId !== interaction.user.id && !(interaction.member?.roles?.highest?.comparePositionTo(member.roles.highest) > 0)) {
                    return { error: 'their top role is as high as yours or higher.' };
                }
            } else if (!await guild.bans.fetch({ user: row.target_user_id, force: true }).catch(() => null)) {
                return { error: 'could not verify an active ban.' };
            }
            if (!canEditDuration(row) || (changes.expires_at && Date.parse(changes.expires_at) <= Date.now())) {
                return { error: 'duration expired during the edit.' };
            }
        }
        const write = (before, patch) => database.from('infractions').update(patch).eq('guild_id', guild.id).eq('id', row.id)
            .eq('action_type', action).eq('status', row.status).is('ended_at', row.ended_at)
            .is('rule_id', before.rule_id).is('rule_text_snapshot', before.rule_text_snapshot).is('reason', before.reason)
            .is('duration', before.duration).select('*').maybeSingle();
        const { data, error } = await write(row, changes);
        if (error) throw error;
        if (!data) return { error: 'infraction changed. reopen it and try again.' };
        if (member) {
            const until = Math.min(Date.now() + maxTimeout, data.expires_at ? Date.parse(data.expires_at) : Infinity);
            try {
                await member.disableCommunicationUntil(until, `${interaction.user.username}: edit mute #${row.case_number} to ${duration.label}`);
            } catch (err) {
                const undo = Object.fromEntries(Object.keys(changes).map(k => [k, row[k]]));
                const reverted = await write(data, undo);
                console.error('timeout edit failed:', row.id, err.message, reverted.error?.message);
                return { error: reverted.data ? 'timeout update failed. infraction unchanged.' : 'timeout update failed. check the case and Discord timeout manually.' };
            }
        }
        return { data, changes };
    } finally {
        editing.delete(row.id);
    }
}

module.exports = { applyEdit, editArgs, canEditDuration, reasonKey, editing };

'use strict';

const DEFAULT_INTEGRITY = {
    enabled: false,
    watchBots: true,
    watchWebhooks: true,
    watchPerms: true,
    kickBots: false,
    deleteWebhooks: false,
    createLimit: 3
};

const DANGEROUS_PERM_NAMES = [
    'Administrator',
    'ManageGuild',
    'ManageRoles',
    'ManageChannels',
    'BanMembers',
    'KickMembers',
    'ManageWebhooks',
    'MentionEveryone',
    'ModerateMembers'
];

function diffAddedPerms(oldPerms, newPerms, flagBits) {
    const added = [];
    for (const name of DANGEROUS_PERM_NAMES) {
        const bit = flagBits[name];
        if (!bit) continue;
        const had = Boolean(oldPerms?.has?.(bit));
        const has = Boolean(newPerms?.has?.(bit));
        if (!had && has) added.push(name);
    }
    return added;
}

function diffEveryoneOverwrite(oldChannel, newChannel, guildId, flagBits) {
    const oldOw = oldChannel?.permissionOverwrites?.cache?.get?.(guildId);
    const newOw = newChannel?.permissionOverwrites?.cache?.get?.(guildId);
    const added = [];
    const watched = ['Administrator', 'ManageGuild', 'ManageRoles', 'ManageChannels', 'ManageWebhooks', 'MentionEveryone'];
    for (const name of watched) {
        const bit = flagBits[name];
        if (!bit) continue;
        const had = Boolean(oldOw?.allow?.has?.(bit));
        const has = Boolean(newOw?.allow?.has?.(bit));
        if (!had && has) added.push(name);
    }
    return added;
}

function diffGuildSettings(oldGuild, newGuild) {
    const changes = [];
    if (oldGuild?.name !== newGuild?.name) changes.push(`name: ${oldGuild?.name} -> ${newGuild?.name}`);
    if (oldGuild?.icon !== newGuild?.icon) changes.push('icon changed');
    if (oldGuild?.vanityURLCode !== newGuild?.vanityURLCode) changes.push(`vanity: ${oldGuild?.vanityURLCode || 'none'} -> ${newGuild?.vanityURLCode || 'none'}`);
    if (oldGuild?.verificationLevel !== newGuild?.verificationLevel) changes.push(`verification: ${oldGuild?.verificationLevel} -> ${newGuild?.verificationLevel}`);
    return changes;
}

function matchWebhookCreateEntry(entries, channelId, now = Date.now()) {
    for (const entry of entries?.values?.() ?? entries ?? []) {
        if (!entry || now - entry.createdTimestamp >= 10000) continue;
        const entryChannel = entry.target?.channelId ?? entry.changes?.find?.(c => c.key === 'channel_id')?.new ?? null;
        if (entryChannel === channelId) return entry;
    }
    return null;
}

module.exports = {
    DEFAULT_INTEGRITY,
    DANGEROUS_PERM_NAMES,
    diffAddedPerms,
    diffEveryoneOverwrite,
    diffGuildSettings,
    matchWebhookCreateEntry
};

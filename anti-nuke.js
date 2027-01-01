'use strict';

const { randomUUID } = require('node:crypto');

const DEFAULT_CONFIG = {
    enabled: false,
    proxyMod: false,
    stripRoles: true,
    includeAdmins: false,
    banLimit: 5,
    kickLimit: 7,
    windowMinutes: 10,
    muteLimit: 10,
    muteWindowMinutes: 30,
    channelLimit: 2,
    roleLimit: 2,
    auditWindowMinutes: 5
};

const ACTION_BUCKET = {
    ban: 'ban',
    softban: 'ban',
    unban: 'ban',
    kick: 'kick',
    mute: 'mute',
    channel: 'channel',
    role: 'role'
};

function createWindowTracker() {
    const buckets = new Map();

    function prune(list, cutoff) {
        let i = 0;
        while (i < list.length && list[i] < cutoff) i++;
        if (i > 0) list.splice(0, i);
    }

    function check(guildId, userId, action, { limit, windowMs, now = Date.now(), record = true }) {
        const bucket = ACTION_BUCKET[action] || action;
        const key = `${guildId}:${userId}:${bucket}`;
        const cutoff = now - windowMs;
        let list = buckets.get(key);
        if (!list) {
            list = [];
            buckets.set(key, list);
        }
        prune(list, cutoff);
        const projected = record ? list.length + 1 : list.length;
        if (projected > limit) {
            return { ok: false, bucket, count: projected, limit, windowMs };
        }
        if (record) list.push(now);
        return { ok: true, bucket, count: list.length, limit, windowMs };
    }

    function reset(guildId, userId) {
        const prefix = userId ? `${guildId}:${userId}:` : `${guildId}:`;
        for (const key of buckets.keys()) {
            if (key.startsWith(prefix)) buckets.delete(key);
        }
    }

    return { check, reset };
}

function isProtectedChannel(channelId, guildCfg, logKeys) {
    if (!channelId || !guildCfg) return false;
    for (const key of logKeys) {
        if (guildCfg[key] && guildCfg[key] === channelId) return true;
    }
    return false;
}

function hasModRole(member, modRoleId) {
    if (!member || !modRoleId) return false;
    return Boolean(member.roles?.cache?.has?.(modRoleId));
}

function removableRoles(member, guild, modRoleId, destructiveFlags) {
    if (!member || !guild?.members?.me) return [];
    const meTop = guild.members.me.roles?.highest;
    return [...(member.roles?.cache?.values?.() ?? [])].filter(role => {
        if (!role || role.id === guild.id || role.managed) return false;
        if (meTop && role.position >= meTop.position) return false;
        if (modRoleId && role.id === modRoleId) return true;
        return destructiveFlags.some(flag => role.permissions?.has?.(flag));
    }).map(role => role.id);
}

function createSuspensionStore(getDb) {
    const memory = new Map();

    const db = () => {
        const d = typeof getDb === 'function' ? getDb() : getDb;
        return d?.db ?? null;
    };

    function rowToObj(row) {
        if (!row) return null;
        return {
            ...row,
            removed_roles: typeof row.removed_roles === 'string' ? JSON.parse(row.removed_roles) : (row.removed_roles || [])
        };
    }

    function create(entry) {
        const rec = {
            id: entry.id || randomUUID(),
            guild_id: entry.guild_id,
            user_id: entry.user_id,
            reason: entry.reason,
            action: entry.action,
            count: entry.count,
            limit_val: entry.limit_val,
            window_seconds: entry.window_seconds,
            removed_roles: entry.removed_roles || [],
            source: entry.source || 'proxy',
            status: 'active',
            created_at: entry.created_at || new Date().toISOString(),
            resolved_at: null,
            resolved_by: null
        };
        const conn = db();
        if (conn) {
            conn.prepare(
                `INSERT INTO anti_nuke_suspensions (id, guild_id, user_id, reason, action, count, limit_val, window_seconds, removed_roles, source, status, created_at, resolved_at, resolved_by)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            ).run(
                rec.id, rec.guild_id, rec.user_id, rec.reason, rec.action, rec.count,
                rec.limit_val, rec.window_seconds, JSON.stringify(rec.removed_roles),
                rec.source, rec.status, rec.created_at, rec.resolved_at, rec.resolved_by
            );
            return rec;
        }
        memory.set(rec.id, rec);
        return rec;
    }

    function get(id) {
        const conn = db();
        if (conn) return rowToObj(conn.prepare('SELECT * FROM anti_nuke_suspensions WHERE id = ?').get(id));
        return memory.get(id) ?? null;
    }

    function getActiveForUser(guildId, userId) {
        const conn = db();
        if (conn) {
            return rowToObj(
                conn.prepare('SELECT * FROM anti_nuke_suspensions WHERE guild_id = ? AND user_id = ? AND status = ? ORDER BY created_at DESC LIMIT 1')
                    .get(guildId, userId, 'active')
            );
        }
        return [...memory.values()]
            .filter(r => r.guild_id === guildId && r.user_id === userId && r.status === 'active')
            .sort((a, b) => b.created_at.localeCompare(a.created_at))[0] ?? null;
    }

    function listActive(guildId) {
        const conn = db();
        if (conn) {
            return conn.prepare('SELECT * FROM anti_nuke_suspensions WHERE guild_id = ? AND status = ? ORDER BY created_at DESC')
                .all(guildId, 'active').map(rowToObj);
        }
        return [...memory.values()]
            .filter(r => r.guild_id === guildId && r.status === 'active')
            .sort((a, b) => b.created_at.localeCompare(a.created_at));
    }

    function resolve(id, status, by) {
        const resolvedAt = new Date().toISOString();
        const conn = db();
        if (conn) {
            conn.prepare('UPDATE anti_nuke_suspensions SET status = ?, resolved_at = ?, resolved_by = ? WHERE id = ?')
                .run(status, resolvedAt, by ?? null, id);
            return get(id);
        }
        const rec = memory.get(id);
        if (!rec) return null;
        rec.status = status;
        rec.resolved_at = resolvedAt;
        rec.resolved_by = by ?? null;
        return rec;
    }

    return { create, get, getActiveForUser, listActive, resolve };
}

module.exports = {
    DEFAULT_CONFIG,
    ACTION_BUCKET,
    createWindowTracker,
    isProtectedChannel,
    hasModRole,
    removableRoles,
    createSuspensionStore
};

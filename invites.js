'use strict';

function snapInvite(invite) {
    return {
        code: invite.code,
        uses: invite.uses ?? 0,
        maxUses: invite.maxUses ?? 0,
        maxAge: invite.maxAge ?? 0,
        temporary: Boolean(invite.temporary),
        channelId: invite.channelId ?? invite.channel?.id ?? null,
        inviterId: invite.inviterId ?? invite.inviter?.id ?? null,
        inviterName: invite.inviter?.username ?? invite.inviter?.tag ?? null,
        expiresAt: invite.expiresAt ? invite.expiresAt.toISOString() : null
    };
}

function createInviteTracker({ getDatabase }) {
    const caches = new Map();
    const vanities = new Map();
    const queues = new Map();

    const withLock = (guildId, fn) => {
        const prev = queues.get(guildId) ?? Promise.resolve();
        const next = prev.then(fn, fn);
        queues.set(guildId, next.finally(() => {
            if (queues.get(guildId) === next) queues.delete(guildId);
        }));
        return next;
    };

    async function fetchSnapshot(guild) {
        const fetched = await guild.invites.fetch();
        const map = new Map();
        for (const inv of fetched.values()) map.set(inv.code, snapInvite(inv));
        let vanity = null;
        if (guild.vanityURLCode && typeof guild.fetchVanityData === 'function') {
            const data = await guild.fetchVanityData().catch(() => null);
            if (data?.code) vanity = { code: data.code, uses: data.uses ?? 0 };
        }
        return { map, vanity };
    }

    async function warmGuild(guild) {
        try {
            const { map, vanity } = await fetchSnapshot(guild);
            caches.set(guild.id, map);
            if (vanity) vanities.set(guild.id, vanity);
            else vanities.delete(guild.id);
            return { ok: true, count: map.size };
        } catch (err) {
            return { ok: false, error: err?.message ?? String(err) };
        }
    }

    function onCreate(invite) {
        const info = snapInvite(invite);
        const guildId = invite.guild?.id;
        if (guildId) {
            let map = caches.get(guildId);
            if (!map) { map = new Map(); caches.set(guildId, map); }
            map.set(info.code, info);
        }
        return info;
    }

    function onDelete(invite) {
        const guildId = invite.guild?.id;
        const map = guildId ? caches.get(guildId) : null;
        const cached = map?.get(invite.code) ?? null;
        if (map) map.delete(invite.code);
        return cached ?? snapInvite(invite);
    }

    function saveJoin(guildId, userId, record) {
        const database = getDatabase();
        if (!database) return null;
        const now = new Date().toISOString();
        database.db.prepare(
            `INSERT INTO member_invites (guild_id, user_id, invite_code, inviter_id, inviter_name, source, joined_at, left_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, NULL)
             ON CONFLICT(guild_id, user_id) DO UPDATE SET
               invite_code=excluded.invite_code,
               inviter_id=excluded.inviter_id,
               inviter_name=excluded.inviter_name,
               source=excluded.source,
               joined_at=excluded.joined_at,
               left_at=NULL`
        ).run(guildId, userId, record.code ?? null, record.inviterId ?? null, record.inviterName ?? null, record.source, now);
        return { guild_id: guildId, user_id: userId, invite_code: record.code ?? null, inviter_id: record.inviterId ?? null, inviter_name: record.inviterName ?? null, source: record.source, joined_at: now, left_at: null };
    }

    function getJoinSource(guildId, userId) {
        const database = getDatabase();
        if (!database) return null;
        return database.db.prepare(
            'SELECT guild_id, user_id, invite_code, inviter_id, inviter_name, source, joined_at, left_at FROM member_invites WHERE guild_id = ? AND user_id = ?'
        ).get(guildId, userId) ?? null;
    }

    function getStats(guildId, inviterId) {
        const database = getDatabase();
        if (!database || !inviterId) return { joins: 0, left: 0, net: 0 };
        const row = database.db.prepare(
            `SELECT COUNT(*) AS joins, COALESCE(SUM(CASE WHEN left_at IS NOT NULL THEN 1 ELSE 0 END), 0) AS left_count
             FROM member_invites WHERE guild_id = ? AND inviter_id = ? AND source = 'invite'`
        ).get(guildId, inviterId);
        const joins = Number(row?.joins ?? 0);
        const left = Number(row?.left_count ?? 0);
        return { joins, left, net: joins - left };
    }

    function getLeaderboard(guildId, limit = 10) {
        const database = getDatabase();
        if (!database) return [];
        const rows = database.db.prepare(
            `SELECT inviter_id, MAX(inviter_name) AS inviter_name,
                    COUNT(*) AS joins,
                    COALESCE(SUM(CASE WHEN left_at IS NOT NULL THEN 1 ELSE 0 END), 0) AS left_count,
                    COUNT(*) - COALESCE(SUM(CASE WHEN left_at IS NOT NULL THEN 1 ELSE 0 END), 0) AS net
             FROM member_invites
             WHERE guild_id = ? AND source = 'invite' AND inviter_id IS NOT NULL
             GROUP BY inviter_id
             ORDER BY net DESC, joins DESC
             LIMIT ?`
        ).all(guildId, Math.max(1, Math.min(25, limit)));
        return rows.map(r => ({
            inviterId: r.inviter_id,
            inviterName: r.inviter_name,
            joins: Number(r.joins),
            left: Number(r.left_count),
            net: Number(r.net)
        }));
    }

    function recordLeave(guildId, userId) {
        const row = getJoinSource(guildId, userId);
        if (!row) return null;
        const database = getDatabase();
        const now = new Date().toISOString();
        database.db.prepare(
            'UPDATE member_invites SET left_at = ? WHERE guild_id = ? AND user_id = ?'
        ).run(now, guildId, userId);
        const updated = { ...row, left_at: now };
        const stats = updated.source === 'invite' && updated.inviter_id ? getStats(guildId, updated.inviter_id) : null;
        return { row: updated, stats };
    }

    function resolveJoin(guild, member) {
        return withLock(guild.id, async () => {
            const prev = caches.get(guild.id);
            const prevVanity = vanities.get(guild.id) ?? null;
            let result = { source: 'unknown', code: null, inviterId: null, inviterName: null, inviteUses: null };
            let fetched;
            try {
                fetched = await fetchSnapshot(guild);
            } catch {
                const row = saveJoin(guild.id, member.id, result);
                return { ...result, row, stats: null };
            }
            const { map: next, vanity: nextVanity } = fetched;
            if (prev) {
                const bumped = [];
                const freshOne = [];
                for (const [code, info] of next.entries()) {
                    const old = prev.get(code);
                    if (old && info.uses > old.uses) bumped.push(info);
                    else if (!old && info.uses === 1) freshOne.push(info);
                }
                const exhausted = [];
                for (const [code, old] of prev.entries()) {
                    if (!next.has(code) && old.maxUses > 0 && old.uses + 1 === old.maxUses) {
                        exhausted.push({ ...old, uses: old.maxUses });
                    }
                }
                const vanityBumped = Boolean(nextVanity && prevVanity && nextVanity.code === prevVanity.code && nextVanity.uses > prevVanity.uses);
                if (bumped.length === 1 && !vanityBumped) {
                    const inv = bumped[0];
                    result = { source: 'invite', code: inv.code, inviterId: inv.inviterId, inviterName: inv.inviterName, inviteUses: inv.uses };
                } else if (vanityBumped && bumped.length === 0) {
                    result = { source: 'vanity', code: nextVanity.code, inviterId: null, inviterName: null, inviteUses: nextVanity.uses };
                } else if (bumped.length === 0 && !vanityBumped && freshOne.length === 1 && exhausted.length === 0) {
                    const inv = freshOne[0];
                    result = { source: 'invite', code: inv.code, inviterId: inv.inviterId, inviterName: inv.inviterName, inviteUses: inv.uses };
                } else if (bumped.length === 0 && !vanityBumped && exhausted.length === 1 && freshOne.length === 0) {
                    const inv = exhausted[0];
                    result = { source: 'invite', code: inv.code, inviterId: inv.inviterId, inviterName: inv.inviterName, inviteUses: inv.uses };
                }
            }
            caches.set(guild.id, next);
            if (nextVanity) vanities.set(guild.id, nextVanity);
            else vanities.delete(guild.id);
            const row = saveJoin(guild.id, member.id, result);
            const stats = result.source === 'invite' && result.inviterId ? getStats(guild.id, result.inviterId) : null;
            return { ...result, row, stats };
        });
    }

    function formatInviter(row) {
        if (!row || row.source === 'unknown') return 'unknown';
        if (row.source === 'vanity') return 'vanity';
        const id = row.inviter_id ?? row.inviterId;
        const rawName = row.inviter_name ?? row.inviterName;
        const name = rawName ? String(rawName).replace(/([\\*_~`|])/g, '\\$1') : null;
        if (id && name) return `<@${id}> (${name} / \`${id}\`)`;
        if (id) return `<@${id}> (\`${id}\`)`;
        return 'unknown';
    }

    function formatInviteCode(row) {
        const code = row?.invite_code ?? row?.code;
        if (!code) return null;
        return row.source === 'vanity' ? `discord.gg/${code}` : `\`${code}\``;
    }

    return {
        warmGuild,
        onCreate,
        onDelete,
        resolveJoin,
        recordLeave,
        getJoinSource,
        getStats,
        getLeaderboard,
        formatInviter,
        formatInviteCode
    };
}

module.exports = { createInviteTracker, snapInvite };

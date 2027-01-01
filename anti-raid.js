'use strict';

const { randomUUID } = require('node:crypto');

function formatSpan(ms) {
    const secs = Math.max(1, Math.round(ms / 1000));
    if (secs < 60) return `${secs}s`;
    const mins = Math.floor(secs / 60);
    const rem = secs % 60;
    return rem ? `${mins}m ${rem}s` : `${mins}m`;
}

function evaluateWave(events, { threshold = 4, windowMs = 60_000, chainEnabled = true, chainWindowMs = 10 * 60_000, now = Date.now() } = {}) {
    const inviteEvents = events.filter(e => e.source === 'invite' && e.inviteCode && e.userId);
    if (!inviteEvents.length) return null;

    const burstCutoff = now - windowMs;
    const byCode = new Map();
    for (const ev of inviteEvents) {
        if (ev.joinedAtMs < burstCutoff) continue;
        if (!byCode.has(ev.inviteCode)) byCode.set(ev.inviteCode, new Map());
        byCode.get(ev.inviteCode).set(ev.userId, ev);
    }

    let burst = null;
    for (const [code, usersMap] of byCode.entries()) {
        if (usersMap.size >= threshold && (!burst || usersMap.size > burst.entries.length)) {
            burst = { kind: 'same_invite', primaryCode: code, entries: [...usersMap.values()] };
        }
    }

    let chain = null;
    if (chainEnabled) {
        const chainCutoff = now - chainWindowMs;
        const recent = inviteEvents.filter(e => e.joinedAtMs >= chainCutoff);
        const byUser = new Map();
        for (const ev of recent) byUser.set(ev.userId, ev);

        const parent = new Map();
        const find = (x) => {
            if (!parent.has(x)) parent.set(x, x);
            while (parent.get(x) !== x) {
                parent.set(x, parent.get(parent.get(x)));
                x = parent.get(x);
            }
            return x;
        };
        const union = (a, b) => {
            const ra = find(a), rb = find(b);
            if (ra !== rb) parent.set(rb, ra);
        };

        const codeOwner = new Map();
        for (const ev of recent) {
            find(ev.userId);
            if (codeOwner.has(ev.inviteCode)) union(ev.userId, codeOwner.get(ev.inviteCode));
            else codeOwner.set(ev.inviteCode, ev.userId);
            if (ev.inviterId && byUser.has(ev.inviterId)) union(ev.userId, ev.inviterId);
        }

        const groups = new Map();
        for (const ev of byUser.values()) {
            const root = find(ev.userId);
            if (!groups.has(root)) groups.set(root, []);
            groups.get(root).push(ev);
        }

        for (const group of groups.values()) {
            if (group.length < 3) continue;
            const ids = new Set(group.map(e => e.userId));
            const hasChildEdge = group.some(e => e.inviterId && ids.has(e.inviterId));
            if (!hasChildEdge) continue;
            const depthMemo = new Map();
            const depth = (uid, visiting = new Set()) => {
                if (depthMemo.has(uid)) return depthMemo.get(uid);
                if (visiting.has(uid)) return 1;
                visiting.add(uid);
                const ev = byUser.get(uid);
                const d = ev?.inviterId && ids.has(ev.inviterId) ? 1 + depth(ev.inviterId, visiting) : 1;
                visiting.delete(uid);
                depthMemo.set(uid, d);
                return d;
            };
            const maxDepth = Math.max(...group.map(e => depth(e.userId)));
            if (maxDepth >= 2 && (!chain || group.length > chain.entries.length)) {
                chain = { kind: 'invite_chain', entries: group, chainDepth: maxDepth };
            }
        }
    }

    if (!burst && !chain) return null;

    const merged = new Map();
    if (burst) for (const e of burst.entries) merged.set(e.userId, e);
    if (chain) {
        if (!burst || chain.entries.some(e => merged.has(e.userId))) {
            for (const e of chain.entries) merged.set(e.userId, e);
        }
    }
    const entries = [...merged.values()].sort((a, b) => a.joinedAtMs - b.joinedAtMs);
    const codes = [...new Set(entries.map(e => e.inviteCode).filter(Boolean))];
    const spanMs = entries.length > 1 ? entries[entries.length - 1].joinedAtMs - entries[0].joinedAtMs : 0;
    const kind = burst ? 'same_invite' : 'invite_chain';
    const chainDepth = chain?.chainDepth ?? 1;
    const summary = kind === 'same_invite'
        ? `${entries.length} joins via ${codes.length === 1 ? `\`${codes[0]}\`` : `${codes.length} linked invites`} in ${formatSpan(spanMs)}`
        : `${entries.length}-user invite chain (${chainDepth} hops) across ${codes.map(c => `\`${c}\``).join(', ')} in ${formatSpan(spanMs)}`;

    return {
        kind,
        users: entries.map(e => e.userId),
        codes,
        chainDepth,
        spanMs,
        entries,
        summary
    };
}

function createAntiRaidController({ getDatabase }) {
    const handled = new Map();

    function pruneHandled(now = Date.now()) {
        for (const [key, exp] of handled.entries()) {
            if (exp <= now) handled.delete(key);
        }
    }

    function filterUnhandled(guildId, userIds, now = Date.now()) {
        pruneHandled(now);
        return userIds.filter(id => !handled.has(`${guildId}:${id}`));
    }

    function markHandled(guildId, userIds, ttlMs = 15 * 60_000) {
        const exp = Date.now() + ttlMs;
        for (const id of userIds) handled.set(`${guildId}:${id}`, exp);
    }

    function recentJoins(guildId, windowMs, now = Date.now()) {
        const database = getDatabase();
        if (!database) return [];
        const since = new Date(now - windowMs).toISOString();
        const rows = database.db.prepare(
            `SELECT user_id, invite_code, inviter_id, source, joined_at
             FROM member_invites
             WHERE guild_id = ? AND source = 'invite' AND invite_code IS NOT NULL AND joined_at >= ?
             ORDER BY joined_at ASC`
        ).all(guildId, since);
        return rows.map(r => ({
            userId: r.user_id,
            inviteCode: r.invite_code,
            inviterId: r.inviter_id,
            source: r.source,
            joinedAtMs: Date.parse(r.joined_at)
        }));
    }

    function saveWave(wave) {
        const database = getDatabase();
        if (!database) return null;
        const id = wave.id || randomUUID().slice(0, 8);
        const row = {
            id,
            guild_id: wave.guildId,
            kind: wave.kind,
            summary: wave.summary,
            user_ids: wave.userIds ?? [],
            invite_codes: wave.inviteCodes ?? [],
            banned_ids: wave.bannedIds ?? [],
            revoked_codes: wave.revokedCodes ?? [],
            slowmode_backup: wave.slowmodeBackup ?? [],
            slowmode_seconds: wave.slowmodeSeconds ?? 0,
            invites_paused_until: wave.invitesPausedUntil ?? null,
            status: wave.status ?? 'active',
            created_at: new Date().toISOString(),
            lifted_at: null
        };
        database.db.prepare(
            `INSERT INTO anti_raid_waves (id, guild_id, kind, summary, user_ids, invite_codes, banned_ids, revoked_codes, slowmode_backup, slowmode_seconds, invites_paused_until, status, created_at, lifted_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
            row.id, row.guild_id, row.kind, row.summary,
            JSON.stringify(row.user_ids), JSON.stringify(row.invite_codes),
            JSON.stringify(row.banned_ids), JSON.stringify(row.revoked_codes),
            JSON.stringify(row.slowmode_backup), row.slowmode_seconds,
            row.invites_paused_until, row.status, row.created_at, row.lifted_at
        );
        return row;
    }

    function decodeWave(r) {
        if (!r) return null;
        return {
            ...r,
            user_ids: JSON.parse(r.user_ids || '[]'),
            invite_codes: JSON.parse(r.invite_codes || '[]'),
            banned_ids: JSON.parse(r.banned_ids || '[]'),
            revoked_codes: JSON.parse(r.revoked_codes || '[]'),
            slowmode_backup: JSON.parse(r.slowmode_backup || '[]')
        };
    }

    function getWave(waveId) {
        const database = getDatabase();
        if (!database) return null;
        const r = database.db.prepare('SELECT * FROM anti_raid_waves WHERE id = ?').get(waveId);
        return decodeWave(r);
    }

    function getLatestWave(guildId) {
        const database = getDatabase();
        if (!database) return null;
        const r = database.db.prepare('SELECT * FROM anti_raid_waves WHERE guild_id = ? ORDER BY created_at DESC LIMIT 1').get(guildId);
        return decodeWave(r);
    }

    function getActiveSlowmodeWave(guildId) {
        const database = getDatabase();
        if (!database) return null;
        const rows = database.db.prepare(
            "SELECT * FROM anti_raid_waves WHERE guild_id = ? AND slowmode_backup != '[]' ORDER BY created_at DESC LIMIT 5"
        ).all(guildId);
        return rows.map(decodeWave).find(w => w.slowmode_backup.length > 0) ?? null;
    }

    function updateWave(waveId, patch) {
        const database = getDatabase();
        if (!database) return;
        const allowed = new Set(['banned_ids', 'revoked_codes', 'slowmode_backup', 'slowmode_seconds', 'invites_paused_until', 'status', 'lifted_at']);
        const sets = [];
        const vals = [];
        for (const [k, v] of Object.entries(patch)) {
            if (!allowed.has(k)) continue;
            sets.push(`${k} = ?`);
            vals.push(Array.isArray(v) ? JSON.stringify(v) : v);
        }
        if (!sets.length) return;
        vals.push(waveId);
        database.db.prepare(`UPDATE anti_raid_waves SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
    }

    return {
        recentJoins,
        filterUnhandled,
        markHandled,
        saveWave,
        getWave,
        getLatestWave,
        getActiveSlowmodeWave,
        updateWave
    };
}

module.exports = { evaluateWave, createAntiRaidController, formatSpan };

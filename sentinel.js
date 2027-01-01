'use strict';

const DANGEROUS_EXTENSIONS = new Set([
    '.exe', '.scr', '.bat', '.cmd', '.msi', '.vbs', '.ps1', '.hta', '.com', '.pif', '.lnk', '.jar', '.dll', '.reg', '.wsf'
]);

const DEFAULT_SENTINEL = {
    enabled: false,
    floodCount: 5,
    floodSeconds: 5,
    dupCount: 5,
    dupSeconds: 10,
    dupMinLength: 4,
    mentionLimit: 6,
    newlineLimit: 25,
    charLimit: 0,
    blockFiles: true,
    threadLimit: 3,
    vcJoinLimit: 5,
    action: 'mute',
    muteDuration: '10m'
};

function findDangerousFiles(attachments) {
    const hits = [];
    for (const att of attachments || []) {
        const name = String(att?.name || '').toLowerCase().trim();
        const dot = name.lastIndexOf('.');
        if (dot === -1) continue;
        const ext = name.slice(dot);
        if (DANGEROUS_EXTENSIONS.has(ext)) hits.push(att.name);
    }
    return hits;
}

function countMentions(message) {
    const ids = new Set();
    for (const id of message?.mentions?.users?.keys?.() ?? []) ids.add(`u:${id}`);
    for (const id of message?.mentions?.roles?.keys?.() ?? []) ids.add(`r:${id}`);
    const everyone = Boolean(message?.mentions?.everyone);
    return { count: ids.size, everyone };
}

function countNewlines(text) {
    const matches = String(text || '').match(/\n/g);
    return matches ? matches.length : 0;
}

function normalizeDup(content, minLength = 4) {
    const floor = Math.max(1, Number(minLength) || 4);
    const text = String(content || '').toLowerCase().replace(/\s+/g, ' ').trim();
    return text.length >= floor ? text : null;
}

function snapshotMessage(message, now) {
    const files = [];
    for (const att of message.attachments?.values?.() ?? message.attachments ?? []) {
        if (att?.name) files.push(att.url ? `${att.name} (${att.url})` : String(att.name));
    }
    return {
        id: message.id,
        at: message.createdTimestamp || now,
        content: String(message.content ?? ''),
        files
    };
}

function prune(list, cutoff) {
    let i = 0;
    while (i < list.length && list[i].at < cutoff) i++;
    if (i > 0) list.splice(0, i);
}

function createSentinel() {
    const floodMap = new Map();
    const dupMap = new Map();
    const threadMap = new Map();
    const vcMap = new Map();
    const cooldown = new Map();

    function checkCooldown(key, now, ms = 15_000) {
        const until = cooldown.get(key) ?? 0;
        if (until > now) return false;
        cooldown.set(key, now + ms);
        return true;
    }

    function checkMessage(message, cfg = {}, now = Date.now()) {
        const s = { ...DEFAULT_SENTINEL, ...cfg };
        if (!s.enabled) return null;
        const guildId = message.guildId ?? message.guild?.id;
        const channelId = message.channelId;
        const userId = message.author?.id;
        if (!guildId || !channelId || !userId) return null;

        const baseKey = `${guildId}:${channelId}:${userId}`;
        if ((cooldown.get(baseKey) ?? 0) > now) return { kind: 'cooldown', ids: [message.id] };

        const snap = snapshotMessage(message, now);

        const dangerous = s.blockFiles ? findDangerousFiles(message.attachments?.values?.() ?? message.attachments ?? []) : [];
        if (dangerous.length) {
            if (!checkCooldown(baseKey, now)) return null;
            return { kind: 'file', reason: `restricted filetype (${dangerous.slice(0, 3).join(', ')})`, ids: [message.id], files: dangerous, entries: [snap] };
        }

        const mentions = countMentions(message);
        if (mentions.everyone || mentions.count >= s.mentionLimit) {
            if (!checkCooldown(baseKey, now)) return null;
            const detail = mentions.everyone ? 'unauthorized @everyone / @here' : `mass-mentions (${mentions.count} / msg)`;
            return { kind: 'mentions', reason: detail, ids: [message.id], entries: [snap] };
        }

        const newlines = countNewlines(message.content);
        if (s.newlineLimit > 0 && newlines >= s.newlineLimit) {
            if (!checkCooldown(baseKey, now)) return null;
            return { kind: 'wall', reason: `textwall (${newlines} lines)`, ids: [message.id], entries: [snap] };
        }

        if (s.charLimit > 0) {
            const chars = Array.from(message.content ?? '').length;
            if (chars >= s.charLimit) {
                if (!checkCooldown(baseKey, now)) return null;
                return { kind: 'wall', reason: `textwall (${chars} chars)`, ids: [message.id], entries: [snap] };
            }
        }

        const floodWindow = s.floodSeconds * 1000;
        let fList = floodMap.get(baseKey);
        if (!fList) { fList = []; floodMap.set(baseKey, fList); }
        prune(fList, now - floodWindow);
        fList.push(snap);
        if (fList.length >= s.floodCount) {
            const entries = fList.slice();
            const ids = entries.map(x => x.id);
            fList.length = 0;
            checkCooldown(baseKey, now);
            return { kind: 'flood', reason: `text-flood (${ids.length} msgs / ${s.floodSeconds}s)`, ids, entries };
        }

        const sig = s.dupCount > 0 ? normalizeDup(message.content, s.dupMinLength) : null;
        if (sig) {
            const dupKey = `${baseKey}:${sig.slice(0, 80)}`;
            const dupWindow = s.dupSeconds * 1000;
            let dList = dupMap.get(dupKey);
            if (!dList) { dList = []; dupMap.set(dupKey, dList); }
            prune(dList, now - dupWindow);
            dList.push(snap);
            if (dList.length >= s.dupCount) {
                const entries = dList.slice();
                const ids = entries.map(x => x.id);
                dList.length = 0;
                checkCooldown(baseKey, now);
                return { kind: 'duplicate-payloads', reason: `duplicate-payloads (${ids.length}x / ${s.dupSeconds}s)`, ids, entries };
            }
        }

        return null;
    }

    function checkThreadCreate(guildId, userId, cfg = {}, now = Date.now()) {
        const s = { ...DEFAULT_SENTINEL, ...cfg };
        if (!s.enabled || s.threadLimit <= 0 || !guildId || !userId) return null;
        const key = `${guildId}:thread:${userId}`;
        let list = threadMap.get(key);
        if (!list) { list = []; threadMap.set(key, list); }
        prune(list, now - 60_000);
        list.push({ at: now });
        if (list.length >= s.threadLimit) {
            const count = list.length;
            list.length = 0;
            if (!checkCooldown(key, now, 30_000)) return null;
            return { kind: 'threads', reason: `thread-flood (${count} / 60s)` };
        }
        return null;
    }

    function checkVoiceJoin(guildId, userId, cfg = {}, now = Date.now()) {
        const s = { ...DEFAULT_SENTINEL, ...cfg };
        if (!s.enabled || s.vcJoinLimit <= 0 || !guildId || !userId) return null;
        const key = `${guildId}:vc:${userId}`;
        let list = vcMap.get(key);
        if (!list) { list = []; vcMap.set(key, list); }
        prune(list, now - 20_000);
        list.push({ at: now });
        if (list.length >= s.vcJoinLimit) {
            const count = list.length;
            list.length = 0;
            if (!checkCooldown(key, now, 20_000)) return null;
            return { kind: 'voice', reason: `VC join-leave cycling (${count} / 20s)` };
        }
        return null;
    }

    return { checkMessage, checkThreadCreate, checkVoiceJoin };
}

module.exports = {
    DANGEROUS_EXTENSIONS,
    DEFAULT_SENTINEL,
    findDangerousFiles,
    countMentions,
    countNewlines,
    createSentinel
};

'use strict';

const DEFAULT_VELOCITY = {
    enabled: false,
    joins: 10,
    windowSeconds: 15,
    churnCount: 3,
    churnMinutes: 5
};

function createVelocityTracker() {
    const joinsMap = new Map();
    const churnMap = new Map();
    const lastAlert = new Map();

    function prune(list, cutoff) {
        let i = 0;
        while (i < list.length && list[i].at < cutoff) i++;
        if (i > 0) list.splice(0, i);
    }

    function recordJoin(guildId, userId, cfg = {}, now = Date.now()) {
        const s = { ...DEFAULT_VELOCITY, ...cfg };
        if (!s.enabled || !guildId || !userId) return null;

        const windowMs = s.windowSeconds * 1000;
        let list = joinsMap.get(guildId);
        if (!list) { list = []; joinsMap.set(guildId, list); }
        prune(list, now - windowMs);
        list.push({ at: now, userId });

        const unique = [...new Set(list.map(x => x.userId))];
        if (unique.length >= s.joins) {
            const alertKey = `vel:${guildId}`;
            const until = lastAlert.get(alertKey) ?? 0;
            if (now >= until) {
                lastAlert.set(alertKey, now + Math.max(30_000, windowMs));
                const users = unique.slice();
                list.length = 0;
                return { kind: 'velocity', count: users.length, windowSeconds: s.windowSeconds, users };
            }
        }

        const churnKey = `${guildId}:${userId}`;
        const churnMs = s.churnMinutes * 60_000;
        let cList = churnMap.get(churnKey);
        if (!cList) { cList = []; churnMap.set(churnKey, cList); }
        prune(cList, now - churnMs);
        cList.push({ at: now });
        if (cList.length >= s.churnCount) {
            const count = cList.length;
            cList.length = 0;
            return { kind: 'churn', count, churnMinutes: s.churnMinutes, userId };
        }
        return null;
    }

    function reset(guildId) {
        joinsMap.delete(guildId);
        lastAlert.delete(`vel:${guildId}`);
        for (const key of churnMap.keys()) {
            if (key.startsWith(`${guildId}:`)) churnMap.delete(key);
        }
    }

    return { recordJoin, reset };
}

module.exports = {
    DEFAULT_VELOCITY,
    createVelocityTracker
};

'use strict';

const CACHE_DAYS = 31;

function pruneCache(db, now = Date.now()) {
    const cutoff = new Date(now - CACHE_DAYS * 86400000).toISOString();
    const { error } = db.from('message_cache').delete().lt('created_at', cutoff).execute();
    if (error) throw error;
}

function logHistory(db, guildId, ids, cacheBuffer, indexBuffer) {
    const wanted = new Set(ids);
    const found = new Map();
    for (const [table, buffer] of [['message_cache', cacheBuffer], ['message_index', indexBuffer]]) {
        if (!wanted.size) break;
        const add = row => found.set(row.message_id, table === 'message_cache' ? row : {
            author_id: row.user_id, created_at: row.created_at
        });
        for (const row of buffer) {
            if (row.guild_id === guildId && wanted.has(row.message_id)) add(row);
        }
        const missing = [...wanted].filter(id => !found.has(id));
        if (missing.length) {
            const { data, error } = db.from(table).select('*').eq('guild_id', guildId).in('message_id', missing).execute();
            if (error) console.error(`${table} log lookup error:`, error.message);
            else data.forEach(add);
        }
        for (const id of found.keys()) wanted.delete(id);
    }
    return found;
}

module.exports = { CACHE_DAYS, pruneCache, logHistory };

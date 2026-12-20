const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase } = require('../database');
const { logHistory, pruneCache } = require('../message-history');

function fileFor(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'okite-test-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return path.join(dir, 'okite.sqlite');
}

const infraction = { guild_id: '123', target_user_id: '456', moderator_id: '789', action_type: 'ban', case_number: 5 };
const cached = { guild_id: '123', channel_id: '42', message_id: '1582620883690721443', author_id: '456',
    author_name: 'sample', content: 'original', attachments: [{ name: 'a.png', size: 200 }], stickers: ['wave'] };

test('case collisions roll back batches and pending bans can be claimed only once', async t => {
    const db = openDatabase(':memory:');
    t.after(() => db.close());
    const { data: row } = await db.from('infractions').insert(infraction).select().single();
    assert.equal(row.status, 'active');
    assert.deepEqual(row.evidence_urls, []);
    const { error } = await db.from('infractions').insert([{ ...infraction, case_number: 6 }, infraction]);
    assert.equal(error.code, '23505');
    assert.equal((await db.from('infractions').select('id', { head: true, count: 'exact' })).count, 1);
    const { data: ban } = await db.from('pending_bans').insert({
        guild_id: '123', case_number: 5, target_user_id: '456', deadline: new Date().toISOString(), refs: [{ c: '42', m: cached.message_id }]
    }).select().single();
    const claim = () => db.from('pending_bans').update({ status: 'processing' }).eq('id', ban.id).eq('status', 'awaiting').select().maybeSingle();
    const results = await Promise.all([claim(), claim()]);
    assert.equal(results.filter(r => r.data).length, 1);
    assert.deepEqual(results[0].data.refs, ban.refs);
    assert.equal(results[0].data.delete_after, false);
});

test('31-day cache survives restart, preserves edits and falls back to index without crossing servers', async t => {
    const file = fileFor(t);
    let db = openDatabase(file);
    const now = Date.UTC(2026, 11, 20);
    const created_at = new Date(now - 31 * 86400000).toISOString();
    await db.from('message_cache').insert([{ ...cached, created_at }, { ...cached, guild_id: '234', created_at }]);
    await db.from('message_cache').upsert({ ...cached, created_at, content: 'edited' });
    await db.from('message_index').insert({ guild_id: '123', message_id: '99', channel_id: '42', user_id: '789' });
    db.close();
    db = openDatabase(file);
    t.after(() => db.close());
    pruneCache(db, now);
    const rows = logHistory(db, '123', [cached.message_id, '99', '100'], [], []);
    assert.equal(rows.get(cached.message_id).content, 'edited');
    assert.deepEqual(rows.get(cached.message_id).attachments, cached.attachments);
    assert.equal(rows.get('99').author_id, '789');
    assert.equal(rows.get('99').content, undefined);
    assert.equal(rows.has('100'), false);
    assert.equal(logHistory(db, '234', [cached.message_id], [], []).get(cached.message_id).content, 'original');
    pruneCache(db, now + 1);
    assert.equal(logHistory(db, '123', [cached.message_id], [], []).size, 0);
});

test('a pending baseline gates historical replay only once across restarts', t => {
    const file = fileFor(t);
    const db = openDatabase(file);
    assert.equal(db.needsBaseline(), false);
    db.db.exec("INSERT INTO migration_state(name) VALUES ('supabase')");
    assert.equal(db.needsBaseline(), true);
    db.finishBaseline();
    db.close();
    const restarted = openDatabase(file);
    assert.equal(restarted.needsBaseline(), false);
    restarted.close();
});

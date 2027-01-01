const test = require('node:test');
const assert = require('node:assert/strict');
const { PermissionsBitField, PermissionFlagsBits } = require('discord.js');
const { openDatabase } = require('../database');
const { applyEdit, editArgs } = require('../infraction-edit');

const day = 86400000;
const threeDays = { label: '3 days', ms: 3 * day };
const perm = { label: 'Permanent', permanent: true };

async function setup(t, overrides = {}) {
    const db = openDatabase(':memory:');
    t.after(() => db.close());
    const { data: row } = await db.from('infractions').insert({
        guild_id: '1', case_number: 129, target_user_id: '2', moderator_id: '3',
        action_type: 'mute', rule_id: 'r4_1', rule_text_snapshot: 'original rule', reason: 'original reason',
        created_at: new Date(Date.now() - day).toISOString(), ...overrides
    }).select().single();
    const times = [];
    const member = {
        moderatable: true, communicationDisabledUntilTimestamp: Date.now() + 20 * day,
        disableCommunicationUntil: async until => times.push(until)
    };
    const interaction = {
        user: { id: '4', username: 'mod' },
        memberPermissions: new PermissionsBitField([PermissionFlagsBits.ModerateMembers, PermissionFlagsBits.BanMembers]),
        guild: { id: '1', ownerId: '4', members: { fetch: async () => member }, bans: { fetch: async () => ({}) } }
    };
    const edit = (duration, reason, current = row, rule) => applyEdit(db, interaction, current, reason, duration, 27 * day, rule);
    const read = async () => (await db.from('infractions').select().eq('id', row.id).single()).data;
    return { row, edit, read, interaction, times, member };
}

test('edit requires explicit options and keeps numeric reasons separate from rules', () => {
    assert.ok(editArgs('warned 3d ago').error);
    assert.deepEqual(editArgs('--duration 3d'), { duration: '3d' });
    assert.deepEqual(editArgs('--reason 4.1 --r 4 --duration perm'), { duration: 'perm', reason: '4.1', rule: '4' });
    assert.deepEqual(editArgs('-R 4.1 -r 4 -d perm'), { duration: 'perm', reason: '4.1', rule: '4' });
    assert.ok(editArgs('-R spam --reason flooding').error);
    assert.deepEqual(editArgs('--rule none --reason new reason'), { rule: 'none', reason: 'new reason' });
    assert.ok(editArgs('--rule 4 --r 4.1').error);
    assert.ok(editArgs('--reason --rule 4').error);
    assert.ok(editArgs('--duration 1d --duration 2d').error);
});

test('changing, removing and reattaching a rule keeps the reason in the right column', async t => {
    const { edit, read, row } = await setup(t);
    const rule = { id: 'r4', text: 'parent rule' };
    const changed = (await edit(null, null, row, rule)).data;
    assert.equal(changed.rule_id, 'r4');
    assert.equal(changed.rule_text_snapshot, rule.text);
    assert.equal(changed.reason, row.reason);
    assert.ok((await edit(null, 'stale', row)).error);
    const removed = (await edit(null, null, changed, null)).data;
    assert.equal(removed.rule_id, null);
    assert.equal(removed.rule_text_snapshot, row.reason);
    assert.equal(removed.reason, null);
    const restored = (await edit(null, 'corrected', removed, rule)).data;
    assert.equal(restored.reason, 'corrected');
    assert.equal(restored.rule_text_snapshot, rule.text);
    assert.deepEqual(await read(), restored);
});

test('mute edits use original start and preserve issuer and rule snapshot', async t => {
    const { row, edit, read, times } = await setup(t);
    const end = Date.parse(row.created_at) + 3 * day;
    const { data } = await edit(threeDays, 'corrected');
    assert.equal(Date.parse(data.expires_at), end);
    assert.deepEqual(times, [end]);
    assert.equal(data.reason, 'corrected');
    assert.equal(data.rule_text_snapshot, row.rule_text_snapshot);
    assert.equal(data.moderator_id, row.moderator_id);
    const { data: indefinite } = await edit(perm, null, data);
    assert.equal(indefinite.expires_at, null);
    assert.equal(indefinite.duration, null);
    assert.ok(times[1] > Date.now() + 26 * day);
    assert.deepEqual(await read(), indefinite);
});

test('timeout API refusal rolls back both fields', async t => {
    const { edit, read, member, row } = await setup(t);
    t.mock.method(console, 'error', () => {});
    member.disableCommunicationUntil = async () => { throw Error('forbidden'); };
    assert.match((await edit(threeDays, 'changed', row, null)).error, /unchanged/);
    assert.deepEqual(await read(), row);
});

test('invalid, ended and unauthorized duration edits do not change records or timeouts', async t => {
    for (const overrides of [{ status: 'voided' }, { ended_at: new Date().toISOString() },
        { action_type: 'kick' }, { created_at: new Date(Date.now() - 4 * day).toISOString() }]) {
        const { edit, read, row, times } = await setup(t, overrides);
        assert.ok((await edit(threeDays, 'changed')).error);
        assert.deepEqual(await read(), row);
        assert.deepEqual(times, []);
    }
    const { edit, read, row, interaction, member } = await setup(t);
    member.communicationDisabledUntilTimestamp = null;
    assert.match((await edit(threeDays)).error, /active timeout/);
    interaction.memberPermissions = new PermissionsBitField(PermissionFlagsBits.ManageMessages);
    assert.match((await edit(threeDays)).error, /Timeout Members/);
    assert.deepEqual(await read(), row);
    assert.equal((await edit(null, 'new')).data.reason, 'new');
});

test('ban edits verify Discord without rebanning and reject stale cases', async t => {
    const { edit, interaction, times, read } = await setup(t, { action_type: 'ban' });
    const result = await edit(threeDays);
    assert.equal(result.data.duration, '3 days');
    assert.deepEqual(times, []);
    interaction.guild.bans.fetch = async () => null;
    assert.match((await edit(perm, null, result.data)).error, /active ban/);
    assert.deepEqual(await read(), result.data);
});

test('manual entries edit recorded duration and custom reason only', async t => {
    const { edit, times } = await setup(t, { action_type: 'manual', rule_id: null, reason: null });
    const { data } = await edit(threeDays, 'new');
    assert.equal(data.rule_text_snapshot, 'new');
    assert.equal(data.duration, '3 days');
    assert.deepEqual(times, []);
});

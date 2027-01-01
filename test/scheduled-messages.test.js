'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDatabase } = require('../database');
const {
    parseScheduleTime,
    extractScheduleFlag,
    createScheduledStore
} = require('../scheduled-messages');

const NOW = new Date('2026-12-25T12:00:00Z');

test('parseScheduleTime handles relative durations and rejects bare numbers', () => {
    const r1 = parseScheduleTime('2h', { now: NOW });
    assert.equal(r1.date.toISOString(), '2026-12-25T14:00:00.000Z');

    const r2 = parseScheduleTime('in 1h 30m', { now: NOW });
    assert.equal(r2.date.toISOString(), '2026-12-25T13:30:00.000Z');

    const r3 = parseScheduleTime('1d and 2 hours', { now: NOW });
    assert.equal(r3.date.toISOString(), '2026-12-26T14:00:00.000Z');

    const r4 = parseScheduleTime('45s', { now: NOW });
    assert.equal(r4.date.toISOString(), '2026-12-25T12:00:45.000Z');

    const tooSoon = parseScheduleTime('5s', { now: NOW });
    assert.match(tooSoon.error, /10s/);

    const bare = parseScheduleTime('30', { now: NOW });
    assert.match(bare.error, /missing time unit/);
});

test('parseScheduleTime handles ISO, DD/MM/YYYY, named months, and timezones', () => {
    const iso = parseScheduleTime('2026-12-26T18:30:00Z', { now: NOW });
    assert.equal(iso.date.toISOString(), '2026-12-26T18:30:00.000Z');

    const isoOff = parseScheduleTime('2026-12-26T18:30+05:30', { now: NOW });
    assert.equal(isoOff.date.toISOString(), '2026-12-26T13:00:00.000Z');

    const isoSpaceTz = parseScheduleTime('2026-12-26 18:30 IST', { now: NOW });
    assert.equal(isoSpaceTz.date.toISOString(), '2026-12-26T13:00:00.000Z');

    const dmy = parseScheduleTime('26/12/2026 18:30', { now: NOW, zone: 'UTC' });
    assert.equal(dmy.date.toISOString(), '2026-12-26T18:30:00.000Z');

    const dmyIst = parseScheduleTime('26/12/2026 6:30 pm IST', { now: NOW });
    assert.equal(dmyIst.date.toISOString(), '2026-12-26T13:00:00.000Z');

    const dmyShort = parseScheduleTime('26/12/26 09:00', { now: NOW });
    assert.equal(dmyShort.date.toISOString(), '2026-12-26T09:00:00.000Z');

    const dmyNoYearRoll = parseScheduleTime('10/01 12:00', { now: NOW });
    assert.equal(dmyNoYearRoll.date.toISOString(), '2027-01-10T12:00:00.000Z');

    const named1 = parseScheduleTime('26 Dec 2026 18:30', { now: NOW });
    assert.equal(named1.date.toISOString(), '2026-12-26T18:30:00.000Z');

    const named2 = parseScheduleTime('December 26, 2026 at 6:30pm UTC+05:30', { now: NOW });
    assert.equal(named2.date.toISOString(), '2026-12-26T13:00:00.000Z');

    const named3 = parseScheduleTime('1st Jan 00:00', { now: NOW });
    assert.equal(named3.date.toISOString(), '2027-01-01T00:00:00.000Z');

    const iana = parseScheduleTime('26 Dec 2026 18:30 Asia/Kolkata', { now: NOW });
    assert.equal(iana.date.toISOString(), '2026-12-26T13:00:00.000Z');
});

test('parseScheduleTime handles keywords, weekdays, time-only, and Discord timestamps', () => {
    const tmr = parseScheduleTime('tomorrow 9am', { now: NOW, zone: 'UTC' });
    assert.equal(tmr.date.toISOString(), '2026-12-26T09:00:00.000Z');

    const tonight = parseScheduleTime('tonight', { now: NOW, zone: 'UTC' });
    assert.equal(tonight.date.toISOString(), '2026-12-25T21:00:00.000Z');

    const timeRoll = parseScheduleTime('11:00', { now: NOW, zone: 'UTC' });
    assert.equal(timeRoll.date.toISOString(), '2026-12-26T11:00:00.000Z');

    const timeSame = parseScheduleTime('15:30', { now: NOW, zone: 'UTC' });
    assert.equal(timeSame.date.toISOString(), '2026-12-25T15:30:00.000Z');

    const fri = parseScheduleTime('next friday 10:00', { now: NOW, zone: 'UTC' });
    assert.equal(fri.date.toISOString(), '2027-01-01T10:00:00.000Z');

    const mon = parseScheduleTime('monday 08:00', { now: NOW, zone: 'UTC' });
    assert.equal(mon.date.toISOString(), '2026-12-28T08:00:00.000Z');

    const dts = parseScheduleTime('<t:1798286400:f>', { now: NOW });
    assert.equal(dts.unix, 1798286400);

    const rawUnix = parseScheduleTime('1798286400', { now: NOW });
    assert.equal(rawUnix.unix, 1798286400);
});

test('parseScheduleTime validates bad dates, times, past, far future, and unknown zones', () => {
    assert.match(parseScheduleTime('31/02/2026 12:00', { now: NOW }).error, /invalid date/);
    assert.match(parseScheduleTime('29/02/2027 12:00', { now: NOW }).error, /invalid date/);
    assert.match(parseScheduleTime('2026-13-01 12:00', { now: NOW }).error, /invalid calendar date/);
    assert.match(parseScheduleTime('26/12/2026 25:00', { now: NOW }).error, /invalid time/);
    assert.match(parseScheduleTime('26/12/2026 13:00pm', { now: NOW }).error, /invalid 12-hour time/);
    assert.match(parseScheduleTime('26/12/2026 12:60', { now: NOW }).error, /invalid time/);
    assert.match(parseScheduleTime('24/12/2026 12:00', { now: NOW }).error, /in the past/);
    assert.match(parseScheduleTime('26/12/2028 12:00', { now: NOW }).error, /365d/);
    assert.match(parseScheduleTime('26/12/2026 12:00 XYZ', { now: NOW }).error, /unrecognized timezone/);
    assert.match(parseScheduleTime('not a date', { now: NOW }).error, /invalid time/);
});

test('extractScheduleFlag handles quoted, leading, trailing, and edge-case inputs', () => {
    assert.deepEqual(extractScheduleFlag('hello world'), { text: 'hello world', schedule: null });
    assert.deepEqual(extractScheduleFlag('-s 2h hello world'), { text: 'hello world', schedule: '2h' });
    assert.deepEqual(extractScheduleFlag('--schedule "tomorrow 9am" hello world'), { text: 'hello world', schedule: 'tomorrow 9am' });
    assert.deepEqual(extractScheduleFlag('hello world --schedule 26 Dec 18:30 IST'), { text: 'hello world', schedule: '26 Dec 18:30 IST' });
    assert.deepEqual(extractScheduleFlag('hello world -s tomorrow 9am'), { text: 'hello world', schedule: 'tomorrow 9am' });
    assert.deepEqual(extractScheduleFlag('say "-s not a flag" please'), { text: 'say "-s not a flag" please', schedule: null });
    assert.match(extractScheduleFlag('hello --schedule').error, /missing value/);
    assert.match(extractScheduleFlag('--schedule "tomorrow 9am hello').error, /unclosed quote/);
});

test('scheduled store persists, lists, cancels, and atomically claims due messages', async () => {
    const db = openDatabase(':memory:');
    try {
        const store = createScheduledStore(() => db);
        const created = await store.create({
            guild_id: 'g1',
            channel_id: 'c1',
            author_id: 'u1',
            content: 'hello later',
            files: [{ name: 'a.png', storedName: '0_a.png', size: 12 }],
            send_at: '2026-12-25T12:01:00.000Z'
        });
        assert.equal(created.status, 'pending');
        assert.equal(await store.countPending('g1'), 1);

        const future = await store.create({
            guild_id: 'g1',
            channel_id: 'c1',
            author_id: 'u1',
            content: 'cancel me',
            files: [],
            send_at: '2026-12-26T12:00:00.000Z'
        });
        const list = await store.listPending('g1');
        assert.equal(list.length, 2);
        assert.equal(list[0].id, created.id);

        const canceled = await store.cancel('g1', future.id);
        assert.equal(canceled.status, 'canceled');
        assert.equal(await store.countPending('g1'), 1);

        const claimed = await store.claimDue('2026-12-25T12:01:05.000Z');
        assert.equal(claimed.length, 1);
        assert.equal(claimed[0].id, created.id);
        assert.equal(claimed[0].status, 'sending');

        const claimedAgain = await store.claimDue('2026-12-25T12:01:05.000Z');
        assert.equal(claimedAgain.length, 0);

        await store.markSent(created.id, { messageId: 'm1', url: 'https://discord.com/x' });
        const after = await store.get('g1', created.id);
        assert.equal(after.status, 'sent');
        assert.equal(after.sent_message_id, 'm1');
        assert.deepEqual(after.files, [{ name: 'a.png', storedName: '0_a.png', size: 12 }]);
    } finally {
        db.close();
    }
});

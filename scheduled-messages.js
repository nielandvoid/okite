'use strict';

const fs = require('node:fs');
const path = require('node:path');

const MIN_LEAD_MS = 10 * 1000;
const MAX_LEAD_MS = 365 * 24 * 60 * 60 * 1000;
const MAX_PENDING_PER_GUILD = 25;
const OVERDUE_GRACE_MS = 60 * 60 * 1000;
const SWEEP_INTERVAL_MS = 15 * 1000;

const TZ_ABBR = {
    UTC: 'UTC', GMT: 'UTC', Z: 'UTC',
    IST: 'UTC+05:30', PKT: 'UTC+05:00', BST: 'UTC+01:00',
    CET: 'UTC+01:00', CEST: 'UTC+02:00', EET: 'UTC+02:00', EEST: 'UTC+03:00',
    MSK: 'UTC+03:00', BRT: 'UTC-03:00',
    EST: 'UTC-05:00', EDT: 'UTC-04:00',
    CST: 'UTC-06:00', CDT: 'UTC-05:00',
    MST: 'UTC-07:00', MDT: 'UTC-06:00',
    PST: 'UTC-08:00', PDT: 'UTC-07:00',
    SGT: 'UTC+08:00', HKT: 'UTC+08:00',
    JST: 'UTC+09:00', KST: 'UTC+09:00',
    AEST: 'UTC+10:00', AEDT: 'UTC+11:00',
    NZST: 'UTC+12:00', NZDT: 'UTC+13:00'
};

const MONTHS = {
    jan: 1, january: 1,
    feb: 2, february: 2,
    mar: 3, march: 3,
    apr: 4, april: 4,
    may: 5,
    jun: 6, june: 6,
    jul: 7, july: 7,
    aug: 8, august: 8,
    sep: 9, sept: 9, september: 9,
    oct: 10, october: 10,
    nov: 11, november: 11,
    dec: 12, december: 12
};

const WEEKDAYS = {
    sun: 0, sunday: 0,
    mon: 1, monday: 1,
    tue: 2, tues: 2, tuesday: 2,
    wed: 3, wednesday: 3,
    thu: 4, thur: 4, thurs: 4, thursday: 4,
    fri: 5, friday: 5,
    sat: 6, saturday: 6
};

const UNIT_MS = {
    s: 1000, sec: 1000, secs: 1000, second: 1000, seconds: 1000,
    m: 60000, min: 60000, mins: 60000, minute: 60000, minutes: 60000,
    h: 3600000, hr: 3600000, hrs: 3600000, hour: 3600000, hours: 3600000,
    d: 86400000, day: 86400000, days: 86400000,
    w: 604800000, wk: 604800000, wks: 604800000, week: 604800000, weeks: 604800000
};

const formatterCache = new Map();

function getFormatter(zone) {
    if (!formatterCache.has(zone)) {
        formatterCache.set(zone, new Intl.DateTimeFormat('en-GB', {
            timeZone: zone,
            year: 'numeric', month: '2-digit', day: '2-digit',
            hour: '2-digit', minute: '2-digit', second: '2-digit',
            hourCycle: 'h23'
        }));
    }
    return formatterCache.get(zone);
}

function getZoneParts(date, zone = 'UTC') {
    const fixed = zone.match(/^UTC([+-])(\d{2}):(\d{2})$/);
    if (zone === 'UTC' || fixed) {
        const shift = fixed ? (fixed[1] === '+' ? 1 : -1) * (Number(fixed[2]) * 60 + Number(fixed[3])) * 60000 : 0;
        const d = new Date(date.getTime() + shift);
        return {
            year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(),
            hour: d.getUTCHours(), minute: d.getUTCMinutes(), second: d.getUTCSeconds(),
            weekday: d.getUTCDay()
        };
    }
    const raw = Object.fromEntries(getFormatter(zone).formatToParts(date).map(p => [p.type, Number(p.value)]));
    const localUtc = Date.UTC(raw.year, raw.month - 1, raw.day);
    return {
        year: raw.year, month: raw.month, day: raw.day,
        hour: raw.hour === 24 ? 0 : raw.hour, minute: raw.minute, second: raw.second,
        weekday: new Date(localUtc).getUTCDay()
    };
}

function zonedLocalToUtc(year, month, day, hour, minute, second = 0, zone = 'UTC') {
    const fixed = zone.match(/^UTC([+-])(\d{2}):(\d{2})$/);
    if (zone === 'UTC' || fixed) {
        const shift = fixed ? (fixed[1] === '+' ? 1 : -1) * (Number(fixed[2]) * 60 + Number(fixed[3])) * 60000 : 0;
        return new Date(Date.UTC(year, month - 1, day, hour, minute, second) - shift);
    }
    const desired = Date.UTC(year, month - 1, day, hour, minute, second);
    let guess = desired;
    for (let i = 0; i < 3; i++) {
        const p = getZoneParts(new Date(guess), zone);
        const actual = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
        const diff = desired - actual;
        if (diff === 0) break;
        guess += diff;
    }
    return new Date(guess);
}

function isValidCalendarDate(year, month, day) {
    if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
    if (year < 1970 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return false;
    const d = new Date(Date.UTC(year, month - 1, day));
    return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

function normalizeYear(raw) {
    const n = Number(raw);
    if (String(raw).length === 2) return 2000 + n;
    return n;
}

function resolveZoneToken(token, parseTimezone) {
    const clean = String(token || '').trim();
    if (!clean) return null;
    const upper = clean.toUpperCase();
    if (Object.hasOwn(TZ_ABBR, upper)) return TZ_ABBR[upper];
    const compact = upper.replace(/^([+-])(\d{1,2}):?(\d{2})$/, 'UTC$1$2:$3');
    if (parseTimezone) {
        const parsed = parseTimezone(compact.startsWith('UTC') ? compact : clean);
        if (parsed?.zone) return parsed.zone;
    }
    const off = clean.match(/^(?:utc|gmt)?([+\-])(\d{1,2})(?::?(\d{2}))?$/i);
    if (off) {
        const h = Number(off[2]);
        const m = Number(off[3] || 0);
        const total = (off[1] === '+' ? 1 : -1) * (h * 60 + m);
        if (m > 59 || total < -12 * 60 || total > 14 * 60) return null;
        if (total === 0) return 'UTC';
        const abs = Math.abs(total);
        return `UTC${total < 0 ? '-' : '+'}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
    }
    if (/^[A-Za-z_]+(?:\/[A-Za-z0-9_+\-]+)+$/.test(clean)) {
        try { new Intl.DateTimeFormat('en-GB', { timeZone: clean }); return clean; } catch { return null; }
    }
    return null;
}

function parseTimeToken(raw) {
    const s = String(raw || '').trim().toLowerCase();
    if (!s) return null;
    if (s === 'noon') return { hour: 12, minute: 0, second: 0 };
    if (s === 'midnight') return { hour: 0, minute: 0, second: 0 };
    const m = s.match(/^(\d{1,2})(?::(\d{2})(?::(\d{2}))?)?\s*(am|pm)?$/);
    if (!m) return null;
    let hour = Number(m[1]);
    const minute = m[2] !== undefined ? Number(m[2]) : 0;
    const second = m[3] !== undefined ? Number(m[3]) : 0;
    const mer = m[4];
    if (!mer && m[2] === undefined) return null;
    if (minute > 59 || second > 59) return { error: `invalid time \`${raw}\`: minutes/seconds must be 00-59.` };
    if (mer) {
        if (hour < 1 || hour > 12) return { error: `invalid 12-hour time \`${raw}\`: hour must be 1-12 with ${mer}.` };
        if (mer === 'am') hour = hour === 12 ? 0 : hour;
        else hour = hour === 12 ? 12 : hour + 12;
    } else if (hour > 23) {
        return { error: `invalid time \`${raw}\`: hour must be 00-23.` };
    }
    return { hour, minute, second };
}

function parseRelative(raw) {
    const cleaned = raw.replace(/^in\s+/i, '').trim();
    if (!cleaned) return null;
    if (/^\d+$/.test(cleaned)) {
        const n = Number(cleaned);
        if (n < 1000000000) return { error: `missing time unit on \`${cleaned}\` (try \`${cleaned}s\`, \`${cleaned}m\`, \`${cleaned}h\`, or \`${cleaned}d\`).` };
        return null;
    }
    const tokenRe = /(\d+(?:\.\d+)?)\s*([a-z]+)/gi;
    let total = 0;
    let matched = 0;
    let remainder = cleaned;
    let m;
    while ((m = tokenRe.exec(cleaned)) !== null) {
        const val = Number(m[1]);
        const unit = m[2].toLowerCase();
        if (!Object.hasOwn(UNIT_MS, unit)) return null;
        if (!Number.isFinite(val) || val <= 0) return { error: `invalid duration \`${m[0]}\`.` };
        total += val * UNIT_MS[unit];
        matched++;
        remainder = remainder.replace(m[0], '');
    }
    if (!matched) return null;
    if (remainder.replace(/[\s,and]+/gi, '').length > 0) return null;
    return { ms: Math.round(total) };
}

function addDays(year, month, day, delta) {
    const d = new Date(Date.UTC(year, month - 1, day + delta));
    return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

function validateResult(date, now) {
    if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
        return { error: 'could not resolve that into a valid date/time.' };
    }
    const diff = date.getTime() - now.getTime();
    if (diff < 0) return { error: `time (<t:${Math.floor(date.getTime() / 1000)}:F>) is in the past` };
    if (diff < MIN_LEAD_MS) return { error: 'min lead time is 10s' };
    if (diff > MAX_LEAD_MS) return { error: 'max lead time is 365d' };
    return { date, unix: Math.floor(date.getTime() / 1000) };
}

function parseScheduleTime(input, { now = new Date(), zone = 'UTC', parseTimezone } = {}) {
    const original = String(input ?? '').trim();
    if (!original) return { error: 'give a time or date (e.g. `2h`, `tomorrow 9am`, `26/12/2026 18:30`, `2026-12-26T18:30Z`).' };

    const discordTs = original.match(/^<t:(\d{9,13})(?::[tTdDfFR])?>$/);
    if (discordTs) {
        const raw = Number(discordTs[1]);
        return validateResult(new Date(raw < 1e12 ? raw * 1000 : raw), now);
    }

    if (/^\d{10}$/.test(original)) {
        return validateResult(new Date(Number(original) * 1000), now);
    }
    if (/^\d{13}$/.test(original)) {
        return validateResult(new Date(Number(original)), now);
    }

    const rel = parseRelative(original);
    if (rel?.error) return rel;
    if (rel?.ms) return validateResult(new Date(now.getTime() + rel.ms), now);

    const isoFull = original.match(/^(\d{4})-(\d{1,2})-(\d{1,2})[T\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+\-]\d{2}:?\d{2})?$/i);
    if (isoFull) {
        const y = Number(isoFull[1]), mo = Number(isoFull[2]), d = Number(isoFull[3]);
        const h = Number(isoFull[4]), mi = Number(isoFull[5]), se = Number(isoFull[6] || 0);
        if (!isValidCalendarDate(y, mo, d)) return { error: `invalid calendar date \`${isoFull[1]}-${isoFull[2]}-${isoFull[3]}\`.` };
        if (h > 23 || mi > 59 || se > 59) return { error: `invalid time \`${isoFull[4]}:${isoFull[5]}\`.` };
        const tz = isoFull[7] ? resolveZoneToken(isoFull[7], parseTimezone) : zone;
        if (!tz) return { error: `unrecognized timezone \`${isoFull[7]}\`.` };
        return validateResult(zonedLocalToUtc(y, mo, d, h, mi, se, tz), now);
    }

    let work = original.replace(/\s+/g, ' ').replace(/,/g, ' ').replace(/\s+/g, ' ').trim();
    work = work.replace(/\bat\b/gi, ' ').replace(/\s+/g, ' ').trim();

    let effectiveZone = zone;
    let unknownZone = null;
    const parts = work.split(' ');
    if (parts.length >= 2) {
        const last = parts[parts.length - 1];
        if (!/^\d{1,4}$/.test(last) && !/^(am|pm|noon|midnight|today|tomorrow|tonight|tmr|tmrw)$/i.test(last) && !/^\d{1,2}:\d{2}/.test(last) && !/^\d{1,2}(am|pm)$/i.test(last) && !Object.hasOwn(MONTHS, last.toLowerCase()) && !Object.hasOwn(WEEKDAYS, last.toLowerCase()) && !/^\d{1,2}(st|nd|rd|th)$/i.test(last)) {
            const z = resolveZoneToken(last, parseTimezone);
            if (z) {
                effectiveZone = z;
                parts.pop();
                work = parts.join(' ').trim();
            } else if (/^(?:[A-Z]{2,5}|(?:UTC|GMT)[+\-\d].*|[+\-]\d{1,2}(?::?\d{2})?|[A-Za-z_]+\/[A-Za-z0-9_+\-]+)$/.test(last)) {
                unknownZone = last;
                parts.pop();
                work = parts.join(' ').trim();
            }
        }
    }

    let time = null;
    const trailingMer = work.match(/^(.*?)\s+(\d{1,2}(?::\d{2}(?::\d{2})?)?\s*(?:am|pm))$/i);
    const trailingClock = work.match(/^(.*?)\s+(\d{1,2}:\d{2}(?::\d{2})?|noon|midnight)$/i);
    if (trailingMer) {
        const parsedT = parseTimeToken(trailingMer[2]);
        if (parsedT?.error) return parsedT;
        if (parsedT) { time = parsedT; work = trailingMer[1].trim(); }
    } else if (trailingClock) {
        const parsedT = parseTimeToken(trailingClock[2]);
        if (parsedT?.error) return parsedT;
        if (parsedT) { time = parsedT; work = trailingClock[1].trim(); }
    }

    const soloTime = parseTimeToken(work);
    if (soloTime?.error) return soloTime;
    if (soloTime && !time) {
        if (unknownZone) return { error: `unrecognized timezone \`${unknownZone}\` (try \`UTC\`, \`IST\`, \`EST\`, \`UTC+05:30\`, or \`Asia/Kolkata\`).` };
        const cur = getZoneParts(now, effectiveZone);
        let target = zonedLocalToUtc(cur.year, cur.month, cur.day, soloTime.hour, soloTime.minute, soloTime.second, effectiveZone);
        if (target.getTime() <= now.getTime()) {
            const next = addDays(cur.year, cur.month, cur.day, 1);
            target = zonedLocalToUtc(next.year, next.month, next.day, soloTime.hour, soloTime.minute, soloTime.second, effectiveZone);
        }
        return validateResult(target, now);
    }

    const cur = getZoneParts(now, effectiveZone);
    const lowerWork = work.toLowerCase();

    if (/^(today|tonight|tomorrow|tmr|tmrw)$/.test(lowerWork)) {
        if (unknownZone) return { error: `unrecognized timezone \`${unknownZone}\` (try \`UTC\`, \`IST\`, \`EST\`, \`UTC+05:30\`, or \`Asia/Kolkata\`).` };
        const isTomorrow = lowerWork === 'tomorrow' || lowerWork === 'tmr' || lowerWork === 'tmrw';
        const isTonight = lowerWork === 'tonight';
        const base = addDays(cur.year, cur.month, cur.day, isTomorrow ? 1 : 0);
        const t = time || (isTonight ? { hour: 21, minute: 0, second: 0 } : { hour: 9, minute: 0, second: 0 });
        return validateResult(zonedLocalToUtc(base.year, base.month, base.day, t.hour, t.minute, t.second, effectiveZone), now);
    }

    const wdMatch = lowerWork.match(/^(next\s+)?([a-z]+)$/);
    if (wdMatch && Object.hasOwn(WEEKDAYS, wdMatch[2])) {
        if (unknownZone) return { error: `unrecognized timezone \`${unknownZone}\` (try \`UTC\`, \`IST\`, \`EST\`, \`UTC+05:30\`, or \`Asia/Kolkata\`).` };
        const forceNext = Boolean(wdMatch[1]);
        const targetWd = WEEKDAYS[wdMatch[2]];
        let delta = (targetWd - cur.weekday + 7) % 7;
        const t = time || { hour: 9, minute: 0, second: 0 };
        if (delta === 0) {
            const candidate = zonedLocalToUtc(cur.year, cur.month, cur.day, t.hour, t.minute, t.second, effectiveZone);
            if (forceNext || candidate.getTime() <= now.getTime()) delta = 7;
        }
        const base = addDays(cur.year, cur.month, cur.day, delta);
        return validateResult(zonedLocalToUtc(base.year, base.month, base.day, t.hour, t.minute, t.second, effectiveZone), now);
    }

    const isoDateOnly = work.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (isoDateOnly) {
        if (unknownZone) return { error: `unrecognized timezone \`${unknownZone}\` (try \`UTC\`, \`IST\`, \`EST\`, \`UTC+05:30\`, or \`Asia/Kolkata\`).` };
        const y = Number(isoDateOnly[1]), mo = Number(isoDateOnly[2]), d = Number(isoDateOnly[3]);
        if (!isValidCalendarDate(y, mo, d)) return { error: `invalid calendar date \`${work}\`.` };
        const t = time || { hour: 0, minute: 0, second: 0 };
        return validateResult(zonedLocalToUtc(y, mo, d, t.hour, t.minute, t.second, effectiveZone), now);
    }

    const dmy = work.match(/^(\d{1,2})[\/\-.](\d{1,2})(?:[\/\-.](\d{2}|\d{4}))?$/);
    if (dmy) {
        if (unknownZone) return { error: `unrecognized timezone \`${unknownZone}\` (try \`UTC\`, \`IST\`, \`EST\`, \`UTC+05:30\`, or \`Asia/Kolkata\`).` };
        const d = Number(dmy[1]), mo = Number(dmy[2]);
        const hasYear = dmy[3] !== undefined;
        let y = hasYear ? normalizeYear(dmy[3]) : cur.year;
        if (!isValidCalendarDate(y, mo, d)) {
            if (!hasYear && mo === 2 && d === 29) {
                y++;
                while (!isValidCalendarDate(y, mo, d)) y++;
            } else {
                return { error: `invalid date \`${work}\` (expected \`DD/MM/YYYY\` or \`DD/MM\`).` };
            }
        }
        const t = time || { hour: 0, minute: 0, second: 0 };
        let target = zonedLocalToUtc(y, mo, d, t.hour, t.minute, t.second, effectiveZone);
        if (!hasYear && target.getTime() <= now.getTime()) {
            let ny = y + 1;
            while (!isValidCalendarDate(ny, mo, d)) ny++;
            target = zonedLocalToUtc(ny, mo, d, t.hour, t.minute, t.second, effectiveZone);
        }
        return validateResult(target, now);
    }

    const dayMonth = work.match(/^(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]+)(?:\s+(\d{2}|\d{4}))?$/i);
    const monthDay = work.match(/^([a-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?(?:\s+(\d{2}|\d{4}))?$/i);
    let named = null;
    if (dayMonth && Object.hasOwn(MONTHS, dayMonth[2].toLowerCase())) {
        named = { d: Number(dayMonth[1]), mo: MONTHS[dayMonth[2].toLowerCase()], yRaw: dayMonth[3] };
    } else if (monthDay && Object.hasOwn(MONTHS, monthDay[1].toLowerCase())) {
        named = { d: Number(monthDay[2]), mo: MONTHS[monthDay[1].toLowerCase()], yRaw: monthDay[3] };
    }
    if (named) {
        if (unknownZone) return { error: `unrecognized timezone \`${unknownZone}\` (try \`UTC\`, \`IST\`, \`EST\`, \`UTC+05:30\`, or \`Asia/Kolkata\`).` };
        const hasYear = named.yRaw !== undefined;
        let y = hasYear ? normalizeYear(named.yRaw) : cur.year;
        if (!isValidCalendarDate(y, named.mo, named.d)) {
            if (!hasYear && named.mo === 2 && named.d === 29) {
                y++;
                while (!isValidCalendarDate(y, named.mo, named.d)) y++;
            } else {
                return { error: `invalid date \`${work}\`.` };
            }
        }
        const t = time || { hour: 0, minute: 0, second: 0 };
        let target = zonedLocalToUtc(y, named.mo, named.d, t.hour, t.minute, t.second, effectiveZone);
        if (!hasYear && target.getTime() <= now.getTime()) {
            let ny = y + 1;
            while (!isValidCalendarDate(ny, named.mo, named.d)) ny++;
            target = zonedLocalToUtc(ny, named.mo, named.d, t.hour, t.minute, t.second, effectiveZone);
        }
        return validateResult(target, now);
    }

    return { error: `invalid time \`${original}\`; e.g. \`2h\`, \`tomorrow 9am\`, \`26/12/2026 18:30\`, \`26 Dec 6:30pm IST\`, \`2026-12-26T18:30Z\`, or \`<t:...>\`` };
}

function extractScheduleFlag(rawText) {
    const text = String(rawText ?? '');
    const flagRe = /(^|\s)(--schedule|-s)(?=\s|$)/gi;
    let match;
    let found = null;
    let inQuote = null;
    const quoteSpans = [];
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (ch === '\\' && inQuote) { i++; continue; }
        if ((ch === '"' || ch === '\'') && !inQuote) { inQuote = ch; quoteSpans.push([i, text.length]); }
        else if (ch === inQuote) { quoteSpans[quoteSpans.length - 1][1] = i; inQuote = null; }
    }
    const insideQuote = (idx) => quoteSpans.some(([a, b]) => idx > a && idx < b);
    while ((match = flagRe.exec(text)) !== null) {
        const start = match.index + match[1].length;
        if (!insideQuote(start)) {
            found = { start, end: start + match[2].length };
            break;
        }
    }
    if (!found) return { text: text.trim(), schedule: null };

    const before = text.slice(0, found.start).trim();
    const afterRaw = text.slice(found.end).replace(/^\s+/, '');
    if (!afterRaw) return { error: 'missing value after `--schedule` / `-s`.' };

    let schedule = '';
    let rest = '';
    if (afterRaw[0] === '"' || afterRaw[0] === '\'') {
        const q = afterRaw[0];
        let close = -1;
        for (let i = 1; i < afterRaw.length; i++) {
            if (afterRaw[i] === '\\' && i + 1 < afterRaw.length) { i++; continue; }
            if (afterRaw[i] === q) { close = i; break; }
        }
        if (close === -1) return { error: 'unclosed quote in `--schedule` value.' };
        schedule = afterRaw.slice(1, close).replace(/\\(["'\\])/g, '$1').trim();
        rest = afterRaw.slice(close + 1).trim();
    } else if (!before) {
        const sp = afterRaw.search(/\s/);
        if (sp === -1) {
            schedule = afterRaw.trim();
            rest = '';
        } else {
            schedule = afterRaw.slice(0, sp).trim();
            rest = afterRaw.slice(sp + 1).trim();
        }
    } else {
        schedule = afterRaw.trim();
        rest = '';
    }
    if (!schedule) return { error: 'missing value after `--schedule` / `-s`.' };
    const remaining = [before, rest].filter(Boolean).join(' ').trim();
    return { text: remaining, schedule };
}

function safeFileName(name, fallback = 'file') {
    const base = path.basename(String(name || fallback)).replace(/[^A-Za-z0-9._\-]+/g, '_').replace(/^_+/, '').slice(0, 80);
    return base || fallback;
}

async function saveScheduledFiles(baseDir, id, files, fetchFn) {
    if (!files?.length) return [];
    const dir = path.join(baseDir, id);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const stored = [];
    try {
        for (let i = 0; i < files.length; i++) {
            const f = files[i];
            const res = await fetchFn(f.url, { signal: AbortSignal.timeout(15000) });
            if (!res.ok) throw new Error(`failed to download ${f.name || 'attachment'} (${res.status})`);
            const buf = Buffer.from(await res.arrayBuffer());
            const storedName = `${i}_${safeFileName(f.name, `file${i + 1}`)}`;
            fs.writeFileSync(path.join(dir, storedName), buf, { mode: 0o600 });
            stored.push({
                name: f.name || `file${i + 1}`,
                storedName,
                description: f.description ?? null,
                size: buf.length,
                contentType: f.contentType ?? null
            });
        }
        return stored;
    } catch (err) {
        deleteScheduledFiles(baseDir, id);
        throw err;
    }
}

function loadScheduledFiles(baseDir, id, files) {
    if (!Array.isArray(files) || !files.length) return { attachments: [], missing: [] };
    const dir = path.join(baseDir, id);
    const attachments = [];
    const missing = [];
    for (const f of files) {
        const full = path.join(dir, safeFileName(f.storedName, ''));
        if (f.storedName && fs.existsSync(full)) {
            attachments.push({ attachment: full, name: f.name, ...(f.description ? { description: f.description } : {}) });
        } else {
            missing.push(f.name || f.storedName || 'file');
        }
    }
    return { attachments, missing };
}

function deleteScheduledFiles(baseDir, id) {
    if (!baseDir || !id) return;
    try { fs.rmSync(path.join(baseDir, id), { recursive: true, force: true }); } catch {}
}

function createScheduledStore(getDb) {
    return {
        async create(row) {
            const db = getDb();
            if (!db) throw new Error('database not ready');
            const { data, error } = await db.from('scheduled_messages').insert({
                ...row,
                status: 'pending'
            }).select('*').single();
            if (error) throw error;
            return data;
        },
        async countPending(guildId) {
            const db = getDb();
            if (!db) return 0;
            const { count, error } = await db.from('scheduled_messages')
                .select('*', { count: 'exact', head: true })
                .eq('guild_id', guildId)
                .eq('status', 'pending');
            if (error) throw error;
            return count || 0;
        },
        async listPending(guildId) {
            const db = getDb();
            if (!db) return [];
            const { data, error } = await db.from('scheduled_messages')
                .select('*')
                .eq('guild_id', guildId)
                .eq('status', 'pending')
                .order('send_at', { ascending: true });
            if (error) throw error;
            return data || [];
        },
        async get(guildId, id) {
            const db = getDb();
            if (!db) return null;
            const { data, error } = await db.from('scheduled_messages')
                .select('*')
                .eq('guild_id', guildId)
                .eq('id', id)
                .maybeSingle();
            if (error) throw error;
            return data;
        },
        async cancel(guildId, id) {
            const db = getDb();
            if (!db) return null;
            const { data, error } = await db.from('scheduled_messages')
                .update({ status: 'canceled', error: 'canceled by admin' })
                .eq('guild_id', guildId)
                .eq('id', id)
                .eq('status', 'pending')
                .select('*')
                .maybeSingle();
            if (error) throw error;
            return data;
        },
        async claimDue(nowIso, limit = 10) {
            const db = getDb();
            if (!db) return [];
            const { data: due, error } = await db.from('scheduled_messages')
                .select('*')
                .eq('status', 'pending')
                .lte('send_at', nowIso)
                .order('send_at', { ascending: true })
                .limit(limit);
            if (error || !due?.length) return [];
            const claimed = [];
            for (const row of due) {
                const { data: updated } = await db.from('scheduled_messages')
                    .update({ status: 'sending' })
                    .eq('id', row.id)
                    .eq('status', 'pending')
                    .select('*')
                    .maybeSingle();
                if (updated) claimed.push(updated);
            }
            return claimed;
        },
        async markSent(id, { messageId, url }) {
            const db = getDb();
            if (!db) return;
            await db.from('scheduled_messages')
                .update({
                    status: 'sent',
                    sent_message_id: messageId || null,
                    sent_url: url || null,
                    sent_at: new Date().toISOString(),
                    error: null
                })
                .eq('id', id);
        },
        async markFailed(id, status, reason) {
            const db = getDb();
            if (!db) return;
            await db.from('scheduled_messages')
                .update({ status, error: String(reason || 'failed').slice(0, 400) })
                .eq('id', id);
        },
        async resetStuckSending() {
            const db = getDb();
            if (!db) return;
            await db.from('scheduled_messages')
                .update({ status: 'pending' })
                .eq('status', 'sending');
        }
    };
}

module.exports = {
    MIN_LEAD_MS,
    MAX_LEAD_MS,
    MAX_PENDING_PER_GUILD,
    OVERDUE_GRACE_MS,
    SWEEP_INTERVAL_MS,
    TZ_ABBR,
    parseScheduleTime,
    extractScheduleFlag,
    saveScheduledFiles,
    loadScheduledFiles,
    deleteScheduledFiles,
    createScheduledStore
};

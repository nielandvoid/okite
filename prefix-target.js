const direct = /^(?:<@!?\d+>|\d{17,20})$/;
const caseNumber = /^#?\d{1,7}$/;
const dayCount = /^\d{1,3}d?$/i;
const actions = ['ban', 'kick', 'softban', 'mute', 'unmute', 'unban'];
const shortOptions = { '-mn': '--modnote', '-U': '--urgent', '-u': '--user', '-s': '--silent', '-r': '--rule', '-R': '--reason', '-d': '--duration' };

function expandModerationOptions(text) {
    return text.replace(/(^|\s)(-\w+)(?=\s|$)/g, (match, space, flag) =>
        shortOptions[flag] ? space + shortOptions[flag] : match);
}

function readTarget(text) {
    const match = text.startsWith('"') ? /^"([^"]+)"(?=\s|$)/.exec(text) : /^(\S+)/.exec(text);
    if (!match?.[1].trim()) return { error: 'put the full name between double quotes.' };
    return { name: match[1].trim(), quoted: text.startsWith('"'), tail: text.slice(match[0].length).trim() };
}

function prefixTarget(command, text, { subs, duration, replying, isChannel }) {
    if (!text) return null;
    const words = [...text.matchAll(/\S+/g)];
    const word = i => words[i]?.[0] ?? '';
    const first = word(0).toLowerCase();
    let start = 0;
    let end = words.length;
    let mode = 'whole';
    let head;
    let replyDefault = false;
    if (actions.includes(command) || command === 'setnick' || command === 'obliterate') {
        replyDefault = true;
        mode = command === 'obliterate' ? 'whole' : command === 'setnick' ? 'text' : 'action';
    } else if (command === 'infraction') {
        if (caseNumber.test(first)) return null;
        const sub = Object.hasOwn(subs, first) ? subs[first] : null;
        if (sub === 'view' && caseNumber.test(word(1))) return null;
        if (sub && !['view', 'user', 'moderator', 'add'].includes(sub)) return null;
        start = sub ? 1 : 0;
        head = sub === 'moderator' ? 'moderator' : sub === 'add' ? 'add' : 'user';
        if (sub === 'add') {
            replyDefault = true;
            mode = 'action';
        }
    } else if (command === 'note') {
        const removing = ['remove', 'rm', 'delete', 'del'].includes(first);
        if (removing || ['list', 'ls', 'add'].includes(first)) start = 1;
        if (removing) end--;
        else if (!['list', 'ls'].includes(first)) mode = 'text';
    } else if (command === 'modstats') {
        if (dayCount.test(first)) start++;
        else if (dayCount.test(word(end - 1))) end--;
    } else if (command === 'voice') {
        start = first === 'move' ? 2 : 1;
        if (isChannel(word(start))) return null;
    } else if (command === 'modmail' || command === 'appeals') {
        if (command === 'modmail' && first === 'open') mode = 'text';
        else if (!['block', 'unblock'].includes(first)) return null;
        start = 1;
    } else if (command === 'role') {
        if (!['add', 'give', 'remove', 'rm', 'take'].includes(first)) return null;
        start = 1;
        mode = 'text';
    } else if (command === 'joingate') {
        if (!['whitelist', 'blacklist', 'unblacklist', 'allow', 'unallow'].includes(first)) return null;
        start = 1;
    } else if (command === 'invites') {
        if (['top', 'lb', 'leaderboard'].includes(first)) return null;
        start = ['source', 'from', 'who'].includes(first) ? 1 : 0;
    } else if (command !== 'whois' && command !== 'avatar') return null;

    if (mode === 'action') {
        while (/^(?:--silent|-s)$/i.test(word(start))) start++;
    }
    if (start >= end) return null;
    const before = head === undefined || mode === 'action' ? text.slice(0, words[start].index).trim() : head;
    const body = text.slice(words[start].index, words[end]?.index).trim();
    const after = text.slice(words[end]?.index ?? text.length).trim();
    const join = (...parts) => parts.filter(Boolean).join(' ');
    if (direct.test(word(start))) return { text: join(before, body, after) };
    if (replyDefault && replying && !body.startsWith('"')) return null;
    if (body.startsWith('-') && mode === 'action') return null;
    const target = readTarget(body);
    if (target.error) return target;
    if (target.quoted && mode === 'whole' && target.tail) return { error: 'unexpected text after the quoted name.' };
    let name = target.name;
    let tail = target.tail;
    if (!target.quoted && mode !== 'text') {
        const marker = mode === 'action' && words.find((m, i) => i > start && (Object.hasOwn(shortOptions, m[0]) || /^--|^-[sUu]$|^r?\d+(?:[._]\d+)*$/i.test(m[0]) || duration(m[0])));
        const boundary = marker ? marker.index - words[start].index : body.length;
        name = body.slice(0, boundary).trim();
        tail = body.slice(boundary).trim();
    }
    return {
        name, first: target.name, allowTail: mode === 'action' && !target.quoted,
        replace: (id, used = name) => join(before, id, name.slice(used.length).trim(), tail, after)
    };
}

module.exports = { prefixTarget, readTarget, direct, expandModerationOptions };

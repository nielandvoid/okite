const test = require('node:test');
const assert = require('node:assert/strict');
const { prefixTarget, readTarget, expandModerationOptions } = require('../prefix-target');

const id = '123456789012345678';
const parse = (command, text, replying = false) => prefixTarget(command, text, {
    subs: { user: 'user', view: 'view', moderator: 'moderator', mod: 'moderator', recent: 'recent', add: 'add', void: 'void' },
    duration: word => word === '1h', isChannel: word => word.startsWith('<#'), replying
});

test('short options separate the member name from moderation arguments and preserve case', () => {
    for (const flag of ['-mn', '-u', '-U', '-s', '-r', '-R', '-d']) assert.equal(parse('ban', `Jane Doe ${flag} text`).name, 'Jane Doe');
    assert.equal(expandModerationOptions('-R re-post -r 4.1 -mn read this -u @bob -U -s -d 9h'),
        '--reason re-post --rule 4.1 --modnote read this --user @bob --urgent --silent --duration 9h');
});

test('member lookups consume the full display name without swallowing case numbers or channel arguments', () => {
    for (const [command, text, expected] of [
        ['whois', 'Jane Doe', id], ['infraction', 'Jane Doe', `user ${id}`],
        ['infraction', 'mod Jane Doe', `moderator ${id}`], ['infraction', 'view Jane Doe', `user ${id}`],
        ['modstats', '30 Jane Doe', `30 ${id}`], ['modstats', 'Jane Doe 7d', `${id} 7d`],
        ['note', 'remove Jane Doe 4', `remove ${id} 4`], ['voice', 'move <#555> Jane Doe', `move <#555> ${id}`],
        ['appeals', 'block Jane Doe', `block ${id}`], ['joingate', 'allow Jane Doe', `allow ${id}`]
    ]) {
        const target = parse(command, text);
        assert.equal(target.name, 'Jane Doe');
        assert.equal(target.replace(id), expected);
    }
    for (const text of ['#12', 'view 12', 'recent', 'void 1 reason']) assert.equal(parse('infraction', text), null);
    assert.equal(parse('voice', '<#555> <#444>'), null);
    assert.equal(parse('whois', ''), null);
    assert.equal(parse('infraction', id).text, `user ${id}`);
});

test('named edits and moderation keep the original tail and reply semantics', () => {
    for (const [command, text] of [
        ['ban', '"Jane Doe" --reason repeated spam'], ['mute', '"Jane Doe" 1h --silent spam'],
        ['role', 'add "Jane Doe" Study Group 1h'], ['note', '"Jane Doe" checked  today'],
        ['infraction', 'add "Jane Doe" --rule 3 reason'], ['modmail', 'open "Jane Doe" hello there'],
        ['setnick', '"Jane Doe" New Name']
    ]) {
        assert.equal(parse(command, text).replace(id), text.replace('"Jane Doe"', id));
    }
    assert.equal(parse('mute', 'Jane Doe 1h reason').replace(id), `${id} 1h reason`);
    assert.equal(parse('mute', 'Jane Doe 4.1 1h --reason spam').name, 'Jane Doe');
    assert.equal(parse('infraction', 'add Jane Doe 4 --reason spam').replace(id), `add ${id} 4 --reason spam`);
    assert.equal(parse('kick', 'jane repeated spam').replace(id, 'jane'), `${id} repeated spam`);
    assert.equal(parse('mute', '1h spam', true), null);
    assert.equal(parse('kick', '"Jane Doe" spam', true).name, 'Jane Doe');
    assert.ok(parse('whois', '"Jane Doe').error);
    assert.deepEqual(readTarget('"Jane Doe" alex --reason spam'), { quoted: true, name: 'Jane Doe', tail: 'alex --reason spam' });
});

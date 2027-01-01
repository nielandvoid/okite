'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { importRules, exportRules, effectiveRules, exactRuleId, ruleRevision, buildRuleModal, groupRulesForChannel, publishRuleGroups, rulePost } = require('../rule-config');
const defaults = require('../rules.json');

test('rules JSON preserves the built-in entries and optional groups', () => {
    const roundTrip = importRules(exportRules(defaults));
    assert.deepEqual(roundTrip, defaults);
    assert.deepEqual(importRules(exportRules([])), []);
    assert.throws(() => importRules(JSON.stringify([defaults[0], { ...defaults[0], id: defaults[0].id.toUpperCase() }])), /duplicate ID/);
    assert.throws(() => importRules(JSON.stringify([{ ...defaults[0], id: 'all' }])), /other than `all`/);
    assert.throws(() => importRules(JSON.stringify([{ ...defaults[0], text: 7 }])), /text must be text/);
});

test('an explicitly cleared rule list does not bring back the built-in rules', () => {
    assert.equal(effectiveRules(null, defaults), defaults);
    assert.equal(effectiveRules({ rules: [] }, defaults), defaults);
    assert.deepEqual(effectiveRules({ rules: [defaults[0]] }, defaults), [defaults[0]]);
    assert.deepEqual(effectiveRules({ rules: [], rulesConfigured: true }, defaults), []);
    assert.ok(exactRuleId('r1.1').test('R1.1'));
    assert.ok(!exactRuleId('r1.1').test('r1_1'));
});

test('edit opens the existing rule fields and binds the modal to that revision', () => {
    const rule = defaults[0];
    const added = buildRuleModal().toJSON();
    assert.equal(added.custom_id, 'rule_add_modal');
    assert.ok(added.components.some(row => row.components[0].custom_id === 'rule_id'));
    const edited = buildRuleModal(rule).toJSON();
    assert.equal(edited.custom_id, `rule_edit_modal:${ruleRevision(rule)}`);
    assert.deepEqual(Object.fromEntries(edited.components.map(({ components: [field] }) => [field.custom_id, field.value])), {
        rule_label: rule.label, rule_desc: rule.desc, rule_text: rule.text, rule_group: rule.group
    });
    assert.notEqual(ruleRevision({ ...rule, text: 'changed' }), ruleRevision(rule));
});

test('rule setup groups and orders sub-rules under their main rule', () => {
    const sample = [...defaults, { id: '2.5', label: 'Rule 2.5: Spoilers' }, { id: 'extra', label: 'Extra' }];
    const groups = groupRulesForChannel(sample);
    assert.deepEqual(groups.map(group => group.key), ['r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7', 'r8', 'r9', 'r10', 'id:extra']);
    assert.equal(groups[0].title, 'Rule 1 / Civil Discourse');
    assert.equal(groups[1].rules.at(-1).id, '2.5');
    assert.equal(groups[8].title, 'Rule 9 / Appeals');
});

test('rule thread posts use plain paragraphs for one rule and titled quotes for multiple rules', () => {
    const rule = { label: 'Rule 8.1: Misinformation', text: '>>> **Rule #8.1: Misinformation**\n- First point.\n- Second point.' };
    assert.equal(rulePost(rule, false).content, 'First point.\n\nSecond point.');
    assert.equal(rulePost(rule, true).content, 'Rule 8.1: Misinformation\n>>> First point.\n\nSecond point.');
    assert.equal(rulePost(rule, true).components, undefined);
    assert.equal(rulePost(rule, false).flags, undefined);
});

test('rule setup resumes a partial run and updates existing posts without duplicates', async () => {
    const records = new Map();
    const threads = new Map();
    const board = {};
    let sends = 0;
    let threadPosts = 0;
    let fail = true;
    const missing = (code) => Object.assign(new Error('missing'), { code });
    const channel = {
        id: 'channel',
        client: { user: { id: 'bot' } },
        messages: { fetch: async ({ message }) => records.get(message) },
        guild: { channels: { fetch: async (id) => {
            if (!threads.has(id)) throw missing(10003);
            return threads.get(id);
        } } },
        send: async (payload) => {
            const id = String(++sends);
            const message = {
                id, author: { id: 'bot' }, content: payload.content,
                edit: async (replacement) => { message.content = replacement.content; },
                delete: async () => { records.delete(id); },
                startThread: async ({ name }) => {
                    const posts = new Map();
                    const thread = {
                        name, parentId: channel.id, isThread: () => true, archived: false,
                        posts, messages: { fetch: async ({ message }) => posts.get(message) },
                        setName: async (next) => { thread.name = next; },
                        setArchived: async (next) => { thread.archived = next; },
                        send: async (post) => {
                            if (fail) throw new Error('interrupted');
                            const id = String(++threadPosts);
                            const sent = {
                                id, author: { id: 'bot' }, payload: post,
                                edit: async (replacement) => { sent.payload = replacement; },
                                delete: async () => { posts.delete(id); }
                            };
                            posts.set(id, sent);
                            return sent;
                        }
                    };
                    threads.set(id, thread);
                    return thread;
                }
            };
            records.set(id, message);
            return message;
        }
    };
    const group = groupRulesForChannel([{ ...defaults[0], text: 'original full rule text' }]);
    await assert.rejects(publishRuleGroups(channel, group, board, async () => {}), /interrupted/);
    fail = false;
    assert.equal(await publishRuleGroups(channel, group, board, async () => {}), 1);
    assert.equal(sends, 1);
    assert.equal(threadPosts, 1);
    group[0].rules[0] = { ...group[0].rules[0], text: 'a'.repeat(4000) };
    await publishRuleGroups(channel, group, board, async () => {});
    assert.equal(threadPosts, 1);
    const [{ payload }] = [...threads.get('1').posts.values()];
    assert.equal(payload.files[0].attachment.toString(), 'a'.repeat(4000));
    assert.deepEqual(payload.allowedMentions, { parse: [] });
    const posts = threads.get('1').posts;
    posts.get('1').flags = { has: () => true };
    posts.set('example', { author: { id: 'mod' } });
    group[0].rules[0] = { ...group[0].rules[0], text: '- first\n- second' };
    await publishRuleGroups(channel, group, board, async () => {});
    assert.equal(sends, 1);
    assert.equal(posts.has('1'), false);
    assert.ok(posts.has('example'));
    assert.equal(posts.get('2').payload.content, 'first\n\nsecond');
    assert.deepEqual(Object.keys(board.r1.messages['id:r1_1']).sort(), ['id', 'revision']);

    const two = groupRulesForChannel([
        { id: 'r1_1', label: 'Rule 1.1: One', desc: 'one', text: 'first rule' },
        { id: 'r1_2', label: 'Rule 1.2: Two', desc: 'two', text: 'second rule' }
    ]);
    await publishRuleGroups(channel, two, board, async () => {});
    assert.equal(Object.keys(board.r1.messages).length, 2);
    assert.match(posts.get('2').payload.content, /^Rule 1\.1: One\n>>> first rule$/);
    const oneLeft = groupRulesForChannel([{ id: 'r1_1', label: 'Rule 1.1: One', desc: 'one', text: 'first rule' }]);
    await publishRuleGroups(channel, oneLeft, board, async () => {});
    assert.deepEqual(Object.keys(board.r1.messages), ['id:r1_1']);
    assert.equal(posts.get('2').payload.content, 'first rule');
    await publishRuleGroups(channel, [], board, async () => {});
    assert.equal(board.r1.retired, true);
    assert.deepEqual(board.r1.messages, {});
    assert.equal(records.size, 1);
    assert.match(records.get('1').content, /no longer in the rule list/);
    assert.equal(threads.get('1').archived, true);
    assert.deepEqual([...posts.keys()], ['example']);
    await publishRuleGroups(channel, oneLeft, board, async () => {});
    assert.equal(sends, 1);
    assert.equal(board.r1.retired, undefined);
    assert.equal(threads.get('1').archived, false);
    assert.ok(posts.has('example'));
});

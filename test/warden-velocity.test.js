'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createVelocityTracker } = require('../warden-velocity');

test('velocity tracker detects global join spikes and join-leave churn', () => {
    const v = createVelocityTracker();
    const cfg = { enabled: true, joins: 4, windowSeconds: 15, churnCount: 3, churnMinutes: 5 };

    assert.equal(v.recordJoin('g1', 'u1', cfg, 1000), null);
    assert.equal(v.recordJoin('g1', 'u2', cfg, 2000), null);
    assert.equal(v.recordJoin('g1', 'u3', cfg, 3000), null);
    const spike = v.recordJoin('g1', 'u4', cfg, 4000);
    assert.equal(spike.kind, 'velocity');
    assert.equal(spike.count, 4);

    assert.equal(v.recordJoin('g2', 'x1', cfg, 1000), null);
    assert.equal(v.recordJoin('g2', 'x1', cfg, 2000), null);
    const churn = v.recordJoin('g2', 'x1', cfg, 3000);
    assert.equal(churn.kind, 'churn');
    assert.equal(churn.count, 3);
    assert.equal(churn.userId, 'x1');
});

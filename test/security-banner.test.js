'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createBannerManager, bannerExtFromAttachment } = require('../security-banner');

test('bannerExtFromAttachment accepts allowed extensions and content types', () => {
    assert.equal(bannerExtFromAttachment({ name: 'test.PNG' }), '.png');
    assert.equal(bannerExtFromAttachment({ name: 'noext', contentType: 'image/webp' }), '.webp');
    assert.equal(bannerExtFromAttachment({ name: 'bad.exe', contentType: 'application/octet-stream' }), null);
});

test('banner manager prefers custom server banner and falls back to layer default', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'okite-banner-'));
    const dataDir = path.join(tmp, 'data');
    const defaultDir = path.join(tmp, 'defaults');
    fs.mkdirSync(defaultDir, { recursive: true });
    fs.writeFileSync(path.join(defaultDir, 'vanguard.png'), Buffer.from('default-png'));
    const mgr = createBannerManager({ dataDir, defaultDir });

    const def = mgr.resolve('123456', 'vanguard', null);
    assert.equal(def.source, 'default');
    assert.equal(def.name, 'security-vanguard.png');

    const saved = mgr.save('123456', Buffer.from('custom-gif'), '.gif');
    assert.equal(saved.name, '123456.gif');
    const custom = mgr.resolve('123456', 'vanguard', saved.name);
    assert.equal(custom.source, 'server');
    assert.equal(custom.name, 'server-banner.gif');

    fs.writeFileSync(path.join(defaultDir, 'vanguard.gif'), Buffer.from('default-gif'));
    assert.equal(mgr.clear('123456'), true);
    const animDef = mgr.resolve('123456', 'vanguard', null);
    assert.equal(animDef.source, 'default');
    assert.equal(animDef.name, 'security-vanguard.gif');

    fs.rmSync(tmp, { recursive: true, force: true });
});

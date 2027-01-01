'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { renderAvatarBackdrop } = require('../avatar-card');

test('renderAvatarBackdrop produces dimmed blurred landscape PNG with sharp centered avatar', () => {
    const sw = 16, sh = 16;
    const rgba = Buffer.alloc(sw * sh * 4);
    for (let i = 0; i < sw * sh; i++) {
        rgba[i * 4] = 220;
        rgba[i * 4 + 1] = 80;
        rgba[i * 4 + 2] = 100;
        rgba[i * 4 + 3] = 255;
    }
    let captured = null;
    const out = renderAvatarBackdrop(Buffer.from('fake'), {
        decodePng: () => ({ width: sw, height: sh, rgba }),
        encodePng: (w, h, buf) => { captured = { w, h, buf }; return Buffer.from('png'); }
    }, { outWidth: 180, outHeight: 100, avatarSize: 80, cornerRadius: 8, dim: 0.4 });
    assert.equal(out.toString(), 'png');
    assert.equal(captured.w, 180);
    assert.equal(captured.h, 100);
    const cornerIdx = (5 * 180 + 5) * 4;
    const centerIdx = (50 * 180 + 90) * 4;
    assert.ok(captured.buf[centerIdx] > captured.buf[cornerIdx] * 2);
});

test('renderAvatarBackdrop stamps PREVIEW badge at top-left', () => {
    const sw = 16, sh = 16;
    const rgba = Buffer.alloc(sw * sh * 4);
    for (let i = 0; i < sw * sh; i++) {
        rgba[i * 4] = 200;
        rgba[i * 4 + 1] = 200;
        rgba[i * 4 + 2] = 200;
        rgba[i * 4 + 3] = 255;
    }
    let captured = null;
    renderAvatarBackdrop(Buffer.from('fake'), {
        decodePng: () => ({ width: sw, height: sh, rgba }),
        encodePng: (w, h, buf) => { captured = { w, h, buf }; return Buffer.from('png'); }
    });
    const bgIdx = (26 * 900 + 26) * 4;
    const outsideIdx = (10 * 900 + 10) * 4;
    assert.ok(captured.buf[bgIdx] < captured.buf[outsideIdx]);
});

test('renderAvatarBackdrop shadow has no bright gap under bottom edge', () => {
    const sw = 16, sh = 16;
    const rgba = Buffer.alloc(sw * sh * 4);
    for (let i = 0; i < sw * sh; i++) {
        rgba[i * 4] = 220;
        rgba[i * 4 + 1] = 220;
        rgba[i * 4 + 2] = 220;
        rgba[i * 4 + 3] = 255;
    }
    let captured = null;
    renderAvatarBackdrop(Buffer.from('fake'), {
        decodePng: () => ({ width: sw, height: sh, rgba }),
        encodePng: (w, h, buf) => { captured = { w, h, buf }; return Buffer.from('png'); }
    });
    const underEdge = captured.buf[(452 * 900 + 450) * 4];
    const outerShadow = captured.buf[(460 * 900 + 450) * 4];
    assert.ok(underEdge <= outerShadow, `expected ${underEdge} <= ${outerShadow}`);
});

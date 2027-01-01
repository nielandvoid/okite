'use strict';

function sampleBilinear(src, sw, sh, sx, sy) {
    const x0 = Math.max(0, Math.min(sw - 1, Math.floor(sx)));
    const y0 = Math.max(0, Math.min(sh - 1, Math.floor(sy)));
    const x1 = Math.min(sw - 1, x0 + 1);
    const y1 = Math.min(sh - 1, y0 + 1);
    const fx = Math.max(0, sx - x0);
    const fy = Math.max(0, sy - y0);
    const i00 = (y0 * sw + x0) * 4;
    const i10 = (y0 * sw + x1) * 4;
    const i01 = (y1 * sw + x0) * 4;
    const i11 = (y1 * sw + x1) * 4;
    const w00 = (1 - fx) * (1 - fy);
    const w10 = fx * (1 - fy);
    const w01 = (1 - fx) * fy;
    const w11 = fx * fy;
    return [
        src[i00] * w00 + src[i10] * w10 + src[i01] * w01 + src[i11] * w11,
        src[i00 + 1] * w00 + src[i10 + 1] * w10 + src[i01 + 1] * w01 + src[i11 + 1] * w11,
        src[i00 + 2] * w00 + src[i10 + 2] * w10 + src[i01 + 2] * w01 + src[i11 + 2] * w11,
        src[i00 + 3] * w00 + src[i10 + 3] * w10 + src[i01 + 3] * w01 + src[i11 + 3] * w11
    ];
}

function boxBlur(buf, w, h, radius, passes = 3) {
    let cur = Float32Array.from(buf);
    const tmp = new Float32Array(cur.length);
    for (let p = 0; p < passes; p++) {
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                let r = 0, g = 0, b = 0, n = 0;
                const xStart = Math.max(0, x - radius);
                const xEnd = Math.min(w - 1, x + radius);
                for (let k = xStart; k <= xEnd; k++) {
                    const idx = (y * w + k) * 4;
                    r += cur[idx]; g += cur[idx + 1]; b += cur[idx + 2]; n++;
                }
                const out = (y * w + x) * 4;
                tmp[out] = r / n; tmp[out + 1] = g / n; tmp[out + 2] = b / n; tmp[out + 3] = 255;
            }
        }
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                let r = 0, g = 0, b = 0, n = 0;
                const yStart = Math.max(0, y - radius);
                const yEnd = Math.min(h - 1, y + radius);
                for (let k = yStart; k <= yEnd; k++) {
                    const idx = (k * w + x) * 4;
                    r += tmp[idx]; g += tmp[idx + 1]; b += tmp[idx + 2]; n++;
                }
                const out = (y * w + x) * 4;
                cur[out] = r / n; cur[out + 1] = g / n; cur[out + 2] = b / n; cur[out + 3] = 255;
            }
        }
    }
    return cur;
}

const FONT_5X7 = {
    P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
    R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
    E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
    V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
    I: ['11111', '00100', '00100', '00100', '00100', '00100', '11111'],
    W: ['10001', '10001', '10001', '10101', '10101', '11011', '10001']
};

function drawPreviewBadge(out, outWidth, outHeight, { x = 22, y = 22, scale = 2, padX = 12, padY = 8 } = {}) {
    const label = 'PREVIEW';
    const gap = 2 * scale;
    const glyphW = 5 * scale;
    const glyphH = 7 * scale;
    const textW = label.length * glyphW + (label.length - 1) * gap;
    const boxW = textW + padX * 2;
    const boxH = glyphH + padY * 2;
    if (x + boxW > outWidth || y + boxH > outHeight) return;

    const bgAlpha = 0.58;
    const invBg = 1 - bgAlpha;
    for (let by = y; by < y + boxH; by++) {
        for (let bx = x; bx < x + boxW; bx++) {
            const idx = (by * outWidth + bx) * 4;
            const border = bx === x || bx === x + boxW - 1 || by === y || by === y + boxH - 1;
            if (border) {
                out[idx] = Math.round(255 * 0.16 + out[idx] * 0.84);
                out[idx + 1] = Math.round(255 * 0.16 + out[idx + 1] * 0.84);
                out[idx + 2] = Math.round(255 * 0.16 + out[idx + 2] * 0.84);
            } else {
                out[idx] = Math.round(10 * bgAlpha + out[idx] * invBg);
                out[idx + 1] = Math.round(12 * bgAlpha + out[idx + 1] * invBg);
                out[idx + 2] = Math.round(16 * bgAlpha + out[idx + 2] * invBg);
            }
            out[idx + 3] = 255;
        }
    }

    const fgAlpha = 0.9;
    const invFg = 1 - fgAlpha;
    for (let i = 0; i < label.length; i++) {
        const glyph = FONT_5X7[label[i]];
        if (!glyph) continue;
        const gx0 = x + padX + i * (glyphW + gap);
        const gy0 = y + padY;
        for (let row = 0; row < 7; row++) {
            for (let col = 0; col < 5; col++) {
                if (glyph[row][col] !== '1') continue;
                for (let sy = 0; sy < scale; sy++) {
                    for (let sx = 0; sx < scale; sx++) {
                        const px = gx0 + col * scale + sx;
                        const py = gy0 + row * scale + sy;
                        const idx = (py * outWidth + px) * 4;
                        out[idx] = Math.round(255 * fgAlpha + out[idx] * invFg);
                        out[idx + 1] = Math.round(255 * fgAlpha + out[idx + 1] * invFg);
                        out[idx + 2] = Math.round(255 * fgAlpha + out[idx + 2] * invFg);
                        out[idx + 3] = 255;
                    }
                }
            }
        }
    }
}

function roundedAlpha(x, y, w, h, radius) {
    const cx = Math.min(Math.max(x, radius), w - radius);
    const cy = Math.min(Math.max(y, radius), h - radius);
    const dx = x - cx;
    const dy = y - cy;
    const d = Math.hypot(dx, dy) - radius;
    return Math.max(0, Math.min(1, 0.5 - d));
}

function renderAvatarBackdrop(pngBuffer, { decodePng, encodePng }, {
    outWidth = 900,
    outHeight = 500,
    avatarSize = 400,
    cornerRadius = 26,
    dim = 0.42
} = {}) {
    const src = decodePng(pngBuffer);
    if (!src || !src.width || !src.height) return null;

    const gw = 72;
    const gh = 40;
    const grid = new Float32Array(gw * gh * 4);
    const scaleCover = Math.max(gw / src.width, gh / src.height);
    const cropW = gw / scaleCover;
    const cropH = gh / scaleCover;
    const cropX = (src.width - cropW) / 2;
    const cropY = (src.height - cropH) / 2;
    for (let y = 0; y < gh; y++) {
        for (let x = 0; x < gw; x++) {
            const sx = cropX + ((x + 0.5) / gw) * cropW - 0.5;
            const sy = cropY + ((y + 0.5) / gh) * cropH - 0.5;
            const [r, g, b, a] = sampleBilinear(src.rgba, src.width, src.height, sx, sy);
            const alpha = a / 255;
            const idx = (y * gw + x) * 4;
            grid[idx] = r * alpha + 22 * (1 - alpha);
            grid[idx + 1] = g * alpha + 23 * (1 - alpha);
            grid[idx + 2] = b * alpha + 28 * (1 - alpha);
            grid[idx + 3] = 255;
        }
    }
    const blurred = boxBlur(grid, gw, gh, 4, 3);

    const out = Buffer.alloc(outWidth * outHeight * 4);
    const cx = outWidth / 2;
    const cy = outHeight / 2;
    for (let y = 0; y < outHeight; y++) {
        const sy = ((y + 0.5) / outHeight) * gh - 0.5;
        const dy = (y - cy) / cy;
        for (let x = 0; x < outWidth; x++) {
            const sx = ((x + 0.5) / outWidth) * gw - 0.5;
            const dx = (x - cx) / cx;
            const vig = Math.max(0.55, 1 - 0.38 * (dx * dx + dy * dy));
            const factor = dim * vig;
            const [r, g, b] = sampleBilinear(blurred, gw, gh, sx, sy);
            const idx = (y * outWidth + x) * 4;
            out[idx] = Math.round(r * factor);
            out[idx + 1] = Math.round(g * factor);
            out[idx + 2] = Math.round(b * factor);
            out[idx + 3] = 255;
        }
    }

    const ax0 = Math.round((outWidth - avatarSize) / 2);
    const ay0 = Math.round((outHeight - avatarSize) / 2);

    const shadowOffsetY = 6;
    const pad = 42;
    const syStart = Math.max(0, ay0 + shadowOffsetY - pad);
    const syEnd = Math.min(outHeight - 1, ay0 + shadowOffsetY + avatarSize + pad);
    const sxStart = Math.max(0, ax0 - pad);
    const sxEnd = Math.min(outWidth - 1, ax0 + avatarSize + pad);
    for (let y = syStart; y <= syEnd; y++) {
        for (let x = sxStart; x <= sxEnd; x++) {
            const lx = x + 0.5 - ax0;
            const ly = y + 0.5 - (ay0 + shadowOffsetY);
            const qx = Math.max(0, Math.abs(lx - avatarSize / 2) - (avatarSize / 2 - cornerRadius));
            const qy = Math.max(0, Math.abs(ly - avatarSize / 2) - (avatarSize / 2 - cornerRadius));
            const dist = Math.hypot(qx, qy) - cornerRadius;
            if (dist >= pad) continue;
            const d = Math.max(0, dist);
            const falloff = Math.exp(-(d * d) / (2 * 10 * 10));
            const sAlpha = 0.42 * falloff * (1 - d / pad);
            const idx = (y * outWidth + x) * 4;
            const keep = 1 - sAlpha;
            out[idx] = Math.round(out[idx] * keep);
            out[idx + 1] = Math.round(out[idx + 1] * keep);
            out[idx + 2] = Math.round(out[idx + 2] * keep);
        }
    }

    for (let y = 0; y < avatarSize; y++) {
        const sy = ((y + 0.5) / avatarSize) * src.height - 0.5;
        for (let x = 0; x < avatarSize; x++) {
            const mask = roundedAlpha(x + 0.5, y + 0.5, avatarSize, avatarSize, cornerRadius);
            if (mask <= 0) continue;
            const sx = ((x + 0.5) / avatarSize) * src.width - 0.5;
            const [r, g, b, a] = sampleBilinear(src.rgba, src.width, src.height, sx, sy);
            const alpha = mask * (a / 255);
            const idx = ((ay0 + y) * outWidth + (ax0 + x)) * 4;
            const inv = 1 - alpha;
            out[idx] = Math.round(r * alpha + out[idx] * inv);
            out[idx + 1] = Math.round(g * alpha + out[idx + 1] * inv);
            out[idx + 2] = Math.round(b * alpha + out[idx + 2] * inv);
            out[idx + 3] = 255;
        }
    }

    drawPreviewBadge(out, outWidth, outHeight);

    return encodePng(outWidth, outHeight, out);
}

module.exports = { renderAvatarBackdrop };

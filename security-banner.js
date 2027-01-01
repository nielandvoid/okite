'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ALLOWED_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);
const MAX_BANNER_BYTES = 8 * 1024 * 1024;
const SECURITY_LAYERS = new Set(['warden', 'watchdog', 'sentinel', 'vanguard']);

function bannerExtFromAttachment(attachment) {
    const raw = String(attachment?.name || '').toLowerCase();
    const dot = raw.lastIndexOf('.');
    const ext = dot !== -1 ? raw.slice(dot) : '';
    if (ALLOWED_EXTS.has(ext)) return ext;
    const ct = String(attachment?.contentType || '').toLowerCase();
    if (ct === 'image/png') return '.png';
    if (ct === 'image/jpeg') return '.jpg';
    if (ct === 'image/webp') return '.webp';
    if (ct === 'image/gif') return '.gif';
    return null;
}

function createBannerManager({ dataDir, defaultDir }) {
    const customDir = path.join(dataDir, 'banners');

    function ensureDir() {
        fs.mkdirSync(customDir, { recursive: true });
    }

    function safeCustomPath(filename) {
        if (!filename || typeof filename !== 'string') return null;
        const base = path.basename(filename);
        const ext = path.extname(base).toLowerCase();
        if (!ALLOWED_EXTS.has(ext)) return null;
        const full = path.resolve(customDir, base);
        if (!full.startsWith(path.resolve(customDir) + path.sep)) return null;
        return fs.existsSync(full) ? { full, name: base } : null;
    }

    function findCustom(guildId, storedName) {
        if (storedName) {
            const hit = safeCustomPath(storedName);
            if (hit) return hit;
        }
        if (!guildId || !fs.existsSync(customDir)) return null;
        for (const ext of ALLOWED_EXTS) {
            const hit = safeCustomPath(`${guildId}${ext}`);
            if (hit) return hit;
        }
        return null;
    }

    function findDefault(layer) {
        if (!SECURITY_LAYERS.has(layer)) return null;
        for (const ext of ['.gif', '.png', '.webp']) {
            const full = path.join(defaultDir, `${layer}${ext}`);
            if (fs.existsSync(full)) return { full, name: `security-${layer}${ext}` };
        }
        return null;
    }

    function resolve(guildId, layer, storedName = null) {
        const custom = findCustom(guildId, storedName);
        if (custom) return { path: custom.full, name: `server-banner${path.extname(custom.name).toLowerCase()}`, url: `attachment://server-banner${path.extname(custom.name).toLowerCase()}`, source: 'server' };
        const fallback = findDefault(layer);
        if (fallback) return { path: fallback.full, name: fallback.name, url: `attachment://${fallback.name}`, source: 'default' };
        return null;
    }

    function clear(guildId) {
        if (!guildId || !fs.existsSync(customDir)) return false;
        let removed = false;
        for (const ext of ALLOWED_EXTS) {
            const full = path.join(customDir, `${guildId}${ext}`);
            if (fs.existsSync(full)) {
                fs.unlinkSync(full);
                removed = true;
            }
        }
        return removed;
    }

    function save(guildId, buffer, ext) {
        if (!guildId || !/^\d+$/.test(String(guildId))) throw new Error('invalid guild id');
        if (!ALLOWED_EXTS.has(ext)) throw new Error('unsupported image format');
        if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw new Error('empty file');
        if (buffer.length > MAX_BANNER_BYTES) throw new Error('banner too large (max 8 MB)');
        ensureDir();
        clear(guildId);
        const name = `${guildId}${ext}`;
        const full = path.join(customDir, name);
        fs.writeFileSync(full, buffer);
        return { path: full, name };
    }

    return { customDir, resolve, findCustom, findDefault, save, clear };
}

module.exports = {
    ALLOWED_EXTS,
    MAX_BANNER_BYTES,
    SECURITY_LAYERS,
    bannerExtFromAttachment,
    createBannerManager
};

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const AVATAR_OPTS = { extension: 'png', size: 256, forceStatic: true };

function createAvatarCache(fetchImage, {
    dir = null,
    maxBytes = 12 * 1024 * 1024,
    maxEntries = 256,
    diskMaxBytes = 200 * 1024 * 1024,
    diskMaxEntries = 5000,
    ttl = dir ? 14 * 86400000 : 86400000,
    negativeTtl = 30000,
    warmConcurrency = 2,
    warmQueueMax = 256
} = {}) {
    const entries = new Map();
    const disk = new Map();
    const pending = new Map();
    const warmQueue = [];
    const warmQueued = new Set();
    let bytes = 0;
    let diskBytes = 0;
    let warming = 0;
    let saveTimer = null;
    let indexPath = null;

    const hashKey = (url) => crypto.createHash('sha256').update(url).digest('hex');
    const diskFile = (key, ext) => path.join(dir, `${key}.${ext}`);

    if (dir) {
        try {
            fs.mkdirSync(dir, { recursive: true });
            indexPath = path.join(dir, 'index.json');
            if (fs.existsSync(indexPath)) {
                const raw = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
                const now = Date.now();
                for (const [url, meta] of Object.entries(raw || {})) {
                    if (!meta || !meta.key || !meta.ext || !meta.size || meta.expires <= now) continue;
                    const file = diskFile(meta.key, meta.ext);
                    if (!fs.existsSync(file)) continue;
                    disk.set(url, meta);
                    diskBytes += meta.size;
                }
            }
        } catch (err) {
            console.error('avatar disk init error:', err.message);
            disk.clear();
            diskBytes = 0;
        }
    }

    function scheduleSave() {
        if (!indexPath || saveTimer) return;
        saveTimer = setTimeout(() => {
            saveTimer = null;
            flushDiskIndex();
        }, 2000);
        saveTimer.unref?.();
    }

    function flushDiskIndex() {
        if (!indexPath) return;
        try {
            const obj = Object.fromEntries(disk);
            const tmp = `${indexPath}.tmp`;
            fs.writeFileSync(tmp, JSON.stringify(obj));
            fs.renameSync(tmp, indexPath);
        } catch (err) {
            console.error('avatar disk index save error:', err.message);
        }
    }

    function removeMem(url) {
        const entry = entries.get(url);
        if (!entry) return;
        bytes -= entry.size;
        entries.delete(url);
    }

    function removeDisk(url) {
        const meta = disk.get(url);
        if (!meta) return;
        diskBytes -= meta.size;
        disk.delete(url);
        try { fs.unlinkSync(diskFile(meta.key, meta.ext)); } catch {}
        scheduleSave();
    }

    function rememberMem(url, image, expires = Date.now() + (image ? ttl : negativeTtl)) {
        removeMem(url);
        const size = image?.buffer.length || 0;
        if (size <= maxBytes && maxEntries > 0) {
            while (entries.size >= maxEntries || bytes + size > maxBytes) removeMem(entries.keys().next().value);
            entries.set(url, { image, size, expires });
            bytes += size;
        }
        return image;
    }

    function rememberDisk(url, image, expires) {
        if (!dir || !image?.buffer) return;
        const size = image.buffer.length;
        if (size > diskMaxBytes || diskMaxEntries <= 0) return;
        removeDisk(url);
        while (disk.size >= diskMaxEntries || diskBytes + size > diskMaxBytes) {
            removeDisk(disk.keys().next().value);
        }
        const key = hashKey(url);
        const file = diskFile(key, image.ext);
        try {
            fs.writeFileSync(file, image.buffer);
            disk.set(url, { key, ext: image.ext, size, expires });
            diskBytes += size;
            scheduleSave();
        } catch (err) {
            console.error('avatar disk write error:', err.message);
        }
    }

    function readDisk(url) {
        if (!dir) return null;
        const meta = disk.get(url);
        if (!meta) return null;
        if (meta.expires <= Date.now()) {
            removeDisk(url);
            return null;
        }
        try {
            const buffer = fs.readFileSync(diskFile(meta.key, meta.ext));
            disk.delete(url);
            disk.set(url, meta);
            const image = { buffer, ext: meta.ext };
            rememberMem(url, image, meta.expires);
            return image;
        } catch {
            removeDisk(url);
            return null;
        }
    }

    function hasFresh(url) {
        const now = Date.now();
        const mem = entries.get(url);
        if (mem) {
            if (mem.expires > now) return true;
            removeMem(url);
        }
        const meta = disk.get(url);
        if (meta) {
            if (meta.expires > now) return true;
            removeDisk(url);
        }
        return false;
    }

    async function load(url) {
        const response = await fetchImage(url, { signal: AbortSignal.timeout(8000) });
        if (response.status === 404) return rememberMem(url, null);
        if (!response.ok) throw new Error(`status ${response.status}`);
        const buffer = Buffer.from(await response.arrayBuffer());
        if (buffer.length > 8 * 1024 * 1024) return null;
        const ext = (new URL(url).pathname.match(/\.(png|jpe?g|gif|webp)$/i)?.[1] || 'png').toLowerCase();
        const image = { buffer, ext };
        const expires = Date.now() + ttl;
        rememberMem(url, image, expires);
        rememberDisk(url, image, expires);
        return image;
    }

    function startLoad(url) {
        if (pending.has(url)) return pending.get(url);
        const job = load(url).catch(err => {
            console.error('picture keep error:', err.message);
            return null;
        }).finally(() => {
            pending.delete(url);
        });
        pending.set(url, job);
        return job;
    }

    function pumpQueue() {
        while (warming < warmConcurrency && warmQueue.length) {
            const url = warmQueue.shift();
            warmQueued.delete(url);
            if (hasFresh(url) || pending.has(url)) continue;
            warming++;
            startLoad(url).finally(() => {
                warming--;
                pumpQueue();
            });
        }
    }

    function enqueueWarm(url) {
        if (!url) return;
        url = String(url);
        if (hasFresh(url) || pending.has(url) || warmQueued.has(url)) return;
        if (warmQueue.length >= warmQueueMax) warmQueue.shift();
        warmQueued.add(url);
        warmQueue.push(url);
        pumpQueue();
    }

    async function picture(url, name) {
        if (!url) return null;
        url = String(url);
        if (!name) {
            enqueueWarm(url);
            return null;
        }
        let entry = entries.get(url);
        if (entry) {
            if (entry.expires <= Date.now()) {
                removeMem(url);
                entry = null;
            } else {
                entries.delete(url);
                entries.set(url, entry);
            }
        }
        if (entry) {
            return entry.image && { name: `${name}.${entry.image.ext}`, buffer: entry.image.buffer, image: true, alt: name };
        }
        const fromDisk = readDisk(url);
        if (fromDisk) {
            return { name: `${name}.${fromDisk.ext}`, buffer: fromDisk.buffer, image: true, alt: name };
        }
        const image = await startLoad(url);
        return image && { name: `${name}.${image.ext}`, buffer: image.buffer, image: true, alt: name };
    }

    function warm(user, member) {
        if (!user || user.bot) return;
        if (user.avatar) enqueueWarm(user.displayAvatarURL(AVATAR_OPTS));
        if (member?.avatar) enqueueWarm(member.avatarURL(AVATAR_OPTS));
    }

    const cleanup = setInterval(() => {
        const now = Date.now();
        for (const [url, entry] of entries) if (entry.expires <= now) removeMem(url);
        for (const [url, meta] of disk) if (meta.expires <= now) removeDisk(url);
    }, dir ? 600000 : 60000);
    cleanup.unref();

    return { picture, warm, flush: flushDiskIndex };
}

module.exports = { createAvatarCache, AVATAR_OPTS };

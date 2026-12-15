function createAvatarCache(fetchImage, { maxBytes = 12 * 1024 * 1024, maxEntries = 512, ttl = 86400000 } = {}) {
    const entries = new Map();
    const pending = new Map();
    let bytes = 0;
    let warming = 0;

    function remove(url) {
        bytes -= entries.get(url).size;
        entries.delete(url);
    }

    function remember(url, image) {
        const size = image?.buffer.length || 0;
        if (size <= maxBytes && maxEntries > 0) {
            while (entries.size >= maxEntries || bytes + size > maxBytes) remove(entries.keys().next().value);
            entries.set(url, { image, size, expires: Date.now() + (image ? ttl : 30000) });
            bytes += size;
        }
        return image;
    }

    async function load(url) {
        const response = await fetchImage(url, { signal: AbortSignal.timeout(8000) });
        if (response.status === 404) return remember(url, null);
        if (!response.ok) throw new Error(`status ${response.status}`);
        const buffer = Buffer.from(await response.arrayBuffer());
        if (buffer.length > 8 * 1024 * 1024) return null;
        const ext = (new URL(url).pathname.match(/\.(png|jpe?g|gif|webp)$/i)?.[1] || 'png').toLowerCase();
        return remember(url, { buffer, ext });
    }

    async function picture(url, name) {
        if (!url) return null;
        url = String(url);
        let entry = entries.get(url);
        if (entry) {
            if (entry.expires <= Date.now()) {
                remove(url);
                entry = null;
            } else {
                entries.delete(url);
                entries.set(url, entry);
            }
        }
        if (!entry && !pending.has(url)) {
            if (!name && warming >= 2) return null;
            if (!name) warming++;
            pending.set(url, load(url).catch(err => {
                console.error('picture keep error:', err.message);
                return null;
            }).finally(() => {
                pending.delete(url);
                if (!name) warming--;
            }));
        }
        if (!name) return null;
        const image = entry ? entry.image : await pending.get(url);
        return image && { name: `${name}.${image.ext}`, buffer: image.buffer, image: true, alt: name };
    }

    function warm(user, member) {
        if (!user || user.bot) return;
        if (user.avatar) void picture(user.displayAvatarURL({ size: 256 }));
        if (member?.avatar) void picture(member.avatarURL({ size: 256 }));
    }

    const cleanup = setInterval(() => {
        for (const [url, entry] of entries) if (entry.expires <= Date.now()) remove(url);
    }, 60000);
    cleanup.unref();
    return { picture, warm };
}

module.exports = { createAvatarCache };

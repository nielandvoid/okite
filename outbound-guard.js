function createOutboundGuard({ DISCORD_TOKEN, MONGODB_URI, SUPABASE_SERVICE_KEY }) {
    const secrets = [DISCORD_TOKEN?.trim().replace(/^Bot\s+/i, ''), MONGODB_URI, SUPABASE_SERVICE_KEY]
        .filter(Boolean).map(value => Buffer.from(value));

    function check(value) {
        if (value == null) return;
        const bytes = ArrayBuffer.isView(value)
            ? Buffer.from(value.buffer, value.byteOffset, value.byteLength)
            : value instanceof ArrayBuffer ? Buffer.from(value) : Buffer.from(String(value));
        if (secrets.some(secret => bytes.includes(secret))) {
            throw new Error('blocked sensitive outbound data');
        }
    }

    return ({ body, files, reason }) => {
        check(reason);
        if (body != null) check(typeof body === 'object' && !ArrayBuffer.isView(body) ? JSON.stringify(body) : body);
        for (const file of files ?? []) {
            check(file.name);
            check(file.data);
        }
    };
}

module.exports = { createOutboundGuard };

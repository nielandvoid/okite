const { createPublicKey, verify } = require('node:crypto');
const { createServer } = require('node:http');

function sendInteraction(res, response) {
    if (res.writableEnded || res.destroyed) return false;
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(response));
    return true;
}

function createInteractionServer(publicKeyHex, { path = process.env.DISCORD_INTERACTION_PATH, onInteraction, onRequest } = {}) {
    if (!/^[a-f\d]{64}$/i.test(publicKeyHex ?? '')) {
        throw new Error('set DISCORD_INTERACTION_PUBLIC_KEY to the test application public key');
    }
    if (!/^\/[a-z\d_-]+(?:\/[a-z\d_-]+)*$/i.test(path ?? '')) {
        throw new Error('set DISCORD_INTERACTION_PATH to the incoming webhook path');
    }
    const publicKey = createPublicKey({
        key: Buffer.from(`302a300506032b6570032100${publicKeyHex}`, 'hex'),
        format: 'der',
        type: 'spki'
    });

    return createServer(async (req, res) => {
        if (req.url !== path) {
            if (onRequest) return onRequest(req, res);
            return res.writeHead(404).end();
        }
        if (req.method !== 'POST') return res.writeHead(405, { Allow: 'POST' }).end();
        const signature = req.headers['x-signature-ed25519'];
        const timestamp = req.headers['x-signature-timestamp'];
        if (typeof signature !== 'string' || !/^[a-f\d]{128}$/i.test(signature) ||
            typeof timestamp !== 'string' || !/^\d{1,12}$/.test(timestamp) ||
            Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) {
            return res.writeHead(401).end();
        }

        const chunks = [];
        let size = 0;
        try {
            for await (const chunk of req.iterator({ destroyOnReturn: false })) {
                size += chunk.length;
                if (size > 1024 * 1024) return res.writeHead(413, { Connection: 'close' }).end();
                chunks.push(chunk);
            }
            const body = Buffer.concat(chunks);
            if (!verify(null, Buffer.concat([Buffer.from(timestamp), body]), publicKey, Buffer.from(signature, 'hex'))) {
                return res.writeHead(401).end();
            }

            const interaction = JSON.parse(body);
            if (interaction?.type === 1) return sendInteraction(res, { type: 1 });
            if (onInteraction) return await onInteraction(interaction, res);
            if (interaction?.type === 2 && interaction.data?.name === 'ping') {
                return sendInteraction(res, { type: 4, data: { content: 'pong', flags: 64 } });
            }
            res.writeHead(400).end();
        } catch {
            if (!res.headersSent && !res.destroyed) res.writeHead(400).end();
        }
    });
}

if (require.main === module) {
    createInteractionServer(process.env.DISCORD_INTERACTION_PUBLIC_KEY)
        .listen(process.env.PORT || 3001, () => console.log('interaction prototype listening'));
}

module.exports = { createInteractionServer, sendInteraction };

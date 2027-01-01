const {
    Client, 
    ActivityType,
    GatewayIntentBits,
    Events,
    ActionRowBuilder,
    StringSelectMenuBuilder,
    ModalBuilder,
    TextInputBuilder,
    TextInputStyle,
    PermissionFlagsBits,
    ButtonBuilder,
    ButtonStyle,
    EmbedBuilder,
    AttachmentBuilder,
    Partials,
    AuditLogEvent,
    ContainerBuilder,
    SectionBuilder,
    TextDisplayBuilder,
    SeparatorBuilder,
    SeparatorSpacingSize,
    ThumbnailBuilder,
    MessageFlags,
    FileBuilder,
    MediaGalleryBuilder,
    MediaGalleryItemBuilder,
    ComponentType,
    MessageReferenceType,
    ChannelType,
    OverwriteType,
    Status,
    Routes
} = require("discord.js"); require("dotenv").config();
const zlib = require('zlib');

const http = require('http');
const PORT = process.env.PORT || 3000;
const { createInteractionServer, sendInteraction } = require('./interaction-prototype');
const interactionPublicKey = process.env.DISCORD_INTERACTION_PUBLIC_KEY;
const healthCheck = (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return res.writeHead(405).end();
    res.end('okite online');
};

const FULL_INTENTS = [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildExpressions,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildModeration,
    GatewayIntentBits.GuildInvites,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.DirectMessages
];
const LIMITED_INTENTS = FULL_INTENTS.filter(i => i !== GatewayIntentBits.GuildMembers && i !== GatewayIntentBits.MessageContent);
let discoveryResetAt = 0;
function rejectRateLimit(info) {
    if (info.route === Routes.gatewayBot()) {
        const wait = Math.max(info.retryAfter || 0, info.timeToReset || 0);
        discoveryResetAt = Date.now() + wait;
        console.warn(`gateway limited / ${Math.ceil(wait / 1000)}s`);
        return false;
    }
    return /\/(webhooks|interactions)\//.test(info.route) && info.timeToReset > 10_000;
}

async function discoverGateway(request, options) {
    let delay = 15000;
    for (;;) {
        try {
            const result = await request(options);
            discoveryResetAt = 0;
            return result;
        } catch (err) {
            const code = err.cause?.code ?? err.code;
            const transient = ['ETIMEDOUT', 'ECONNRESET', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET'].includes(code);
            if (!transient && err.name !== 'AbortError' && !(err.status >= 500 && err.status < 600)) throw err;
            console.warn(`gateway ${err.status ?? code ?? err.name} / retry in ${delay / 1000}s`);
            await new Promise(resolve => setTimeout(resolve, delay));
            delay = Math.min(delay * 2, 300000);
        }
    }
}

const checkOutbound = require('./outbound-guard').createOutboundGuard(process.env);
const clientOptions = {
    presence: { status: 'idle' },
    failIfNotExists: false,
    partials: [Partials.Message, Partials.Channel],
    rest: { rejectOnRateLimit: rejectRateLimit }
};
function authInteractionRequests(c) {
    const request = c.rest.request.bind(c.rest);
    c.rest.request = async (options) => {
        checkOutbound(options);
        const inline = pendingHttpInteractions.get(options.fullRoute) ?? inlineInteraction.getStore();
        if (inline && inline.route === options.fullRoute) {
            const plan = httpInteractionResponse(options.body, options.files);
            clearTimeout(inline.timer);
            if (!sendInteraction(inline.res, plan.initial)) throw new Error('interaction response already sent');
            if (plan.edit) {
                await c.rest.patch(inline.original, { auth: false, body: plan.edit, files: options.files });
            }
            return;
        }
        const appId = c.application?.id ?? process.env.CLIENT_ID;
        const route = String(options.fullRoute || '');
        if (route === Routes.gatewayBot()) {
            const started = Date.now();
            console.log('gateway discovery started');
            try {
                const result = await discoverGateway(request, options);
                console.log(`gateway discovery ok / ${Date.now() - started}ms`);
                return result;
            } catch (err) {
                console.error(`gateway discovery failed / ${err.status ?? err.code ?? err.name} / ${Date.now() - started}ms`);
                throw err;
            }
        }
        if (c.token && (route.startsWith('/interactions/') || (appId && route.startsWith(`/webhooks/${appId}/`)))) options = { ...options, auth: false, headers: { ...options.headers, Authorization: `Bot ${c.token}` } };
        return request(options);
    };
    return c;
}
let client = authInteractionRequests(new Client({ ...clientOptions, intents: FULL_INTENTS }));

const mongoose = require('mongoose');
const Guild = require('./models/guild');
const Appeal = require('./models/appeal');
const Ticket = require('./models/ticket');
const Note = require('./models/note');
const TempRole = require('./models/temprole');
const Departure = require('./models/departure');
const ReactionRole = require('./models/reactionrole');
const {
    createWelcomeBannerStore, buildWelcomeModal, buildWelcomePayload, parseHexColor, safeUrl, resolveThumbnailUrl,
    MAX_WELCOME_CONFIG_BYTES, exportWelcomeConfig, importWelcomeConfig
} = require('./welcome');
const { makePanelId, parseEmojiInput, isAssignableRole, buildPanelPayload, handleReactionRoleInteraction } = require('./reaction-roles');
const { auditGuild, reportText } = require('./audit');
const { guildModmail } = require('./modmail-commands');

if (process.env.MONGODB_URI) {
    mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 10_000, socketTimeoutMS: 20_000, heartbeatFrequencyMS: 10_000 })
        .then(() => console.log('connected to mongodb database'))
        .catch(err => console.error('mongodb connection error:', err));
    mongoose.connection.on('disconnected', () => console.warn('mongodb disconnected'));
    mongoose.connection.on('reconnected', () => console.log('mongodb reconnected'));
}

const { openDatabase } = require('./database');
const { createInviteTracker } = require('./invites');
const { evaluateWave, createAntiRaidController } = require('./anti-raid');
const {
    createWindowTracker,
    isProtectedChannel,
    hasModRole,
    removableRoles,
    createSuspensionStore
} = require('./anti-nuke');
const { createSentinel, DEFAULT_SENTINEL } = require('./sentinel');
const { DEFAULT_INTEGRITY, diffAddedPerms, diffEveryoneOverwrite, diffGuildSettings, matchWebhookCreateEntry } = require('./vanguard-integrity');
const { createVelocityTracker, DEFAULT_VELOCITY } = require('./warden-velocity');
const { renderAvatarBackdrop } = require('./avatar-card');
const { createBannerManager, bannerExtFromAttachment, MAX_BANNER_BYTES } = require('./security-banner');
const {
    MAX_PENDING_PER_GUILD,
    OVERDUE_GRACE_MS,
    SWEEP_INTERVAL_MS,
    parseScheduleTime,
    extractScheduleFlag,
    saveScheduledFiles,
    loadScheduledFiles,
    deleteScheduledFiles,
    createScheduledStore
} = require('./scheduled-messages');
const antiNukeTracker = createWindowTracker();
const antiNukeStore = createSuspensionStore(() => database);
const scheduledStore = createScheduledStore(() => database);
const SCHEDULED_DIR = require('node:path').join(process.env.OKITE_DATA_DIR || require('node:path').join(__dirname, 'data'), 'scheduled');
const sentinelTracker = createSentinel();
const velocityTracker = createVelocityTracker();
const bannerManager = createBannerManager({
    dataDir: process.env.OKITE_DATA_DIR || require('node:path').join(__dirname, 'data'),
    defaultDir: require('node:path').join(__dirname, 'banners')
});

async function resolveBanner(guildId, layer = null) {
    const cfg = process.env.MONGODB_URI ? await getCachedGuildConfig(guildId).catch(() => null) : config;
    const hit = bannerManager.resolve(guildId, layer, cfg?.serverBannerFile || null);
    if (!hit) return null;
    return { ...hit, file: () => new AttachmentBuilder(hit.path, { name: hit.name }) };
}

function addBannerBlock(container, banner) {
    if (!banner) return container;
    container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(banner.url)));
    container.addSeparatorComponents(divider());
    return container;
}
const PROXY_MOD_COMMANDS = ['ban', 'softban', 'kick', 'unban', 'massban', 'role'];
const DESTRUCTIVE_FLAGS = [
    PermissionFlagsBits.Administrator,
    PermissionFlagsBits.BanMembers,
    PermissionFlagsBits.KickMembers,
    PermissionFlagsBits.ManageChannels,
    PermissionFlagsBits.ManageRoles,
    PermissionFlagsBits.ManageGuild
];
const { banLogRef, updateBanLog } = require('./ban-log');
const { archiveCard, archiveEdit, archivePromptPing, archiveWarning } = require('./archive-card');
const database = openDatabase();
const inviteTracker = createInviteTracker({ getDatabase: () => database });
const antiRaid = createAntiRaidController({ getDatabase: () => database });
const antiRaidRunning = new Set();

const rules = require('./rules.json');
const {
    MAX_RULE_CONFIG_BYTES, validateRule, importRules, exportRules, effectiveRules, exactRuleId, ruleRevision, buildRuleModal,
    groupRulesForChannel, publishRuleGroups, rulePost
} = require('./rule-config');
const fs = require('fs');
const { AsyncLocalStorage } = require('node:async_hooks');
const inlineInteraction = new AsyncLocalStorage();
const pendingHttpInteractions = new Map();

function httpInteractionResponse(body, files) {
    if (!files?.length) return { initial: body };
    const { flags, ...data } = body.data;
    const ephemeral = (flags ?? 0) & MessageFlags.Ephemeral;
    return {
        initial: body.type === 7 ? { type: 6 } : { type: 5, data: { flags: ephemeral } },
        edit: { ...data, ...(flags === undefined ? {} : { flags: flags & ~MessageFlags.Ephemeral }) }
    };
}

function receiveHttpInteraction(interaction, res) {
    const { type, data, id, token, application_id: appId } = interaction ?? {};
    const expectedAppId = client.application?.id ?? process.env.CLIENT_ID;
    if (![2, 3, 4, 5].includes(type) || !data || !id || !token ||
        (expectedAppId && appId !== expectedAppId)) return res.writeHead(400).end();

    const command = type === 2 && data.type === 1 ? data.name : null;
    const reply = (content) => sendInteraction(res, { type: 4, data: { content, flags: MessageFlags.Ephemeral } });
    if (!client.isReady()) {
        if (command === 'ping') {
            const seconds = Math.ceil((discoveryResetAt - Date.now()) / 1000);
            return reply(`gateway: ${seconds > 0 ? `rate limited / ${seconds}s` : 'offline'}\nhttp: ok`);
        }
        if (type === 4) return sendInteraction(res, { type: 8, data: { choices: [] } });
        return reply('gateway offline.');
    }
    const timer = setTimeout(() => {
        if (type === 4) sendInteraction(res, { type: 8, data: { choices: [] } });
        else reply('command timed out.');
    }, 2500).unref();
    const response = {
        route: Routes.interactionCallback(id, token),
        original: Routes.webhookMessage(appId, token, '@original'),
        res,
        timer
    };
    pendingHttpInteractions.set(response.route, response);
    res.once('close', () => {
        clearTimeout(timer);
        pendingHttpInteractions.delete(response.route);
    });
    return inlineInteraction.run(response, () => client.actions.InteractionCreate.handle(interaction));
}
let config = require('./config.json');

const nodePath = require('path');
const DATA_DIR = process.env.OKITE_DATA_DIR || nodePath.join(__dirname, 'data');
const welcomeBannerStore = createWelcomeBannerStore({ dataDir: DATA_DIR });
const SPOOL_FILE = nodePath.join(DATA_DIR, 'spool.json');
const STATE_FILE = nodePath.join(DATA_DIR, 'state.json');

let stateTimer = null;
let lastSeenLocal = null;
function saveState() {
    clearTimeout(stateTimer);
    stateTimer = setTimeout(saveStateNow, 1000);
    stateTimer.unref();
}
function saveStateNow() {
    try {
        fs.mkdirSync(DATA_DIR, { recursive: true });
        fs.writeFileSync(STATE_FILE, JSON.stringify({ marks: [...markedpurgestarts], lastSeen: lastSeenLocal }));
    } catch (err) {
        console.error('could not save state:', err.message);
    }
}

class PersistedMap extends Map {
    set(key, value) { super.set(key, { ...value, at: value?.at ?? Date.now() }); saveState(); return this; }
    delete(key) { const had = super.delete(key); saveState(); return had; }
}
const markedpurgestarts = new PersistedMap();
try {
    const saved = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    lastSeenLocal = saved.lastSeen ?? null;
    for (const [key, value] of saved.marks || []) {
        if (Date.now() - (value.at ?? 0) < 6 * 3600e3) Map.prototype.set.call(markedpurgestarts, key, value);
    }
} catch (err) {
    if (err.code !== 'ENOENT') console.error('could not read saved state:', err.message);
}

const suppressedDeletes = new Set();

async function deleteWithPurgeLog(ids, remove) {
    for (const id of ids) suppressedDeletes.add(id);
    try {
        return await remove();
    } catch (err) {
        for (const id of ids) suppressedDeletes.delete(id);
        throw err;
    }
}

const COLORS = { brand: 0xf1ede4, info: 0x6fa8ff, action: 0xffe27a, danger: 0xff8b9a, good: 0x7ee8a8, muted: 0xc49bff, deepred: 0xe5484d, periwinkle: 0x8ea2ff, lime: 0xb6e87a, coffee: 0x6f4e37 };

const LOG_KINDS = {
    general: 'logChannelId',
    citation: 'citationChannelId',
    purge: 'purgeChannelId',
    moderation: 'moderationChannelId',
    security: 'securityChannelId',
    blackbox: 'blackboxChannelId',
    honeypot: 'honeypotLogChannelId',
    messages: 'messagesChannelId',
    members: 'membersChannelId',
    invites: 'inviteLogChannelId',
    voice: 'voiceChannelId',
    server: 'serverChannelId'
};

const guildConfigCache = new Map();
const GUILD_CONFIG_TTL_MS = 60 * 1000;

async function getCachedGuildConfig(guildId) {
    const hit = guildConfigCache.get(guildId);
    if (hit && Date.now() - hit.at < GUILD_CONFIG_TTL_MS) return hit.doc;
    const doc = await Guild.findOne({ guildId }).lean();
    guildConfigCache.set(guildId, { at: Date.now(), doc });
    return doc;
}

function logDestination(kind, guildConfig) {
    if (kind === 'blackbox') {
        const key = LOG_KINDS.blackbox;
        return { id: guildConfig?.[key] || config[key] || null, type: 'blackbox' };
    }
    const types = kind === 'purge' ? ['purge', 'messages', 'general']
        : kind === 'invites' ? ['invites', 'members', 'general']
        : kind === 'security' ? ['security', 'moderation', 'general']
        : kind === 'honeypot' ? ['honeypot', 'security', 'moderation', 'general']
        : [kind, 'general'];
    for (const type of types) {
        const key = LOG_KINDS[type];
        const id = guildConfig?.[key] || config[key] || (type === 'general' && process.env.LOG_CHANNEL_ID);
        if (id) return { id, type };
    }
    return { id: null, type: 'general' };
}

async function getLogChannel(guild, kind = 'general') {
    const guildConfig = process.env.MONGODB_URI ? await getCachedGuildConfig(guild.id) : null;
    const { id } = logDestination(kind, guildConfig);
    const writable = (c) => c && c.isTextBased?.() && typeof c.send === 'function';
    let logChannel = id ? guild.channels.cache.get(id) : null;
    if (kind === 'blackbox') return writable(logChannel) ? logChannel : null;
    if (!writable(logChannel)) {
        logChannel = guild.channels.cache.find(c => writable(c) && (c.name === 'logs' || c.name === 'mod-logs'));
    }
    return writable(logChannel) ? logChannel : null;
}

function logInBackground(guild, payload) {
    return sendLog(guild, payload).catch(err => console.error('log write error:', err));
}

const actionScope = new AsyncLocalStorage();
const markActed = () => {
    const scope = actionScope.getStore();
    if (scope) scope.acted = true;
};

const pick = (list) => list[Math.floor(Math.random() * list.length)];
const QUIPS = {
    okite: ['no', 'i love myself', 'nice try.', 'don\'t you dare.', 'touch me and you\'re dead.', 'die', 'cute.', 'i\'d log your obituary', 'touch me and i\'ll frame you.', 'i\'m pressing charges'],
    self: ['are you okay', 'go sleep', 'therapy\'s cheaper', 'we\'ve talked about this.', 'log off bro', 'grass. now.', 'do it yourself', 'pathetic.', 'cry to modmail.', 'do the server a favour'],
    outranked: ['know your place, peasant.', 'step aside, intern', 'you? really?', 'too bad', 'embarrassing.', 'ambitious', 'humbling, isn\'t it?', 'big talk for zero clearance', 'random kid'],
    owner: ['i need this job.', 'absolutely not.', 'i like my role where it is', 'kneel.', 'i\'m telling.', 'i\'m screenshotting this.', 'wrong throne.', 'random kid'],
    aboveOkite: ['move my role up', 'give me a ladder', 'i\'m not paid enough for that', 'out of my league', 'fix the hierarchy, genius.', 'bring backup', 'my hands are tied'],
    blacklist: ['too much larp', 'uninvited.', 'try another server', 'no.', 'don\'t bother', 'wrong link', 'not happening', 'misclick?', 'unbearable', 'too annoying', 'take the hint']
};
const selfReply = () => pick(QUIPS.okite);

const isV2Message = (message) => Boolean(message?.flags?.has?.(MessageFlags.IsComponentsV2) || message?.components?.some?.(c => c.type === ComponentType.Container));

async function infractionGuard(interaction, row) {
    if (row.target_user_id === interaction.user.id && interaction.guild?.ownerId !== interaction.user.id) return pick(QUIPS.self);
    return outranked(interaction, row.target_user_id);
}

async function outranked(interaction, userId) {
    const guild = interaction.guild;
    if (!guild || guild.ownerId === interaction.user.id || userId === interaction.user.id) return null;
    if (userId === guild.ownerId) return pick(QUIPS.owner);
    const member = await guild.members.fetch(userId).catch(() => null);
    const mine = interaction.member?.roles?.highest;
    if (!member || !mine) return null;
    return mine.comparePositionTo(member.roles.highest) <= 0 ? pick(QUIPS.outranked) : null;
}

const sentenceCase = (text) => (text ? (text.charAt(0).toUpperCase() + text.slice(1)).replace(/\bids\b/gi, 'IDs').replace(/\bid\b/gi, 'ID') : text);
const AVATAR_FIELDS = ['user', 'author', 'cited user', 'target', 'replied to', 'creator'];

const cut = (text, n) => (text.length > n ? text.slice(0, n - 1) + '…' : text);

function codeBlock(text, lang = '', quoted = true) {
    const block = `\`\`\`${lang}\n${text.replace(/```/g, '`\u200b``')}\n\`\`\``;
    return quoted ? quoteBlock(block) : block;
}

const ANSI_RED = '\u001b[0;31m';
const ANSI_YELLOW = '\u001b[0;33m';
const ANSI_BLUE = '\u001b[0;34m';
const ANSI_RESET = '\u001b[0m';
const stripEscapes = (text) => String(text).replace(/\u001b/g, '');
const paintRed = (text) => `${ANSI_RED}${stripEscapes(text)}${ANSI_RESET}`;

function diffSides(before, after) {
    const a = (stripEscapes(before).match(/\s+|\S+/g) || []).map(t => ({ t, changed: false }));
    const b = (stripEscapes(after).match(/\s+|\S+/g) || []).map(t => ({ t, changed: false }));
    let head = 0;
    while (head < a.length && head < b.length && a[head].t === b[head].t) head++;
    let tail = 0;
    while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail].t === b[b.length - 1 - tail].t) tail++;
    const midA = a.slice(head, a.length - tail);
    const midB = b.slice(head, b.length - tail);
    const keptA = new Set();
    const keptB = new Set();
    if (midA.length && midB.length && midA.length * midB.length <= 90000) {
        const w = midB.length + 1;
        const table = new Uint16Array((midA.length + 1) * w);
        for (let i = midA.length - 1; i >= 0; i--) {
            for (let j = midB.length - 1; j >= 0; j--) {
                table[i * w + j] = midA[i].t === midB[j].t ? table[(i + 1) * w + j + 1] + 1 : Math.max(table[(i + 1) * w + j], table[i * w + j + 1]);
            }
        }
        let i = 0, j = 0;
        while (i < midA.length && j < midB.length) {
            if (midA[i].t === midB[j].t) { keptA.add(midA[i]); keptB.add(midB[j]); i++; j++; }
            else if (table[(i + 1) * w + j] >= table[i * w + j + 1]) i++;
            else j++;
        }
    }
    midA.forEach(tok => { tok.changed = !keptA.has(tok); });
    midB.forEach(tok => { tok.changed = !keptB.has(tok); });
    return { a, b };
}

function paintTokens(tokens, color) {
    let out = '';
    let open = false;
    for (const { t, changed } of tokens) {
        const mark = changed && /\S/.test(t);
        if (mark && !open) { out += color; open = true; }
        else if (!mark && open && /\S/.test(t)) { out += ANSI_RESET; open = false; }
        out += t;
    }
    return open ? out + ANSI_RESET : out;
}

function listChanges(before, after) {
    const { a, b } = diffSides(before, after);
    const changes = [];
    let i = 0;
    let j = 0;
    while (i < a.length || j < b.length) {
        if (a[i]?.changed || b[j]?.changed) {
            let removed = '';
            let added = '';
            while (a[i]?.changed) removed += a[i++].t;
            while (b[j]?.changed) added += b[j++].t;
            if (removed.trim() || added.trim()) changes.push({ removed: clip(removed.trim().replace(/\s+/g, ' '), 80), added: clip(added.trim().replace(/\s+/g, ' '), 80) });
        } else {
            i++;
            j++;
        }
    }
    return changes;
}

function renderChanges(changes) {
    const show = (text) => `\`${text.replace(/`/g, "'")}\``;
    const lines = changes.slice(0, 8).map(({ removed, added }) => {
        if (removed && added) return `${show(removed)} → ${show(added)}`;
        if (removed) return `removed ${show(removed)}`;
        return `added ${show(added)}`;
    });
    if (changes.length > 8) lines.push(`…and ${changes.length - 8} more`);
    return lines.join('\n');
}

const diffField = (before, after) => {
    const changes = before && after ? listChanges(before, after) : [];
    return { name: 'diff', value: renderChanges(changes), section: true, quote: true, plain: true };
};

const paintRemoved = (text, after) => paintTokens(diffSides(text, after).a, ANSI_YELLOW);
const paintAdded = (text, before) => paintTokens(diffSides(before, text).b, ANSI_BLUE);

const ISO_TIME = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g;
const prettyTimes = (text) => String(text).replace(ISO_TIME, (iso) => `<t:${Math.floor(Date.parse(iso) / 1000)}:f>`);

function renderLogEmbed({ title, color = COLORS.info, description, fields = [], kind = 'general', media = [], icon }) {
    const valid = fields.filter(f => f && f.value !== undefined && f.value !== null && f.value !== '');
    const isShort = (f) => !f.code && !f.section && (f.inline || (String(f.value).length <= 70 && !String(f.value).includes('\n')));
    const quoted = valid.filter(isShort).map(f => `> **${sentenceCase(String(f.name))}:** ${prettyTimes(String(f.value).slice(0, 300))}${f.detail ? `\n${String(f.detail).slice(0, 900).split('\n').map(l => `> ${l}`).join('\n')}` : ''}`);
    const sections = valid.filter(f => !isShort(f)).map(f => `${f.plain ? sentenceCase(String(f.name)) : `**${sentenceCase(String(f.name))}**`}\n${f.code ? (f.paint ? codeBlock(f.paint(cut(String(f.value), 1500)), 'ansi') : codeBlock(cut(String(f.value), 1500))) : (f.quote ? String(f.value).slice(0, 1000).split('\n').map(l => `> ${l}`).join('\n') : String(f.value).slice(0, 1000))}`);
    let body = [description, quoted.join('\n'), ...sections].filter(Boolean).join('\n\n').slice(0, 4000);
    const padding = Number(process.env.EMBED_PAD_WIDTH) || 0;
    if (padding > 0) body += `\n${'\u2800'.repeat(Math.min(padding, 200))}`;

    const embed = new EmbedBuilder()
        .setTitle(sentenceCase(title).slice(0, 256))
        .setColor(color)
        .setTimestamp();
    if (body) embed.setDescription(body);
    if (media[0]) embed.setImage(String(media[0].url ?? media[0]));

    const person = valid.find(f => AVATAR_FIELDS.includes(String(f.name).toLowerCase()) && /<@!?(\d+)>/.test(String(f.value)));
    const id = person && String(person.value).match(/<@!?(\d+)>/)[1];
    const avatar = icon || (id && client.users.cache.get(id)?.displayAvatarURL?.());
    if (avatar) embed.setThumbnail(avatar);

    const mod = valid.find(f => String(f.name).toLowerCase() === 'moderator' && /<@!?(\d+)>/.test(String(f.value)));
    if (mod) {
        const modId = String(mod.value).match(/<@!?(\d+)>/)[1];
        const cached = client.users.cache.get(modId);
        const name = cached?.username ?? String(mod.value).match(/\(`([^`]+)`/)?.[1];
        embed.setFooter({ text: `Performed by ${name ?? modId}`, iconURL: cached?.displayAvatarURL?.() });
    }
    return embed;
}

const USE_CONTAINERS = process.env.CONTAINERS !== 'off';
const V2_FLAG = MessageFlags.IsComponentsV2;
const BANNER_NAME = 'okite_visual.png';
const okiteIcon = () => client.user?.displayAvatarURL?.({ extension: 'png', size: 256 });
const bannerFile = () => new AttachmentBuilder(nodePath.join(__dirname, BANNER_NAME), { name: BANNER_NAME });
const textBlock = (content) => new TextDisplayBuilder().setContent(content);
const divider = () => new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small);
function containerHeader(container, content, thumbnailUrl) {
    if (thumbnailUrl) container.addSectionComponents(new SectionBuilder().addTextDisplayComponents(textBlock(content)).setThumbnailAccessory(new ThumbnailBuilder().setURL(thumbnailUrl)));
    else container.addTextDisplayComponents(textBlock(content));
    return container;
}
const noticeContainer = (content, color = COLORS.muted) => new ContainerBuilder().setAccentColor(color).addTextDisplayComponents(textBlock(content));
const asMessage = ({ total, ...payload }) => payload;

const MESSAGE_TEXT_BUDGET = 3800;
const PLACEHOLDER_REASONS = new Set(['not specified', 'no reason given', 'banned (no reason given)']);

const logIcons = {
    'member joined': 'member_join', 'member left': 'member_leave', 'member updated': 'member_edit',
    'member kicked': 'kick', 'member muted': 'mute', 'member timed out': 'mute', 'member unmuted': 'unmute',
    'timeout removed': 'unmute', 'member unbanned': 'unban', 'member softbanned': 'softban',
    'urgent ban': 'urgent_ban', 'mute expired': 'expired', 'ban expired': 'expired',
    'infraction edit': 'infraction_edit', 'infraction void': 'infraction_void', 'infraction restore': 'restore',
    'rule citation': 'citation', 'ban transcript': 'transcript', 'honeypot triggered': 'honeypot',
    'message deleted': 'message_delete', 'message edited': 'message_edit', 'messages deleted': 'bulk_delete',
    'voice join': 'voice_join', 'voice leave': 'voice_leave', 'voice move': 'voice_move',
    'voice members moved': 'voice_transfer', 'message forwarded by okite': 'forward', 'message sent by okite': 'send',
    'invite created': 'invite_add', 'invite revoked': 'invite_revoked', 'invite expired': 'invite_revoked',
    'anti-raid triggered': 'antiraid', 'anti-raid lifted': 'restore', 'anti-raid wave unbanned': 'unban'
};

function logIcon(title, fields) {
    const name = title.split(':')[0].toLowerCase().replace(/ \(while offline\)$/, '');
    if (name === 'member banned') {
        const duration = fields.find(f => f.name === 'duration')?.value;
        return duration && !/^perm/i.test(duration) ? 'ban' : 'permaban';
    }
    if (name.includes('avatar')) return 'avatar';
    if (name.startsWith('compromised account') || name.startsWith('triggered watchdog')) return 'watchdog';
    if (name.startsWith('triggered warden')) return 'warden';
    if (name.startsWith('triggered sentinel')) return 'sentinel';
    if (name.startsWith('triggered vanguard')) return 'vanguard';
    if (name.startsWith('triggered honeypot')) return 'honeypot';
    if (name.startsWith('obliteration')) return name.endsWith('stopped') ? 'stopped' : 'obliterate';
    if (name.includes('history viewed')) return 'history';
    if (name.includes('purge')) return name.includes('filtered') ? 'filtered_purge' : 'purge';
    if (name.includes('infraction #')) return name.endsWith('deleted') ? 'infraction_delete' : name.endsWith('added') ? 'infraction_add' : 'archive';
    return logIcons[name] || 'log';
}

function logIdentity(value) {
    const match = String(value).match(/^<@!?(\d+)>(?: \(`([^`]+)` \/ \d+\))?$/);
    if (!match) return value;
    const [, id, username] = match;
    return cardUser(client.users.cache.get(id) ?? { id, username }, id);
}

function renderLogContainer({ title, description, fields = [], transcriptNames = [], media = [], attached = [], icon, spoiler = true, deletion = false, comparison }) {
    const valid = fields.filter(f => f && f.value !== undefined && f.value !== null && f.value !== '');
    const isMain = (f) => !f.plain && (f.code || (String(f.name).toLowerCase() === 'reason' && !PLACEHOLDER_REASONS.has(String(f.value).toLowerCase())));
    const isShort = (f) => !isMain(f) && !f.section && (f.inline || (String(f.value).length <= 70 && !String(f.value).includes('\n')));
    const quoted = valid.filter(f => isShort(f) && !(deletion && f.name === 'message id')).map(f => {
        const value = logIdentity(String(f.value).slice(0, 300));
        return quoteBlock(`${sentenceCase(String(f.name))}: ${prettyTimes(value)}${f.detail ? `\n${String(f.detail).slice(0, 900)}` : ''}`);
    });
    const sections = valid.filter(f => !isShort(f)).map(f => ({ label: sentenceCase(String(f.name)), value: String(f.value), code: isMain(f), quote: !!f.quote, paint: f.paint, plain: !!f.plain }));

    const person = valid.find(f => AVATAR_FIELDS.includes(String(f.name).toLowerCase()) && /<@!?(\d+)>/.test(String(f.value)));
    const id = person && String(person.value).match(/<@!?(\d+)>/)[1];
    const avatar = icon || (id && client.users.cache.get(id)?.displayAvatarURL?.()) || okiteIcon();

    const mod = valid.find(f => String(f.name).toLowerCase() === 'moderator' && /<@!?(\d+)>/.test(String(f.value)));
    let by = '';
    if (mod) {
        const modId = String(mod.value).match(/<@!?(\d+)>/)[1];
        const name = client.users.cache.get(modId)?.username ?? String(mod.value).match(/\(`([^`]+)`/)?.[1];
        by = `Performed by ${plainText(name ?? modId)} | `;
    }
    const footer = `-# ${by}<t:${Math.floor(Date.now() / 1000)}:f>`;

    const glyph = logIcon(title, valid);
    const heading = eventTitle(glyph, title.slice(0, 200).replace(/display-name/g, 'display name').replace(/(^|[\s:])([a-z])/g, (_, space, letter) => space + letter.toUpperCase()));
    const head = [description, ...quoted].filter(Boolean).join('\n');
    const render = (sec) => {
        const label = sec.label;
        const body = sec.code ? (sec.paint ? codeBlock(sec.paint(sec.text), 'ansi', false) : codeBlock(sec.text, '', false))
            : sec.quote ? sec.text.split('\n').map(l => `> ${l}`).join('\n') : sec.text;
        if ((deletion && label === 'Content') || (glyph === 'watchdog' && label === 'Message')) return body;
        return `${label}\n${body}`;
    };
    const parts = sections.map(sec => ({ ...sec, text: sec.value }));
    const total = (h) => heading.length + h.length + footer.length + parts.reduce((n, p) => n + render(p).length, 0);
    let headText = head;
    for (let guard = 0; total(headText) > MESSAGE_TEXT_BUDGET && guard < 40; guard++) {
        const longest = parts.reduce((best, p) => (!best || p.text.length > best.text.length ? p : best), null);
        if (longest && longest.text.length > 200 && longest.text.length >= headText.length) longest.text = cut(longest.text, Math.max(200, longest.text.length - Math.ceil((total(headText) - MESSAGE_TEXT_BUDGET) * 1.1) - 4));
        else headText = cut(headText, Math.max(300, headText.length - (total(headText) - MESSAGE_TEXT_BUDGET) - 2));
    }

    const container = new ContainerBuilder().addTextDisplayComponents(textBlock(heading));
    if (headText) {
        container.addSeparatorComponents(divider());
        containerHeader(container, headText, comparison ? null : avatar);
    }
    if (comparison) container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(comparison).setDescription('Previous avatar → current avatar')));
    for (const part of parts) container.addSeparatorComponents(divider()).addTextDisplayComponents(textBlock(render(part)));
    if (media.length || (attached.length && glyph !== 'avatar')) container.addSeparatorComponents(divider());
    if (media.length) container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(...media.slice(0, 10).map(m => { const item = new MediaGalleryItemBuilder().setURL(String(m.url ?? m)).setSpoiler(spoiler); const alt = String(m.description || '').slice(0, 1000); return alt ? item.setDescription(alt) : item; })));
    const cards = [...attached, ...transcriptNames];
    if (cards.length) {
        if (!(media.length || attached.length) && glyph !== 'transcript') container.addSeparatorComponents(divider());
        container.addFileComponents(...cards.map(name => new FileBuilder().setURL(`attachment://${name}`)));
    }
    container.addSeparatorComponents(divider());
    if (deletion) container.addTextDisplayComponents(textBlock(`-# Message ID: ${valid.find(f => f.name === 'message id').value}`));
    container.addTextDisplayComponents(textBlock(footer));
    return container;
}

function markdownTranscript({ title, description, fields = [], file }) {
    const runs = file.content.match(/`+/g) || [];
    const fence = '`'.repeat(Math.max(3, ...runs.map(r => r.length + 1)));
    const details = fields
        .filter(f => f && f.value !== undefined && f.value !== null && f.value !== '' && String(f.name).toLowerCase() !== 'preview')
        .map(f => `- **${sentenceCase(String(f.name))}:** ${String(f.value).replace(/\n+/g, ' ')}${f.detail ? `\n${String(f.detail).split('\n').map(l => `  ${l}`).join('\n')}` : ''}`);
    return [`# ${sentenceCase(title)}`, description, details.join('\n'), '## Transcript', `${fence}text\n${file.content}\n${fence}`].filter(Boolean).join('\n\n') + '\n';
}

function logButtons(fields, jumpUrl, extra = []) {
    const row = new ActionRowBuilder();
    if (jumpUrl) row.addComponents(new ButtonBuilder().setLabel('Jump to message').setStyle(ButtonStyle.Link).setURL(String(jumpUrl)));
    const person = fields.find(f => f && AVATAR_FIELDS.includes(String(f.name).toLowerCase()) && /<@!?(\d+)>/.test(String(f.value)));
    const id = person && String(person.value).match(/<@!?(\d+)>/)[1];
    if (id) row.addComponents(new ButtonBuilder().setCustomId(`logid:${id}`).setLabel('Get User-ID').setStyle(ButtonStyle.Secondary));
    if (extra.length) row.addComponents(...extra);
    return jumpUrl || id || extra.length ? row : null;
}

async function sendLog(guild, entry) {
    markActed();
    const { file, kind = 'general' } = entry;
    const logChannel = await getLogChannel(guild, kind).catch(err => {
        console.error('log channel lookup error:', err);
        return null;
    });
    if (!logChannel) return true;

    await loadPictureEmojis();
    const fields = entry.fields || [];
    const jump = fields.find(f => String(f?.name).toLowerCase() === 'jump' && /^https?:\/\//.test(String(f.value)));
    const uploads = entry.uploads || [];
    const remoteImages = (entry.media || []).filter(m => m.image).map(m => ({ url: m.url, description: m.alt }));
    const shown = {
        ...entry,
        fields: fields.filter(f => f !== jump),
        media: [...uploads.filter(u => u.image).map(u => ({ url: `attachment://${u.name}`, description: u.alt })), ...remoteImages],
        attached: uploads.filter(u => !u.image).map(u => u.name),
        transcriptNames: []
    };
    const buttons = /^ban transcript:/i.test(entry.title) ? null : logButtons(fields, jump?.value, entry.buttons ?? []);
    const transcript = file ? [
        new AttachmentBuilder(Buffer.from(file.content, 'utf8'), { name: file.name }),
        ...(/^(ban transcript|obliteration)/i.test(entry.title) ? [] : [new AttachmentBuilder(Buffer.from(markdownTranscript({ ...entry, file }), 'utf8'), { name: file.name.replace(/\.txt$/i, '') + '.md' })])
    ] : [];
    shown.transcriptNames = transcript.map(t => t.name);
    const uploaded = uploads.map(u => new AttachmentBuilder(u.buffer, { name: u.name }));
    const person = fields.find(f => f && AVATAR_FIELDS.includes(String(f.name).toLowerCase()) && /<@!?(\d+)>/.test(String(f.value)));
    const personId = person && String(person.value).match(/<@!?(\d+)>/)[1];
    const avatarUrl = entry.icon || (personId && client.users.cache.get(personId)?.displayAvatarURL?.({ size: 256 }));
    const avatarChange = /avatar (changed|removed)$/i.test(entry.title);
    if (avatarChange) {
        shown.attached = uploads.map(u => u.name);
        shown.media = [];
        if (uploads.length === 2) {
            try {
                const strip = avatarStrip(uploads[0].buffer, uploads[1].buffer);
                if (strip) {
                    shown.comparison = 'attachment://comparison.png';
                    uploaded.push(new AttachmentBuilder(strip, { name: 'comparison.png' }));
                }
            } catch (err) { console.error('avatar comparison error:', err.message); }
        }
    }
    const avatar = !avatarChange && avatarUrl && !String(avatarUrl).startsWith('attachment://') ? await keepPicture(avatarUrl, 'avatar') : null;
    if (avatar) {
        shown.icon = `attachment://${avatar.name}`;
        uploaded.push(new AttachmentBuilder(avatar.buffer, { name: avatar.name }));
    }
    const banner = entry.bannerLayer ? await resolveBanner(guild.id, entry.bannerLayer) : null;
    const files = [...uploaded, ...transcript, ...(banner ? [banner.file()] : [])];
    const useContainer = USE_CONTAINERS && entry.embed !== true;
    const pingRole = entry.pingRole || null;
    const mentions = pingRole ? { parse: [], roles: [pingRole] } : { parse: [] };
    let payload;
    if (useContainer) {
        const card = renderLogContainer(shown);
        if (banner) card.spliceComponents(0, 0, new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(banner.url)), divider());
        if (buttons) card.addActionRowComponents(buttons);
        payload = { flags: MessageFlags.IsComponentsV2, components: [...(pingRole ? [textBlock(`<@&${pingRole}>`)] : []), card], allowedMentions: mentions };
    } else {
        payload = { ...(pingRole ? { content: `<@&${pingRole}>` } : {}), embeds: [renderLogEmbed(shown)], allowedMentions: mentions };
        if (buttons) payload.components = [buttons];
    }
    if (files.length) payload.files = files;

    let sent = await logChannel.send(payload).catch(err => {
        console.error('log send error:', err.message);
        return null;
    });
    if (!sent && useContainer) {
        const fallback = { ...(pingRole ? { content: `<@&${pingRole}>` } : {}), embeds: [renderLogEmbed(shown)], allowedMentions: mentions, ...(buttons ? { components: [buttons] } : {}), ...(files.length ? { files } : {}) };
        sent = await logChannel.send(fallback).catch(err => { console.error('log send error (embed fallback):', err.message); return null; });
    }
    return sent || false;
}

const fetchAttachment = (url, options = {}) => {
    const host = new URL(url).hostname;
    if (!/^(cdn\.discordapp\.com|media\.discordapp\.net)$/.test(host)) throw new Error('attachment is not on discord\'s cdn');
    return fetch(url, options);
};

async function readConfigAttachment(file, maxBytes) {
    const tooLarge = `JSON file is too large (max ${maxBytes / 1024} KB).`;
    if (file.size > maxBytes) return { error: tooLarge };
    try {
        const res = await fetchAttachment(file.url, { signal: AbortSignal.timeout(10000), redirect: 'error' });
        if (!res.ok || !res.body) return { error: 'could not download the JSON file.' };
        const chunks = [];
        let bytes = 0;
        for await (const chunk of res.body) {
            bytes += chunk.byteLength;
            if (bytes > maxBytes) return { error: tooLarge };
            chunks.push(chunk);
        }
        return { text: Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/, '') };
    } catch {
        return { error: 'could not download the JSON file.' };
    }
}

const { picture: keepPicture, warm: warmAvatars } = require('./avatar-cache').createAvatarCache(fetchAttachment, { dir: require('node:path').join(__dirname, 'data', 'avatars') });

const CDN_FILE_LINK = /https?:\/\/(?:cdn\.discordapp\.com|media\.discordapp\.net)\/attachments\/\d+\/\d+\/[^\s<>()[\]]+/gi;
async function keepLinkedFiles(text, budget) {
    const links = [...new Set(String(text || '').match(CDN_FILE_LINK) || [])].slice(0, 5);
    if (!links.length) return [];
    const fresh = await client.rest.post('/attachments/refresh-urls', { body: { attachment_urls: links } }).then(r => r?.refreshed_urls || []).catch(() => []);
    const out = [];
    let used = 0;
    for (const [i, link] of links.entries()) {
        try {
            const res = await fetchAttachment(fresh.find(f => f.original === link)?.refreshed || link, { signal: AbortSignal.timeout(15000) });
            if (!res.ok) throw new Error(`status ${res.status}`);
            const buffer = Buffer.from(await res.arrayBuffer());
            if (used + buffer.length > budget) continue;
            used += buffer.length;
            const name = `link${i + 1}-${safeName(decodeURIComponent(new URL(link).pathname.split('/').pop()))}`;
            out.push({ name, buffer, image: /\.(png|jpe?g|gif|webp)$/i.test(name), alt: name });
        } catch (err) {
            console.error('linked file keep error:', err.message);
        }
    }
    return out;
}

const who = (user) => user ? `<@${user.id}> (\`${user.tag ?? user.username}\` / ${user.id})` : 'unknown';
const clip = (text, n = 1000) => (text && text.length > n) ? text.slice(0, n - 1) + '…' : (text || '');

const caseCounters = new Map();

const OPTIONAL_COLUMNS = ['reason', 'duration', 'expires_at', 'ended_at'];
const missingColumns = new Set();
const missingColumnName = (error) => {
    const m = (error?.message || '').match(/'(\w+)' column|column "?(\w+)"?/i);
    return m ? (m[1] || m[2]) : null;
};
const isMissingColumn = (error) => ['PGRST204', '42703'].includes(error?.code) || /column .*(reason|duration|expires_at|ended_at)/i.test(error?.message || '');
setInterval(() => missingColumns.clear(), 60 * 60 * 1000).unref();
const timedColumnsMissing = () => missingColumns.has('expires_at') || missingColumns.has('ended_at');
const withoutMissingColumns = (row) => {
    const out = { ...row };
    for (const col of missingColumns) {
        if (!(col in out)) continue;
        const value = out[col];
        delete out[col];
        if (col === 'reason' && value) out.rule_text_snapshot = `${out.rule_text_snapshot}\n\nreason: ${value}`;
        if (col === 'duration' && value) out.rule_text_snapshot = `${out.rule_text_snapshot}\n\nduration: ${value}`;
    }
    return out;
};

async function caseFloor(guildId) {
    try {
        const { data } = await database.from('bot_state').select('value').eq('key', `case_floor:${guildId}`).maybeSingle();
        return Number(data?.value?.last) || 0;
    } catch { return 0; }
}

async function raiseCaseFloor(guildId, number) {
    if (number <= await caseFloor(guildId)) return;
    const { error } = await database.from('bot_state').upsert({ key: `case_floor:${guildId}`, value: { last: number }, updated_at: new Date().toISOString() }, { onConflict: 'key' });
    if (error) console.error('case floor error:', error.message);
}

async function createInfraction(row) {
    if (!database) return null;
    for (let attempt = 0; attempt < 5; attempt++) {
        let last = attempt === 0 ? caseCounters.get(row.guild_id) : undefined;
        if (last === undefined) {
            const { data, error } = await database
                .from('infractions')
                .select('case_number')
                .eq('guild_id', row.guild_id)
                .order('case_number', { ascending: false })
                .limit(1);
            if (error) {
                console.error('infraction number lookup error:', error);
                return null;
            }
            last = Math.max(data?.[0]?.case_number ?? 0, await caseFloor(row.guild_id));
        }
        const next = last + 1;
        caseCounters.set(row.guild_id, next);
        const { data, error } = await database
            .from('infractions')
            .insert({ ...withoutMissingColumns(row), case_number: next })
            .select()
            .single();
        if (!error) return data;
        caseCounters.delete(row.guild_id);
        const missing = isMissingColumn(error) ? missingColumnName(error) : null;
        if (missing && OPTIONAL_COLUMNS.includes(missing) && !missingColumns.has(missing) && missing in row) {
            console.error(`infractions.${missing} column is missing; working without it for now.`);
            missingColumns.add(missing);
            continue;
        }
        if (error.code !== '23505') {
            console.error('infraction insert error:', error);
            return null;
        }
    }
    return null;
}

async function getInfraction(guildId, caseNumber) {
    const { data, error } = await database
        .from('infractions')
        .select('*')
        .eq('guild_id', guildId)
        .eq('case_number', caseNumber)
        .maybeSingle();
    if (error) console.error('infraction fetch error:', error);
    return data || null;
}

const unixTs = (iso) => Math.floor(new Date(iso).getTime() / 1000);

const DURATION_UNITS = { s: 1000, m: 60e3, h: 3600e3, d: 86400e3, w: 604800e3 };
const PERMANENT_WORDS = new Set(['perm', 'permanent', 'permanently', 'forever', 'indefinite']);
const MAX_TIMEOUT_MS = 28 * 86400e3 - 3600e3;

function formatDuration(ms) {
    const parts = [];
    let left = Math.round(ms / 1000);
    for (const [name, sec] of [['week', 604800], ['day', 86400], ['hour', 3600], ['minute', 60], ['second', 1]]) {
        const n = Math.floor(left / sec);
        if (n) { parts.push(`${n} ${name}${n > 1 ? 's' : ''}`); left -= n * sec; }
    }
    return parts.slice(0, 2).join(' and ') || '0 seconds';
}

const DURATION_WORD = '(seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d|weeks?|wks?|w)';

function parseDuration(token) {
    const t = String(token ?? '').trim().toLowerCase();
    if (!t) return null;
    if (PERMANENT_WORDS.has(t)) return { permanent: true, ms: null, label: 'Permanent' };
    const compact = t.replace(/(\d)\s+(?=[a-z])/g, '$1').replace(/(?<=[a-z])\s+(?=\d)/g, '');
    if (!new RegExp(`^(?:\\d+(?:\\.\\d+)?${DURATION_WORD})+$`).test(compact)) return null;
    let ms = 0;
    for (const [, n, unit] of compact.matchAll(new RegExp(`(\\d+(?:\\.\\d+)?)${DURATION_WORD}`, 'g'))) ms += Number(n) * DURATION_UNITS[unit[0]];
    return ms >= 1000 ? { permanent: false, ms, label: formatDuration(ms) } : null;
}

const durationColumns = (d) => (d && !d.permanent ? { duration: d.label, expires_at: new Date(Date.now() + d.ms).toISOString() } : {});

const BAD_DURATION = 'invalid duration. e.g. `30m`, `12h`, `7d`, `perm`';

function matchRule(all, input) {
    const typed = String(input).trim().toLowerCase();
    const wanted = typed.replace(/^rule/, '').replace(/[\s.]+/g, '_').replace(/^(\d)/, 'r$1');
    const head = all.find(r => r.id.toLowerCase() === typed) || all.find(r => r.id.toLowerCase() === wanted);
    const id = head?.id.toLowerCase() ?? wanted;
    if (/^r\d+$/.test(id)) {
        const children = all.filter(r => r.id.toLowerCase().startsWith(`${id}_`))
            .sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
        if (children.length) {
            const group = children.find(r => r.group)?.group;
            const title = head?.label || `Rule ${id.slice(1)}${group ? `: ${group}` : ''}`;
            const text = [`**${title} (${head?.id ?? id})**`, head && (ruleBody(head.text) || head.desc), ...children.map(r => {
                const body = ruleBody(r.text) || r.desc;
                return [`**${r.label} (${r.id})**`, body].filter(Boolean).join('\n');
            })].filter(Boolean).join('\n\n');
            return { rule: { id: head?.id ?? id, label: title, text }, block: head ? [head, ...children] : children };
        }
    }
    return head ? { rule: head } : {};
}

function ruleCitationChoices(rules) {
    const choices = new Map();
    for (const rule of rules) {
        const parentId = rule.id.toLowerCase().match(/^(r\d+)(?:_|$)/)?.[1];
        if (parentId && !choices.has(parentId)) {
            const parent = matchRule(rules, parentId).rule;
            if (parent) choices.set(parentId, parent);
        }
        if (!choices.has(rule.id.toLowerCase())) choices.set(rule.id.toLowerCase(), rule);
    }
    return [...choices.values()];
}

function resolveRuleMatch(all, input) {
    const raw = String(input ?? '').trim();
    const hasMatch = /^has:([\s\S]*)$/i.exec(raw);
    if (hasMatch) {
        const query = hasMatch[1].trim().replace(/^(["'])([\s\S]*)\1$/, '$2').trim();
        if (!query) return { error: 'give a keyword after `has:` (e.g. `has:piracy` or `has:"ai slop"`).' };
        if (Buffer.byteLength(query) > RULE_SEARCH_MAX_BYTES) return { error: 'search phrase is too long. use a shorter word or phrase.' };
        const needle = query.toLowerCase();
        const matches = all.filter(rule => [rule.label, rule.desc, rule.text].some(value => value?.toLowerCase().includes(needle)));
        if (!matches.length) return { error: `no rules match **${plainText(query)}**.` };
        if (matches.length > 1) {
            const shown = matches.slice(0, 8).map(r => `\`${r.id}\` (${plainText(clip(r.label || r.id, 30))})`).join(', ');
            return { error: `multiple rules match **${plainText(query)}**: ${shown}${matches.length > 8 ? ` (+${matches.length - 8} more)` : ''}. specify one ID.` };
        }
        return { rule: matches[0] };
    }
    return matchRule(all, raw);
}

async function resolveRuleFields(guildId, ruleInput, reasonText) {
    const reason = reasonText?.trim() || 'not specified';
    if (ruleInput?.toLowerCase() === 'custom' && !reasonText?.trim()) return { error: 'give a reason when citing a custom rule.' };
    if (!ruleInput && (await getAutoPurge(guildId)).requireRule) {
        return { error: 'rule required. specify a rule ID, `has:<keyword>`, or `custom` + reason.' };
    }
    if (!ruleInput || ruleInput.toLowerCase() === 'custom') return { ruleId: null, snapshot: reason, reasonColumn: null, reason };
    const all = await getServerRules(guildId);
    const matched = resolveRuleMatch(all, ruleInput);
    if (matched.error) return { error: matched.error };
    const { rule } = matched;
    if (!rule) return { error: `rule \`${ruleInput}\` not found. use \`custom\`, \`has:<keyword>\`, or one of: ${all.map(r => `\`${r.id}\``).join(', ')}` };
    return { ruleId: rule.id, snapshot: rule.text || rule.desc || rule.label, reasonColumn: reason, reason };
}

const INFRACTIONS_PER_PAGE = 8;

const infractionStats = (total, sum, issued = false) => [
    `**${issued ? 'issued' : 'net'}:** ${total}`,
    `**active:** ${sum.active} / ${total}`,
    `**voided:** ${sum.voided} / ${total}`,
    ...(sum.last ? [`**last:** <t:${unixTs(sum.last.at)}:R> (#${sum.last.number})`] : []),
    ...(sum.top ? [`**${issued ? 'most-cited' : 'frequent-violation'}:** ${sum.top.replace(/`/g, '')}`] : [])
].join('\n');

function parseTimezone(input) {
    const text = String(input || '').trim().replace(/\s+/g, '');
    if (!text) return null;
    if (/^(utc|gmt|z)$/i.test(text)) return { zone: 'UTC' };
    const offset = text.match(/^(?:utc|gmt)?([+\-\u2212])(\d{1,2})(?::?(\d{2}))?$/i);
    if (offset) {
        const hours = Number(offset[2]);
        const minutes = Number(offset[3] || 0);
        const total = (offset[1] === '+' ? 1 : -1) * (hours * 60 + minutes);
        if (minutes > 59 || total < -12 * 60 || total > 14 * 60) return null;
        if (total === 0) return { zone: 'UTC' };
        const abs = Math.abs(total);
        return { zone: `UTC${total < 0 ? '-' : '+'}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}` };
    }
    if (/^[A-Za-z_]+(?:\/[A-Za-z0-9_+\-]+)+$/.test(text)) {
        try { new Intl.DateTimeFormat('en-GB', { timeZone: text }); } catch { return null; }
        return { zone: text.replace(/(^|[\/_])([a-z])/g, (m, sep, ch) => sep + ch.toUpperCase()) };
    }
    return null;
}

const DEFAULT_ZONE = (() => {
    const zone = process.env.LOG_TIMEZONE;
    if (!zone) return 'UTC';
    const parsed = parseTimezone(zone);
    if (!parsed) console.error(`LOG_TIMEZONE "${zone}" is not a time zone; using UTC`);
    return parsed?.zone || 'UTC';
})();

const zoneFormatters = new Map();
function zoneParts(date, zone = DEFAULT_ZONE) {
    const fixed = zone.match(/^UTC([+-])(\d{2}):(\d{2})$/);
    if (zone === 'UTC' || fixed) {
        const shift = fixed ? (fixed[1] === '+' ? 1 : -1) * (Number(fixed[2]) * 60 + Number(fixed[3])) * 60000 : 0;
        const d = new Date(date.getTime() + shift);
        return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), hour: d.getUTCHours(), minute: d.getUTCMinutes(), second: d.getUTCSeconds() };
    }
    if (!zoneFormatters.has(zone)) zoneFormatters.set(zone, new Intl.DateTimeFormat('en-GB', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }));
    const parts = Object.fromEntries(zoneFormatters.get(zone).formatToParts(date).map(p => [p.type, Number(p.value)]));
    return parts;
}
const pad2 = (n) => String(n).padStart(2, '0');
const clockText = (date, zone) => { const p = zoneParts(date, zone); return `${pad2(p.hour)}:${pad2(p.minute)}:${pad2(p.second)}`; };
const fmtDate = (iso, zone) => { const p = zoneParts(new Date(iso), zone); return `${pad2(p.day)}/${pad2(p.month)}/${p.year}`; };
async function getTimezone(guildId) {
    return (await getAutoPurge(guildId).catch(() => null))?.timezone || DEFAULT_ZONE;
}
const plainRuleText = (text) => String(text ?? '')
    .replace(/^\s*>>>\s?/, '')
    .split('\n').map(line => line.replace(/^\s*>\s?/, '')).join('\n')
    .trim();
const listify = (text) => text.split('\n').map(line => line.replace(/^(\s*)(?:[\u2022\u2013\u2014\u2023\u25AA]\s*|[-*+]\s+)(\S.*)$/, '$1`-` $2')).join('\n');
const dashBullets = (text) => String(text).replace(/^(\s*)(?:[\u2022\u2013\u2014\u2023\u25AA]\s*|[-*+]\s+)(?=\S)/gm, '$1`-` ');
const quotedRuleText = (text, max = 500) => clip(listify(plainRuleText(text)), max).split('\n').map(l => (l ? `> ${l}` : '>')).join('\n');
const stripRulePrefix = (label) => (label ? label.replace(/^rule\s*[\w.]+\s*:\s*/i, '').trim() : label);

const RECENT_CASES = 25;
const HISTORY_PER_PAGE = 8;

const shownNames = new Map();
const SHOWN_NAME_TTL_MS = 10 * 60 * 1000;

async function userNames(guild, ids) {
    const unique = [...new Set(ids.filter(Boolean))];
    const names = {};
    const unknown = [];
    for (const id of unique) {
        const hit = shownNames.get(`${guild.id}:${id}`);
        if (hit && Date.now() - hit.at < SHOWN_NAME_TTL_MS) names[id] = hit.text;
        else if (guild.members.cache.has(id)) names[id] = `<@${id}>`;
        else unknown.push(id);
    }
    if (unknown.length) {
        const found = await guild.members.fetch({ user: unknown, time: 5000 }).catch(() => null);
        await Promise.all(unknown.map(async (id) => {
            const here = found ? found.has(id) : Boolean(await guild.members.fetch(id).catch(() => null));
            if (here) {
                names[id] = `<@${id}>`;
            } else {
                const user = await client.users.fetch(id).catch(() => null);
                names[id] = user ? `@${plainText(user.username)} (left)` : `\`${id}\` (deleted)`;
            }
            shownNames.set(`${guild.id}:${id}`, { text: names[id], at: Date.now() });
        }));
    }
    return names;
}

function eventTitle(name, title) {
    const emoji = client.application?.emojis.cache.find(e => e.name === name);
    return emoji ? `${emoji} ${title}` : title;
}

function infractionIcon(row) {
    if (row.status === 'voided') return 'infraction_void';
    if (row.action_type === 'ban') {
        if ([row.reason, row.rule_text_snapshot].some(t => t?.endsWith('(urgent: messages deleted immediately, nothing saved)'))) return 'urgent_ban';
        return row.expires_at || (row.duration && !/^perm/i.test(row.duration)) ? 'ban' : 'permaban';
    }
    if (row.action_type === 'lookup') return 'citation';
    return ['mute', 'kick', 'softban'].includes(row.action_type) ? row.action_type : 'infraction_add';
}

function cardUser(user, id = user.id) {
    return `<@${id}> (${user?.username && user.username !== id ? `${plainText(user.username)} / ` : ''}\`${id}\`)`;
}

function caseLine(r, labels, { target = false, moderator = false, names = {} } = {}) {
    const type = INFRACTION_TYPES[r.action_type] || 'warn';
    const custom = !r.rule_id || r.rule_id === 'custom';
    const text = custom ? r.rule_text_snapshot : (r.reason && r.reason !== 'not specified' ? r.reason : stripRulePrefix(labels[r.rule_id]) || r.rule_text_snapshot);
    const what = [type, r.duration && !/^perm/i.test(r.duration) ? r.duration : null].filter(Boolean).join(' ');
    const top = [`\`#${r.case_number}\` ${what}`, target ? (names[r.target_user_id] ?? `<@${r.target_user_id}>`) : null, `<t:${unix(r.created_at)}:R>`, r.status === 'voided' ? 'voided' : null].filter(Boolean).join(' / ');
    const why = `${custom ? '' : `\`${r.rule_id}\` `}${clip(plainText(String(text || 'not specified').replace(/\s+/g, ' ')), 120)}${moderator ? ` / by <@${r.moderator_id}>` : ''}`;
    return `${top}\n> ${why}`;
}
const CASES_PER_PAGE = 10;

function renderRecentCases(guild, rows, labels, page = 0, names = {}) {
    const container = containerHeader(new ContainerBuilder(), 'recent cases', guild.iconURL?.({ size: 256 }) || okiteIcon());
    const pages = Math.max(1, Math.ceil(rows.length / CASES_PER_PAGE));
    const at = Math.min(Math.max(0, page), pages - 1);
    const body = rows.slice(at * CASES_PER_PAGE, (at + 1) * CASES_PER_PAGE).map(r => caseLine(r, labels, { target: true, names })).join('\n');
    container.addSeparatorComponents(divider()).addTextDisplayComponents(textBlock(clip(body, 3600)));
    const components = [container];
    if (pages > 1) {
        components.push(new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`casespage:${at - 1}`).setLabel('Previous').setStyle(ButtonStyle.Secondary).setDisabled(at === 0),
            new ButtonBuilder().setCustomId('casespage:count').setLabel(`${at + 1} / ${pages}`).setStyle(ButtonStyle.Secondary).setDisabled(true),
            new ButtonBuilder().setCustomId(`casespage:${at + 1}`).setLabel('Next').setStyle(ButtonStyle.Secondary).setDisabled(at >= pages - 1)
        ));
    }
    return { flags: V2_FLAG | MessageFlags.Ephemeral, components, allowedMentions: { parse: [] } };
}

async function recentCases(guild, page = 0) {
    const { data, error } = await database.from('infractions').select('*').eq('guild_id', guild.id).order('case_number', { ascending: false }).limit(RECENT_CASES);
    if (error) throw error;
    const labels = Object.fromEntries((await getServerRules(guild.id)).map(r => [r.id, r.label]));
    const rows = data || [];
    const at = Math.min(Math.max(0, page), Math.max(0, Math.ceil(rows.length / CASES_PER_PAGE) - 1));
    return { rows, labels, names: await userNames(guild, rows.slice(at * CASES_PER_PAGE, (at + 1) * CASES_PER_PAGE).map(r => r.target_user_id)) };
}

const INFRACTION_TYPES = { lookup: 'warn', manual: 'warn', ban: 'ban', kick: 'kick', softban: 'softban', mute: 'mute' };
const NBSP = '\u00A0';
const WORD_JOINER = '\u2060';
const glue = (text) => text.replace(/- /g, `-${WORD_JOINER} `).replace(/ /g, NBSP);
const PHONE_COLUMNS = 30;
const SEPARATOR_WIDTH = 30;
const PAGE_CHAR_BUDGET = 3200;

const compactDuration = (label) => {
    if (!label || /^permanent$/i.test(label)) return 'Permanent';
    const parts = [...String(label).matchAll(/\b(\d+|an?)\s*(week|day|hour|minute|second)s?/gi)].map(m => `${/^an?$/i.test(m[1]) ? 1 : m[1]}${m[2][0].toLowerCase()}`);
    return parts.length ? parts.join(' ') : String(label).slice(0, 12);
};

const ENTRIES_PER_PAGE = 6;
const PLAIN_ENTRIES_PER_PAGE = 10;
const ENTRY_PAGE_BUDGET = 3000;

const ruleName = (id) => {
    const m = String(id).match(/^r(\d+)(?:_(\d+))?$/i);
    return m ? `rule ${m[1]}${m[2] ? `.${m[2]}` : ''}` : `rule ${id}`;
};
function infractionEntry(row, labels, targetName) {
    const custom = !row.rule_id || row.rule_id === 'custom';
    const text = custom
        ? row.rule_text_snapshot
        : (row.reason && row.reason !== 'not specified' ? row.reason : stripRulePrefix(labels[row.rule_id]) || row.rule_text_snapshot);
    const type = INFRACTION_TYPES[row.action_type] || 'warn';
    const duration = row.duration || ['ban', 'mute'].includes(type) ? compactDuration(row.duration) : '';
    const action = duration ? `${duration} ${type}` : type === 'warn' ? 'Warning' : sentenceCase(type);
    const status = row.status === 'voided' ? `~~${action}~~` : action;
    const reason = clip(String(text || 'not specified').replace(/\s+/g, ' ').trim(), 120);
    const detail = `${custom ? '' : `${ruleName(row.rule_id)}: `}${reason}`;
    const head = `\\> \`#${row.case_number}\` ${status}${targetName ? ` ${targetName}` : ''} - <t:${unixTs(row.created_at)}:R>`;
    const iconName = infractionIcon(row);
    const icon = client.application?.emojis.cache.find(e => e.name === iconName);
    return {
        text: `${head}\n> ${plainText(detail)}`,
        option: {
            label: `#${row.case_number} ${action}${row.status === 'voided' ? ' (voided)' : ''}`,
            value: String(row.case_number),
            description: clip(detail, 90),
            ...(icon ? { emoji: { id: icon.id } } : {})
        }
    };
}

function paginateEntries(entries, perPage = ENTRIES_PER_PAGE) {
    const pages = [];
    let current = [];
    let size = 0;
    for (const entry of entries) {
        if (current.length && (current.length >= perPage || size + entry.text.length > ENTRY_PAGE_BUDGET)) {
            pages.push(current);
            current = [];
            size = 0;
        }
        current.push(entry);
        size += entry.text.length + 1;
    }
    if (current.length) pages.push(current);
    return pages;
}

function addEntries(container, entries, { buttons = false } = {}) {
    entries.forEach((entry, i) => {
        if (i > 0) container.addSeparatorComponents(divider());
        if (buttons) {
            container.addSectionComponents(new SectionBuilder()
                .addTextDisplayComponents(textBlock(entry.text))
                .setButtonAccessory(new ButtonBuilder().setCustomId(`infact:view:${entry.number}`).setLabel('View').setStyle(ButtonStyle.Primary)));
        } else container.addTextDisplayComponents(textBlock(entry.text));
    });
}

function buildInfractionBlocks(rows, labels = {}, { showTarget = false, names = {}, zone } = {}) {
    const cells = rows.map(row => {
        const custom = !row.rule_id || row.rule_id === 'custom';
        const text = custom
            ? row.rule_text_snapshot
            : (row.reason && row.reason !== 'not specified' ? row.reason : stripRulePrefix(labels[row.rule_id]) || row.rule_text_snapshot);
        return {
            num: `#${row.case_number}`,
            date: fmtDate(row.created_at, zone),
            duration: compactDuration(row.duration),
            type: INFRACTION_TYPES[row.action_type] || 'warn',
            rule: custom ? 'r?:' : `${row.rule_id}:`,
            reason: String(text || 'not specified').replace(/[\s`]+/g, ' ').trim(),
            who: showTarget ? String(names[row.target_user_id] || row.target_user_id) : '',
            voided: row.status === 'voided'
        };
    });
    const wn = Math.max(...cells.map(c => c.num.length));
    const wd = Math.max(...cells.map(c => c.duration.length));

    return cells.map(c => {
        const meta = glue(`[${c.date}] ${c.num.padEnd(wn)} - ${c.duration.padEnd(wd)}`);
        const first = [meta, glue(`- ${c.type}`), ...(c.who ? [glue(`- ${c.who}`)] : []), ...(c.voided ? [glue('- voided')] : [])].join(' ');
        const head = `- ${c.rule}`;
        const body = `${head} ${c.reason}`;
        const second = body.length <= PHONE_COLUMNS
            ? glue(body)
            : (() => { const [word, ...rest] = c.reason.split(' '); return glue(`${head} ${word}`) + (rest.length ? ` ${rest.join(' ')}` : ''); })();
        return { lines: [`${first} ${second}`], voided: c.voided };
    });
}

function renderInfractionBlocks(blocks) {
    const separator = '-'.repeat(SEPARATOR_WIDTH);
    return '```\n' + blocks.map(b => b.lines.join('\n')).join(`\n${separator}\n`) + '\n```';
}

function paginateBlocks(blocks) {
    const pages = [];
    let current = [];
    let size = 0;
    for (const block of blocks) {
        const length = block.lines.join('\n').length + SEPARATOR_WIDTH + 2;
        if (current.length && (current.length >= INFRACTIONS_PER_PAGE || size + length > PAGE_CHAR_BUDGET)) {
            pages.push(current);
            current = [];
            size = 0;
        }
        current.push(block);
        size += length;
    }
    if (current.length) pages.push(current);
    return pages;
}

const { applyEdit, editArgs, canEditDuration, reasonKey, editing: editingInfractions } = require('./infraction-edit');

function infractionAddedLog({ caseNumber, moderator, target, ruleId, ruleText, reason, modNote, durationLabel = 'Permanent', parent = null, jumpUrl = null }) {
    const hasRule = Boolean(ruleId && ruleId !== 'custom');
    const fields = [
        { name: 'moderator', value: who(moderator), inline: true },
        { name: 'user', value: who(target), inline: true },
        { name: 'rule', value: hasRule ? `\`${ruleId}\`` : 'custom', inline: true },
        { name: 'rule-text', value: hasRule ? quotedRuleText(ruleText, 1000) : '' },
        { name: 'reason', value: clip(reason) },
        { name: 'mod note', value: modNote ?? '' },
        { name: 'duration', value: durationLabel, inline: true }
    ];
    if (parent) {
        fields.push(
            { name: 'channel', value: `<#${parent.channelId}>`, inline: true },
            { name: 'sent at', value: parent.createdAt.toISOString(), inline: true },
            { name: 'message id', value: parent.id, inline: true },
            { name: 'cited message', value: clip(parent.content) || '*(no text)*' },
            { name: 'files (not saved)', value: Array.from(parent.attachments.values()).map(describeAttachment).join('\n') },
            { name: 'jump', value: parent.url }
        );
    } else if (jumpUrl) {
        fields.push({ name: 'jump', value: jumpUrl });
    }
    return { title: `infraction #${caseNumber} added`, kind: 'moderation', color: COLORS.danger, fields };
}

async function editInfraction(interaction, id, { reason, duration: durationInput, silent, rule: ruleInput }) {
    const row = await getInfraction(interaction.guildId, id);
    if (!row) return interaction.editReply(`infraction #${id} not found.`);
    const blocked = await infractionGuard(interaction, row);
    if (blocked) return interaction.editReply(blocked);

    const duration = durationInput && parseDuration(durationInput);
    if (durationInput && !duration) return interaction.editReply(BAD_DURATION);
    let rule;
    if (ruleInput?.trim()) {
        const input = ruleInput.trim();
        if (/^(none|custom)$/i.test(input)) rule = null;
        else {
            const matched = resolveRuleMatch(await getServerRules(interaction.guildId), input);
            if (matched.error) return interaction.editReply(matched.error);
            rule = matched.rule;
            if (!rule) return interaction.editReply('rule not found. use a rule ID, `has:<keyword>`, or `none` to remove it.');
        }
    }
    const { data, changes, error } = await applyEdit(database, interaction, row, reason?.trim(), duration, MAX_TIMEOUT_MS, rule);
    if (error) return interaction.editReply(error);
    const before = row[reasonKey(row)] || 'not specified';
    const after = data[reasonKey(data)] || 'not specified';
    const ruleChange = 'rule_id' in changes ? `${row.rule_id || 'none'} → ${data.rule_id || 'none'}`
        : data.rule_id && 'rule_text_snapshot' in changes ? `${data.rule_id} (text refreshed)` : '';
    const changedDuration = 'duration' in changes;
    const transition = changedDuration ? `${row.duration || 'Permanent'} → ${duration.label}` : '';
    const expires = changedDuration && data.expires_at ? `<t:${unixTs(data.expires_at)}:f>` : '';
    logInBackground(interaction.guild, {
        title: `Infraction Edit: ${id}`,
        kind: 'moderation',
        fields: [
            { name: 'moderator', value: who(interaction.user), inline: true },
            { name: 'user', value: `<@${row.target_user_id}>`, inline: true },
            { name: 'rule', value: ruleChange },
            { name: 'duration', value: transition },
            { name: 'expires', value: expires },
            ...(before !== after ? [
                { name: 'before', value: clip(before) },
                { name: 'after', value: clip(after) }
            ] : [])
        ]
    });
    let dm = 'off';
    if (changedDuration && row.action_type !== 'manual' && !silent) {
        const user = await client.users.fetch(row.target_user_id).catch(() => null);
        dm = user ? await dmUser({
            guild: interaction.guild, user, moderator: interaction.user, action: row.action_type,
            reason: after, duration: { label: transition }, infraction: data, update: true, expires
        }).catch(() => 'failed') : 'failed';
    }
    return interaction.editReply(`infraction **#${id}** updated.${ruleChange ? ` rule: ${ruleChange}.` : ''}${transition ? ` ${transition}.` : ''}${expires ? ` expires ${expires}.` : ''}${dmNote(dm)}`);
}

async function deleteInfraction(interaction, id) {
    const { guild, guildId } = interaction;
    const row = await getInfraction(guildId, id);
    if (!row) return interaction.editReply(`infraction #${id} not found.`);
    const blocked = await infractionGuard(interaction, row);
    if (blocked) return interaction.editReply(blocked);

    const type = INFRACTION_TYPES[row.action_type] || 'warn';
    const custom = !row.rule_id || row.rule_id === 'custom';
    const text = custom ? row.rule_text_snapshot : (row.reason && row.reason !== 'not specified' ? row.reason : row.rule_text_snapshot);
    const open = (row.action_type === 'ban' || row.action_type === 'mute') && !row.ended_at && row.status !== 'voided';
    const buttons = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('infdel_confirm').setLabel('Delete').setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId('infdel_cancel').setLabel('Cancel').setStyle(ButtonStyle.Secondary)
    );
    const asked = await interaction.editReply({
        content: `delete infraction **#${id}** for <@${row.target_user_id}>? (Y/N)`,
        components: [buttons],
        allowedMentions: { parse: [] }
    });
    const decision = await scopedPurge.confirm(interaction, asked, 'infdel_confirm', 30000);
    const finish = (content) => (decision?.component ? decision.component.update({ content, components: [] }) : interaction.editReply({ content, components: [] }));
    if (decision?.busy) return finish('another confirmation is pending in this channel.');
    if (!decision || !decision.yes) return finish(decision ? 'cancelled.' : 'confirmation timed out, nothing deleted.');
    await finish('deleting…');

    const logged = await sendLog(guild, {
        title: `infraction #${id} deleted`,
        kind: 'moderation',
        color: COLORS.danger,
        fields: [
            { name: 'moderator', value: who(interaction.user), inline: true },
            { name: 'user', value: `<@${row.target_user_id}> (${row.target_user_id})`, inline: true },
            { name: 'type', value: type, inline: true },
            { name: 'rule', value: custom ? 'custom' : ruleName(row.rule_id), inline: true },
            { name: 'duration', value: row.duration || 'Permanent', inline: true },
            { name: 'status', value: row.status || 'active', inline: true },
            { name: 'created', value: new Date(row.created_at).toISOString(), inline: true },
            { name: 'created by', value: `<@${row.moderator_id}>`, inline: true },
            { name: 'reason', value: String(text || 'not specified') }
        ]
    });
    if (!logged) return interaction.editReply({ content: 'logging failed. nothing deleted.', components: [] });

    await raiseCaseFloor(guildId, id);
    const { error } = await database.from('infractions').delete().eq('guild_id', guildId).eq('case_number', id);
    if (error) {
        console.error('infraction delete error:', error);
        return interaction.editReply({ content: 'failed to delete infraction.', components: [] });
    }
    const user = await client.users.fetch(row.target_user_id).catch(() => null);
    const dm = await dmUser({ modNote: interaction.options?.getString?.('modnote') ?? null, guild, user, action: 'delete', original: text, infraction: row, moderator: interaction.user, silent: interaction.options?.getBoolean?.('silent') ?? false });
    return interaction.editReply({ content: `infraction **#${id}** deleted.${dmNote(dm)}`, components: [] });
}

async function setInfractionVoid(interaction, id, voiding, reason) {
    const row = await getInfraction(interaction.guildId, id);
    if (!row) return interaction.editReply(`infraction #${id} not found.`);
    const blocked = await infractionGuard(interaction, row);
    if (blocked) return interaction.editReply(blocked);
    if (voiding === (row.status === 'voided')) {
        return interaction.editReply(`infraction #${id} is already ${voiding ? 'voided' : 'active'}.`);
    }

    const update = voiding
        ? { status: 'voided', voided_by: interaction.user.id, voided_at: new Date().toISOString(), void_reason: reason }
        : { status: 'active', voided_by: null, voided_at: null, void_reason: null };
    const { error } = await database.from('infractions').update(update).eq('id', row.id);
    if (error) {
        console.error('infraction update error:', error);
        return interaction.editReply(`failed to ${voiding ? 'void' : 'restore'} the infraction.`);
    }
    logInBackground(interaction.guild, {
        title: `Infraction ${voiding ? 'Void' : 'Restore'}: ${id}`,
        kind: 'moderation',
        color: voiding ? COLORS.muted : COLORS.good,
        fields: [
            { name: 'moderator', value: who(interaction.user), inline: true },
            { name: 'user', value: `<@${row.target_user_id}>`, inline: true },
            { name: 'originally issued by', value: `<@${row.moderator_id}>`, inline: true },
            { name: 'reason', value: reason }
        ]
    });
    let dm = 'off';
    if (voiding) {
        const user = await client.users.fetch(row.target_user_id).catch(() => null);
        const custom = !row.rule_id || row.rule_id === 'custom';
        dm = await dmUser({ modNote: interaction.options?.getString?.('modnote') ?? null, guild: interaction.guild, user, action: 'void', reason, original: custom ? row.rule_text_snapshot : (row.reason && row.reason !== 'not specified' ? row.reason : row.rule_text_snapshot), infraction: row, moderator: interaction.user, silent: interaction.options?.getBoolean?.('silent') ?? false });
    }
    return interaction.editReply(`infraction **#${id}** ${voiding ? 'voided' : 'restored'}.${dmNote(dm)}`);
}

const botKicks = new Set();
const slowmodeBefore = new Map();
const botUnbans = new Set();

const MOD_ACTIONS = {
    kick: { flag: PermissionFlagsBits.KickMembers, label: 'Kick Members' },
    softban: { flag: PermissionFlagsBits.BanMembers, label: 'Ban Members' },
    unban: { flag: PermissionFlagsBits.BanMembers, label: 'Ban Members' },
    mute: { flag: PermissionFlagsBits.ModerateMembers, label: 'Timeout Members' },
    unmute: { flag: PermissionFlagsBits.ModerateMembers, label: 'Timeout Members' }
};

async function endPunishments(guildId, userId, actionType) {
    if (!database) return 0;
    const { data, error } = await database
        .from('infractions')
        .update({ ended_at: new Date().toISOString() })
        .eq('guild_id', guildId)
        .eq('target_user_id', userId)
        .eq('action_type', actionType)
        .is('ended_at', null)
        .select('id');
    if (error) {
        if (!isMissingColumn(error)) console.error('end punishments error:', error);
        return 0;
    }
    return data?.length ?? 0;
}

const SOFTBAN_WINDOW_MS = 60 * 1000;
const recentBans = new Map();

async function convertQuickBanToSoftban(guildId, userId) {
    if (!database) return null;
    const { data, error } = await database
        .from('infractions')
        .select('id, case_number, created_at')
        .eq('guild_id', guildId)
        .eq('target_user_id', userId)
        .eq('action_type', 'ban')
        .is('ended_at', null)
        .order('created_at', { ascending: false })
        .limit(5);
    if (error) {
        if (!isMissingColumn(error)) console.error('softban lookup error:', error);
        return null;
    }
    const row = (data || []).find(r => Date.now() - new Date(r.created_at).getTime() <= SOFTBAN_WINDOW_MS);
    if (!row) return null;
    let update = await database.from('infractions').update({ action_type: 'softban', ended_at: new Date().toISOString() }).eq('id', row.id);
    if (update.error && isMissingColumn(update.error)) update = await database.from('infractions').update({ action_type: 'softban' }).eq('id', row.id);
    if (update.error) { console.error('softban update error:', update.error); return null; }
    return row;
}

const USER_DM_ACTIONS = ['ban', 'kick', 'mute', 'unmute', 'warn', 'cite', 'void'];
const userDmCache = new Map();

async function getUserDms(guildId) {
    if (userDmCache.has(guildId)) return userDmCache.get(guildId);
    const doc = process.env.MONGODB_URI ? await Guild.findOne({ guildId }).lean().catch(() => null) : null;
    const src = doc ?? config;
    const settings = { enabled: src.userDms === undefined ? true : !!src.userDms, actions: Array.isArray(src.userDmActions) ? src.userDmActions : [...USER_DM_ACTIONS], showModerator: !!src.userDmShowMod };
    userDmCache.set(guildId, settings);
    return settings;
}

async function setUserDms(guildId, patch) {
    const update = {};
    if ('enabled' in patch) update.userDms = patch.enabled;
    if ('actions' in patch) update.userDmActions = patch.actions;
    if ('showModerator' in patch) update.userDmShowMod = patch.showModerator;
    if (process.env.MONGODB_URI) await Guild.findOneAndUpdate({ guildId }, update, { upsert: true, new: true });
    else {
        Object.assign(config, update);
        fs.writeFileSync('./config.json', JSON.stringify(config, null, 4));
    }
    userDmCache.clear();
}

const describeUserDms = (settings) => settings.enabled
    ? `user DMs: **on** (${settings.actions.length ? settings.actions.join(', ') : 'none'}) / moderator: **${settings.showModerator ? 'shown' : 'hidden'}**`
    : 'user DMs: **off**';

const DM_STYLE = {
    ban: { color: COLORS.deepred, title: (g) => `Banned from ${g}`, category: 'ban' },
    softban: { color: COLORS.danger, title: (g) => `Softbanned from ${g}`, note: 'recent messages deleted. may rejoin.', category: 'ban' },
    kick: { color: COLORS.danger, title: (g) => `Kicked from ${g}`, note: 'may rejoin with a new invite.', category: 'kick' },
    mute: { color: COLORS.periwinkle, title: (g) => `Timed-out in ${g}`, category: 'mute' },
    unmute: { color: COLORS.lime, title: (g) => `Unmuted in ${g}`, category: 'unmute' },
    'unmute-expired': { color: COLORS.lime, title: (g) => `Mute expired in ${g}`, category: 'unmute' },
    warn: { color: COLORS.muted, title: (g) => `Warned in ${g}`, category: 'warn' },
    cite: { color: COLORS.muted, title: (g) => `Message cited in ${g}`, category: 'cite' },
    void: { color: COLORS.info, title: (g) => `Infraction voided in ${g}`, note: 'kept on record; inactive.', category: 'void' },
    delete: { color: COLORS.info, title: (g) => `Infraction deleted in ${g}`, note: 'removed from record.', category: 'void' }
};

const quoteBlock = (text) => String(text).split('\n').map(l => `> ${l}`).join('\n');

const DM_MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const DM_MAX_TOTAL_BYTES = 9.5 * 1024 * 1024;
async function collectDmExcerptMedia(attachments) {
    const items = attachments ? [...attachments.values()] : [];
    if (!items.length) return { files: [], gallery: [], extraNames: [] };
    const files = [];
    const gallery = [];
    const extraNames = [];
    let total = 0;
    for (const a of items) {
        const name = String(a?.name || 'file');
        const isImg = Boolean(a?.contentType?.startsWith('image/') || /\.(png|jpe?g|gif|webp)$/i.test(name));
        let okHost = false;
        try { okHost = /^(cdn\.discordapp\.com|media\.discordapp\.net)$/.test(new URL(a.url).hostname); } catch {}
        if (!isImg || !okHost || files.length >= 4 || (a.size || 0) > DM_MAX_IMAGE_BYTES || total + (a.size || 0) > DM_MAX_TOTAL_BYTES) {
            extraNames.push(name);
            continue;
        }
        try {
            const res = await fetchAttachment(a.url, { signal: AbortSignal.timeout(8000) });
            if (!res.ok) { extraNames.push(name); continue; }
            const buf = Buffer.from(await res.arrayBuffer());
            if (buf.length > DM_MAX_IMAGE_BYTES || total + buf.length > DM_MAX_TOTAL_BYTES) {
                extraNames.push(name);
                continue;
            }
            total += buf.length;
            const spoiler = Boolean(a.spoiler || name.startsWith('SPOILER_'));
            const safeBase = name.replace(/^SPOILER_/, '').replace(/[^A-Za-z0-9._\-]+/g, '_').slice(0, 64) || 'image.png';
            const outName = `${spoiler ? 'SPOILER_' : ''}dm_${files.length + 1}_${safeBase}`;
            files.push(new AttachmentBuilder(buf, { name: outName, ...(a.description ? { description: String(a.description).slice(0, 1024) } : {}) }));
            const item = new MediaGalleryItemBuilder().setURL(`attachment://${outName}`).setSpoiler(spoiler);
            if (a.description) item.setDescription(String(a.description).slice(0, 1000));
            gallery.push(item);
        } catch {
            extraNames.push(name);
        }
    }
    return { files, gallery, extraNames };
}

async function dmUser({ guild, user, action, reason, rule, duration, infraction, moderator, excerpt, excerptAttachments, original, modNote, note, silent, update, expires, urgent, title: titleOverride, icon: iconOverride }) {
    const settings = await getUserDms(guild.id);
    const style = DM_STYLE[action];
    if (!settings.enabled || !settings.actions.includes(style.category)) return 'off';
    if (silent) return 'silent';
    if (!user || user.bot) return 'off';
    const color = style.color;
    const heading = titleOverride ? () => titleOverride : (update ? name => `${action[0].toUpperCase() + action.slice(1)} updated in ${name}` : style.title);
    const title = heading(guild.name).slice(0, 256);
    const showDuration = duration && (action === 'ban' || action === 'mute');
    const excerptMedia = urgent ? { files: [], gallery: [], extraNames: [] } : await collectDmExcerptMedia(excerptAttachments);
    const blocks = [];
    if (reason) blocks.push(['Reason:', quoteBlock(clip(String(reason), 1000))]);
    if (rule) blocks.push(['Rule:', quotedRuleText(rule, 500)]);
    if (original) blocks.push(['Original reason:', quoteBlock(clip(String(original), 500))]);
    if (excerpt || excerptMedia.gallery.length || excerptMedia.extraNames.length) {
        const parts = [];
        if (excerpt) parts.push(quoteBlock(clip(String(excerpt), 300)));
        if (excerptMedia.extraNames.length) parts.push(quoteBlock(excerptMedia.extraNames.map(n => `[file: ${plainText(n)}]`).join('\n')));
        blocks.push(['Your message:', parts.join('\n'), excerptMedia.gallery]);
    }
    await loadPictureEmojis();
    const server = await guildEmoji(guild);
    const glyph = iconOverride || (update ? 'infraction_edit' : urgent ? 'urgent_ban' : ({
        ban: !duration || duration.permanent || /^perm/i.test(duration.label ?? duration) ? 'permaban' : 'ban',
        warn: 'infraction_add', cite: 'citation', void: 'infraction_void', delete: 'infraction_delete', 'unmute-expired': 'unmute'
    })[action] ?? action);
    const dmBanner = await resolveBanner(guild.id, iconOverride || null);
    const container = new ContainerBuilder();
    if (dmBanner) addBannerBlock(container, dmBanner);
    container.addTextDisplayComponents(textBlock(eventTitle(glyph, heading(plainText(guild.name)))));
    const facts = [
        note ?? style.note,
        showDuration && `Duration: ${duration.label || (duration.permanent ? 'Permanent' : String(duration))}`,
        expires && `Expires: ${prettyTimes(expires)}`,
        infraction?.case_number && `Infraction: #${infraction.case_number}`,
        settings.showModerator && moderator && `Moderator: ${plainText(moderator.username)}`
    ].filter(Boolean);
    if (facts.length) container.addSeparatorComponents(divider()).addTextDisplayComponents(textBlock(quoteBlock(facts.join('\n'))));
    if (modNote) blocks.push(['Mod Note:', quoteBlock(clip(String(modNote), 500))]);
    for (const [label, body, gallery] of blocks) {
        container.addSeparatorComponents(divider()).addTextDisplayComponents(textBlock(body ? `${label}\n${body}` : label));
        if (gallery?.length) container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(...gallery));
    }
    container.addSeparatorComponents(divider()).addTextDisplayComponents(textBlock(`-# ${server ? `${server} | ` : ''}<t:${Math.floor(Date.now() / 1000)}:f>`));
    const ruleFiles = rule && rule.length > 500
        ? [new AttachmentBuilder(Buffer.from(plainRuleText(rule)), { name: 'rule.txt' })]
        : [];
    const dmFiles = [...ruleFiles, ...excerptMedia.files, ...(dmBanner ? [dmBanner.file()] : [])];
    const appealKind = APPEAL_KIND_OF[action];
    const buttons = [];
    if (appealKind && (await getExtras(guild.id)).appeals.enabled) {
        buttons.push(new ButtonBuilder().setCustomId(`appeal:${guild.id}:${appealKind}:${infraction?.case_number || 0}`).setLabel('Appeal').setStyle(ButtonStyle.Secondary));
    }
    if ((action === 'kick' || action === 'softban') && guild.vanityURLCode) {
        buttons.push(new ButtonBuilder().setCustomId(`dminvite:${guild.id}`).setLabel('Invite').setStyle(ButtonStyle.Primary));
    }
    const dmRows = buttons.length ? [new ActionRowBuilder().addComponents(buttons)] : [];
    try {
        await user.send({ flags: V2_FLAG, components: [container, ...dmRows], files: dmFiles, allowedMentions: { parse: [] } });
        return 'sent';
    } catch (err) {
        if (err.code === 50007) return 'failed';
    }
    const embed = new EmbedBuilder().setColor(color).setTitle(title).setFooter({ text: guild.name, iconURL: guild.iconURL?.() ?? undefined }).setTimestamp();
    if (note ?? style.note) embed.setDescription(note ?? style.note);
    const fields = [];
    if (reason) fields.push({ name: 'Reason', value: clip(String(reason), 1000) });
    if (original) fields.push({ name: 'Original reason', value: clip(String(original), 500) });
    if (rule) fields.push({ name: 'Rule', value: clip(String(rule), 500) });
    if (excerpt || excerptMedia.extraNames.length) {
        const parts = [excerpt ? clip(String(excerpt), 300) : '', ...excerptMedia.extraNames.map(n => `[file: ${n}]`)].filter(Boolean);
        fields.push({ name: 'Your message', value: clip(parts.join('\n'), 500) });
    }
    if (excerptMedia.files.length) embed.setImage(`attachment://${excerptMedia.files[0].name}`);
    if (showDuration) fields.push({ name: 'Duration', value: duration.label || (duration.permanent ? 'Permanent' : String(duration)), inline: true });
    if (expires) fields.push({ name: 'Expires', value: expires, inline: true });
    if (infraction?.case_number) fields.push({ name: 'Infraction', value: `#${infraction.case_number}`, inline: true });
    if (settings.showModerator && moderator) fields.push({ name: 'Moderator', value: moderator.username, inline: true });
    if (modNote) fields.push({ name: 'Mod note', value: clip(String(modNote), 500) });
    if (fields.length) embed.addFields(fields);
    try {
        await user.send({ embeds: [embed], components: dmRows, files: [...ruleFiles, ...excerptMedia.files], allowedMentions: { parse: [] } });
        return 'sent';
    } catch {
        return 'failed';
    }
}

const dmNote = (result) => ({ sent: ' DM sent.', failed: ' DM failed (closed or blocked).', silent: ' silent; no DM.' }[result] ?? '');

const banOf = (guild, userId) => guild.bans.fetch({ user: userId, force: true }).catch(() => null);

async function runModAction(interaction, kind) {
    const { options, guild, guildId } = interaction;
    const target = options.getUser('user');
    if (target.id === client.user.id) return interaction.editReply(selfReply());
    if (target.id === interaction.user.id) return interaction.editReply(pick(QUIPS.self));

    if (kind === 'unban') {
        const blocked = await gateAntiNuke(interaction, 'unban');
        if (blocked) return interaction.editReply(blocked);
        const reason = options.getString('reason') || 'not specified';
        if (!(await banOf(guild, target.id))) return interaction.editReply(`**${target.username}** isn't banned.`);
        const unbanKey = `${guildId}:${target.id}`;
        botUnbans.add(unbanKey);
        try { await guild.members.unban(target, `${interaction.user.tag ?? interaction.user.username}: ${reason}`.slice(0, 500)); }
        catch (err) { botUnbans.delete(unbanKey); return interaction.editReply(`unban failed.`); }
        setTimeout(() => botUnbans.delete(unbanKey), 30000).unref();
        await endPunishments(guildId, target.id, 'ban');
        logInBackground(guild, {
            title: 'member unbanned',
            kind: 'moderation',
            color: COLORS.good,
            fields: [
                { name: 'user', value: who(target), inline: true },
                { name: 'moderator', value: who(interaction.user), inline: true },
                { name: 'reason', value: reason }
            ]
        });
        return interaction.editReply(`unbanned **${target.username}**.`);
    }

    const member = await guild.members.fetch(target.id).catch(() => null);
    if ((kind === 'kick' || kind === 'mute') && !member) return interaction.editReply('that user isn\'t in this server.');
    if (member && kind !== 'unmute') {
        const manageable = kind === 'kick' ? member.kickable : kind === 'mute' ? member.moderatable : member.bannable;
        const rank = await outranked(interaction, target.id);
        if (rank) return interaction.editReply(rank);
        if (!manageable) return interaction.editReply(pick(QUIPS.aboveOkite));
    }

    const durationInput = kind === 'mute' ? options.getString('duration') : null;
    const duration = durationInput ? parseDuration(durationInput) : { permanent: true, ms: null, label: 'Permanent' };
    if (!duration) return interaction.editReply(BAD_DURATION);
    if (!duration.permanent && duration.ms < 10000) return interaction.editReply('at least 10 seconds. give them time to reflect.');

    if (kind === 'softban' && await banOf(guild, target.id)) return interaction.editReply(`**${target.username}** is already banned, and a softban would lift that ban. use /unban if that is what you want.`);

    const key = `${guildId}:${target.id}`;
    const auditReason = (text) => `${interaction.user.tag ?? interaction.user.username}: ${text}`.slice(0, 500);

    if (kind === 'unmute') {
        const reason = options.getString('reason') || 'not specified';
        const wasTimedOut = !!(member?.communicationDisabledUntilTimestamp && member.communicationDisabledUntilTimestamp > Date.now());
        if (member && wasTimedOut) await member.timeout(null, auditReason(reason)).catch(err => console.error('unmute error:', err.message));
        const ended = await endPunishments(guildId, target.id, 'mute');
        if (!ended && !wasTimedOut) return interaction.editReply(`**${target.username}** isn't muted.`);
        const dm = await dmUser({ modNote: options.getString('modnote') ?? null, guild, user: target, action: 'unmute', reason: reason === 'not specified' ? null : reason, moderator: interaction.user, silent: options.getBoolean('silent') ?? false });
        logInBackground(guild, {
            title: 'member unmuted',
            kind: 'moderation',
            color: COLORS.good,
            fields: [
                { name: 'user', value: who(target), inline: true },
                { name: 'moderator', value: who(interaction.user), inline: true },
                { name: 'reason', value: reason }
            ]
        });
        return interaction.editReply(`unmuted **${target.username}**.${dmNote(dm)}`);
    }

    const resolved = await resolveRuleFields(guildId, options.getString('rule'), options.getString('reason'));
    if (resolved.error) return interaction.editReply(resolved.error);
    const reason = resolved.reason;
    const silent = options.getBoolean('silent') ?? false;
    const ruleText = resolved.ruleId ? resolved.snapshot : null;
    const timed = !duration.permanent;
    const record = (action_type) => createInfraction({
        guild_id: guildId,
        target_user_id: target.id,
        moderator_id: interaction.user.id,
        rule_id: resolved.ruleId,
        rule_text_snapshot: resolved.snapshot,
        ...(resolved.reasonColumn ? { reason: resolved.reasonColumn } : {}),
        action_type,
        ...durationColumns(duration)
    });
    const tag = (infraction) => infraction ? ` (infraction #${infraction.case_number})` : '';
    const logFields = (infraction, byLabel) => [
        { name: 'user', value: who(target), inline: true },
        { name: byLabel, value: who(interaction.user), inline: true },
        { name: 'duration', value: duration.label, inline: true },
        { name: 'rule', value: resolved.ruleId ? `\`${resolved.ruleId}\`` : 'custom', inline: true },
        { name: 'reason', value: reason },
        { name: 'mod note', value: options.getString('modnote') ?? '' }
    ];

    if (kind === 'kick') {
        const blocked = await gateAntiNuke(interaction, 'kick');
        if (blocked) return interaction.editReply(blocked);
        const dm = await dmUser({ modNote: options.getString('modnote') ?? null, guild, user: target, action: 'kick', reason, rule: ruleText, moderator: interaction.user, silent });
        botKicks.add(key);
        try { await guild.members.kick(target, auditReason(reason)); }
        catch (err) { botKicks.delete(key); return interaction.editReply(`kick failed.`); }
        setTimeout(() => botKicks.delete(key), 30000).unref();
        const infraction = await record('kick');
        logInBackground(guild, { title: `member kicked${infraction ? `: infraction #${infraction.case_number}` : ''}`, kind: 'moderation', color: COLORS.danger, fields: logFields(infraction, 'moderator').filter(f => f.name !== 'duration') });
        return interaction.editReply(`kicked **${target.username}**${tag(infraction)}.${dmNote(dm)}`);
    }

    if (kind === 'mute') {
        const blocked = await gateAntiNuke(interaction, 'mute');
        if (blocked) return interaction.editReply(blocked);
        try { await member.timeout(timed ? Math.min(duration.ms, MAX_TIMEOUT_MS) : MAX_TIMEOUT_MS, auditReason(reason)); }
        catch (err) { return interaction.editReply(`mute failed.`); }
        const infraction = await record('mute');
        const dm = await dmUser({ modNote: options.getString('modnote') ?? null, guild, user: target, action: 'mute', reason, rule: ruleText, duration, infraction, moderator: interaction.user, silent });
        logInBackground(guild, { title: `member muted${infraction ? `: infraction #${infraction.case_number}` : ''}`, kind: 'moderation', color: COLORS.danger, fields: logFields(infraction, 'moderator') });
        const longMute = !timed || duration.ms > MAX_TIMEOUT_MS;
        return interaction.editReply(
            `muted **${target.username}** for ${duration.label}${tag(infraction)}.${dmNote(dm)}` +
            (longMute && timedColumnsMissing() ? ' the database is missing the duration columns, so this mute will not be renewed past 28 days.' : '')
        );
    }

    const blockedSoftban = await gateAntiNuke(interaction, 'softban');
    if (blockedSoftban) return interaction.editReply(blockedSoftban);
    const dm = await dmUser({ modNote: options.getString('modnote') ?? null, guild, user: target, action: 'softban', reason, rule: ruleText, moderator: interaction.user, silent });
    botBans.add(key);
    botUnbans.add(key);
    try { await guild.members.ban(target, { deleteMessageSeconds: 0, reason: auditReason(`softban: ${reason}`) }); }
    catch (err) { botBans.delete(key); botUnbans.delete(key); return interaction.editReply(`softban failed.`); }
    await guild.members.unban(target, auditReason('softban lift')).catch(err => console.error('softban unban error:', err.message));
    setTimeout(() => { botBans.delete(key); botUnbans.delete(key); }, 30000).unref();
    const infraction = await record('softban');
    const banLog = logInBackground(guild, { title: `member softbanned${infraction ? `: infraction #${infraction.case_number}` : ''}`, kind: 'moderation', color: COLORS.danger, fields: logFields(infraction, 'moderator').filter(f => f.name !== 'duration') });
    const logsOn = await snapshotsOn(guild.id);
    const logReady = logsOn && Boolean(await getLogChannel(guild, 'messages'));
    const askNoLog = infraction && database && !logReady;
    const lookbackDays = askNoLog ? (await getAutoPurge(guild.id)).banCleanupDays : null;
    await interaction.editReply({
        content: `softbanned **${target.username}**${tag(infraction)}.${dmNote(dm)} they can rejoin${!database ? '.' : logReady ? '; building the transcript of their messages now.' : `. ${!logsOn ? NO_LOGS_CHOICE(lookbackDays) : NO_LOG_CHOICE(lookbackDays)}`}`,
        components: askNoLog ? [noLogButtons(target.id, infraction.case_number)] : []
    });
    if (infraction && database && logReady) {
        runBanSnapshot({
            guild, target, infraction, banLog, moderatorId: interaction.user.id, deleteAfter: true, channelId: interaction.channelId,
            notify: (text, files) => interaction.followUp({ content: text, ephemeral: true, ...(files ? { files } : {}) }).catch(() => null)
        }).catch(err => console.error('softban snapshot error:', err));
    }
}

const REMOVED_GUILD_GRACE_MS = 90 * 24 * 3600e3;
const GUILD_TABLES = ['infractions', 'message_index', 'message_cache', 'pending_bans', 'guild_snapshots', 'scheduled_messages'];

async function markGuildRemoved(guildId) {
    const { error } = await database.from('bot_state').upsert({ key: `guild_left:${guildId}`, value: { at: new Date().toISOString() }, updated_at: new Date().toISOString() }, { onConflict: 'key' });
    if (error) console.error('guild removal mark error:', error.message);
}

async function clearGuildRemoved(guildId) {
    await database.from('bot_state').delete().eq('key', `guild_left:${guildId}`);
}

async function deleteGuildData(guildId) {
    for (const buffer of [indexBuffer, cacheBuffer]) {
        for (let i = buffer.length - 1; i >= 0; i--) if (buffer[i].guild_id === guildId) buffer.splice(i, 1);
    }
    for (const table of GUILD_TABLES) {
        const { error } = await database.from(table).delete().eq('guild_id', guildId);
        if (error) throw new Error(`${table}: ${error.message}`);
    }
    await database.from('bot_state').delete().in('key', [`case_floor:${guildId}`, `rules_posts:${guildId}`, `perms_undo:${guildId}`]);
    if (process.env.MONGODB_URI) {
        await Guild.deleteOne({ guildId });
        await Promise.all([Appeal.deleteMany({ guildId }), Ticket.deleteMany({ guildId }), Note.deleteMany({ guildId }), TempRole.deleteMany({ guildId }), Departure.deleteMany({ guildId })]);
    }
    guildConfigCache.delete(guildId);
}

async function sweepRemovedGuilds() {
    if (!database || !client.isReady() || client.guilds.cache.size === 0) return;
    const { data: known } = await database.from('guild_snapshots').select('guild_id');
    const { data: marks } = await database.from('bot_state').select('key, value').like('key', 'guild_left:%');
    const left = new Map((marks || []).map(m => [m.key.slice('guild_left:'.length), m.value?.at]));
    for (const { guild_id } of known || []) {
        if (client.guilds.cache.has(guild_id) || left.has(guild_id)) continue;
        await markGuildRemoved(guild_id);
        left.set(guild_id, new Date().toISOString());
    }
    for (const [guildId, at] of left) {
        if (client.guilds.cache.has(guildId)) { await clearGuildRemoved(guildId); continue; }
        if (Date.now() - new Date(at).getTime() < REMOVED_GUILD_GRACE_MS) continue;
        try {
            await deleteGuildData(guildId);
            await clearGuildRemoved(guildId);
            console.log(`deleted stored data for guild ${guildId} (removed more than 90 days ago)`);
        } catch (err) {
            console.error(`guild data deletion error for ${guildId}:`, err.message);
        }
    }
}

const muteRenewedAt = new Map();
async function sweepTimedPunishments() {
    if (!database || timedColumnsMissing()) return;
    const now = new Date();

    const { data: expired, error } = await database
        .from('infractions')
        .select('*')
        .in('action_type', ['ban', 'mute'])
        .is('ended_at', null)
        .lt('expires_at', now.toISOString())
        .limit(50);
    if (error) {
        if (!isMissingColumn(error)) console.error('timed punishment sweep error:', error.message);
        else missingColumns.add('expires_at');
        return;
    }
    for (const row of expired) {
        if (editingInfractions.has(row.id)) continue;
        const guild = client.guilds.cache.get(row.guild_id);
        if (!guild) continue;
        try {
            if (row.action_type === 'ban') {
                const key = `${row.guild_id}:${row.target_user_id}`;
                botUnbans.add(key);
                setTimeout(() => botUnbans.delete(key), 30000).unref();
                await guild.members.unban(row.target_user_id, 'temporary ban expired').catch(err => { if (err.code !== 10026) throw err; });
            } else {
                const member = await guild.members.fetch(row.target_user_id).catch(() => null);
                if (member?.communicationDisabledUntilTimestamp > Date.now()) await member.timeout(null, 'mute expired');
            }
            const ended = await endPunishments(row.guild_id, row.target_user_id, row.action_type);
            if (row.action_type === 'mute' && ended) {
                const user = await client.users.fetch(row.target_user_id).catch(() => null);
                dmUser({ guild, user, action: 'unmute-expired', infraction: row }).catch(err => console.error('mute ended DM error:', err.message));
            }
            logInBackground(guild, {
                title: row.action_type === 'ban' ? `ban expired: infraction #${row.case_number}` : `mute expired: infraction #${row.case_number}`,
                kind: 'moderation',
                color: COLORS.good,
                fields: [{ name: 'user', value: `<@${row.target_user_id}> (${row.target_user_id})`, inline: true }, { name: 'duration', value: row.duration || 'Permanent', inline: true }]
            });
        } catch (err) {
            console.error('could not lift expired punishment:', err.message);
        }
    }

    const { data: active } = await database.from('infractions').select('*').eq('action_type', 'mute').is('ended_at', null).limit(200);
    for (const row of active || []) {
        if (editingInfractions.has(row.id)) continue;
        if (Date.now() - (muteRenewedAt.get(row.id) ?? 0) < 3 * 3600e3) continue;
        muteRenewedAt.set(row.id, Date.now());
        const guild = client.guilds.cache.get(row.guild_id);
        const member = guild && await guild.members.fetch(row.target_user_id).catch(() => null);
        if (!member) continue;
        const left = row.expires_at ? new Date(row.expires_at).getTime() - Date.now() : Infinity;
        if (left <= 0) continue;
        if (muteNeedsRenewal(row.expires_at, member.communicationDisabledUntilTimestamp ?? 0, Date.now())) {
            const current = await getInfraction(row.guild_id, row.case_number);
            if (!current || current.ended_at || current.expires_at !== row.expires_at || editingInfractions.has(row.id)) continue;
            await member.timeout(Math.min(left, MAX_TIMEOUT_MS), 'renewing mute').catch(err => console.error('mute renewal error:', err.message));
        }
    }
}

function muteNeedsRenewal(expiresAt, timeoutUntil, now) {
    const intendedEnd = expiresAt ? new Date(expiresAt).getTime() : Infinity;
    return intendedEnd > timeoutUntil + 60 * 1000 && timeoutUntil - now < 3 * 86400e3;
}

async function reapplyMutes(member) {
    if (!database || timedColumnsMissing()) return;
    const { data } = await database.from('infractions').select('*').eq('guild_id', member.guild.id).eq('target_user_id', member.id).eq('action_type', 'mute').is('ended_at', null).limit(5);
    for (const row of data || []) {
        const left = row.expires_at ? new Date(row.expires_at).getTime() - Date.now() : Infinity;
        if (left > 0) { await member.timeout(Math.min(left, MAX_TIMEOUT_MS), 'mute still active').catch(() => null); break; }
    }
}

function infractionCardTitle(row) {
    return row.status === 'voided' ? `Infraction Void: ${row.case_number}` : `Infraction #${row.case_number}`;
}

async function renderInfractionCard(args) {
    return USE_CONTAINERS ? renderInfractionCardContainer(args) : renderInfractionCardEmbed(args);
}

async function renderInfractionCardContainer({ guild, row }) {
    const [target, moderator, serverRules] = await Promise.all([
        client.users.fetch(row.target_user_id).catch(() => null),
        client.users.fetch(row.moderator_id).catch(() => null),
        getServerRules(guild.id),
        loadPictureEmojis()
    ]);
    const label = stripRulePrefix(serverRules.find(r => r.id === row.rule_id)?.label);
    const custom = !row.rule_id || row.rule_id === 'custom';
    const voided = row.status === 'voided';
    const reasonText = clip(custom ? row.rule_text_snapshot : (row.reason || 'not specified'), 900) || 'not specified';

    const lines = [
        `User: ${cardUser(target, row.target_user_id)}`,
        `Type: ${INFRACTION_TYPES[row.action_type] || String(row.action_type || 'manual').toLowerCase()}`
    ];
    if (!custom) lines.push(`Rule: \`${row.rule_id}\`${label ? ` ${label}` : ''}`);
    if (row.duration || ['ban', 'mute', 'manual'].includes(row.action_type)) lines.push(`Duration: ${row.duration || 'Permanent'}`);
    if (row.expires_at && !row.ended_at && !voided) lines.push(`Expires: <t:${unixTs(row.expires_at)}:f>`);
    if (row.message_content) lines.push(`Proof: ${clip(row.message_content, 300)}`);
    if (row.evidence_urls?.length) {
        const links = await resolveEvidence(guild, row.evidence_urls);
        if (links.length) lines.push(`Files: ${links.slice(0, 5).join(', ')}${links.length > 5 ? ` and ${links.length - 5} more` : ''}`);
    }
    if (voided) lines.push(`Voided: by <@${row.voided_by}> <t:${unixTs(row.voided_at)}:R>${row.void_reason ? `: ${clip(row.void_reason, 200)}` : ''}`);

    const container = new ContainerBuilder()
        .addTextDisplayComponents(textBlock(eventTitle(infractionIcon(row), infractionCardTitle(row))))
        .addSeparatorComponents(divider());
    containerHeader(container, quoteBlock(lines.join('\n')), target?.displayAvatarURL?.() || okiteIcon());
    container.addSeparatorComponents(divider()).addTextDisplayComponents(textBlock(`Reason\n${codeBlock(reasonText, '', false)}`));
    if (!custom && row.rule_text_snapshot) container.addSeparatorComponents(divider()).addTextDisplayComponents(textBlock(`Rule-text\n${quotedRuleText(row.rule_text_snapshot, 500)}`));
    container.addSeparatorComponents(divider()).addTextDisplayComponents(textBlock(`-# Created by ${plainText(moderator?.username ?? row.moderator_id)} | <t:${unixTs(row.created_at)}:f>`));

    const buttons = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`infact:edit:${row.case_number}`).setLabel('Edit').setStyle(ButtonStyle.Primary),
        voided
            ? new ButtonBuilder().setCustomId(`infact:restore:${row.case_number}`).setLabel('Restore').setStyle(ButtonStyle.Success)
            : new ButtonBuilder().setCustomId(`infact:void:${row.case_number}`).setLabel('Void').setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId(`infact:history:${row.target_user_id}`).setLabel('User history').setStyle(ButtonStyle.Secondary)
    );
    if (row.message_link) buttons.addComponents(new ButtonBuilder().setLabel('Jump to message').setStyle(ButtonStyle.Link).setURL(String(row.message_link)));
    container.addActionRowComponents(buttons);
    return { flags: V2_FLAG, components: [container], allowedMentions: { parse: [] } };
}

async function renderInfractionCardEmbed({ guild, row }) {
    const [target, moderator] = await Promise.all([
        client.users.fetch(row.target_user_id).catch(() => null),
        client.users.fetch(row.moderator_id).catch(() => null)
    ]);
    const labels = Object.fromEntries((await getServerRules(guild.id)).map(r => [r.id, r.label]));
    const custom = !row.rule_id || row.rule_id === 'custom';
    const voided = row.status === 'voided';

    const lines = [
        `**ID:** \`#${row.case_number}\``,
        `**Type:** \`${INFRACTION_TYPES[row.action_type] || String(row.action_type || 'manual').toLowerCase()}\``,
        `**User:** ${target ? `${target.username} (<@${target.id}>)` : `<@${row.target_user_id}> (${row.target_user_id})`}`
    ];
    if (!custom) lines.push(`**Rule:** \`${row.rule_id}\`${labels[row.rule_id] ? ` ${stripRulePrefix(labels[row.rule_id])}` : ''}`);
    lines.push(`**Reason:** ${clip(custom ? row.rule_text_snapshot : (row.reason || 'not specified'), 300) || 'not specified'}`);
    lines.push(`**Duration:** ${row.duration || 'Permanent'}`);
    lines.push(`**Proof:** ${row.message_content ? clip(row.message_content, 300) : 'No proof provided'}`);
    if (row.evidence_urls?.length) {
        const links = await resolveEvidence(guild, row.evidence_urls);
        lines.push(`**Files:** ${links.slice(0, 5).join(', ')}${links.length > 5 ? ` and ${links.length - 5} more` : ''}`);
    }
    if (voided) lines.push(`**Voided:** by <@${row.voided_by}> <t:${unixTs(row.voided_at)}:R>${row.void_reason ? `: ${clip(row.void_reason, 200)}` : ''}`);

    let description = lines.map(l => `> ${l}`).join('\n');
    if (!custom && row.rule_text_snapshot) description += `\n\n**Rule-text**\n${quotedRuleText(row.rule_text_snapshot, 500)}`;
    if (row.message_link) description += `\n\n**[Jump to message](${row.message_link})**`;

    const embed = new EmbedBuilder()
        .setTitle(infractionCardTitle(row))
        .setDescription(description)
        .setFooter({ text: `Created by ${moderator?.username ?? row.moderator_id} (${row.moderator_id})`, iconURL: moderator?.displayAvatarURL?.() })
        .setTimestamp(new Date(row.created_at));
    if (target?.displayAvatarURL) embed.setThumbnail(target.displayAvatarURL());

    const components = [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`infact:edit:${row.case_number}`).setLabel('Edit').setStyle(ButtonStyle.Primary),
        voided
            ? new ButtonBuilder().setCustomId(`infact:restore:${row.case_number}`).setLabel('Restore').setStyle(ButtonStyle.Success)
            : new ButtonBuilder().setCustomId(`infact:void:${row.case_number}`).setLabel('Void').setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId(`infact:history:${row.target_user_id}`).setLabel('User history').setStyle(ButtonStyle.Secondary)
    )];
    return { content: null, embeds: [embed], components };
}

async function renderInfractionList(args) {
    return renderInfractionListWith(args, USE_CONTAINERS);
}

async function renderInfractionListWith({ guild, sub, target, page = 0 }, asContainer) {
    const column = sub === 'user' ? 'target_user_id' : 'moderator_id';
    const otherColumn = sub === 'user' ? 'moderator_id' : 'target_user_id';
    const [{ data, error }, { count: otherCount }] = await Promise.all([
        database.from('infractions').select('*').eq('guild_id', guild.id).eq(column, target.id).order('case_number', { ascending: false }).limit(500),
        database.from('infractions').select('id', { count: 'exact', head: true }).eq('guild_id', guild.id).eq(otherColumn, target.id)
    ]);
    if (error) {
        console.error('infraction list error:', error);
        return { content: 'failed to fetch infractions.', embeds: [], components: [] };
    }
    if (!data.length) {
        return { content: sub === 'user' ? `no recorded infractions for **${target.username}**.` : `**${target.username}** hasn't issued any infractions.`, embeds: [], components: [] };
    }

    const total = data.length < 500 ? data.length : (await database.from('infractions').select('id', { count: 'exact', head: true }).eq('guild_id', guild.id).eq(column, target.id)).count ?? data.length;
    const labels = Object.fromEntries((await getServerRules(guild.id)).map(r => [r.id, r.label]));
    const names = Object.fromEntries(data.map(r => [r.target_user_id, client.users.cache.get(r.target_user_id)?.username]).filter(([, n]) => n));
    const zone = asContainer ? null : await getTimezone(guild.id);
    const pageList = asContainer ? null : paginateBlocks(buildInfractionBlocks(data, labels, { showTarget: sub === 'moderator', names, zone }));
    const pages = asContainer ? Math.ceil(data.length / HISTORY_PER_PAGE) : pageList.length;
    const current = Math.min(Math.max(page, 0), pages - 1);
    const title = `${data.length} infraction(s) found`;
    const table = asContainer ? '' : renderInfractionBlocks(pageList[current]);
    let embed = null;
    let container = null;
    if (asContainer) {
        const shown = data.slice(current * HISTORY_PER_PAGE, (current + 1) * HISTORY_PER_PAGE);
        await loadPictureEmojis();
        container = new ContainerBuilder()
            .addTextDisplayComponents(textBlock(eventTitle('history', sub === 'user' ? 'Infraction History' : 'Infractions Issued')))
            .addSeparatorComponents(divider());
        const identity = `${sub === 'user' ? 'User' : 'Moderator'}: ${cardUser(target)}`;
        const count = `Total: ${total} infraction${total === 1 ? '' : 's'}`;
        containerHeader(container, `${quoteBlock(identity)}\n\n\n${count}`, target.displayAvatarURL?.({ size: 256 }) || okiteIcon());
        const shownNames = sub === 'moderator' ? await userNames(guild, shown.map(r => r.target_user_id)) : {};
        const entries = shown.map(r => infractionEntry(r, labels, sub === 'moderator' ? shownNames[r.target_user_id] ?? `<@${r.target_user_id}>` : null));
        for (const entry of entries) container.addSeparatorComponents(divider()).addTextDisplayComponents(textBlock(entry.text));
        container.addActionRowComponents(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
            .setCustomId('infopen')
            .setPlaceholder('view a specific infraction')
            .addOptions(entries.map(entry => entry.option))));
    } else {
        const stats = infractionStats(data.length, summarise(data), sub === 'moderator');
        embed = new EmbedBuilder()
            .setAuthor({ name: sub === 'user' ? target.username : `issued by ${target.username}`, iconURL: target.displayAvatarURL?.() })
            .setTitle(title)
            .setDescription([table, stats].join('\n\n'));
        if (pages > 1) embed.setFooter({ text: `page ${current + 1}/${pages}` });
    }

    const components = [];
    const navButtons = [];
    if (pages > 1) {
        navButtons.push(
            new ButtonBuilder().setCustomId(`infpage:${sub}:${target.id}:${current - 1}`).setLabel('Previous').setStyle(ButtonStyle.Secondary).setDisabled(current === 0),
            ...(asContainer ? [new ButtonBuilder().setCustomId(`infpage:count`).setLabel(`${current + 1} / ${pages}`).setStyle(ButtonStyle.Secondary).setDisabled(true)] : []),
            new ButtonBuilder().setCustomId(`infpage:${sub}:${target.id}:${current + 1}`).setLabel('Next').setStyle(ButtonStyle.Secondary).setDisabled(current >= pages - 1)
        );
    }
    if (otherCount > 0) {
        const other = sub === 'user' ? 'moderator' : 'user';
        navButtons.push(new ButtonBuilder().setCustomId(`infpage:${other}:${target.id}:0`).setLabel(`${other === 'moderator' ? 'Issued' : 'Received'} (${otherCount})`).setStyle(ButtonStyle.Secondary));
    }
    if (navButtons.length) components.push(new ActionRowBuilder().addComponents(navButtons));
    if (asContainer) {
        if (components.length) container.addActionRowComponents(...components);
        return { flags: V2_FLAG, components: [container], total, allowedMentions: { parse: [] } };
    }
    return { content: null, embeds: [embed], components, total: data.length };
}
function summarise(rows) {
    const active = rows.filter(r => r.status !== 'voided');
    const byRule = {};
    active.forEach(r => { const k = r.rule_id || 'custom'; byRule[k] = (byRule[k] || 0) + 1; });
    const most = Math.max(0, ...Object.values(byRule));
    const top = Object.entries(byRule).filter(([, n]) => n === most && most > 0).map(([k, n]) => `${k} ×${n}`).join(', ');
    const pool = active.length ? active : rows;
    const latest = pool.reduce((best, r) => (!best || Date.parse(r.created_at) > Date.parse(best.created_at) ? r : best), null);
    return { active: active.length, voided: rows.length - active.length, top, last: latest ? { number: latest.case_number, at: latest.created_at } : null };
}

const BAN_PROMPT_HOURS = Number(process.env.BAN_PROMPT_HOURS) || 24;
const INDEX_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_UPLOAD_BYTES = 24 * 1024 * 1024;
const RELAY_FILE_SLOTS = ['file', 'file2', 'file3', 'file4', 'file5', 'file6', 'file7', 'file8', 'file9', 'file10'];
const botBans = new Set();
const indexBuffer = [];

const formatSize = (bytes) => {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} B`;
    if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1073741824) return `${(n / 1048576).toFixed(1)} MB`;
    return `${(n / 1073741824).toFixed(1)} GB`;
};
const describeFile = (name, type, size) => {
    const major = String(type || '').split('/')[0];
    const category = ['image', 'video', 'audio', 'text'].includes(major) ? major : 'file';
    const ext = String(name || '').match(/\.([A-Za-z0-9]{1,6})$/)?.[1];
    const subtype = String(type || '').split('/')[1]?.split(/[;+]/)[0];
    return `${name} / ${category} / ${(ext || subtype || 'unknown').toUpperCase()} (${formatSize(size)})`;
};
function trimLink(url) {
    let u = url;
    for (;;) {
        const before = u;
        u = u.replace(/[.,!?;:*_~`]+$/, '');
        if (u.endsWith(')') && (u.match(/\)/g) || []).length > (u.match(/\(/g) || []).length) u = u.slice(0, -1);
        if (u === before) return u;
    }
}

function linksField(text, max = 10) {
    const found = [...new Set((String(text || '').match(/https?:\/\/[^\s<>"'\]\[]+/gi) || []).map(trimLink))].filter(u => u.length > 8);
    if (!found.length) return null;
    const line = (url) => {
        const label = url.replace(/^https?:\/\//i, '');
        return `\\- [${cut(label, 70)}](${url.replace(/\(/g, '%28').replace(/\)/g, '%29')})`;
    };
    const shown = found.slice(0, max).map(line);
    if (found.length > max) shown.push(`+${found.length - max} more`);
    return { name: 'links', value: shown.join('\n'), section: true };
}
const describeAttachment = (a) => describeFile(a.name, a.contentType, a.size);
const altText = (a) => String(a.description || describeAttachment(a)).slice(0, 1000);
const describeAttachmentLink = (a) => {
    const line = describeAttachment(a);
    const label = String(a.name).replace(/[\[\]]/g, '\\$&');
    return a.url && line.startsWith(a.name) ? `[${label}](${a.url})${line.slice(a.name.length)}` : line;
};

async function downloadAttachments(attachments, budget = MAX_UPLOAD_BYTES) {
    const all = Array.from(attachments?.values?.() ?? []).slice(0, 10);
    const uploads = [];
    const remote = [];
    let planned = 0;
    const wanted = [];
    for (const a of all) {
        if (planned + (a.size || 0) > budget) remote.push({ url: a.url, image: !!a.contentType?.startsWith('image/'), alt: altText(a) });
        else { planned += a.size || 0; wanted.push(a); }
    }
    const results = await Promise.all(wanted.map(async (a, i) => {
        try {
            const res = await fetchAttachment(a.url, { signal: AbortSignal.timeout(15000) });
            if (!res.ok) throw new Error(`status ${res.status}`);
            return { name: `${i + 1}-${safeName(a.name)}`, buffer: Buffer.from(await res.arrayBuffer()), image: !!a.contentType?.startsWith('image/'), alt: altText(a) };
        } catch (err) {
            console.error('file download error:', err.message);
            return null;
        }
    }));
    results.forEach((r, i) => { if (r) uploads.push(r); else remote.push({ url: wanted[i].url, image: !!wanted[i].contentType?.startsWith('image/'), alt: altText(wanted[i]) }); });
    return { uploads, remote };
}
const safeName = (name) => String(name || 'file').replace(/[^\w.-]/g, '_').slice(-80);

const forwardOf = (m) => (m?.reference?.type === MessageReferenceType.Forward ? m.messageSnapshots?.first?.() ?? null : null);
const messageText = (m) => {
    const fwd = forwardOf(m);
    return fwd ? `(forwarded) ${fwd.content || ''}`.trim() : m?.content;
};
const messageFiles = (m) => forwardOf(m)?.attachments ?? m?.attachments;

function indexMessage(message) {
    if (!database || isAdminOnlyChannel(message.channel)) return;
    indexBuffer.push({
        guild_id: message.guildId,
        message_id: message.id,
        channel_id: message.channelId,
        user_id: message.author.id,
        has_attachments: message.attachments.size > 0,
        created_at: message.createdAt.toISOString()
    });
}

async function flushIndex() {
    if (!indexBuffer.length) return;
    const batch = indexBuffer.slice(0, 500);
    const { error } = database.from('message_index').upsert(batch, { ignoreDuplicates: true }).execute();
    if (error) console.error('message index flush error:', error.message);
    else indexBuffer.splice(0, batch.length);
}

const { CACHE_DAYS, pruneCache, logHistory } = require('./message-history');
const cacheBuffer = [];

function cacheRow(m) {
    return {
        guild_id: m.guildId,
        message_id: m.id,
        channel_id: m.channelId,
        author_id: m.author.id,
        author_name: m.author.username,
        content: (messageText(m) || '').slice(0, 4000),
        attachments: Array.from(messageFiles(m)?.values?.() ?? []).map(a => ({ name: a.name, size: a.size, type: a.contentType })),
        embeds: m.embeds?.length ?? 0,
        stickers: Array.from(m.stickers?.values?.() ?? []).map(st => st.name),
        reply_to: m.reference?.messageId ?? null,
        created_at: m.createdAt.toISOString()
    };
}

function cacheMessage(message) {
    if (!message.guild || message.partial || !message.author || message.author.bot) return;
    if (isAdminOnlyChannel(message.channel)) return;
    if (message.createdTimestamp < Date.now() - CACHE_DAYS * 86400000) return;
    cacheBuffer.push(cacheRow(message));
    flushCache();
}

function flushCache() {
    if (!cacheBuffer.length) return;
    const batch = cacheBuffer.slice(0, 500);
    const { error } = database.from('message_cache').upsert(batch).execute();
    if (error) console.error('message cache flush error:', error.message);
    else cacheBuffer.splice(0, batch.length);
}

function lookupLogHistory(guildId, ids) {
    return logHistory(database, guildId, ids, cacheBuffer, indexBuffer);
}

function logAuthor(stored) {
    if (!stored) return null;
    return client.users.cache.get(stored.author_id) ?? { id: stored.author_id, username: stored.author_name ?? 'name unavailable' };
}

async function lookupCachedMessages(guildId, ids) {
    const found = new Map(cacheBuffer.filter(r => r.guild_id === guildId && ids.includes(r.message_id)).map(r => [r.message_id, r]));
    const missing = ids.filter(id => !found.has(id));
    if (database && missing.length) {
        const chunks = [];
        for (let i = 0; i < missing.length; i += 100) chunks.push(missing.slice(i, i + 100));
        const results = await Promise.all(chunks.map(chunk => database.from('message_cache').select('*').eq('guild_id', guildId).in('message_id', chunk)));
        results.forEach(({ data }) => (data || []).forEach(r => found.set(r.message_id, r)));
    }
    return found;
}

function cachedAsMessage(row, guild) {
    const stickers = row.stickers || [];
    return {
        id: row.message_id,
        channelId: row.channel_id,
        channel: guild.channels.cache.get(row.channel_id),
        createdAt: new Date(row.created_at),
        createdTimestamp: Date.parse(row.created_at),
        content: row.content || '',
        attachments: { size: 0, values: () => [] },
        embeds: { length: row.embeds || 0 },
        stickers: { size: stickers.length, map: (fn) => stickers.map((name) => fn({ name })) },
        reference: row.reply_to ? { messageId: row.reply_to } : null
    };
}

async function forgetCachedMessages(guildId, ids) {
    if (!ids.length) return;
    const set = new Set(ids);
    for (let i = cacheBuffer.length - 1; i >= 0; i--) {
        if (cacheBuffer[i].guild_id === guildId && set.has(cacheBuffer[i].message_id)) cacheBuffer.splice(i, 1);
    }
    const { error } = database.from('message_cache').delete().eq('guild_id', guildId).in('message_id', ids).execute();
    if (error) console.error('message cache forget error:', error.message);
}

async function forgetCachedMessagesBy(guildId, authorId) {
    for (let i = cacheBuffer.length - 1; i >= 0; i--) {
        if (cacheBuffer[i].guild_id === guildId && cacheBuffer[i].author_id === authorId) cacheBuffer.splice(i, 1);
    }
    const { error } = database.from('message_cache').delete().eq('guild_id', guildId).eq('author_id', authorId).execute();
    if (error) console.error('message cache forget error:', error.message);
}

let heartbeatEnabled = false;

async function loadLastSeen() {
    if (database) {
        const { data } = await database.from('bot_state').select('value').eq('key', 'last_seen').maybeSingle();
        if (data?.value?.at) return Math.max(Number(data.value.at), lastSeenLocal ?? 0);
    }
    return lastSeenLocal;
}

async function saveLastSeen(at = Date.now()) {
    lastSeenLocal = at;
    saveStateNow();
    const { error } = await database.from('bot_state').upsert({ key: 'last_seen', value: { at }, updated_at: new Date(at).toISOString() }, { onConflict: 'key' });
    if (error) throw error;
}

const SNAPSHOT_FILE = nodePath.join(DATA_DIR, 'snapshots.json');

function takeSnapshot(guild) {
    return {
        at: Date.now(),
        memberCount: guild.memberCount ?? null,
        channels: [...guild.channels.cache.values()].filter(c => !c.isThread?.()).map(c => ({ id: c.id, name: c.name, type: c.type, parentId: c.parentId ?? null })),
        roles: [...guild.roles.cache.values()].map(r => ({ id: r.id, name: r.name }))
    };
}

async function saveSnapshots() {
    const all = {};
    for (const guild of client.guilds.cache.values()) all[guild.id] = takeSnapshot(guild);
    try {
        fs.mkdirSync(DATA_DIR, { recursive: true });
        fs.writeFileSync(SNAPSHOT_FILE, JSON.stringify(all));
    } catch (err) {
        console.error('could not write snapshots:', err.message);
    }
    if (database && Object.keys(all).length) {
        const { error } = await database.from('guild_snapshots').upsert(Object.entries(all).map(([guild_id, data]) => ({ guild_id, data, updated_at: new Date().toISOString() })), { onConflict: 'guild_id' });
        if (error) throw error;
    }
}

async function loadSnapshot(guildId) {
    if (database) {
        const { data } = await database.from('guild_snapshots').select('data').eq('guild_id', guildId).maybeSingle();
        if (data?.data) return data.data;
    }
    try { return JSON.parse(fs.readFileSync(SNAPSHOT_FILE, 'utf8'))[guildId] ?? null; } catch { return null; }
}

function heartbeat() {
    if (!heartbeatEnabled) return;
    saveLastSeen().catch(err => console.error('heartbeat error:', err.message));
}
setInterval(heartbeat, 15 * 1000).unref();
setInterval(() => { if (heartbeatEnabled) saveSnapshots().catch(err => console.error('snapshot error:', err.message)); }, 5 * 60 * 1000).unref();

function spoolSync() {
    if (!indexBuffer.length && !cacheBuffer.length) return;
    try {
        fs.mkdirSync(DATA_DIR, { recursive: true });
        fs.writeFileSync(SPOOL_FILE, JSON.stringify({ index: indexBuffer, cache: cacheBuffer }));
    } catch (err) {
        console.error('could not write the spool:', err.message);
    }
}

function restoreSpool() {
    try {
        const saved = JSON.parse(fs.readFileSync(SPOOL_FILE, 'utf8'));
        indexBuffer.unshift(...(saved.index || []));
        cacheBuffer.unshift(...(saved.cache || []));
        fs.unlinkSync(SPOOL_FILE);
        console.log(`restored ${(saved.index || []).length + (saved.cache || []).length} buffered rows from the last run`);
    } catch (err) {
        if (err.code !== 'ENOENT') console.error('could not restore the spool:', err.message);
    }
}

async function flushAll() {
    await Promise.all([flushIndex(), flushCache()]);
}

async function pruneIndex() {
    if (!database) return;
    const { error } = await database.from('message_index').delete().lt('created_at', new Date(Date.now() - INDEX_WINDOW_MS).toISOString());
    if (error) console.error('message index prune error:', error.message);
    await pruneCache(database);
}

async function getIndexedRefs(guildId, userId) {
    await flushIndex();
    const refs = [];
    for (let from = 0; from < 3000; from += 1000) {
        const { data, error } = await database
            .from('message_index')
            .select('channel_id, message_id, has_attachments')
            .eq('guild_id', guildId)
            .eq('user_id', userId)
            .gt('created_at', new Date(Date.now() - INDEX_WINDOW_MS).toISOString())
            .order('created_at', { ascending: false })
            .range(from, from + 999);
        if (error) {
            console.error('message index lookup error:', error);
            break;
        }
        refs.push(...data.map(r => ({ c: r.channel_id, m: r.message_id, a: r.has_attachments })));
        if (data.length < 1000) break;
    }
    return refs;
}

async function scanUserRefs(guild, userId, days = 7, deadline = Infinity) {
    const since = Date.now() - days * 24 * 60 * 60 * 1000;
    const me = guild.members.me;
    const channels = [...guild.channels.cache.values()].filter(c => c.isTextBased() && c.viewable && c.permissionsFor(me)?.has(PermissionFlagsBits.ReadMessageHistory));
    const found = [];
    let next = 0;
    const worker = async () => {
        while (next < channels.length && Date.now() < deadline) {
            const channel = channels[next++];
            let before;
            for (let page = 0; page < Math.min(40, Math.ceil(days / 7) * 10) && Date.now() < deadline; page++) {
                const batch = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) }).catch(() => null);
                if (!batch?.size) break;
                for (const m of batch.values()) if (m.author.id === userId && m.createdTimestamp >= since) found.push({ c: channel.id, m: m.id, msg: m });
                const oldest = batch.last();
                if (oldest.createdTimestamp < since) break;
                before = oldest.id;
            }
        }
    };
    await Promise.all(Array.from({ length: 4 }, worker));
    return found;
}

const SCAN_CAP_COVERED_MS = 20000;
const SCAN_CAP_OPEN_MS = 45000;

async function collectUserRefs(guild, userId, days = 7) {
    const indexed = await getIndexedRefs(guild.id, userId);
    const covered = indexed.length > 0 && days <= INDEX_WINDOW_MS / 86400000;
    const deadline = Date.now() + (covered ? SCAN_CAP_COVERED_MS : SCAN_CAP_OPEN_MS);
    const scanned = await scanUserRefs(guild, userId, days, deadline).catch(() => []);
    const byId = new Map(indexed.map(r => [r.m, r]));
    for (const r of scanned) byId.set(r.m, r);
    return [...byId.values()].slice(0, 3000);
}

async function fetchSnapshot(guild, refs, onFound) {
    const found = new Map();
    const byChannel = new Map();
    for (const ref of refs) {
        if (ref.msg) found.set(ref.m, ref.msg);
        else byChannel.set(ref.c, [...(byChannel.get(ref.c) || []), ref.m]);
    }
    const groups = [...byChannel];
    let next = 0;
    const worker = async () => {
        while (next < groups.length) {
            const [channelId, ids] = groups[next++];
            const channel = guild.channels.cache.get(channelId) ?? await guild.channels.fetch(channelId).catch(() => null);
            if (!channel?.isTextBased()) continue;
            const wanted = new Set(ids);
            const ordered = [...wanted].sort((x, y) => (BigInt(x) < BigInt(y) ? -1 : 1));
            for (const id of ordered) {
                if (found.has(id)) continue;
                const batch = await channel.messages.fetch({ after: String(BigInt(id) - 1n), limit: 100 }).catch(() => null);
                if (!batch) continue;
                const hits = [];
                for (const m of batch.values()) if (wanted.has(m.id) && !found.has(m.id)) { found.set(m.id, m); hits.push(m); }
                if (hits.length && onFound) await onFound(channel, hits);
            }
        }
    };
    await Promise.all(Array.from({ length: 5 }, worker));
    const messages = [...found.values()].sort((x, y) => x.createdTimestamp - y.createdTimestamp);
    return { messages, missing: new Set(refs.map(r => r.m)).size - messages.length };
}

function buildBanTranscript(target, infraction, messages, missing) {
    const header = `ban snapshot for ${target.username} (${target.id}) // infraction #${infraction.case_number} // ${messages.length} message(s) recovered, ${missing} unavailable\n---`;
    const lines = messages.map(m => {
        let extras = '';
        if (m.attachments.size > 0) extras += ` [files: ${Array.from(m.attachments.values()).map(describeAttachment).join(', ')}]`;
        if (m.embeds.length > 0) extras += ` [${m.embeds.length} embed(s)]`;
        if (m.stickers.size > 0) extras += ` [stickers: ${m.stickers.map(st => st.name).join(', ')}]`;
        if (m.reference?.messageId) extras += ` [reply to ${m.reference.messageId}]`;
        return `[${m.createdAt.toISOString()}] #${m.channel?.name ?? m.channelId} <${m.id}>: ${messageText(m)}${extras}`;
    });
    return `${header}\n${lines.join('\n')}`;
}

async function deleteSnapshotMessages(guild, messages) {
    const byChannel = new Map();
    for (const m of messages) {
        if (!byChannel.has(m.channelId)) byChannel.set(m.channelId, []);
        byChannel.get(m.channelId).push(m.id);
        suppressedDeletes.add(m.id);
    }
    await Promise.all([...byChannel].map(async ([channelId, ids]) => {
        const channel = guild.channels.cache.get(channelId) ?? await guild.channels.fetch(channelId).catch(() => null);
        if (!channel) return;
        for (let i = 0; i < ids.length; i += 100) {
            const chunk = ids.slice(i, i + 100);
            if (chunk.length === 1) await channel.messages.delete(chunk[0]).catch(err => console.error('ban cleanup delete error:', err.message));
            else await channel.bulkDelete(chunk, true).catch(err => console.error('ban cleanup delete error:', err.message));
        }
    }));
    if (database) {
        for (let i = 0; i < messages.length; i += 200) {
            await database.from('message_index').delete().eq('guild_id', guild.id).in('message_id', messages.slice(i, i + 200).map(m => m.id));
        }
    }
}

const urgentBans = new Map();
const urgentActive = (guildId, userId) => (urgentBans.get(`${guildId}:${userId}`) ?? 0) > Date.now();

async function eraseMessages(channel, ids) {
    let removed = 0;
    for (const id of ids) suppressedDeletes.add(id);
    for (let i = 0; i < ids.length; i += 100) {
        const chunk = ids.slice(i, i + 100);
        if (chunk.length === 1) removed += await channel.messages.delete(chunk[0]).then(() => 1).catch(() => 0);
        else removed += await channel.bulkDelete(chunk, true).then(done => done.size).catch(err => { console.error('urgent delete error:', err.message); return 0; });
    }
    forgetCachedMessages(channel.guild.id, ids);
    return removed;
}

async function urgentPurge(guild, userId, days, banned) {
    let removed = 0;
    await flushIndex();
    const newest = database ? await database.from('message_index').select('channel_id, message_id').eq('guild_id', guild.id).eq('user_id', userId).order('created_at', { ascending: false }).limit(10).then(r => r.data || [], () => []) : [];
    if (!(await banned)) return 0;

    const quick = new Map();
    for (const r of newest) quick.set(r.channel_id, [...(quick.get(r.channel_id) || []), r.message_id]);
    const channelFor = async (id) => guild.channels.cache.get(id) ?? await guild.channels.fetch(id).catch(() => null);
    const counts = await Promise.all([...quick].map(async ([channelId, ids]) => { const channel = await channelFor(channelId); return channel ? eraseMessages(channel, ids) : 0; }));
    removed += counts.reduce((a, b) => a + b, 0);

    const since = Date.now() - days * 24 * 60 * 60 * 1000;
    const me = guild.members.me;
    const state = [...guild.channels.cache.values()]
        .filter(c => c.isTextBased() && c.viewable && c.permissionsFor(me)?.has(PermissionFlagsBits.ReadMessageHistory))
        .map(channel => ({ channel, before: undefined, done: false }));
    for (let page = 0; page < Math.min(40, Math.ceil(days / 7) * 10) && state.some(c => !c.done); page++) {
        const pending = state.filter(c => !c.done);
        let next = 0;
        const worker = async () => {
            while (next < pending.length) {
                const c = pending[next++];
                const batch = await c.channel.messages.fetch({ limit: 100, ...(c.before ? { before: c.before } : {}) }).catch(() => null);
                if (!batch?.size) { c.done = true; continue; }
                const mine = [...batch.values()].filter(m => m.author.id === userId && m.createdTimestamp >= since).map(m => m.id);
                if (mine.length) { const n = await eraseMessages(c.channel, mine); removed += n; }
                const oldest = batch.last();
                if (oldest.createdTimestamp < since) c.done = true; else c.before = oldest.id;
            }
        };
        await Promise.all(Array.from({ length: 8 }, worker));
    }
    return removed;
}

const ARCHIVE_PREFETCH_BYTES = 120 * 1024 * 1024;

function createPrefetcher() {
    const out = new Map();
    const pending = [];
    let budget = ARCHIVE_PREFETCH_BYTES;
    let active = 0;
    const waiting = [];
    const slot = async () => {
        if (active >= 6) await new Promise(resolve => waiting.push(resolve));
        active++;
    };
    const release = () => {
        active--;
        waiting.shift()?.();
    };
    return {
        add(attachments) {
            const mine = [];
            for (const a of attachments) {
                if (a.size > MAX_UPLOAD_BYTES || a.size > budget) continue;
                budget -= a.size;
                const job = (async () => {
                    await slot();
                    try {
                        const res = await fetchAttachment(a.url, { signal: AbortSignal.timeout(30000) });
                        if (res.ok) out.set(a.id, Buffer.from(await res.arrayBuffer()));
                    } catch (err) {
                        console.error('archive prefetch error:', err.message);
                    } finally {
                        release();
                    }
                })();
                pending.push(job);
                mine.push(job);
            }
            return Promise.all(mine);
        },
        done: () => Promise.all(pending).then(() => out)
    };
}

function prefetchAttachments(attachments) {
    const prefetcher = createPrefetcher();
    prefetcher.add(attachments);
    return prefetcher.done();
}

const SEARCH_PAGE = 25;
const SEARCH_PARALLEL = 4;
const DISCORD_EPOCH = 1420070400000;

function searchResultAsMessage(raw, channel, guild) {
    const created = Date.parse(raw.timestamp);
    const attachments = (raw.attachments || []).map(a => ({ id: a.id, name: a.filename, url: a.url, size: a.size, contentType: a.content_type, description: a.description }));
    const stickers = raw.sticker_items || [];
    return {
        id: raw.id,
        channelId: raw.channel_id,
        channel,
        content: raw.content || '',
        createdAt: new Date(created),
        createdTimestamp: created,
        url: `https://discord.com/channels/${guild.id}/${raw.channel_id}/${raw.id}`,
        author: { id: raw.author.id, username: raw.author.username },
        attachments: { size: attachments.length, values: () => attachments },
        embeds: { length: (raw.embeds || []).length },
        stickers: { size: stickers.length, map: (fn) => stickers.map(st => fn({ name: st.name })) },
        reference: raw.message_reference?.message_id ? { messageId: raw.message_reference.message_id } : null,
        delete: () => channel.messages.delete(raw.id)
    };
}

async function searchUserMessages(guild, userId, { sinceMs = 0, channelId, beforeId = null, deadline = Infinity, shouldStop = () => false, onPage }) {
    const authorIds = [].concat(userId);
    const minId = sinceMs ? String(BigInt(Math.max(0, sinceMs - DISCORD_EPOCH)) << 22n) : null;
    const channels = new Map();
    const channelFor = async (id) => {
        if (!channels.has(id)) channels.set(id, guild.channels.cache.get(id) ?? await guild.channels.fetch(id).catch(() => null));
        return channels.get(id);
    };
    let maxId = beforeId;
    let total = 0;
    let waits = 0;
    const requestPage = (offset) => {
        const query = new URLSearchParams({ limit: String(SEARCH_PAGE), sort_by: 'timestamp', sort_order: 'desc', include_nsfw: 'true', offset: String(offset) });
        for (const id of authorIds) query.append('author_id', id);
        if (channelId) query.append('channel_id', channelId);
        if (minId) query.set('min_id', minId);
        if (maxId) query.set('max_id', maxId);
        return client.rest.get(`/guilds/${guild.id}/messages/search`, { query });
    };
    while (Date.now() < deadline && !shouldStop()) {
        let responses;
        try {
            responses = await Promise.all(Array.from({ length: SEARCH_PARALLEL }, (_, i) => requestPage(i * SEARCH_PAGE)));
        } catch (err) {
            return { ok: false, total, error: 'request failed' };
        }
        const notReady = responses.find(res => res?.code === 110000);
        if (notReady) {
            if (++waits > 4) return { ok: false, total, error: 'search index not ready' };
            await new Promise(resolve => setTimeout(resolve, Math.min(5000, Math.max(1000, (notReady.retry_after || 1) * 1000))));
            continue;
        }
        const hits = [...new Map(responses.flatMap(res => (res?.messages || []).flat()).filter(m => authorIds.includes(m?.author?.id)).map(m => [m.id, m])).values()];
        if (!hits.length) break;
        const byChannel = new Map();
        for (const raw of hits) byChannel.set(raw.channel_id, [...(byChannel.get(raw.channel_id) || []), raw]);
        await Promise.all([...byChannel].map(async ([id, list]) => {
            const channel = await channelFor(id);
            if (channel) await onPage(channel, list.map(raw => searchResultAsMessage(raw, channel, guild)));
        }));
        total += hits.length;
        const oldest = hits.reduce((lo, m) => (BigInt(m.id) < BigInt(lo) ? m.id : lo), hits[0].id);
        if (maxId && BigInt(oldest) >= BigInt(maxId)) break;
        maxId = oldest;
    }
    return { ok: true, total };
}

const snowflakeTime = (id) => Number(BigInt(id) >> 22n) + 1420070400000;

async function sweepUserMessages(guild, userId, days, capMs, onFound, firstChannelId) {
    const since = Date.now() - days * 24 * 60 * 60 * 1000;
    const deadline = Date.now() + capMs;
    const me = guild.members.me;
    const channels = [...guild.channels.cache.values()]
        .filter(c => c.isTextBased() && c.viewable && c.permissionsFor(me)?.has(PermissionFlagsBits.ReadMessageHistory) && !(c.lastMessageId && snowflakeTime(c.lastMessageId) < since))
        .sort((x, y) => (BigInt(y.lastMessageId || 0) > BigInt(x.lastMessageId || 0) ? 1 : -1));
    const scan = async (channel) => {
        let before;
        for (let page = 0; page < Math.min(40, Math.ceil(days / 7) * 10) && Date.now() < deadline; page++) {
            const batch = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) }).catch(() => null);
            if (!batch?.size) break;
            const mine = [...batch.values()].filter(m => m.author.id === userId && m.createdTimestamp >= since);
            if (mine.length) await onFound(channel, mine);
            const oldest = batch.last();
            if (oldest.createdTimestamp < since) break;
            before = oldest.id;
        }
    };
    const first = channels.find(c => c.id === firstChannelId);
    if (first) await scan(first);
    const rest = channels.filter(c => c !== first);
    let next = 0;
    const worker = async () => {
        while (next < rest.length && Date.now() < deadline) await scan(rest[next++]);
    };
    await Promise.all(Array.from({ length: 8 }, worker));
}

async function archiveAttachments(guild, messages, pending, target, prefetched) {
    const held = prefetched ? await prefetched : new Map();
    const logChannel = await getLogChannel(guild, 'messages');
    if (!logChannel) return { archived: 0, failed: 0, skipped: [], refs: [], error: 'no log channel' };

    const items = messages.flatMap(m => Array.from(m.attachments.values()).map(a => ({ a, m })));
    const skipped = [];
    const batches = [];
    let current = { items: [], bytes: 0 };
    for (const item of items) {
        if (item.a.size > MAX_UPLOAD_BYTES) { skipped.push(describeAttachment(item.a)); continue; }
        if (current.items.length >= 10 || current.bytes + item.a.size > MAX_UPLOAD_BYTES) {
            batches.push(current);
            current = { items: [], bytes: 0 };
        }
        current.items.push(item);
        current.bytes += item.a.size;
    }
    if (current.items.length) batches.push(current);

    let archived = 0, failed = 0;
    const refs = [];
    for (const [i, batch] of batches.entries()) {
        const files = [];
        const lines = [];
        const entries = [];
        await Promise.all(batch.items.map(async ({ a, m }, idx) => {
            try {
                let bytes = held.get(a.id);
                if (!bytes) {
                    const res = await fetchAttachment(a.url, { signal: AbortSignal.timeout(30000) });
                    if (!res.ok) throw new Error(`HTTP ${res.status}`);
                    bytes = Buffer.from(await res.arrayBuffer());
                }
                held.delete(a.id);
                const spoiler = /^(image|video)\//.test(a.contentType || '') ? 'SPOILER_' : '';
                const fileName = `${spoiler}${m.id}-${safeName(a.name)}`;
                files[idx] = new AttachmentBuilder(bytes, { name: fileName });
                lines[idx] = `${a.name}: ${m.url}`;
                entries[idx] = { name: fileName, line: `[${String(a.name).replace(/[\[\]]/g, '\\$&')}](${m.url})`, media: /^(image|video)\//.test(a.contentType || '') };
            } catch (err) {
                console.error('archive download error:', err.message);
                failed++;
            }
        }));
        const ready = files.filter(Boolean);
        if (!ready.length) continue;
        const shown = entries.filter(Boolean);
        let sent = null;
        if (USE_CONTAINERS) {
            await loadPictureEmojis();
            const card = new ContainerBuilder().addTextDisplayComponents(textBlock(eventTitle('archive', `Ban Archive: Infraction #${pending.case_number}`))).addSeparatorComponents(divider());
            containerHeader(card, `> User: ${cardUser(target)}\n> Batch: ${i + 1}/${batches.length}\n> Attachments: ${ready.length} (${formatSize(batch.bytes)})`, target.displayAvatarURL?.() || okiteIcon());
            card.addSeparatorComponents(divider()).addTextDisplayComponents(textBlock(`Files\n${clip(shown.map(e => e.line).join('\n'), 1500)}`));
            const gallery = shown.filter(e => e.media);
            const others = shown.filter(e => !e.media);
            if (gallery.length) card.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(...gallery.map(e => new MediaGalleryItemBuilder().setURL(`attachment://${e.name}`).setSpoiler(true))));
            if (others.length) card.addFileComponents(...others.map(e => new FileBuilder().setURL(`attachment://${e.name}`)));
            card.addSeparatorComponents(divider()).addTextDisplayComponents(textBlock(`-# <t:${Math.floor(Date.now() / 1000)}:f>`));
            sent = await logChannel.send({ flags: V2_FLAG, components: [card], files: ready, allowedMentions: { parse: [] } }).catch(err => { console.error('archive card error:', err.message); return null; });
        }
        if (!sent) sent = await logChannel.send({
            content: clip(`infraction #${pending.case_number} archive for ${target.username} (batch ${i + 1}/${batches.length})\n${lines.filter(Boolean).join('\n')}`, 1900),
            files: ready,
            allowedMentions: { parse: [] }
        }).catch(err => { console.error('archive post error:', err.message); return null; });
        if (sent) { archived += ready.length; refs.push(`msg:${sent.channelId}:${sent.id}`); }
        else failed += ready.length;
    }
    return { archived, failed, skipped, refs };
}

async function postArchiveCard({ guild, logChannel, modPing, target, infraction, moderatorId, messages, missing, deleteFailures, cleanup, deleteAfter, attachments, totalBytes, transcriptName, transcriptText, prefetched, banLog }) {
    const transcriptBytes = Buffer.byteLength(transcriptText);
    if (attachments.length > 9 || totalBytes + transcriptBytes > MAX_UPLOAD_BYTES) {
        console.warn(`combined archive skipped for #${infraction.case_number}: ${attachments.length} attachment(s), ${totalBytes + transcriptBytes} bytes (limit 9 files / ${MAX_UPLOAD_BYTES} bytes)`);
        return false;
    }
    const held = cleanup ? await prefetched : null;
    const missed = cleanup ? attachments.filter(a => !held?.has(a.id)).length : 0;
    if (missed) {
        console.warn(`combined archive skipped for #${infraction.case_number}: ${missed} attachment(s) failed prefetch`);
        return false;
    }
    await loadPictureEmojis();
    const deadline = Math.floor(Date.now() / 1000 + BAN_PROMPT_HOURS * 3600);
    const files = attachments.map(a => ({
        id: a.id, name: `SPOILER_${a.id}-${safeName(a.name)}`, image: /^(image|video)\//.test(a.contentType || '')
    }));
    const archive = {
        title: eventTitle('transcript', `Ban Transcript: Infraction #${infraction.case_number}`),
        avatar: target.displayAvatarURL?.({ size: 256 }) || okiteIcon(),
        facts: `> User: ${cardUser(target)}\n> Messages recovered: ${messages.length}\n> Unavailable: ${missing}${deleteFailures ? `\n> Not deleted: ${deleteFailures}` : ''}`,
        transcript: transcriptName, files, cleanup, deadline, logRef: await banLogRef(banLog),
        heading: eventTitle('archive', `Attachments: ${files.length} file${files.length === 1 ? '' : 's'} (${formatSize(totalBytes)})`),
        retainOriginals: !cleanup && !deleteAfter
    };
    const { data: pending, error } = await database.from('pending_bans').insert({
        guild_id: guild.id, case_number: infraction.case_number, target_user_id: target.id, moderator_id: moderatorId || null,
        refs: [{ archive }, ...messages.map(m => ({ c: m.channelId, m: m.id }))],
        delete_after: !cleanup && deleteAfter, deadline: new Date(deadline * 1000).toISOString()
    }).select().single();
    if (error) { console.error('archive prompt insert error:', error.message); return false; }
    const uploads = [new AttachmentBuilder(Buffer.from(transcriptText), { name: transcriptName })];
    if (cleanup) {
        for (const f of files) uploads.push(new AttachmentBuilder(held.get(f.id), { name: f.name }));
    }
    const preview = cleanup ? files : files.map((f, i) => ({ ...f, url: attachments[i].url }));
    let sent;
    try {
        const card = archiveCard({ ...archive, files: preview }, pending.id);
        sent = await logChannel.send({ flags: V2_FLAG, components: [...modPing.components, card], files: uploads, allowedMentions: modPing.mentions });
    } catch (err) {
        await database.from('pending_bans').delete().eq('id', pending.id);
        console.error('combined archive send error:', err.message);
        return false;
    }
    const saved = await database.from('pending_bans').update({ prompt_channel_id: sent.channelId, prompt_message_id: sent.id }).eq('id', pending.id);
    if (saved.error) throw saved.error;
    return true;
}

async function finishArchiveCard(guild, pending, save, by) {
    const [{ archive }, ...refs] = pending.refs;
    const channel = guild.channels.cache.get(pending.prompt_channel_id) ?? await guild.channels.fetch(pending.prompt_channel_id);
    const message = await channel.messages.fetch(pending.prompt_message_id);
    const uploads = [];
    let messages = [];
    if (pending.delete_after || (save && !archive.cleanup)) ({ messages } = await fetchSnapshot(guild, refs));
    if (save && !archive.cleanup) {
        const originals = messages.flatMap(m => [...m.attachments.values()]).filter(a => archive.files.some(f => f.id === a.id));
        const held = await prefetchAttachments(originals);
        for (const f of archive.files) {
            if (!held.has(f.id)) throw new Error('archive download failed');
            uploads.push(new AttachmentBuilder(held.get(f.id), { name: f.name }));
        }
    }
    const decision = save ? 'archived' : 'erased';
    const label = !archive.cleanup && !save
        ? (by ? `evidence not saved. (infraction #${pending.case_number}), decided by <@${by.id}>` : `no answer within ${BAN_PROMPT_HOURS}h, evidence not saved.`)
        : by ? `Attachments ${decision} by <@${by.id}> (@${plainText(by.username)})` : `Attachments erased after ${BAN_PROMPT_HOURS} hours`;
    await message.edit(archiveEdit(message, archive, { keep: save, label }, uploads));
    if (save) {
        const { data: row } = await database.from('infractions').select('evidence_urls').eq('guild_id', guild.id).eq('case_number', pending.case_number).maybeSingle();
        const ref = `msg:${message.channelId}:${message.id}`;
        const result = await database.from('infractions').update({ evidence_urls: [...new Set([...(row?.evidence_urls || []), ref])] }).eq('guild_id', guild.id).eq('case_number', pending.case_number);
        if (result.error) console.error('archive evidence link error:', result.error.message);
    }
    await database.from('pending_bans').update({ status: 'done', refs: [] }).eq('id', pending.id);
    const [, channelId, messageId] = archive.logRef.split(':');
    await updateBanLog(guild, channelId, messageId, decision);
    if (pending.delete_after) await deleteSnapshotMessages(guild, messages);
    return label;
}

async function editBanPrompt(guild, pending, content) {
    if (!pending.prompt_channel_id || !pending.prompt_message_id) return;
    const channel = guild.channels.cache.get(pending.prompt_channel_id);
    const message = await channel?.messages.fetch(pending.prompt_message_id).catch(() => null);
    if (!message) return;
    const ping = archivePromptPing(message);
    const first = message.components?.find(c => c.type === ComponentType.Container);
    if (first?.type === ComponentType.Container) {
        const container = new ContainerBuilder({ ...first.toJSON(), components: first.toJSON().components.filter(c => c.type !== ComponentType.ActionRow) });
        container.addSeparatorComponents(divider()).addTextDisplayComponents(textBlock(content));
        await message.edit({ flags: V2_FLAG, components: [...ping.components, container], allowedMentions: ping.allowedMentions }).catch(err => console.error('ban prompt edit error:', err.message));
        return;
    }
    await message.edit({ content: ping.content + content, components: [], allowedMentions: ping.allowedMentions }).catch(() => null);
}

async function finalizeBan(guild, pending, { save, by, logChannelId, logMessageId }) {
    if (pending.refs[0]?.archive) {
        try {
            return await finishArchiveCard(guild, pending, save, by);
        } catch (err) {
            await database.from('pending_bans').update({ status: 'awaiting' }).eq('id', pending.id).eq('status', 'processing');
            throw err;
        }
    }
    const target = await client.users.fetch(pending.target_user_id).catch(() => ({ id: pending.target_user_id, username: pending.target_user_id }));
    const { messages } = await fetchSnapshot(guild, pending.refs);

    let summary = save ? '' : (by ? 'evidence not saved.' : `no answer within ${BAN_PROMPT_HOURS}h, evidence not saved.`);
    const fields = [
        { name: by ? 'moderator' : 'decided', value: by ? who(by) : 'timed out', inline: true },
        { name: 'user', value: who(target), inline: true }
    ];

    let decision = 'erased';
    if (save) {
        const result = await archiveAttachments(guild, messages, pending, target);
        decision = result.archived ? 'archived' : null;
        if (result.refs.length) {
            const { data: row } = await database.from('infractions').select('evidence_urls').eq('guild_id', pending.guild_id).eq('case_number', pending.case_number).maybeSingle();
            await database.from('infractions').update({ evidence_urls: [...(row?.evidence_urls || []), ...result.refs] }).eq('guild_id', pending.guild_id).eq('case_number', pending.case_number);
        }
        summary = `archived ${result.archived} file(s) in the log channel${result.failed ? `, ${result.failed} failed` : ''}${result.skipped.length ? `, ${result.skipped.length} too large to re-upload` : ''}.`;
        fields.push({ name: 'archived / failed', value: `${result.archived} / ${result.failed}`, inline: true });
        if (result.skipped.length) fields.push({ name: 'too large (not archived)', value: clip(result.skipped.join('\n')) });
    }

    if (pending.delete_after) {
        await deleteSnapshotMessages(guild, messages);
        summary += ` ${messages.length} message(s) deleted.`;
    }

    await database.from('pending_bans').update({ status: 'done' }).eq('id', pending.id);
    if (by && decision) await updateBanLog(guild, logChannelId, logMessageId, decision);
    await editBanPrompt(guild, pending, `${summary} (infraction #${pending.case_number})${by ? `, decided by <@${by.id}>` : ''}`);
    await sendLog(guild, {
        title: `infraction #${pending.case_number}: ${save ? 'attachments archived' : 'attachments not saved'}`,
        kind: 'messages',
        color: save ? COLORS.good : COLORS.muted,
        description: summary,
        fields
    });
    return summary;
}

async function claimPendingBan(id) {
    const { data } = await database.from('pending_bans').update({ status: 'processing' }).eq('id', id).eq('status', 'awaiting').select().maybeSingle();
    return data || null;
}

async function sweepPendingBans() {
    if (!database) return;
    const { data, error } = await database.from('pending_bans').select('id').eq('status', 'awaiting').lt('deadline', new Date().toISOString());
    if (error) return console.error('pending ban sweep error:', error.message);
    for (const { id } of data) {
        const pending = await claimPendingBan(id);
        const guild = pending && client.guilds.cache.get(pending.guild_id);
        if (!guild) continue;
        await finalizeBan(guild, pending, { save: false, by: null }).catch(err => console.error('pending ban timeout error:', err));
    }
}

const NO_LOG_NOTE = 'no log channel set; skipped transcript + deletion.';
const NO_LOGS_NOTE = 'message-logs and ban-cleanup off; skipped transcript + deletion.';
const NO_LOG_CHOICE = (days) => `no log channel set; purge their messages? (${days}d)`;
const NO_LOGS_CHOICE = (days) => `message-logs and ban-cleanup off; purge their messages? (${days}d)`;

const noLogButtons = (userId, caseNumber) => new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`nolog_keep:${userId}:${caseNumber}`).setLabel('Leave').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`nolog_delete:${userId}:${caseNumber}`).setLabel('Purge').setStyle(ButtonStyle.Danger)
);

async function runBanSnapshot({ guild, target, infraction, banLog, moderatorId, deleteAfter, notify, channelId }) {
    const settings = await getAutoPurge(guild.id);
    const cleanup = settings.banCleanup && deleteAfter;
    const days = cleanup ? settings.banCleanupDays : 7;
    if (!settings.messageLogs && !cleanup) {
        notify?.(NO_LOGS_NOTE);
        return;
    }
    const logChannel = await getLogChannel(guild, 'messages');
    if (!logChannel) {
        console.warn(`ban snapshot skipped for infraction #${infraction.case_number}: no log channel in ${guild.id}`);
        notify?.(NO_LOG_NOTE);
        return;
    }
    const modRoleId = (await getExtras(guild.id)).modRoleId;
    const modPing = modRoleId ? { components: [textBlock(`<@&${modRoleId}>`)], content: { content: `<@&${modRoleId}>` }, mentions: { parse: [], roles: [modRoleId] } } : { components: [], content: {}, mentions: { parse: [] } };
    const mePerms = logChannel.permissionsFor?.(guild.members.me);
    const canPost = !!mePerms?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.AttachFiles]);
    const streaming = cleanup && canPost;
    const transcriptLog = {
        title: `ban transcript: infraction #${infraction.case_number}`,
        kind: 'messages',
        color: COLORS.danger
    };
    const noMessages = async () => {
        await sendLog(guild, {
            ...transcriptLog,
            fields: [
                { name: 'user', value: who(target), inline: true },
                { name: 'messages recovered', value: '0', inline: true },
                { name: 'lookback', value: `${days} ${days === 1 ? 'day' : 'days'}`, inline: true }
            ]
        });
        notify?.(`no transcript: no messages from **${target.username}** were found in the last ${days} days.`);
    };

    let messages;
    let missing = 0;
    let prefetched = null;
    let deleted = false;
    let deleteFailures = 0;
    if (streaming) {
        const prefetcher = createPrefetcher();
        const seen = new Set();
        const collected = [];
        const removal = { deleted: 0, errors: 0, cancelled: false };
        const take = async (channel, found) => {
            const fresh = found.filter(m => !seen.has(m.id));
            if (!fresh.length) return;
            const downloads = [];
            fresh.forEach(m => { seen.add(m.id); collected.push(m); downloads.push(prefetcher.add(m.attachments.values())); });
            await Promise.race([Promise.all(downloads), new Promise(resolve => setTimeout(resolve, 10000))]);
            await deleteUserMessages(channel, fresh, removal);
        };
        const startedAt = Date.now();
        let quickCount = 0;
        const handleIndexed = async (refs, cache) => {
            if (!refs.length) return;
            const quick = refs.filter(r => !r.a && cache.has(r.m));
            const slow = refs.filter(r => r.a || !cache.has(r.m));
            quickCount += quick.length;
            const quickByChannel = new Map();
            for (const r of quick) quickByChannel.set(r.c, [...(quickByChannel.get(r.c) || []), r.m]);
            const lanes = [...quickByChannel].map(async ([quickChannelId, ids]) => {
                const channel = guild.channels.cache.get(quickChannelId) ?? await guild.channels.fetch(quickChannelId).catch(() => null);
                if (!channel) return;
                ids.forEach(id => seen.add(id));
                collected.push(...ids.map(id => cachedAsMessage(cache.get(id), guild)));
                await eraseMessages(channel, ids);
            });
            if (slow.length) lanes.push(fetchSnapshot(guild, slow, take).then((snap) => { missing += snap.missing; }));
            await Promise.all(lanes);
        };
        const searchStarted = Date.now();
        const searchWindow = { sinceMs: Date.now() - days * 24 * 60 * 60 * 1000, deadline: Date.now() + 60000, onPage: take };
        let searched = { ok: false, total: 0 };
        if (channelId) searched = await searchUserMessages(guild, target.id, { ...searchWindow, channelId });
        if (searched.ok || !channelId) {
            const rest = await searchUserMessages(guild, target.id, searchWindow);
            searched = { ok: rest.ok, total: searched.total + rest.total, error: rest.error };
        }
        const searchDone = Date.now();
        const indexed = await getIndexedRefs(guild.id, target.id);
        const indexedAt = Date.now();
        const indexOnly = indexed.filter(r => !seen.has(r.m)).length;
        if (indexed.length) {
            const cache = await lookupCachedMessages(guild.id, indexed.map(r => r.m));
            const pendingRefs = searched.ok ? indexed.filter(r => !seen.has(r.m)) : indexed;
            await handleIndexed(pendingRefs.filter(r => r.c === channelId), cache);
            await handleIndexed(pendingRefs.filter(r => r.c !== channelId), cache);
        }
        if (!searched.ok) {
            const covered = indexed.length > 0 && days <= INDEX_WINDOW_MS / 86400000;
            await sweepUserMessages(guild, target.id, days, covered ? SCAN_CAP_COVERED_MS : SCAN_CAP_OPEN_MS, take, channelId);
        }
        let leftBehind = 0;
        const commandChannel = channelId ? (guild.channels.cache.get(channelId) ?? await guild.channels.fetch(channelId).catch(() => null)) : null;
        const latest = commandChannel ? await commandChannel.messages.fetch({ limit: 100 }).catch(() => null) : null;
        const leftover = latest ? [...latest.values()].filter(m => m.author.id === target.id) : [];
        if (leftover.length) {
            leftBehind = leftover.length;
            const unseen = leftover.filter(m => !seen.has(m.id));
            if (unseen.length) await take(commandChannel, unseen);
            const retry = leftover.filter(m => seen.has(m.id) && !unseen.includes(m));
            if (retry.length) await deleteUserMessages(commandChannel, retry, removal);
        }
        console.log(`ban cleanup #${infraction.case_number}: search ${searched.ok ? `${searched.total} found in ${searchDone - searchStarted}ms` : `failed (${searched.error}), swept instead`}, index check ${indexedAt - searchDone}ms (${indexed.length} refs, ${indexOnly} found only there, ${quickCount} deleted without fetching), rescan of the command channel found ${leftBehind} left, all done at ${Date.now() - startedAt}ms, ${collected.length} messages total`);
        forgetCachedMessagesBy(guild.id, target.id);
        if (database) await database.from('message_index').delete().eq('guild_id', guild.id).eq('user_id', target.id);
        deleteFailures = removal.errors;
        messages = collected.sort((x, y) => x.createdTimestamp - y.createdTimestamp);
        prefetched = prefetcher.done();
        deleted = true;
        if (!messages.length) return noMessages();
    } else {
        const refs = await collectUserRefs(guild, target.id, days);
        if (!refs.length) return noMessages();
        const snap = await fetchSnapshot(guild, refs);
        messages = snap.messages;
        missing = snap.missing;
    }
    const attachments = messages.flatMap(m => Array.from(m.attachments.values()));
    const totalBytes = attachments.reduce((n, a) => n + a.size, 0);
    if (!streaming && cleanup && attachments.length) prefetched = prefetchAttachments(attachments);

    const transcriptName = `ban-${infraction.case_number}-${target.id}.txt`;
    const transcriptText = buildBanTranscript(target, infraction, messages, missing);
    if (USE_CONTAINERS && attachments.length && await postArchiveCard({
        guild, logChannel, modPing, target, infraction, moderatorId, messages, missing, deleteFailures, cleanup,
        deleteAfter, attachments, totalBytes, transcriptName, transcriptText, prefetched, banLog
    })) {
        if (cleanup && !deleted) await deleteSnapshotMessages(guild, messages);
        notify?.(`transcript posted in the log channel: ${messages.length} message${messages.length === 1 ? '' : 's'} recovered${missing ? `, ${missing} unavailable` : ''}.`);
        return;
    }
    const transcriptEntry = {
        ...transcriptLog,
        fields: [
            { name: 'user', value: who(target), inline: true },
            { name: 'messages recovered', value: String(messages.length), inline: true },
            { name: 'unavailable', value: String(missing), inline: true },
            { name: 'attachments', value: attachments.length ? `${attachments.length} (${formatSize(totalBytes)})` : 'none', inline: true },
            { name: 'not deleted', value: deleteFailures ? `${deleteFailures} (okite may lack Manage Messages in those channels)` : '' }
        ],
        file: { name: transcriptName, content: transcriptText }
    };
    const postTranscript = async () => {
        for (let attempt = 0; attempt < 3; attempt++) {
            if (await sendLog(guild, transcriptEntry)) return true;
            await new Promise(resolve => setTimeout(resolve, 1000 * (attempt + 1)));
        }
        return false;
    };
    const logged = await postTranscript();
    if (!logged) {
        if (deleted) {
            const rescue = [new AttachmentBuilder(Buffer.from(transcriptText, 'utf8'), { name: transcriptName })];
            console.error(`ban transcript for infraction #${infraction.case_number} could not be posted after deleting messages`);
            notify?.('their messages were deleted, but the transcript could not be posted to the log channel after 3 tries. it is attached here, so save it.', rescue);
        } else {
            notify?.('transcript upload failed. messages retained.');
        }
        return;
    }
    notify?.(`transcript posted in the log channel: ${messages.length} message${messages.length === 1 ? '' : 's'} recovered${missing ? `, ${missing} unavailable` : ''}.`);
    if (messages.length === 0) return;

    if (cleanup) {
        let archiveNote = '';
        let archivedFiles = 0;
        if (!deleted) await deleteSnapshotMessages(guild, messages);
        if (attachments.length) {
            const result = await archiveAttachments(guild, messages, { case_number: infraction.case_number }, target, prefetched);
            if (result.refs.length) {
                const { data: row } = await database.from('infractions').select('evidence_urls').eq('guild_id', guild.id).eq('case_number', infraction.case_number).maybeSingle();
                await database.from('infractions').update({ evidence_urls: [...(row?.evidence_urls || []), ...result.refs] }).eq('guild_id', guild.id).eq('case_number', infraction.case_number);
            }
            archivedFiles = result.archived;
            if (!archivedFiles) {
                await sendLog(guild, { title: `attachments not archived: infraction #${infraction.case_number}`, kind: 'messages', color: COLORS.muted, description: `${attachments.length} attachment${attachments.length === 1 ? '' : 's'} from ${target.username} could not be copied before their messages were deleted${result.error ? ` (${result.error})` : ''}. the file names are in the transcript.` });
            }
            archiveNote = `, ${result.archived} file${result.archived === 1 ? '' : 's'} archived${result.failed ? `, ${result.failed} failed` : ''}${result.skipped.length ? `, ${result.skipped.length} too large to re-upload` : ''}`;
        }
        if (archivedFiles) {
            const logRef = await banLogRef(banLog);
            const facts = [`> **Infraction:** \`#${infraction.case_number}\``, `> **User:** ${target.username} (<@${target.id}>)`, `> **Archived:** ${archivedFiles} file${archivedFiles === 1 ? '' : 's'} (${formatSize(totalBytes)})`, `> **Chat:** their messages were deleted`].join('\n');
            const files = clip(attachments.map(describeAttachment).join('\n'), 1200);
            const warning = archiveWarning();
            const decide = new ActionRowBuilder().addComponents(
                new ButtonBuilder().setCustomId(`ban_keep:${infraction.case_number}${logRef}`).setLabel('Archive').setStyle(ButtonStyle.Primary),
                new ButtonBuilder().setCustomId(`ban_remove:${infraction.case_number}${logRef}`).setLabel('Erase').setStyle(ButtonStyle.Danger)
            );
            const avatar = target.displayAvatarURL?.();
            let prompt = null;
            if (USE_CONTAINERS) {
                const container = new ContainerBuilder().addTextDisplayComponents(textBlock(eventTitle('archive', `Attachments Archived: Infraction #${infraction.case_number}`))).addSeparatorComponents(divider());
                containerHeader(container, `> User: ${cardUser(target)}\n> Archived: ${archivedFiles} file${archivedFiles === 1 ? '' : 's'} (${formatSize(totalBytes)})\n> Messages: deleted`, avatar || okiteIcon());
                container.addSeparatorComponents(divider()).addTextDisplayComponents(textBlock(`Files\n${codeBlock(files, '', false)}`));
                container.addSeparatorComponents(divider()).addTextDisplayComponents(textBlock(warning));
                container.addSeparatorComponents(divider()).addTextDisplayComponents(textBlock(`-# <t:${Math.floor(Date.now() / 1000)}:f>`)).addActionRowComponents(decide);
                prompt = await logChannel.send({ flags: V2_FLAG, components: [...modPing.components, container], allowedMentions: modPing.mentions }).catch(err => { console.error('archive prompt container error:', err.message); return null; });
            }
            if (!prompt) {
                const embed = new EmbedBuilder().setColor(COLORS.danger).setTitle(`Attachments archived from ${target.username}`).setDescription([facts, `**Files**\n${files}`, warning].join('\n\n')).setTimestamp();
                if (avatar) embed.setThumbnail(avatar);
                await logChannel.send({ ...modPing.content, embeds: [embed], components: [decide], allowedMentions: modPing.mentions }).catch(err => console.error('archive prompt error:', err.message));
            }
        }
        notify?.(`cleaned up: ${messages.length} message${messages.length === 1 ? '' : 's'} deleted from chat${archiveNote}. the transcript is in the log channel.`);
        return;
    }

    if (attachments.length === 0) {
        if (deleteAfter) await deleteSnapshotMessages(guild, messages);
        return;
    }

    const promptFacts = [`> **Infraction:** \`#${infraction.case_number}\``, `> **User:** ${target.username} (<@${target.id}>)`, `> **Attachments:** ${attachments.length} (${formatSize(totalBytes)})`, `> **Transcript:** already logged`, `> **Copied so far:** nothing`, `> **Validity:** ${BAN_PROMPT_HOURS}h`].join('\n');
    const promptFiles = clip(attachments.map(describeAttachment).join('\n'), 1200);
    const promptWarning = () => archiveWarning(unixTs(pending.deadline), !deleteAfter);
    const avatar = target.displayAvatarURL?.();
    const promptEmbed = () => {
        const embed = new EmbedBuilder()
            .setColor(COLORS.danger)
            .setTitle(`Save attachments from ${target.username}?`)
            .setDescription([promptFacts, `**Files**\n${promptFiles}`, promptWarning()].join('\n\n'))
            .setTimestamp();
        if (avatar) embed.setThumbnail(avatar);
        return embed;
    };
    const promptContainer = () => {
        const container = new ContainerBuilder().addTextDisplayComponents(textBlock(eventTitle('archive', `Save Attachments: Infraction #${infraction.case_number}`))).addSeparatorComponents(divider());
        containerHeader(container, `> User: ${cardUser(target)}\n> Attachments: ${attachments.length} (${formatSize(totalBytes)})\n> Transcript: logged\n> Copied: none`, avatar || okiteIcon());
        container.addSeparatorComponents(divider()).addTextDisplayComponents(textBlock(`Files\n${codeBlock(promptFiles, '', false)}`));
        container.addSeparatorComponents(divider()).addTextDisplayComponents(textBlock(promptWarning()), textBlock('Archive attachments?'));
        return container;
    };

    const { data: pending, error } = await database.from('pending_bans').insert({
        guild_id: guild.id,
        case_number: infraction.case_number,
        target_user_id: target.id,
        moderator_id: moderatorId || null,
        refs: messages.map(m => ({ c: m.channelId, m: m.id })),
        delete_after: deleteAfter,
        deadline: new Date(Date.now() + BAN_PROMPT_HOURS * 3600 * 1000).toISOString()
    }).select().single();
    if (error) {
        console.error('pending ban insert error:', error);
        notify?.('failed to record pending ban; messages left untouched.');
        return;
    }

    const logRef = await banLogRef(banLog);
    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`ban_save:${pending.id}${logRef}`).setLabel('Archive').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId(`ban_skip:${pending.id}${logRef}`).setLabel('Erase').setStyle(ButtonStyle.Danger)
    );
    let sent = USE_CONTAINERS
        ? await logChannel.send({ flags: V2_FLAG, components: [...modPing.components, promptContainer().addActionRowComponents(row)], allowedMentions: modPing.mentions }).catch(err => { console.error('ban prompt container error:', err.message); return null; })
        : null;
    if (!sent) sent = await logChannel.send({ ...modPing.content, embeds: [promptEmbed()], components: [row], allowedMentions: modPing.mentions });
    await database.from('pending_bans').update({ prompt_channel_id: sent.channelId, prompt_message_id: sent.id }).eq('id', pending.id);
}

restoreSpool();
setInterval(flushAll, 3000).unref();

process.on('unhandledRejection', (reason) => console.error('unhandled rejection:', reason));
process.on('uncaughtException', (err) => console.error('uncaught exception:', err));
client.on(Events.Error, (err) => console.error('client error:', err.message));
client.on(Events.ShardError, (err, id) => console.error(`shard ${id} error:`, err.message));
client.on(Events.ShardDisconnect, (event, id) => console.warn(`shard ${id} disconnected (code ${event.code})`));
client.on(Events.ShardReconnecting, (id) => console.warn(`shard ${id} reconnecting`));
client.on(Events.ShardResume, (id, replayed) => console.log(`shard ${id} resumed, ${replayed} events replayed`));

process.on('exit', () => { if (heartbeatEnabled) { lastSeenLocal = Date.now(); saveStateNow(); } spoolSync(); });
let shuttingDown = false;
for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, async () => {
        if (shuttingDown) return;
        shuttingDown = true;
        await Promise.race([Promise.all([flushAll(), flushActiveUserPurges(), heartbeatEnabled ? saveSnapshots() : null, heartbeatEnabled ? saveLastSeen() : null]).catch(() => null), new Promise(r => setTimeout(r, 8000))]);
        saveStateNow();
        process.exit(0);
    });
}
setInterval(() => pruneIndex().catch(err => console.error('prune error:', err.message)), 60 * 60 * 1000).unref();
setInterval(() => sweepPendingBans().catch(err => console.error(err)), 60 * 1000).unref();
setInterval(() => sweepRemovedGuilds().catch(err => console.error('removed guild sweep error:', err.message)), 60 * 60 * 1000).unref();
setInterval(() => sweepTimedPunishments().catch(err => console.error('timed punishment sweep error:', err)), 60 * 1000).unref();

async function resolveEvidence(guild, entries) {
    const links = [];
    for (const entry of entries || []) {
        if (entry.startsWith('msg:')) {
            const [, channelId, messageId] = entry.split(':');
            const channel = guild.channels.cache.get(channelId);
            const message = await channel?.messages.fetch(messageId).catch(() => null);
            if (!message) { links.push(`${entry} (archive message deleted)`); continue; }
            if (isV2Message(message)) links.push(`[archive](${message.url})`);
            else message.attachments.forEach(a => links.push(`[${a.name}](${a.url})`));
        } else {
            links.push(entry);
        }
    }
    return links;
}

const pendingDeleteAudits = new Map();
const seenDeleteAudits = new Map();
async function findMessageDeleter(guild, authorId, channelId) {
    if (!pendingDeleteAudits.has(guild.id)) {
        const pending = new Promise(resolve => setTimeout(resolve, 1200))
            .then(async () => {
                const logs = await guild.fetchAuditLogs({ type: AuditLogEvent.MessageDelete, limit: 10 });
                const fetchedAt = Date.now();
                let seen = seenDeleteAudits.get(guild.id);
                if (!seen) { seen = new Map(); seenDeleteAudits.set(guild.id, seen); }
                const changed = [];
                for (const entry of logs.entries.values()) {
                    const count = entry.extra?.count ?? 1;
                    const prev = seen.get(entry.id);
                    const fresh = prev === undefined
                        ? Math.abs(fetchedAt - entry.createdTimestamp) < 15000
                        : count > prev;
                    seen.delete(entry.id);
                    seen.set(entry.id, count);
                    if (fresh) changed.push(entry);
                }
                while (seen.size > 100) seen.delete(seen.keys().next().value);
                return changed;
            })
            .finally(() => pendingDeleteAudits.delete(guild.id));
        pendingDeleteAudits.set(guild.id, pending);
    }
    try {
        const changed = await pendingDeleteAudits.get(guild.id);
        const entry = changed.find(e => e.target?.id === authorId
            && (!e.extra?.channel || e.extra.channel.id === channelId));
        return entry ? { kind: 'mod', executor: entry.executor } : { kind: 'unmatched' };
    } catch {
        return { kind: 'unknown' };
    }
}

async function findExecutor(guild, type, targetId, { limit = 5, changeKey = null, maxAgeMs = 10000 } = {}) {
    try {
        const logs = await guild.fetchAuditLogs({ type, limit });
        const entry = logs.entries.find(e => e.target?.id === targetId
            && Date.now() - e.createdTimestamp < maxAgeMs
            && (!changeKey || e.changes?.some(c => c.key === changeKey)));
        return entry ? { executor: entry.executor, reason: entry.reason, changes: entry.changes, createdTimestamp: entry.createdTimestamp } : null;
    } catch {
        return null;
    }
}

function plainText(text) {
    const keep = /<(?:@[!&]?\d+|#\d+|t:\d+(?::[tTdDfFR])?|a?:\w+:\d+)>/g;
    const escape = (part) => part
        .replace(/[\\*_~|`>#\[\]()]/g, '\\$&')
        .replace(/^(\s*)([-+])(\s)/gm, '$1\\$2$3')
        .replace(/^(\s*)(\d+)\.(\s)/gm, '$1$2\\.$3')
        .replace(/(https?):\/\//gi, '$1:\u200b//');
    const input = String(text);
    let out = '';
    let last = 0;
    for (const m of input.matchAll(keep)) {
        out += escape(input.slice(last, m.index)) + m[0];
        last = m.index + m[0].length;
    }
    return out + escape(input.slice(last));
}

const PURGE_PREVIEW_CHARS = Math.min(Number(process.env.PURGE_PREVIEW_CHARS) || 2600, 3000);
function purgePreview(messages, limit = PURGE_PREVIEW_CHARS, zone) {
    const blocks = [];
    let used = 0;
    for (const m of messages) {
        const files = m.attachments?.size ? ` \\[+${m.attachments.size} file${m.attachments.size > 1 ? 's' : ''}\\]` : '';
        const [first, ...more] = String(messageText(m) || '').replace(/\s+$/, '').split('\n');
        let block = `[\`${clockText(m.createdAt, zone)}\`] **${plainText(m.author.username)}**: ${plainText(first) || (more.length ? '' : '*(no text)*')}${more.map(l => `\n\u00A0\u00A0\u00A0\u00A0${plainText(l)}`).join('')}${files}`;
        if (used + block.length + 1 > limit - 40 && blocks.length) break;
        if (!blocks.length) block = cut(block, limit - 40);
        blocks.push(block);
        used += block.length + 1;
    }
    if (blocks.length < messages.length) blocks.push(`… and ${messages.length - blocks.length} more in the transcript`);
    return blocks.join('\n');
}

function mentionList(ids, max = 25) {
    const lines = ids.slice(0, max).map(id => `\\- <@${id}>`);
    if (ids.length > max) lines.push(`+${ids.length - max} more`);
    return lines.join('\n');
}

const scopedPurge = require('./scoped-purge');

async function executePurge(interaction, toDelete, { label, detailFields = [], scoped, rangeFilter, commandMessage = null }) {
    const user = interaction.user;
    const toDeleteIds = toDelete.map(m => m.id);
    const authors = [...new Set(toDelete.map(m => m.author.id))];

    const groups = new Map();
    if (scoped || toDelete.length > 200) {
        if (scoped) for (const m of toDelete) {
            if (!groups.has(m.channelId)) groups.set(m.channelId, []);
            groups.get(m.channelId).push(m);
        }
        const prompt = await interaction.editReply({
            content: scoped ? scopedPurge.preview(scoped, toDelete.length, groups.size) : scopedPurge.rangePreview(toDelete, rangeFilter),
            allowedMentions: { parse: [] },
            components: [new ActionRowBuilder().addComponents(
                new ButtonBuilder().setCustomId('purge_confirm').setLabel('Purge').setStyle(ButtonStyle.Danger),
                new ButtonBuilder().setCustomId('purge_cancel').setLabel('Cancel').setStyle(ButtonStyle.Secondary)
            )]
        });
        const decision = await scopedPurge.confirm(interaction, prompt, 'purge_confirm', scoped || toDelete.length > 1000 ? 60000 : 30000);
        const finish = content => decision?.component ? decision.component.update({ content, components: [] }) : interaction.editReply({ content, components: [] });
        if (!decision?.yes) {
            if (!scoped) markedpurgestarts.delete(user.id);
            if (decision?.busy) return finish('another confirmation is pending in this channel.');
            return finish(decision ? 'no action executed.' : 'confirmation timed out.');
        }
        await finish(`purging ${toDelete.length} messages…`);
        const member = await interaction.guild.members.fetch({ user: user.id, force: true }).catch(() => null);
        const channels = scoped ? [...groups.values()].map(([m]) => m.channel) : [interaction.channel];
        if (scoped?.category && channels.some(c => scopedPurge.parentCategory(c) !== scoped.category.id)) {
            return interaction.editReply('category changed. purge aborted.');
        }
        if (!member || channels.some(c => !scopedPurge.canPurge(c, member) || !scopedPurge.canPurge(c, interaction.guild.members.me))) {
            return interaction.editReply('permissions changed. purge aborted.');
        }
    }

    const scope = scoped ? [...groups].map(([id, list]) => `#${list[0].channel.name} (${id}): ${list.length}`).join('\n') : '';
    const header = `${label} executed by: ${user.username} (${user.id}) // channel: #${interaction.channel.name} (${interaction.channelId}) // count: ${toDelete.length}\n${scope ? scope + '\n' : ''}---`;
    const cfgForPurge = process.env.MONGODB_URI ? await getCachedGuildConfig(interaction.guildId) : config;
    const bbId = cfgForPurge?.blackboxChannelId || config.blackboxChannelId || null;
    const inBlackbox = !scoped && Boolean(bbId && interaction.channelId === bbId);
    const inNonBbLog = !scoped && await isNonBlackboxLogChannel(interaction.guildId, interaction.channelId);
    const inAdminOnly = !scoped && isAdminOnlyChannel(interaction.channel);
    const logsLines = [];
    for (const m of toDelete) {
        const time = m.createdAt.toISOString();
        let extras = '';
        if (m.attachments.size > 0) {
            extras += ` [files: ${Array.from(m.attachments.values()).map(describeAttachment).join(', ')}]`;
        }
        if (m.embeds.length > 0) extras += ` [${m.embeds.length} embed(s)]`;
        if (m.stickers.size > 0) extras += ` [stickers: ${m.stickers.map(s => s.name).join(', ')}]`;
        if (m.reference?.messageId) extras += ` [reply to ${m.reference.messageId}]`;
        const body = inNonBbLog ? (extractBlackboxText(m) || messageText(m)) : messageText(m);
        logsLines.push(`[${time}] ${scoped ? `#${m.channel.name} (${m.channelId}) ` : ''}${m.author.username} (${m.author.id}) <${m.id}>: ${body}${extras}`);
    }
    const transcript = `${header}\n${logsLines.join('\n')}`;

    let logged = true;
    if (inNonBbLog) {
        const bbChannel = await getLogChannel(interaction.guild, 'blackbox').catch(() => null);
        if (bbChannel) {
            await sendLog(interaction.guild, {
                title: `log ${label}`,
                kind: 'blackbox',
                color: COLORS.deepred,
                fields: [
                    { name: 'moderator', value: who(user), inline: true },
                    { name: 'channel', value: `<#${interaction.channelId}>`, inline: true },
                    { name: 'messages', value: String(toDelete.length), inline: true },
                    { name: 'unique authors', value: String(authors.length), detail: mentionList(authors), inline: true },
                    ...detailFields,
                    { name: 'time-span', value: `${toDelete[0].createdAt.toISOString()} → ${toDelete[toDelete.length - 1].createdAt.toISOString()}` }
                ],
                file: { name: `blackbox-purge-${interaction.channelId}-${Date.now()}.txt`, content: transcript }
            }).catch(() => null);
        }
    } else if (!inBlackbox && !inAdminOnly) {
        logged = await sendLog(interaction.guild, {
            title: label,
            kind: 'purge',
            color: COLORS.danger,
            fields: [
                { name: 'moderator', value: who(user), inline: true },
                scoped ? { name: 'channels', value: String(groups.size), detail: clip(scope, 850), inline: true }
                    : { name: 'channel', value: `<#${interaction.channelId}>`, inline: true },
                { name: 'messages', value: String(toDelete.length), inline: true },
                { name: 'unique authors', value: String(authors.length), detail: mentionList(authors), inline: true },
                ...detailFields,
                { name: 'time-span', value: `${toDelete[0].createdAt.toISOString()} → ${toDelete[toDelete.length - 1].createdAt.toISOString()}` },
                { name: 'preview', value: purgePreview(toDelete, undefined, await getTimezone(interaction.guildId)), section: true, quote: true }
            ],
            file: { name: `purge-${interaction.channelId}-${Date.now()}.txt`, content: transcript }
        });
    }
    if (!logged) {
        return interaction.editReply('logging failed. purge aborted.');
    }

    if (scoped) {
        const state = { deleted: 0, errors: 0 };
        let affected = 0;
        for (const list of groups.values()) {
            const before = state.deleted;
            for (let i = 0; i < list.length; i += 100) {
                await deleteUserMessages(list[0].channel, list.slice(i, i + 100), state);
            }
            if (state.deleted > before) affected++;
        }
        if (state.deleted > 0) markActed();
        const skipped = toDelete.length - state.deleted;
        return interaction.editReply(`purged ${state.deleted} message${state.deleted === 1 ? '' : 's'} across ${affected} channel${affected === 1 ? '' : 's'}${skipped ? `; ${skipped} skipped` : ''}.`);
    }

    const fourteenDaysAgo = Date.now() - 14 * 24 * 60 * 60 * 1000;
    const recent = toDelete.filter(m => m.createdTimestamp > fourteenDaysAgo);
    const old = toDelete.filter(m => m.createdTimestamp <= fourteenDaysAgo);
    let deleted = 0;

    const extraDelete = commandMessage && !toDeleteIds.includes(commandMessage.id) ? commandMessage : null;
    if (extraDelete || (interaction.sourceMessage && toDeleteIds.includes(interaction.sourceMessage.id))) interaction.sourceDeleted = true;
    const deleteCommand = () => extraDelete
        ? deleteWithPurgeLog([extraDelete.id], () => extraDelete.delete()).catch(err => {
            if (err?.code !== 10008) console.error('purge command delete error:', extraDelete.id, err?.code ?? '', err?.message ?? err);
            return null;
        })
        : Promise.resolve(null);

    if (recent.length <= 2) {
        const [results] = await Promise.all([
            Promise.all(recent.map(m => deleteWithPurgeLog([m.id], () => m.delete()).then(() => true, err => {
                if (err?.code !== 10008) console.error('purge delete error:', m.id, err?.code ?? '', err?.message ?? err);
                return false;
            }))),
            deleteCommand()
        ]);
        deleted += results.filter(Boolean).length;
    } else {
        const cmdDone = deleteCommand();
        for (let i = 0; i < recent.length; i += 100) {
            const ids = recent.slice(i, i + 100).map(m => m.id);
            const removed = await deleteWithPurgeLog(ids, () => interaction.channel.bulkDelete(ids));
            deleted += removed?.size ?? ids.length;
        }
        await cmdDone;
    }

    for (const m of old) {
        const ok = await deleteWithPurgeLog([m.id], () => m.delete()).then(() => true, err => {
            if (err?.code !== 10008) console.error('purge old delete error:', m.id, err?.code ?? '', err?.message ?? err);
            return false;
        });
        if (ok) deleted++;
        await new Promise(r => setTimeout(r, 1000));
    }

    markedpurgestarts.delete(user.id);
    if (deleted > 0) markActed();

    const skipped = toDeleteIds.length - deleted;
    let result = `purged ${deleted} message${deleted === 1 ? '' : 's'}${skipped > 0 ? ` (${skipped} failed)` : ''}.`;
    if (old.length > 0) result += ` (${old.length} were over 14 days old and deleted individually, slower)`;
    return interaction.editReply(result);
}

async function runRangePurge(interaction, { startId, endId, users = [], has = null, exact = false, clearMark = false }) {
    await interaction.deferReply({ ephemeral: true });

    if (!interaction.channel.permissionsFor(interaction.guild.members.me).has(PermissionFlagsBits.ManageMessages)) {
        if (clearMark) markedpurgestarts.delete(interaction.user.id);
        return interaction.editReply('missing **Manage Messages** in this channel');
    }

    try {
        const { messages: fetched, startFound, endFound, capped, timedOut } = await scopedPurge.fetchRange(interaction.channel, startId, endId);

        if (capped) {
            if (clearMark) markedpurgestarts.delete(interaction.user.id);
            return interaction.editReply('range exceeds 10,000 messages. purge cancelled.');
        }
        if (timedOut) {
            if (clearMark) markedpurgestarts.delete(interaction.user.id);
            return interaction.editReply('range scan timed out. purge cancelled.');
        }
        if (!startFound || !endFound) {
            if (clearMark) markedpurgestarts.delete(interaction.user.id);
            return interaction.editReply('range endpoints not found. purge cancelled.');
        }

        const sorted = fetched.sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : BigInt(a.id) > BigInt(b.id) ? 1 : 0));
        const filtered = users.length > 0 || has !== null;
        const userIds = new Set(users.map(u => u.id));
        const test = has !== null ? purgeKeywordMatcher(has.trim(), exact) : null;
        const toDelete = filtered
            ? sorted.filter(m => m.id !== interaction.sourceMessage?.id && (!userIds.size || userIds.has(m.author.id)) && (!test || test(m.content || '')))
            : sorted;

        if (!toDelete.length) {
            if (clearMark) markedpurgestarts.delete(interaction.user.id);
            return interaction.editReply('no matching messages in that range.');
        }

        return await executePurge(interaction, toDelete, {
            label: filtered ? 'filtered purge range' : 'purge range',
            detailFields: [
                { name: 'range start', value: startId, inline: true },
                { name: 'range end', value: endId, inline: true },
                ...(users.length ? [{ name: 'filter', value: users.map(u => who(u)).join(', ') }] : []),
                ...(has !== null ? [{ name: 'keyword', value: plainText(has) }, { name: 'match', value: exact ? 'whole word or phrase' : 'substring', inline: true }] : [])
            ],
            rangeFilter: filtered ? { users, has, exact } : null
        });
    } catch (error) {
        console.error(error);
        return interaction.editReply('failed to purge messages.');
    }
}

const STATUSES = [
    'cooked. you? also cooked.',
    'ban roulette',
    'rules are a social construct (rule 4)',
    'a fight i did not start',
    'you type a paragraph then delete it',
    '(btw you\'re hilarious)',
    'be normal challenge',
    'everyone\'s on thin ice',
    'you thought',
    'i\'ve seen your search history',
    'touch grass (not you, you\'re fine)',
    'you\'re beautiful',
    'drink water',
    'im in your walls',
    'new year same you',
    'delete your account',
    'don\'t ping me'
];

let lastStatus = -1;
function rotateStatus(c) {
    let i;
    do { i = Math.floor(Math.random() * STATUSES.length); } while (i === lastStatus && STATUSES.length > 1);
    lastStatus = i;
    c.user.setPresence({ status: 'idle', activities: [{ name: 'custom', type: ActivityType.Custom, state: STATUSES[i] }] });
}

client.once(Events.ClientReady, (readyClient) => {
    console.log(`ready - logged in as ${readyClient.user.tag}`);
    rotateStatus(readyClient);
    setInterval(() => rotateStatus(readyClient), 5 * 60 * 1000).unref();
    sweepPendingBans().catch(err => console.error(err));
    sweepTimedPunishments().catch(err => console.error('timed punishment sweep error:', err));
    scheduledStore.resetStuckSending().then(() => sweepScheduledMessages()).catch(err => console.error('scheduled message sweep error:', err));
    recoverUserPurgeCheckpoints().catch(err => console.error('user purge recovery error:', err.message));
    setInterval(() => sweepScheduledMessages().catch(err => console.error('scheduled message sweep error:', err)), SWEEP_INTERVAL_MS).unref();
    runCatchUp().catch(err => console.error('catch-up error:', err));
    sweepRemovedGuilds().catch(err => console.error('removed guild sweep error:', err.message));
    for (const guild of readyClient.guilds.cache.values()) inviteTracker.warmGuild(guild).catch(() => null);
});

async function handleAutocomplete(interaction) {
    if (!interaction.guild) return interaction.respond([]);
    if (interaction.commandName === 'perms') return autocompletePermission(interaction);
    const focused = interaction.options.getFocused(true);
    const typed = String(focused.value || '').toLowerCase();
    const { commandName, guildId } = interaction;
    let choices = [];

    const ruleCommands = ['infraction', 'ban', 'kick', 'softban', 'mute'];
    if (commandName === 'alias' && focused.name === 'name') {
        choices = [...(await getAliases(guildId)).keys()].filter(n => !typed || n.includes(typed)).map(n => ({ name: n, value: n }));
    } else if (focused.name === 'duration') {
        const presets = ['10m', '1h', '12h', '1d', '3d', '7d', '28d', 'permanent'];
        choices = presets.filter(p => !typed || p.startsWith(typed)).map(p => ({ name: parseDuration(p)?.label ?? p, value: p }));
        const custom = parseDuration(typed);
        if (custom && !presets.includes(typed)) choices.unshift({ name: custom.label, value: typed });
    } else if ((ruleCommands.includes(commandName) && focused.name === 'rule') || (commandName === 'rule' && focused.name === 'id')) {
        const serverRules = await getServerRules(guildId);
        const hasQuery = typed.startsWith('has:') ? typed.slice(4).trim().replace(/^(["'])([\s\S]*)\1$/, '$2').trim() : null;
        choices = (ruleCommands.includes(commandName) ? ruleCitationChoices(serverRules) : serverRules)
            .filter(r => hasQuery !== null
                ? (!hasQuery || [r.label, r.desc, r.text].some(v => v?.toLowerCase().includes(hasQuery)))
                : (!typed || r.id.toLowerCase().includes(typed.replaceAll('.', '_')) || (r.label || '').toLowerCase().includes(typed)))
            .map(r => ({ name: `${r.id}: ${r.label}`.slice(0, 100), value: r.id }));
        if (commandName === 'infraction' && interaction.options.getSubcommand(false) === 'edit') {
            if (!typed || 'none'.includes(typed)) choices.unshift({ name: 'none: remove the cited rule', value: 'none' });
        } else if (ruleCommands.includes(commandName) && (!typed || 'custom'.includes(typed))) {
            choices.unshift({ name: 'custom: no rule, just a reason', value: 'custom' });
        }
        if (commandName === 'rule' && interaction.options.getSubcommand(false) === 'remove' && typed && 'all'.startsWith(typed)) {
            choices.unshift({ name: 'all: clear the rule list', value: 'all' });
        }
    } else if (commandName === 'infraction' && focused.name === 'id' && database) {
        const perms = interaction.memberPermissions;
        const isMod = perms && (perms.has(PermissionFlagsBits.ManageMessages) || perms.has(PermissionFlagsBits.Administrator));
        if (!isMod) return interaction.respond([]);
        const { data } = await database
            .from('infractions')
            .select('case_number, target_user_id, rule_id, status')
            .eq('guild_id', guildId)
            .order('case_number', { ascending: false })
            .limit(200);
        choices = (data || [])
            .filter(r => !typed || String(r.case_number).startsWith(typed.replace('#', '')))
            .map(r => {
                const who = client.users.cache.get(r.target_user_id)?.username || r.target_user_id;
                return { name: `#${r.case_number} / ${who} / ${r.rule_id || 'custom'}${r.status === 'voided' ? ' (voided)' : ''}`.slice(0, 100), value: r.case_number };
            });
    }
    return interaction.respond(choices.slice(0, 25));
}

function renderAudit(guild, result) {
    const container = new ContainerBuilder();
    const heading = { critical: 'CRITICAL', high: 'HIGH', medium: 'MED', low: 'LOW' };
    const tally = ['critical', 'high', 'medium', 'low'].map(s => `${result.counts[s]} ${s}`).join(' / ');
    containerHeader(container, `## security audit\n${plainText(guild.name)}\n-# ${result.stats.roles} roles, ${result.stats.channels} channels checked\n**${tally}**`, okiteIcon());
    let used = 200;
    let hidden = 0;
    for (const sev of ['critical', 'high', 'medium', 'low']) {
        const group = result.findings.filter(f => f.sev === sev);
        if (!group.length) continue;
        const body = group.map(f => [`\`-\` ${f.title}`, ...f.lines.slice(0, 6).map(l => `> ${l}`)].join('\n')).join('\n');
        const block = `# \`${heading[sev]}\`\n${body}`;
        if (used + block.length > MESSAGE_TEXT_BUDGET) { hidden += group.length; continue; }
        used += block.length;
        container.addSeparatorComponents(divider()).addTextDisplayComponents(textBlock(block));
    }
    if (!result.findings.length) container.addSeparatorComponents(divider()).addTextDisplayComponents(textBlock('nothing flagged.'));
    const footer = [];
    if (hidden) footer.push(`${hidden} more finding${hidden === 1 ? '' : 's'} are in the attached report`);
    if (result.unchecked.length) footer.push(`could not check: ${result.unchecked.join('; ')}`);
    if (footer.length) container.addSeparatorComponents(divider()).addTextDisplayComponents(textBlock(footer.map(f => `-# ${f}`).join('\n')));
    container.addFileComponents(new FileBuilder().setURL('attachment://security-audit.txt'));
    return { flags: V2_FLAG | MessageFlags.Ephemeral, components: [container], files: [new AttachmentBuilder(Buffer.from(reportText(guild, result), 'utf8'), { name: 'security-audit.txt' })] };
}

async function refuseInfractionButton(interaction, isMod) {
    if (!isMod) return 'missing permission: **Manage Messages**';
    if (interaction.customId.startsWith('infact:view:')) return null;
    const meta = interaction.message;
    let owner = meta?.interactionMetadata?.user?.id ?? meta?.interaction?.user?.id ?? null;
    if (!owner && meta?.reference?.messageId) owner = (await interaction.channel?.messages.fetch(meta.reference.messageId).catch(() => null))?.author.id ?? null;
    if (owner && owner !== interaction.user.id) return `only <@${owner}> can use these buttons. run the command yourself to get your own.`;
    return null;
}

const { createForward, parseForward } = require('./forward');
const handleForward = createForward({
    check: checkOutbound,
    log(guild, user, message, sent) {
        logInBackground(guild, {
            title: 'message forwarded by okite',
            kind: 'moderation',
            color: COLORS.action,
            fields: [
                { name: 'moderator', value: who(user), inline: true },
                { name: 'original', value: message.url },
                { name: 'forwarded to', value: sent.map(m => `<#${m.channelId}>`).join(', ') }
            ]
        });
    }
});

const { handleReaction } = require('./reaction-picker');
function logReaction(interaction, target, emoji) {
    logInBackground(interaction.guild, {
        title: 'staff reaction',
        kind: 'moderation',
        color: COLORS.action,
        fields: [
            { name: 'moderator', value: who(interaction.user), inline: true },
            { name: 'channel', value: `<#${interaction.channelId}>`, inline: true },
            { name: 'reaction', value: String(emoji) },
            { name: 'jump', value: target.url }
        ]
    });
}

const { relayCommand } = require('./relay-command');
const { prefixTarget, readTarget, direct: directUser, expandModerationOptions } = require('./prefix-target');
const { replyModal, createReplies } = require('./staff-reply');
function relayStaffCommand(interaction, sent, content) {
    return relayCommand({ interaction, sent, content, botId: client.user.id, commands: COMMAND_WORDS, getPrefix, getAliases, dispatch: handlePrefixMessage });
}
const handleStaffReply = createReplies({
    relay: relayStaffCommand,
    check: checkOutbound,
    request: fetchAttachment,
    log(interaction, targetMessage, replyText, attachmentUrl, followUp) {
        logInBackground(interaction.guild, {
            title: 'staff reply',
            kind: 'moderation',
            color: COLORS.action,
            fields: [
                { name: 'moderator', value: who(interaction.user), inline: true },
                { name: 'replied to', value: who(targetMessage.author), inline: true },
                { name: 'channel', value: `<#${interaction.channelId}>`, inline: true },
                { name: 'original', value: clip(targetMessage.content), code: !!targetMessage.content },
                ...(replyText ? [{ name: 'reply', value: clip(replyText), code: true }] : []),
                ...(followUp ? [{ name: 'follow-up', value: clip(followUp), code: true }] : []),
                ...(attachmentUrl ? [{ name: 'attachment', value: attachmentUrl }] : []),
                { name: 'jump', value: targetMessage.url }
            ]
        });
    }
});

async function handleInteraction(interaction) {
    if (interaction.isChannelSelectMenu?.() && interaction.customId.startsWith('forwardpick:')) return;
    if (interaction.isButton?.() && interaction.customId.startsWith('suggest_')) return;
    if (interaction.isAutocomplete?.()) return handleAutocomplete(interaction).catch(() => interaction.respond([]).catch(() => null));
    if (!interaction.guildId && interaction.isButton?.() && interaction.customId.startsWith('an:')) return handleAntiNukeButton(interaction);
    if (interaction.isButton?.() && interaction.customId.startsWith('vkb:')) return handleVanguardKickBot(interaction);
    if (interaction.isButton?.() && interaction.customId.startsWith('vdw:')) return handleVanguardDeleteWebhook(interaction);
    if (!interaction.guildId && interaction.isButton?.() && /^dminvite:\d+$/.test(interaction.customId)) {
        const guild = client.guilds.cache.get(interaction.customId.split(':')[1]);
        const code = guild?.available && guild.vanityURLCode;
        return interaction.reply({
            content: code ? `https://discord.gg/${code}` : 'invite unavailable.',
            flags: MessageFlags.Ephemeral
        });
    }
    if ((interaction.isButton?.() || interaction.isModalSubmit?.()) && /^(appeal|appealnext|appealmodal):/.test(interaction.customId)) return handleAppealStart(interaction);
    if ((interaction.isButton?.() || interaction.isModalSubmit?.()) && /^(appealdecide|appealaccept|appealdeny):/.test(interaction.customId)) return handleAppealDecision(interaction);
    if (interaction.isButton?.() && interaction.customId.startsWith('appealreview:')) return reviewAppealCase(interaction);
    if ((interaction.isButton?.() || interaction.isStringSelectMenu?.()) && /^(pmwhere|pmallow|pmdeny|pmapply|pmclear|pmcancel)(:|$)/.test(interaction.customId)) return handlePermsComponent(interaction);
    if ((interaction.isButton?.() || interaction.isStringSelectMenu?.()) && /^pc(all|apply|pick|prev|next|cancel|undo):/.test(interaction.customId)) return permissionTools.component(interaction);
    if ((interaction.isButton?.() || interaction.isModalSubmit?.()) && /^hp:(edit|modal)$/.test(interaction.customId)) return handleHoneypotCustomize(interaction);
    if ((interaction.isButton?.() || interaction.isModalSubmit?.() || interaction.isStringSelectMenu?.()) && /^(mmopen|mmopenpick|mmcancel|mmcloseask|mmcloseyes|mmswitch|mmview|mmignore|mmreply|mmreplymodal|mmclaim|mmclose|mmclosemodal|mmpanel)(:|$)/.test(interaction.customId)) return handleModmailComponent(interaction);
    if ((interaction.isButton?.() || interaction.isStringSelectMenu?.()) && interaction.customId.startsWith('rr:')) return handleReactionRoleInteraction(interaction, ReactionRole);
    if (interaction.isModalSubmit?.() && interaction.customId === 'wl:modal') return handleWelcomeModal(interaction);
    if (interaction.isChatInputCommand?.() && !interaction.guild && interaction.commandName === 'modmail') return runDmModmail(interaction);

    if (interaction.guild && interaction.user && !interaction.user.bot) warmAvatars(interaction.user, interaction.member);
    if (!interaction.guild) {
        return interaction.reply({ content: 'okite is a server-only utility.', ephemeral: true });
    }

    const perms = interaction.memberPermissions;
    const isMod = perms && (perms.has(PermissionFlagsBits.ManageMessages) || perms.has(PermissionFlagsBits.Administrator));
    const isManager = perms && (perms.has(PermissionFlagsBits.ManageChannels) || perms.has(PermissionFlagsBits.Administrator));

    if (interaction.isButton?.() && interaction.customId.startsWith('wdx:')) return handleWatchdogButton(interaction);
    if (interaction.isButton?.() && interaction.customId.startsWith('casespage:')) {
        if (!isMod) return interaction.reply({ content: 'missing permission: **Manage Messages**', ephemeral: true });
        if (!database) return interaction.reply({ content: 'infractions aren\'t configured on this instance.', ephemeral: true });
        await interaction.deferUpdate().catch(() => null);
        const wanted = Number(interaction.customId.split(':')[1]) || 0;
        const recent = await recentCases(interaction.guild, wanted).catch(() => null);
        if (!recent?.rows.length) return interaction.followUp({ content: 'failed to load cases.', ephemeral: true }).catch(() => null);
        const { flags, ...page } = renderRecentCases(interaction.guild, recent.rows, recent.labels, wanted, recent.names);
        return interaction.editReply(page).catch(err => console.error('cases page error:', err.message));
    }
    if (interaction.isButton?.() && interaction.customId.startsWith('rolespage:')) return interaction.update(await renderRoles(interaction.guild, Number(interaction.customId.split(':')[1]) || 0));
    if (interaction.isButton?.() && interaction.customId.startsWith('avdel:')) {
        const [, requesterId, targetId] = interaction.customId.split(':');
        const allowed = isMod || interaction.user.id === interaction.guild.ownerId || interaction.user.id === requesterId || interaction.user.id === targetId;
        if (!allowed) return interaction.reply({ content: 'only the requester, target, or mods can remove this.', ephemeral: true });
        await interaction.message?.delete?.().catch(() => null);
        if (!interaction.replied && !interaction.deferred) return interaction.deferUpdate().catch(() => null);
        return null;
    }
    if (interaction.isButton?.() && interaction.customId.startsWith('schedcancel:')) {
        if (!perms?.has(PermissionFlagsBits.Administrator)) return interaction.reply({ content: 'requires **Administrator**.', ephemeral: true });
        const schedId = interaction.customId.slice('schedcancel:'.length);
        const canceled = await scheduledStore.cancel(interaction.guildId, schedId).catch(() => null);
        if (!canceled) return interaction.reply({ content: 'that scheduled message is no longer pending.', ephemeral: true });
        deleteScheduledFiles(SCHEDULED_DIR, canceled.id);
        logInBackground(interaction.guild, {
            title: 'scheduled message canceled',
            kind: 'moderation',
            color: COLORS.info,
            fields: [
                { name: 'id', value: `\`${canceled.id.slice(0, 8)}\``, inline: true },
                { name: 'channel', value: `<#${canceled.channel_id}>`, inline: true },
                { name: 'moderator', value: who(interaction.user), inline: true },
                { name: 'message', value: canceled.content ? clip(canceled.content, 1000) : '' }
            ]
        });
        const disabledRow = new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`schedcancel:${canceled.id}`).setLabel('Canceled').setStyle(ButtonStyle.Secondary).setDisabled(true)
        );
        return interaction.update({ content: `canceled scheduled message \`${canceled.id.slice(0, 8)}\` for <#${canceled.channel_id}>.`, components: [disabledRow] });
    }

    if (interaction.isChatInputCommand()) {
        const { commandName, options, guildId } = interaction;

        if (['setlog', 'logchannels', 'prefix', 'autopurge', 'autocorrect', 'requirerule', 'messagelogs', 'userdms', 'watchdog', 'honeypot', 'appeals', 'modrole', 'bancleanup', 'timezone', 'alias', 'rule', 'lock', 'unlock', 'slowmode'].includes(commandName) && !isManager) {
            return interaction.reply({ content: 'missing permission: **Manage Channels**', ephemeral: true });
        }

        if (EXTRA_COMMANDS.includes(commandName)) return runExtraCommand(interaction, { isMod, isManager });

        if (commandName === 'prefix') {
            const sub = options.getSubcommand();
            const current = await getPrefix(guildId);
            if (sub === 'show') {
                return interaction.reply({ content: `prefix: \`${current}\`.`, ephemeral: true });
            }

            const wanted = options.getString('prefix');
            if (sub === 'set' && !/^[^\s`@<>]{1,5}$/.test(wanted || '')) {
                return interaction.reply({ content: 'a prefix is 1 to 5 characters with no spaces, backticks, @, < or >.', ephemeral: true });
            }
            if ((sub === 'reset' ? defaultPrefix() : wanted) === current) return alreadySet(interaction, `the prefix is already \`${current}\`.`);
            await setPrefix(guildId, sub === 'reset' ? null : wanted);
            const now = await getPrefix(guildId);
            const replied = interaction.reply({ content: `prefix is now \`${now}\`.`, ephemeral: true });
            sendLog(interaction.guild, {
                title: 'prefix changed',
                kind: 'server',
                fields: [
                    { name: 'moderator', value: who(interaction.user), inline: true },
                    { name: 'before', value: `\`${current}\``, inline: true },
                    { name: 'now', value: `\`${now}\``, inline: true }
                ]
            }).catch(err => console.error('log write error:', err));
            return replied;
        }

        if (commandName === 'autopurge') {
            const target = options.getString('target');
            const wanted = options.getBoolean('enabled');
            const current = await getAutoPurge(guildId);
            if (!target || wanted === null || wanted === undefined) {
                return interaction.reply({ content: `**auto-purge**\ncommands: **${current.commands ? 'on' : 'off'}** / parent: **${current.parent ? 'on' : 'off'}** / result: **${current.result ? 'on' : 'off'}**\n\`commands\` — prefix command + reply; \`parent\` — cited/infractioned message; \`result\` — purge reply (5s).`, ephemeral: true });
            }
            if (Boolean(current[target]) === wanted) return alreadySet(interaction, `auto-purge **${target}** is already **${wanted ? 'on' : 'off'}**.`);
            await setAutoPurge(guildId, target, wanted);
            const replied = interaction.reply({ content: `auto-purge **${target}** is now **${wanted ? 'on' : 'off'}**.`, ephemeral: true });
            logInBackground(interaction.guild, {
                title: 'auto-purge changed',
                kind: 'server',
                fields: [
                    { name: 'moderator', value: who(interaction.user), inline: true },
                    { name: 'setting', value: target, inline: true },
                    { name: 'before / now', value: `${current[target] ? 'on' : 'off'} / ${wanted ? 'on' : 'off'}`, inline: true }
                ]
            });
            return replied;
        }

        if (commandName === 'autocorrect') {
            const wanted = options.getBoolean('enabled');
            const current = (await getAutoPurge(guildId)).correct;
            if (wanted === null || wanted === undefined) {
                return interaction.reply({ content: `autocorrect: **${current ? 'on' : 'off'}** (command/subcommand words only).`, ephemeral: true });
            }
            if (Boolean(current) === wanted) return alreadySet(interaction, `autocorrect is already **${wanted ? 'on' : 'off'}**.`);
            await setAutoPurge(guildId, 'correct', wanted);
            const replied = interaction.reply({ content: `autocorrect is now **${wanted ? 'on' : 'off'}**.`, ephemeral: true });
            logInBackground(interaction.guild, {
                title: 'autocorrect changed',
                kind: 'server',
                fields: [
                    { name: 'moderator', value: who(interaction.user), inline: true },
                    { name: 'before', value: current ? 'on' : 'off', inline: true },
                    { name: 'now', value: wanted ? 'on' : 'off', inline: true }
                ]
            });
            return replied;
        }

        if (commandName === 'requirerule') {
            const wanted = options.getBoolean('enabled');
            const current = (await getAutoPurge(guildId)).requireRule;
            if (wanted === null || wanted === undefined) {
                return interaction.reply({ content: `require rule: **${current ? 'on' : 'off'}** (rule id or custom required on mod actions).`, ephemeral: true });
            }
            if (Boolean(current) === wanted) return alreadySet(interaction, `requiring a rule is already **${wanted ? 'on' : 'off'}**.`);
            await setAutoPurge(guildId, 'rule', wanted);
            const replied = interaction.reply({ content: `requiring a rule is now **${wanted ? 'on' : 'off'}**.`, ephemeral: true });
            logInBackground(interaction.guild, {
                title: 'rule requirement changed',
                kind: 'server',
                fields: [
                    { name: 'moderator', value: who(interaction.user), inline: true },
                    { name: 'before', value: current ? 'on' : 'off', inline: true },
                    { name: 'now', value: wanted ? 'on' : 'off', inline: true }
                ]
            });
            return replied;
        }

        if (commandName === 'bancleanup') {
            const wanted = options.getBoolean('enabled');
            const days = options.getInteger('days');
            const current = await getAutoPurge(guildId);
            const describe = (on, d) => `ban cleanup: **${on ? 'on' : 'off'}**${on ? ` (${d}d transcript + archive, then delete)` : ' (messages stay pending save prompt)'}.`;
            if ((wanted === null || wanted === undefined) && !days) {
                return interaction.reply({ content: describe(current.banCleanup, current.banCleanupDays), ephemeral: true });
            }
            if (wanted !== null && wanted !== undefined) await setAutoPurge(guildId, 'bancleanup', wanted);
            if (days) await setAutoPurge(guildId, 'bancleanupdays', days);
            const now = await getAutoPurge(guildId);
            if (now.banCleanup === current.banCleanup && now.banCleanupDays === current.banCleanupDays) return alreadySet(interaction, `already set. ${describe(now.banCleanup, now.banCleanupDays)}`);
            const replied = interaction.reply({ content: describe(now.banCleanup, now.banCleanupDays), ephemeral: true });
            logInBackground(interaction.guild, {
                title: 'ban cleanup changed',
                kind: 'server',
                fields: [
                    { name: 'moderator', value: who(interaction.user), inline: true },
                    { name: 'before', value: current.banCleanup ? `on, ${current.banCleanupDays}d` : 'off', inline: true },
                    { name: 'now', value: now.banCleanup ? `on, ${now.banCleanupDays}d` : 'off', inline: true }
                ]
            });
            return replied;
        }

        if (commandName === 'messagelogs') {
            const wanted = options.getBoolean('enabled');
            const current = (await getAutoPurge(guildId)).messageLogs;
            if (wanted === null || wanted === undefined) {
                return interaction.reply({ content: `message logs: **${current ? 'on' : 'off'}** (${CACHE_DAYS}d cache / 7d ban index).`, ephemeral: true });
            }
            if (Boolean(current) === wanted) return alreadySet(interaction, `message logs are already **${wanted ? 'on' : 'off'}**.`);
            await setAutoPurge(guildId, 'messagelogs', wanted);
            const replied = interaction.reply({ content: `message logs are now **${wanted ? 'on' : 'off'}**. cached messages expire after ${CACHE_DAYS} days, the separate ban index after 7 days.`, ephemeral: true });
            logInBackground(interaction.guild, {
                title: 'message logs changed',
                kind: 'server',
                fields: [
                    { name: 'moderator', value: who(interaction.user), inline: true },
                    { name: 'before', value: current ? 'on' : 'off', inline: true },
                    { name: 'now', value: wanted ? 'on' : 'off', inline: true }
                ]
            });
            return replied;
        }

        if (commandName === 'userdms') {
            const current = await getUserDms(guildId);
            const enabled = options.getBoolean('enabled') ?? null;
            const action = options.getString('action') ?? null;
            const send = options.getBoolean('send') ?? null;
            const showModerator = options.getBoolean('show_moderator') ?? null;
            if (enabled === null && !action && send === null && showModerator === null) return interaction.reply({ content: describeUserDms(current), ephemeral: true });
            if (Boolean(action) !== (send !== null)) return interaction.reply({ content: 'pick an action and send:true or send:false together, for example `action:ban send:false`.', ephemeral: true });
            const patch = {};
            if (enabled !== null) patch.enabled = enabled;
            if (action) patch.actions = send ? [...new Set([...current.actions, action])] : current.actions.filter(a => a !== action);
            if (showModerator !== null) patch.showModerator = showModerator;
            await setUserDms(guildId, patch);
            const now = await getUserDms(guildId);
            if (sameSetting(current, now)) return alreadySet(interaction, `already set. ${describeUserDms(now)}`);
            const replied = interaction.reply({ content: describeUserDms(now), ephemeral: true });
            logInBackground(interaction.guild, {
                title: 'user DMs changed',
                kind: 'server',
                fields: [
                    { name: 'moderator', value: who(interaction.user), inline: true },
                    { name: 'before', value: current.enabled ? `on: ${current.actions.join(', ') || 'none'}${current.showModerator ? ', moderator shown' : ''}` : 'off', inline: true },
                    { name: 'now', value: now.enabled ? `on: ${now.actions.join(', ') || 'none'}${now.showModerator ? ', moderator shown' : ''}` : 'off', inline: true }
                ]
            });
            return replied;
        }

        if (commandName === 'watchdog') {
            const current = (await getExtras(guildId)).watchdog;
            const enabled = options.getBoolean('enabled') ?? null;
            const channels = options.getInteger('channels') ?? null;
            const seconds = options.getInteger('seconds') ?? null;
            const minChars = options.getInteger('minchars') ?? null;
            const mute = options.getString('mute') ?? null;
            const action = options.getString('action') ?? null;
            const pingModRole = options.getBoolean('pingmodrole') ?? null;
            if (enabled === null && channels === null && seconds === null && minChars === null && mute === null && action === null && pingModRole === null) return interaction.reply({ content: describeExtras.watchdog(current), ephemeral: true });
            if (action && !WATCHDOG_ACTIONS.includes(action)) return interaction.reply({ content: 'the action is `mute`, `softban`, `kick` or `ban`.', ephemeral: true });
            const muteLength = mute ? parseDuration(mute) : null;
            const banning = (action ?? current.action) === 'ban';
            if (mute && (!muteLength || (!banning && (muteLength.permanent || muteLength.ms > MAX_TIMEOUT_MS)) || (!muteLength.permanent && muteLength.ms < 60_000))) {
                return interaction.reply({ content: banning ? 'the ban length is at least 1 minute, like `1d` or `7d`, or `perm`.' : 'invalid mute duration (1m–27d)', ephemeral: true });
            }
            const update = {};
            if (enabled !== null) update.watchdogEnabled = enabled;
            if (channels !== null) update.watchdogChannels = Math.min(10, Math.max(2, channels));
            if (seconds !== null) update.watchdogSeconds = Math.min(300, Math.max(5, seconds));
            if (minChars !== null) update.watchdogMinChars = Math.min(200, Math.max(1, minChars));
            if (muteLength) update.watchdogMute = mute.trim().toLowerCase();
            if (action) update.watchdogAction = action;
            if (pingModRole !== null) update.watchdogPingModRole = pingModRole;
            await setExtras(guildId, update);
            const now = (await getExtras(guildId)).watchdog;
            if (sameSetting(current, now)) return alreadySet(interaction, channels === null && seconds === null && minChars === null && mute === null && action === null && pingModRole === null ? `watchdog is already **${now.enabled ? 'on' : 'off'}**.` : `already set; ${describeExtras.watchdog(now)}`);
            logInBackground(interaction.guild, {
                title: 'watchdog changed',
                kind: 'server',
                fields: [
                    { name: 'moderator', value: who(interaction.user), inline: true },
                    { name: 'before', value: current.enabled ? `on / ${current.channels}ch / ${current.seconds}s / min ${current.minChars}ch / ${current.mute}` : 'off', inline: true },
                    { name: 'now', value: now.enabled ? `on / ${now.channels}ch / ${now.seconds}s / min ${now.minChars}ch / ${now.mute}` : 'off', inline: true }
                ]
            });
            return interaction.reply({ content: describeExtras.watchdog(now), ephemeral: true });
        }

        if (commandName === 'honeypot') {
            const current = (await getExtras(guildId)).honeypot;
            const channel = options.getChannel('channel') ?? null;
            const action = options.getString('action') ?? null;
            const off = options.getBoolean('off') ?? null;
            const invite = options.getBoolean('invite') ?? null;
            const customize = options.getBoolean('customize') ?? false;
            if (customize) {
                if (typeof interaction.showModal === 'function') return interaction.showModal(honeypotCustomizeModal(current));
                const row = new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('hp:edit').setLabel('Customize Honeypot').setStyle(ButtonStyle.Primary));
                return interaction.reply({ content: 'click below to edit the decoy header and text:', components: [row], ephemeral: true });
            }
            if (!channel && !action && off === null && invite === null) return interaction.reply({ content: describeExtras.honeypot(current), ephemeral: true });
            if (action && !['softban', 'ban', 'mute'].includes(action)) return interaction.reply({ content: 'the action is `softban`, `ban` or `mute`.', ephemeral: true });
            if (channel && !channel.isTextBased?.()) return interaction.reply({ content: 'the honeypot has to be a text channel.', ephemeral: true });
            if (off === false && !channel && !current.channelId) return interaction.reply({ content: 'set a decoy channel first (`/honeypot channel:#channel`).', ephemeral: true });
            const update = off === true ? { honeypotEnabled: false, honeypotMessageId: null } : {};
            if (off !== true && channel) {
                update.honeypotChannelId = channel.id;
                update.honeypotEnabled = true;
            }
            if (off === false) update.honeypotEnabled = true;
            if (off !== true && action) update.honeypotAction = action;
            if (off !== true && invite !== null) update.honeypotInvite = invite;
            if (off !== true && channel && current.channelId && channel.id !== current.channelId) update.honeypotMessageId = null;
            if (off === true && current.channelId && current.messageId) {
                const oldCh = interaction.guild.channels.cache.get(current.channelId) ?? await interaction.guild.channels.fetch(current.channelId).catch(() => null);
                if (oldCh?.messages) await oldCh.messages.delete(current.messageId).catch(() => null);
            }
            await setExtras(guildId, update);
            const now = (await getExtras(guildId)).honeypot;
            if (off !== true && channel && current.channelId && channel.id !== current.channelId && current.messageId) {
                const oldCh = interaction.guild.channels.cache.get(current.channelId) ?? await interaction.guild.channels.fetch(current.channelId).catch(() => null);
                if (oldCh?.messages) await oldCh.messages.delete(current.messageId).catch(() => null);
            }
            const restored = now.enabled && now.channelId && (channel || off === false);
            if (now.enabled && now.channelId) await syncHoneypotCard(interaction.guild, now, { repost: true }).catch(() => null);
            if (sameSetting(current, now) && !restored) return alreadySet(interaction, `already set. ${describeExtras.honeypot(now)}`);
            const me = interaction.guild.members.me;
            const target = now.enabled && now.channelId ? (interaction.guild.channels.cache.get(now.channelId) ?? await interaction.guild.channels.fetch(now.channelId).catch(() => null)) : null;
            const missing = [];
            if (target && !target.permissionsFor(me)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ManageMessages])) missing.push('View Channel and Manage Messages in that channel');
            if (target && now.action !== 'mute' && !me.permissions.has(PermissionFlagsBits.BanMembers)) missing.push('Ban Members');
            if (target && now.action === 'mute' && !me.permissions.has(PermissionFlagsBits.ModerateMembers)) missing.push('Timeout Members');
            if (target && now.action === 'softban' && now.invite && !me.permissions.has(PermissionFlagsBits.CreateInstantInvite)) missing.push('Create Invite');
            if (!sameSetting(current, now)) {
                logInBackground(interaction.guild, {
                    title: 'honeypot changed',
                    kind: 'server',
                    fields: [
                        { name: 'moderator', value: who(interaction.user), inline: true },
                        { name: 'before', value: current.enabled && current.channelId ? `<#${current.channelId}> / ${current.action}` : 'off', inline: true },
                        { name: 'now', value: now.enabled && now.channelId ? `<#${now.channelId}> / ${now.action}` : 'off', inline: true }
                    ]
                });
            }
            return interaction.reply({ content: `${describeExtras.honeypot(now)}${missing.length ? `\nmissing ${missing.join(', ')}; inactive until granted` : ''}`, ephemeral: true });
        }

        if (commandName === 'modrole') {
            const current = (await getExtras(guildId)).modRoleId;
            const role = options.getRole?.('role') ?? options.getString?.('role') ?? null;
            const off = options.getBoolean('off') ?? false;
            if (!role && !off) return interaction.reply({ content: describeExtras.modRole(current), ephemeral: true, allowedMentions: { parse: [] } });
            const roleId = off ? null : (typeof role === 'string' ? role : role.id);
            if (roleId === current) return alreadySet(interaction, `already set. ${describeExtras.modRole(current)}`);
            await setExtras(guildId, { modRoleId: roleId });
            logInBackground(interaction.guild, {
                title: 'mod role changed',
                kind: 'server',
                fields: [
                    { name: 'moderator', value: who(interaction.user), inline: true },
                    { name: 'before', value: current ? `<@&${current}>` : 'none', inline: true },
                    { name: 'now', value: roleId ? `<@&${roleId}>` : 'none', inline: true }
                ]
            });
            return interaction.reply({ content: describeExtras.modRole(roleId), ephemeral: true, allowedMentions: { parse: [] } });
        }

        if (commandName === 'role') {
            const sub = options.getSubcommand();
            const hasNativeRole = perms?.has(PermissionFlagsBits.ManageRoles) || perms?.has(PermissionFlagsBits.Administrator);
            const canProxyRole = sub !== 'create' && await canUseProxyMod(interaction.guild, interaction.member);
            if (!hasNativeRole && !canProxyRole) {
                return interaction.reply({ content: 'missing permission: **Manage Roles**', ephemeral: true });
            }
            const guild = interaction.guild;
            const me = guild.members.me;
            if (!me.permissions.has(PermissionFlagsBits.ManageRoles)) return interaction.reply({ content: 'okite needs **Manage Roles** for this.', ephemeral: true });
            const isOwner = guild.ownerId === interaction.user.id;
            const auditReason = (text) => clip(`by ${interaction.user.tag ?? interaction.user.username} (${interaction.user.id})${text ? `: ${text}` : ''}`, 500);

            if (sub === 'create') {
                const name = (options.getString('name') || '').trim();
                if (!name || name.length > 100) return interaction.reply({ content: 'a role name is 1 to 100 characters.', ephemeral: true });
                const colorInput = (options.getString('color') || '').trim().replace(/^#/, '');
                if (colorInput && !/^[0-9a-f]{6}$/i.test(colorInput)) return interaction.reply({ content: 'the color is a hex code like `#7ee8a8`.', ephemeral: true });
                const role = await guild.roles.create({
                    name,
                    color: colorInput ? parseInt(colorInput, 16) : undefined,
                    hoist: options.getBoolean('hoist') ?? false,
                    mentionable: options.getBoolean('mentionable') ?? false,
                    permissions: [],
                    reason: auditReason()
                });
                markActed();
                return interaction.reply({ content: `created <@&${role.id}>. it has no permissions and sits at the bottom of the role list.`, ephemeral: true, allowedMentions: { parse: [] } });
            }

            const picked = options.getRole?.('role') ?? options.getString?.('role') ?? null;
            const role = typeof picked === 'string' ? guild.roles.cache.get(picked) : picked;
            const target = options.getUser('user');
            if (!role || !target) return interaction.reply({ content: 'pick a user and a role.', ephemeral: true });
            if (role.id === guild.id) return interaction.reply({ content: 'everyone has @everyone, it can\'t be given or taken.', ephemeral: true });
            if (role.managed) return interaction.reply({ content: `<@&${role.id}> belongs to a bot or integration, so it can't be given or taken by hand.`, ephemeral: true, allowedMentions: { parse: [] } });
            if (me.roles.highest.comparePositionTo(role) <= 0) return interaction.reply({ content: `<@&${role.id}> is at or above okite's top role`, ephemeral: true, allowedMentions: { parse: [] } });
            if (!isOwner && interaction.member.roles.highest.comparePositionTo(role) <= 0) return interaction.reply({ content: `<@&${role.id}> is as high as your top role or higher.`, ephemeral: true, allowedMentions: { parse: [] } });
            const guildModCfg = process.env.MONGODB_URI ? await getCachedGuildConfig(guildId) : config;
            if (!isOwner && !perms.has(PermissionFlagsBits.Administrator) && guildModCfg?.modRoleId && role.id === guildModCfg.modRoleId) {
                return interaction.reply({ content: 'mod role requires an admin.', ephemeral: true });
            }
            const lacking = perms.missing(role.permissions);
            if (!isOwner && !perms.has(PermissionFlagsBits.Administrator) && lacking.length) {
                return interaction.reply({ content: `<@&${role.id}> has permissions you don't have (${lacking.slice(0, 4).map(p => p.replace(/([a-z])([A-Z])/g, '$1 $2')).join(', ')}), so you can't hand it out.`, ephemeral: true, allowedMentions: { parse: [] } });
            }
            const member = await guild.members.fetch(target.id).catch(() => null);
            if (!member) return interaction.reply({ content: 'that user isn\'t in this server.', ephemeral: true });
            if (!isOwner && member.id !== interaction.user.id && (member.id === guild.ownerId || interaction.member.roles.highest.comparePositionTo(member.roles.highest) <= 0)) {
                return interaction.reply({ content: `<@${member.id}> is as high as you or higher, so you can't change their roles.`, ephemeral: true, allowedMentions: { parse: [] } });
            }
            const has = member.roles.cache.has(role.id);
            const reason = options.getString('reason') || null;
            const timed = await tempRoleStore.find({ guildId, userId: member.id, roleId: role.id }).catch(() => []);
            if (sub === 'add') {
                const durationInput = options.getString('duration');
                const length = durationInput ? parseDuration(durationInput) : null;
                if (durationInput && (!length || length.permanent || length.ms < 60_000)) return interaction.reply({ content: 'the duration is at least a minute, like `1h`, `7d` or `2w`.', ephemeral: true });
                if (has && !length) return interaction.reply({ content: `<@${member.id}> already has <@&${role.id}>.`, ephemeral: true, allowedMentions: { parse: [] } });
                if (!has) await member.roles.add(role, auditReason(length ? `${reason ? `${reason} ` : ''}(for ${length.label})` : reason));
                for (const row of timed) await tempRoleStore.remove(row._id);
                if (!length) { markActed(); return interaction.reply({ content: `gave <@&${role.id}> to <@${member.id}>.`, ephemeral: true, allowedMentions: { parse: [] } }); }
                const expiresAt = new Date(Date.now() + length.ms);
                await tempRoleStore.create({ guildId, userId: member.id, roleId: role.id, addedBy: interaction.user.id, duration: length.label, expiresAt });
                markActed();
                return interaction.reply({ content: `${has ? 'they already had' : 'gave'} <@&${role.id}>${has ? '' : ` to <@${member.id}>`}. okite takes it away <t:${Math.floor(expiresAt.getTime() / 1000)}:R>.`, ephemeral: true, allowedMentions: { parse: [] } });
            }
            if (!has) return interaction.reply({ content: `<@${member.id}> doesn't have <@&${role.id}>.`, ephemeral: true, allowedMentions: { parse: [] } });
            for (const row of timed) await tempRoleStore.remove(row._id);
            await member.roles.remove(role, auditReason(reason));
            markActed();
            return interaction.reply({ content: `took <@&${role.id}> from <@${member.id}>.`, ephemeral: true, allowedMentions: { parse: [] } });
        }

        if (commandName === 'appeals') {
            const sub = options.getSubcommand();
            const current = (await getExtras(guildId)).appeals;
            if (sub === 'list') return interaction.reply({ content: describeExtras.appeals(current), ephemeral: true, allowedMentions: { parse: [] } });
            const update = {};
            if (sub === 'setup') {
                const channel = options.getChannel('channel');
                if (!channel?.isTextBased?.()) return interaction.reply({ content: 'appeals need a text channel.', ephemeral: true });
                if (!channel.permissionsFor(interaction.guild.members.me)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages])) {
                    return interaction.reply({ content: `missing View Channel / Send Messages in <#${channel.id}>`, ephemeral: true });
                }
                update.appealsEnabled = true;
                update.appealsChannelId = channel.id;
            } else if (sub === 'off') {
                update.appealsEnabled = false;
            } else if (sub === 'add') {
                const list = current.custom ? [...current.questions] : [];
                if (list.length >= MAX_APPEAL_QUESTIONS) return interaction.reply({ content: `there are already ${MAX_APPEAL_QUESTIONS} questions, the most an appeal can have. remove one first.`, ephemeral: true });
                const label = (options.getString('question') || '').trim();
                if (!label || label.length > 45) return interaction.reply({ content: 'invalid question length (1–45 chars)', ephemeral: true });
                list.push({ label, hint: (options.getString('hint') || '').trim().slice(0, 100) });
                update.appealQuestions = list;
            } else if (sub === 'block' || sub === 'unblock') {
                const user = options.getUser('user');
                if (!user) return interaction.reply({ content: 'name a user.', ephemeral: true });
                update.appealBlocked = sub === 'block' ? [...new Set([...current.blocked, user.id])] : current.blocked.filter(id => id !== user.id);
            } else if (sub === 'remove') {
                if (!current.custom) return interaction.reply({ content: 'using default questions (custom questions replace them).', ephemeral: true });
                const list = [...current.questions];
                const n = options.getInteger('number');
                if (!Number.isInteger(n) || n < 1 || n > list.length) return interaction.reply({ content: `pick a number from 1 to ${list.length}.`, ephemeral: true });
                list.splice(n - 1, 1);
                update.appealQuestions = list;
            }
            await setExtras(guildId, update);
            const now = (await getExtras(guildId)).appeals;
            if (sameSetting(current, now)) return alreadySet(interaction, `already set. ${describeExtras.appeals(now)}`);
            logInBackground(interaction.guild, {
                title: 'appeals changed',
                kind: 'server',
                fields: [
                    { name: 'moderator', value: who(interaction.user), inline: true },
                    { name: 'change', value: sub, inline: true },
                    { name: 'now', value: now.enabled && now.channelId ? `on / <#${now.channelId}> / ${now.questions.length} question${now.questions.length === 1 ? '' : 's'}` : 'off', inline: true }
                ]
            });
            return interaction.reply({ content: describeExtras.appeals(now), ephemeral: true, allowedMentions: { parse: [] } });
        }

        if (commandName === 'timezone') {
            const input = options.getString('zone');
            const current = await getTimezone(guildId);
            const now = () => `it is ${clockText(new Date(), zone)} there now`;
            let zone = current;
            if (!input) {
                return interaction.reply({ content: `the timezone is **${current}**${(await getAutoPurge(guildId)).timezone ? '' : ' (the default)'}; ${now()}. set it with \`/timezone UTC+5:30\` or a name like \`Asia/Kolkata\`, and \`reset\` goes back to the default.`, ephemeral: true });
            }
            const reset = /^(reset|default|clear)$/i.test(input.trim());
            const parsed = reset ? { zone: null } : parseTimezone(input);
            if (!parsed) return interaction.reply({ content: `invalid timezone \`${clip(input, 40)}\`; use \`UTC+5:30\`, \`-4\`, or \`Asia/Kolkata\``, ephemeral: true });
            if ((parsed.zone || DEFAULT_ZONE) === current) return alreadySet(interaction, `the timezone is already **${current}**; ${now()}.`);
            await setAutoPurge(guildId, 'timezone', parsed.zone);
            zone = parsed.zone || DEFAULT_ZONE;
            const replied = interaction.reply({ content: `the timezone is now **${zone}**${reset ? ' (the default)' : ''}; ${now()}.`, ephemeral: true });
            logInBackground(interaction.guild, {
                title: 'timezone changed',
                kind: 'server',
                fields: [
                    { name: 'moderator', value: who(interaction.user), inline: true },
                    { name: 'before', value: current, inline: true },
                    { name: 'now', value: zone, inline: true }
                ]
            });
            return replied;
        }

        if (commandName === 'alias') {
            const sub = options.getSubcommand();
            const aliases = await getAliases(guildId);
            const prefix = await getPrefix(guildId);
            if (sub === 'list') {
                if (!aliases.size) return interaction.reply({ content: `no aliases yet. make one with \`/alias add\`, for example name \`warn\`, command \`infraction add\`.`, ephemeral: true });
                return interaction.reply({ content: [...aliases].map(([n, c]) => `\`${prefix}${n}\` runs \`${prefix}${c}\``).join('\n'), ephemeral: true });
            }

            const name = (options.getString('name') || '').trim().toLowerCase().replace(new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`), '');
            if (sub === 'remove') {
                if (!aliases.has(name)) return interaction.reply({ content: `there is no alias called \`${name}\`.`, ephemeral: true });
                const next = new Map(aliases);
                next.delete(name);
                await saveAliases(guildId, next);
                logInBackground(interaction.guild, { title: 'alias removed', kind: 'server', color: COLORS.danger, fields: [{ name: 'moderator', value: who(interaction.user), inline: true }, { name: 'alias', value: `${prefix}${name}`, inline: true }] });
                return interaction.reply({ content: `removed \`${prefix}${name}\`.`, ephemeral: true });
            }

            const command = (options.getString('command') || '').trim().replace(new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`), '');
            const problem = checkAlias(name, command, aliases);
            if (problem) return interaction.reply({ content: problem, ephemeral: true });
            const replaced = aliases.has(name);
            const next = new Map(aliases).set(name, command);
            await saveAliases(guildId, next);
            logInBackground(interaction.guild, { title: replaced ? 'alias updated' : 'alias added', kind: 'server', fields: [{ name: 'moderator', value: who(interaction.user), inline: true }, { name: 'alias', value: `${prefix}${name}`, inline: true }, { name: 'runs', value: `${prefix}${command}` }] });
            return interaction.reply({ content: `\`${prefix}${name}\` now runs \`${prefix}${command}\`${replaced ? " (previous one's been replaced)" : ''}. ${aliasSlotNotes(command)}`, ephemeral: true });
        }

        if (commandName === 'help') {
            if (!isMod && !(await canUseProxyMod(interaction.guild, interaction.member))) {
                return interaction.reply({ content: 'missing permission: **Manage Messages**', ephemeral: true });
            }
            return interaction.reply({ ...renderHelp(await getPrefix(guildId), options.getString('command'), await getAliases(guildId)), ephemeral: true });
        }

        if (commandName === 'security-audit') {
            if (!(perms.has(PermissionFlagsBits.ManageGuild) || perms.has(PermissionFlagsBits.Administrator))) {
                return interaction.reply({ content: 'missing permission: **Manage Server**', ephemeral: true });
            }
            await interaction.deferReply({ ephemeral: true });
            const guildConfig = process.env.MONGODB_URI ? await getCachedGuildConfig(guildId) : null;
            const logChannelIds = [...new Set([...Object.values(LOG_KINDS).map(k => (guildConfig && guildConfig[k]) || config[k]), process.env.LOG_CHANNEL_ID].filter(Boolean))];
            let result;
            try { result = await auditGuild(interaction.guild, { logChannelIds }); }
            catch (err) { return interaction.editReply({ content: `the audit failed.` }); }
            return interaction.editReply(renderAudit(interaction.guild, result));
        }

        if (commandName === 'ping') {
            const started = Date.now();
            const viaHttp = inlineInteraction.getStore()?.route === Routes.interactionCallback(interaction.id, interaction.token);
            const singleReply = viaHttp || !!interaction.sourceMessage;
            if (!singleReply) await interaction.reply({ content: 'pinging…', ephemeral: true });
            const apiMs = Date.now() - started;
            const checkLimit = singleReply ? 1500 : 8000;

            const timed = async (fn) => {
                const t = Date.now();
                let timer;
                try {
                    await Promise.race([fn(), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), checkLimit); })]);
                    return `${Date.now() - t} ms`;
                } catch (err) {
                    console.warn(`ping check failed after ${Date.now() - t}ms:`, err?.message || err);
                    return err?.message === 'timeout' ? `no answer in ${checkLimit / 1000}s` : 'error';
                } finally {
                    clearTimeout(timer);
                }
            };
            const [sqliteMs, mongoMs] = await Promise.all([
                database ? timed(async () => { const { error } = await database.from('infractions').select('case_number').limit(1); if (error) throw error; }) : null,
                process.env.MONGODB_URI ? timed(() => Guild.findOne({ guildId: '0' }).lean()) : null
            ]);
            const ws = client.ws?.ping;
            const lines = [
                `**websocket:** ${typeof ws === 'number' && ws >= 0 ? `${Math.round(ws)} ms` : 'not measured yet'}`,
                ...(!singleReply ? [`**api:** ${apiMs} ms`] : []),
                ...(sqliteMs ? [`**sqlite:** ${sqliteMs}`] : []),
                ...(mongoMs ? [`**mongodb:** ${mongoMs}`] : []),
                ...(!sqliteMs && !mongoMs ? ['**database:** not configured'] : []),
                `**uptime:** ${formatDuration(process.uptime() * 1000)}`,
                ...(viaHttp ? [`**http ack:** ${Date.now() - started} ms`, 'http: ok'] : [])
            ];
            if (singleReply) return interaction.reply({ content: lines.join('\n'), ephemeral: true });
            return interaction.editReply(lines.join('\n')).catch(err => console.error(`ping edit failed after ${Date.now() - started}ms:`, err?.message || err));
        }

        if (commandName === 'logchannels') {
            const guildConfig = process.env.MONGODB_URI ? await Guild.findOne({ guildId }) : null;
            const isAdmin = interaction.user.id === interaction.guild.ownerId || interaction.memberPermissions?.has(PermissionFlagsBits.Administrator);
            const lines = Object.keys(LOG_KINDS)
                .filter(kind => kind !== 'blackbox' || isAdmin)
                .map(kind => {
                    const { id, type } = logDestination(kind, guildConfig);
                    const shown = id ? `<#${id}>${type === kind ? '' : ` (→ ${type})`}` : (kind === 'blackbox' ? 'unset (no fallback)' : 'unset (fallback: #logs / #mod-logs)');
                    return `**${kind}**: ${shown}`;
                });
            return interaction.reply({ content: lines.join('\n'), ephemeral: true });
        }

        if (commandName === 'setlog') {
            const channel = options.getChannel('channel');
            const reset = options.getBoolean('reset') ?? false;
            const kind = options.getString('type') || 'general';
            const key = LOG_KINDS[kind];
            if (kind === 'blackbox' && interaction.user.id !== interaction.guild.ownerId && !interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
                return interaction.reply({ content: 'admin required for `blackbox`.', ephemeral: true });
            }
            if (!reset && !channel) {
                return interaction.reply({ content: 'pick a channel, or set `reset` to clear this log type.', ephemeral: true });
            }
            if (!reset && !(channel.isTextBased?.() && typeof channel.send === 'function')) {
                return interaction.reply({ content: `${channel} is a ${channel.type === 4 ? 'category' : 'channel type'} the bot can't send messages in. pick a text channel.`, ephemeral: true });
            }
            const value = reset ? null : channel.id;
            const stored = process.env.MONGODB_URI ? (await getCachedGuildConfig(guildId))?.[key] ?? null : config[key] ?? null;
            if (stored === value) return alreadySet(interaction, reset ? `the ${kind} log channel is already unset.` : `the ${kind} log channel is already <#${channel.id}>.`);

            if (process.env.MONGODB_URI) {
                await Guild.findOneAndUpdate(
                    { guildId },
                    { [key]: value },
                    { upsert: true, new: true }
                );
                guildConfigCache.delete(guildId);
            } else {
                config[key] = value;
                fs.writeFileSync('./config.json', JSON.stringify(config, null, 4));
            }
            const privacyWarn = kind === 'blackbox' && !reset && !isAdminOnlyChannel(channel) ? '\nwarning: channel not admin-only' : '';
            const fallback = kind === 'blackbox' ? 'nothing (no fallback)' : kind === 'purge' ? 'messages, then general' : kind === 'general' ? 'a channel named logs or mod-logs' : 'general';
            const replied = reset
                ? interaction.reply({ content: `${kind} log channel cleared${kind === 'blackbox' ? '.' : ` (falls back to ${fallback}).`}`, ephemeral: true })
                : interaction.reply({ content: `${kind} log channel set to <#${channel.id}>.${kind === 'general' || kind === 'blackbox' ? '' : ` (falls back to ${fallback} if unset)`}${privacyWarn}`, ephemeral: true });
            if (kind !== 'blackbox') {
                sendLog(interaction.guild, {
                    title: reset ? `${kind} log channel cleared` : `${kind} log channel changed`,
                    kind: 'server',
                    fields: [
                        { name: 'moderator', value: who(interaction.user), inline: true },
                        { name: 'type', value: kind, inline: true },
                        { name: reset ? 'now' : 'new channel', value: reset ? (kind === 'general' ? 'cleared' : 'uses general') : `<#${channel.id}>`, inline: true }
                    ]
                }).catch(err => console.error('log write error:', err));
            }
            return replied;
        }

        if (commandName === 'rule') {
            const subcommand = options.getSubcommand();

            if (subcommand === 'setup') return setupRuleChannel(interaction);

            if (!process.env.MONGODB_URI && subcommand !== 'list' && subcommand !== 'export') {
                return interaction.reply({ content: 'rules need a database. set `MONGODB_URI` on this instance.', ephemeral: true });
            }

            if (subcommand === 'add') return interaction.showModal(buildRuleModal());

            if (subcommand === 'edit') {
                const typed = options.getString('id', true).trim();
                const all = await getServerRules(guildId);
                const selectedId = matchRule(all, typed).rule?.id;
                const rule = all.find(r => r.id === selectedId);
                if (!rule) return interaction.reply({ content: 'rule not found.', flags: MessageFlags.Ephemeral });
                return interaction.showModal(buildRuleModal(rule));
            }

            if (subcommand === 'remove') {
                const targetId = options.getString('id', true).trim();
                const clear = targetId.toLowerCase() === 'all';
                await interaction.deferReply({ flags: MessageFlags.Ephemeral });
                await initializeServerRules(guildId);
                if (clear) {
                    await Guild.updateOne({ guildId }, { $set: { rules: [], rulesConfigured: true } });
                } else {
                    const id = exactRuleId(targetId);
                    const removed = await Guild.updateOne({ guildId, 'rules.id': id }, { $pull: { rules: { id } }, $set: { rulesConfigured: true } });
                    if (!removed.modifiedCount) return interaction.editReply('rule not found.');
                }
                logInBackground(interaction.guild, {
                    title: clear ? 'rules cleared' : 'rule removed',
                    kind: 'server',
                    color: COLORS.danger,
                    fields: [
                        { name: 'moderator', value: who(interaction.user), inline: true },
                        { name: 'rule id', value: `\`${targetId}\``, inline: true }
                    ]
                });
                const suffix = await syncRuleChannels(interaction.guild);
                return interaction.editReply({ content: `${clear ? 'cleared all rules.' : `removed rule \`${targetId}\`.`}${suffix}`, allowedMentions: { parse: [] } });
            }

            if (subcommand === 'export') {
                await interaction.deferReply({ flags: MessageFlags.Ephemeral });
                const file = new AttachmentBuilder(Buffer.from(exportRules(await getServerRules(guildId))), { name: 'rules.json' });
                return interaction.editReply({ content: 'import with `/rule import`.', files: [file] });
            }

            if (subcommand === 'import') {
                await interaction.deferReply({ flags: MessageFlags.Ephemeral });
                const { text, error } = await readConfigAttachment(options.getAttachment('file', true), MAX_RULE_CONFIG_BYTES);
                if (error) return interaction.editReply(error);
                let additions;
                try {
                    additions = importRules(text);
                } catch (err) {
                    return interaction.editReply(err instanceof SyntaxError ? 'invalid rules JSON.' : err.message);
                }
                if (!additions.length) return interaction.editReply('no rules to import.');
                if (!(await appendServerRules(guildId, additions))) return interaction.editReply('a rule ID already exists. no rules imported.');
                logInBackground(interaction.guild, {
                    title: 'rules imported', kind: 'server',
                    fields: [{ name: 'moderator', value: who(interaction.user) }, { name: 'rules added', value: String(additions.length) }]
                });
                const suffix = await syncRuleChannels(interaction.guild);
                return interaction.editReply(`imported ${additions.length} ${additions.length === 1 ? 'rule' : 'rules'}.${suffix}`);
            }

            if (subcommand === 'list') {
                const serverRules = await getServerRules(guildId);
                const query = options.getString('query');
                if (query) {
                    return interaction.reply({
                        ...renderRuleSearch(serverRules, query, 0, await guildLook(interaction.guild)),
                        ephemeral: true,
                        allowedMentions: { parse: [] }
                    });
                }
                const id = options.getString('id')?.trim();
                if (!id) return interaction.reply({ ...renderRuleList(serverRules, 0, await guildLook(interaction.guild)), ephemeral: true });
                const { rule, block } = matchRule(serverRules, id);
                if (!rule) {
                    return interaction.reply({ content: `rule **${plainText(clip(id, 80))}** not found.`, ephemeral: true, allowedMentions: { parse: [] } });
                }
                if (!USE_CONTAINERS) {
                    const heading = ruleLabel(rule.id, plainText(stripRulePrefix(rule.label) || rule.label));
                    const body = ruleBody(rule.text) || rule.desc;
                    return interaction.reply({ content: clip([heading, body].filter(Boolean).join('\n'), 2000), ephemeral: true, allowedMentions: { parse: [] } });
                }
                return interaction.reply({ ...renderRuleList(block ?? [rule], 0, { ...await guildLook(interaction.guild), showCount: false, ruleFilter: rule.id }), ephemeral: true, allowedMentions: { parse: [] } });
            }
        }

        if (commandName === 'setnick') {
            if (!(perms.has(PermissionFlagsBits.ManageNicknames) || perms.has(PermissionFlagsBits.Administrator))) {
                return interaction.reply({ content: 'missing permission: **Manage Nicknames**', ephemeral: true });
            }
            const target = options.getUser('user');
            const typed = options.getString('nickname')?.trim();
            if (!typed) return interaction.reply({ content: 'no nick / display-name passed. nothing changed.', ephemeral: true });
            if (typed.length > 32) return interaction.reply({ content: 'nickname too long (32 chars)', ephemeral: true });
            const member = await interaction.guild.members.fetch(target.id).catch(() => null);
            if (!member) return interaction.reply({ content: 'that user isn\'t in this server.', ephemeral: true });
            if (!member.manageable) return interaction.reply({ content: 'cannot edit nickname (role hierarchy / owner)', ephemeral: true });
            if (member.id !== interaction.user.id && interaction.guild.ownerId !== interaction.user.id && interaction.member.roles.highest.comparePositionTo(member.roles.highest) <= 0) {
                return interaction.reply({ content: 'their top role is as high as yours or higher.', ephemeral: true });
            }
            const before = member.displayName;
            const clearing = /^(reset|clear)$/i.test(typed);
            try { await member.setNickname(clearing ? null : typed, `${interaction.user.tag ?? interaction.user.username}: setnick`); }
            catch (err) { return interaction.reply({ content: `nickname change failed.`, ephemeral: true }); }
            logInBackground(interaction.guild, {
                title: 'nickname set by moderator',
                kind: 'moderation',
                color: COLORS.info,
                fields: [
                    { name: 'user', value: who(target), inline: true },
                    { name: 'moderator', value: who(interaction.user), inline: true },
                    { name: 'before', value: before, inline: true },
                    { name: 'now', value: clearing ? '(reset)' : typed, inline: true }
                ]
            });
            return interaction.reply({ content: clearing ? `reset the nickname of **${target.username}** (was **${before}**).` : `**${target.username}**: **${before}** → **${typed}**.`, ephemeral: true });
        }

        if (commandName === 'slowmode') {
            const channel = options.getChannel('channel') || interaction.channel;
            if (!channel?.setRateLimitPerUser) return interaction.reply({ content: 'slowmode can\'t be set on that channel.', ephemeral: true });
            const sub = options.getSubcommand();
            const before = channel.rateLimitPerUser ?? 0;
            let seconds;
            if (sub === 'revert') {
                seconds = slowmodeBefore.get(channel.id) ?? 0;
            } else {
                const raw = String(options.getString('time') ?? '').trim().toLowerCase();
                if (/^(0|off|none|disable)$/.test(raw)) seconds = 0;
                else {
                    const parsed = parseDuration(raw);
                    if (!parsed || parsed.permanent) return interaction.reply({ content: 'invalid slowmode. max 6h, or `off`.', ephemeral: true });
                    seconds = Math.round(parsed.ms / 1000);
                    if (seconds > 21600) return interaction.reply({ content: 'slowmode can be at most 6 hours.', ephemeral: true });
                }
            }
            if (seconds === before) return alreadySet(interaction, `slowmode in <#${channel.id}> is already **${seconds ? formatDuration(seconds * 1000) : 'off'}**.`);
            try { await channel.setRateLimitPerUser(seconds, `${interaction.user.tag ?? interaction.user.username}: slowmode ${sub}`); }
            catch (err) { return interaction.reply({ content: `slowmode change failed.`, ephemeral: true }); }
            if (sub === 'revert') slowmodeBefore.delete(channel.id); else slowmodeBefore.set(channel.id, before);
            const show = (n) => (n ? formatDuration(n * 1000) : 'off');
            logInBackground(interaction.guild, {
                title: 'slowmode changed',
                kind: 'moderation',
                color: COLORS.info,
                fields: [
                    { name: 'channel', value: `<#${channel.id}>`, inline: true },
                    { name: 'moderator', value: who(interaction.user), inline: true },
                    { name: 'before', value: show(before), inline: true },
                    { name: 'now', value: show(seconds), inline: true }
                ]
            });
            return interaction.reply({ content: `slowmode in <#${channel.id}>: **${show(before)}** → **${show(seconds)}**${sub === 'revert' ? ' (reverted)' : ''}.`, ephemeral: true });
        }

        if (commandName === 'sendmessage') {
            if (!perms?.has(PermissionFlagsBits.Administrator)) return interaction.reply({ content: 'requires **Administrator**.', ephemeral: true });
            const channel = options.getChannel('channel') ?? interaction.channel;
            const content = options.getString('message');
            const scheduleRaw = options.getString('schedule');
            const files = RELAY_FILE_SLOTS.map(slot => options.getAttachment(slot)).filter(Boolean);
            if (!channel?.isTextBased?.() || (!content?.trim() && !files.length)) return interaction.reply({ content: 'give a text channel and a message or a file.', ephemeral: true });
            const theirs = channel.permissionsFor(interaction.member);
            if (!theirs?.has(PermissionFlagsBits.SendMessages)) {
                return interaction.reply({ content: 'you can\'t send messages in that channel.', ephemeral: true });
            }
            if (files.length && !theirs.has(PermissionFlagsBits.AttachFiles)) {
                return interaction.reply({ content: 'you can\'t attach files in that channel.', ephemeral: true });
            }
            const limit = ({ 2: 50, 3: 100 }[interaction.guild.premiumTier] ?? 10) * 1024 * 1024;
            const total = files.reduce((n, f) => n + (f.size || 0), 0);
            if (total > limit) return interaction.reply({ content: `those files add up to ${formatSize(total)}, over this server's upload limit of ${formatSize(limit)}.`, ephemeral: true });
            if (files.some(f => !/^(cdn\.discordapp\.com|media\.discordapp\.net)$/.test(new URL(f.url).hostname))) return interaction.reply({ content: 'those attachments are not on discord\'s cdn, so okite won\'t relay them.', ephemeral: true });
            if (scheduleRaw !== null && scheduleRaw !== undefined && String(scheduleRaw).trim()) {
                const pendingCount = await scheduledStore.countPending(guildId).catch(() => 0);
                if (pendingCount >= MAX_PENDING_PER_GUILD) {
                    return interaction.reply({ content: `limit reached: max ${MAX_PENDING_PER_GUILD} pending scheduled messages per server. cancel one with \`/scheduled cancel\`.`, ephemeral: true });
                }
                const zone = await getTimezone(guildId);
                const parsed = parseScheduleTime(scheduleRaw, { zone, parseTimezone });
                if (parsed.error) return interaction.reply({ content: parsed.error, ephemeral: true });
                await interaction.deferReply({ ephemeral: true });
                const id = require('node:crypto').randomUUID();
                let savedFiles = [];
                try {
                    savedFiles = await saveScheduledFiles(SCHEDULED_DIR, id, files, fetchAttachment);
                } catch (err) {
                    return interaction.editReply(`attachment store failed: ${err.message}`);
                }
                try {
                    await scheduledStore.create({
                        id,
                        guild_id: guildId,
                        channel_id: channel.id,
                        author_id: interaction.user.id,
                        content: content?.trim() ? content.slice(0, 2000) : null,
                        files: savedFiles,
                        send_at: parsed.date.toISOString()
                    });
                } catch (err) {
                    deleteScheduledFiles(SCHEDULED_DIR, id);
                    return interaction.editReply('couldn\'t save that scheduled message.');
                }
                const wantsPing = /@(everyone|here)\b/.test(content || '');
                const canPing = wantsPing && channel.permissionsFor(interaction.guild.members.me)?.has(PermissionFlagsBits.MentionEveryone);
                const pingNote = !wantsPing || canPing ? '' : ' note: okite currently lacks Mention Everyone there.';
                logInBackground(interaction.guild, {
                    title: 'message scheduled by okite',
                    kind: 'moderation',
                    color: COLORS.info,
                    fields: [
                        { name: 'id', value: `\`${id.slice(0, 8)}\``, inline: true },
                        { name: 'channel', value: `<#${channel.id}>`, inline: true },
                        { name: 'moderator', value: who(interaction.user), inline: true },
                        { name: 'send at', value: `<t:${parsed.unix}:F> (<t:${parsed.unix}:R>)` },
                        { name: 'message', value: content?.trim() ? clip(content, 1000) : '' },
                        { name: 'files', value: savedFiles.map(describeAttachment).join('\n') }
                    ]
                });
                const row = new ActionRowBuilder().addComponents(
                    new ButtonBuilder().setCustomId(`schedcancel:${id}`).setLabel('Cancel').setStyle(ButtonStyle.Danger)
                );
                return interaction.editReply({
                    content: `scheduled \`${id.slice(0, 8)}\` in <#${channel.id}> for <t:${parsed.unix}:F> (<t:${parsed.unix}:R>)${savedFiles.length ? ` with ${savedFiles.length} file${savedFiles.length === 1 ? '' : 's'}` : ''}.${pingNote}`,
                    components: [row]
                });
            }
            await interaction.deferReply({ ephemeral: true });
            const wantsPing = /@(everyone|here)\b/.test(content || '');
            const canPing = wantsPing && channel.permissionsFor(interaction.guild.members.me)?.has(PermissionFlagsBits.MentionEveryone);
            const pingNote = !wantsPing || canPing ? '' : ' okite lacks Mention Everyone there, so it went out without the ping.';
            let sent;
            try {
                sent = await channel.send({
                    content: content?.trim() ? content.slice(0, 2000) : undefined,
                    files: files.map(f => ({ attachment: f.url, name: f.name, description: f.description ?? undefined })),
                    allowedMentions: { parse: canPing ? ['users', 'roles', 'everyone'] : ['users', 'roles'] }
                });
            } catch (err) { return interaction.editReply('send failed'); }
            logInBackground(interaction.guild, {
                title: 'message sent by okite',
                kind: 'moderation',
                color: COLORS.info,
                fields: [
                    { name: 'channel', value: `<#${channel.id}>`, inline: true },
                    { name: 'moderator', value: who(interaction.user), inline: true },
                    { name: 'message', value: content ? clip(content, 1000) : '' },
                    { name: 'files', value: files.map(describeAttachment).join('\n') },
                    { name: 'pinged', value: canPing ? (/@everyone\b/.test(content) ? '@everyone' : '@here') : '' },
                    { name: 'link', value: sent.url }
                ]
            });
            await interaction.editReply(`sent in <#${channel.id}>${files.length ? ` with ${files.length} file${files.length === 1 ? '' : 's'}` : ''}: ${sent.url}${pingNote}`);
            return relayStaffCommand(interaction, sent, content);
        }

        if (commandName === 'lock' || commandName === 'unlock') {
            const isLocking = commandName === 'lock';
            const targetChannel = options.getChannel('channel') || interaction.channel;

            if (!targetChannel.isTextBased()) {
                return interaction.reply({ content: 'target must be a text channel.', ephemeral: true });
            }
            if (!isLocking && await isSealedLogChannel(guildId, targetChannel.id, perms)) {
                return interaction.reply({ content: 'log channels are sealed. admin required.', ephemeral: true });
            }

            await interaction.deferReply({ ephemeral: true });

            let affectedRoleIds = [];

            if (isLocking) {
                let lockedRoleIds = [];
                let everyoneOverwrite = targetChannel.permissionOverwrites.cache.get(interaction.guild.id);
                
                const everyoneWasDenied = everyoneOverwrite && everyoneOverwrite.deny.has(PermissionFlagsBits.SendMessages);
                if (!everyoneWasDenied) {
                    lockedRoleIds.push(interaction.guild.id);
                }

                targetChannel.permissionOverwrites.cache.forEach((overwrite, id) => {
                    if (overwrite.type === 0 && id !== interaction.guild.id) {
                        if (overwrite.allow.has(PermissionFlagsBits.SendMessages)) {
                            lockedRoleIds.push(id);
                        }
                    }
                });

                affectedRoleIds = lockedRoleIds;

                for (const roleId of lockedRoleIds) {
                    await targetChannel.permissionOverwrites.edit(roleId, {
                        SendMessages: false,
                        SendMessagesInThreads: false
                    }).catch(() => null);
                }

                if (everyoneWasDenied) {
                    await targetChannel.permissionOverwrites.edit(interaction.guild.id, {
                        SendMessages: false,
                        SendMessagesInThreads: false
                    }).catch(() => null);
                }

                if (process.env.MONGODB_URI) {
                    await Guild.findOneAndUpdate(
                        { guildId: interaction.guildId },
                        { $pull: { lockedChannels: { channelId: targetChannel.id } } }
                    );
                    await Guild.findOneAndUpdate(
                        { guildId: interaction.guildId },
                        { $push: { lockedChannels: { channelId: targetChannel.id, lockedRoleIds } } }
                    );
                }
            } else {
                let rolesToRestore = [];
                let dbRecordFound = false;

                if (process.env.MONGODB_URI) {
                    const guildConfig = await Guild.findOne({ guildId: interaction.guildId });
                    const record = guildConfig?.lockedChannels?.find(c => c.channelId === targetChannel.id);
                    if (record) {
                        rolesToRestore = record.lockedRoleIds;
                        dbRecordFound = true;

                        guildConfig.lockedChannels = guildConfig.lockedChannels.filter(c => c.channelId !== targetChannel.id);
                        await guildConfig.save();
                    }
                }

                if (!dbRecordFound) {
                    targetChannel.permissionOverwrites.cache.forEach((overwrite, id) => {
                        if (overwrite.type === 0 && id !== interaction.guild.id) {
                            if (overwrite.deny.has(PermissionFlagsBits.SendMessages)) {
                                rolesToRestore.push(id);
                            }
                        }
                    });
                    if (rolesToRestore.length === 0) {
                        rolesToRestore.push(interaction.guild.id);
                    }
                }

                affectedRoleIds = rolesToRestore;

                for (const roleId of rolesToRestore) {
                    if (roleId === interaction.guild.id) {
                        await targetChannel.permissionOverwrites.edit(roleId, {
                            SendMessages: null,
                            SendMessagesInThreads: null
                        }).catch(() => null);
                    } else {
                        await targetChannel.permissionOverwrites.edit(roleId, {
                            SendMessages: true,
                            SendMessagesInThreads: true
                        }).catch(() => null);
                    }
                }
            }

            const notice = isLocking ? 'channel locked.' : 'channel unlocked.';

            logInBackground(interaction.guild, {
                title: isLocking ? 'channel locked' : 'channel unlocked',
                kind: 'moderation',
                color: isLocking ? COLORS.danger : COLORS.good,
                fields: [
                    { name: 'moderator', value: who(interaction.user), inline: true },
                    { name: 'channel', value: `<#${targetChannel.id}>`, inline: true },
                    { name: isLocking ? 'roles locked' : 'roles restored', value: affectedRoleIds.map(id => id === interaction.guild.id ? '@everyone' : `<@&${id}>`).join(', ') }
                ]
            });

            await targetChannel.send(notice).catch(() => null);
            return interaction.editReply(`channel <#${targetChannel.id}> ${isLocking ? 'locked' : 'unlocked'}.`);
        }

        if (MOD_ACTIONS[commandName]) {
            const spec = MOD_ACTIONS[commandName];
            const allowed = perms.has(spec.flag) || perms.has(PermissionFlagsBits.Administrator)
                || (PROXY_MOD_COMMANDS.includes(commandName) && await canUseProxyMod(interaction.guild, interaction.member));
            if (!allowed) {
                return interaction.reply({ content: `missing permission: **${spec.label}**`, ephemeral: true });
            }
            await interaction.deferReply({ ephemeral: true });
            return runModAction(interaction, commandName);
        }

        if (commandName === 'ban') {
            const allowed = perms.has(PermissionFlagsBits.BanMembers) || perms.has(PermissionFlagsBits.Administrator)
                || await canUseProxyMod(interaction.guild, interaction.member);
            if (!allowed) {
                return interaction.reply({ content: 'missing permission: **Ban Members**', ephemeral: true });
            }
            await interaction.deferReply({ ephemeral: true });
            const blockedBan = await gateAntiNuke(interaction, 'ban');
            if (blockedBan) return interaction.editReply(blockedBan);

            const target = options.getUser('user');
            const urgent = options.getBoolean('urgent') ?? false;
            const durationInput = options.getString('duration');
            const banDuration = durationInput ? parseDuration(durationInput) : null;
            if (durationInput && !banDuration) return interaction.editReply(BAD_DURATION);
            if (target.id === client.user.id) return interaction.editReply(selfReply());
            if (target.id === interaction.user.id) return interaction.editReply(pick(QUIPS.self));
            const banRank = await outranked(interaction, target.id);
            if (banRank) return interaction.editReply(banRank);
            const [resolved, member, alreadyBanned] = await Promise.all([
                resolveRuleFields(guildId, options.getString('rule'), options.getString('reason') || (options.getString('rule') ? null : 'no reason given')),
                interaction.guild.members.fetch(target.id).catch(() => null),
                banOf(interaction.guild, target.id)
            ]);
            if (resolved.error) return interaction.editReply(resolved.error);
            const reason = resolved.reason;
            if (member) {
                if (!member.bannable) return interaction.editReply(pick(QUIPS.aboveOkite));
                if (interaction.guild.ownerId !== interaction.user.id && interaction.member.roles.highest.comparePositionTo(member.roles.highest) <= 0) {
                    return interaction.editReply('their top role is as high as yours or higher.');
                }
            }

            if (alreadyBanned) {
                return interaction.editReply(`**${target.username}** already banned${urgent ? '; use /purge to remove messages' : ''}`);
            }

            const silent = options.getBoolean('silent') ?? false;
            const dm = await dmUser({ modNote: options.getString('modnote') ?? null, guild: interaction.guild, user: target, action: 'ban', reason, rule: resolved.ruleId ? resolved.snapshot : null, duration: banDuration ?? { permanent: true, label: 'Permanent' }, moderator: interaction.user, silent, urgent });
            const key = `${interaction.guildId}:${target.id}`;
            botBans.add(key);
            let purge = null;
            if (urgent) {
                urgentBans.set(key, Date.now() + 15 * 60 * 1000);
                forgetCachedMessagesBy(interaction.guildId, target.id);
            }
            const banCall = interaction.guild.members.ban(target, {
                deleteMessageSeconds: urgent ? 7 * 24 * 60 * 60 : 0,
                reason: `${interaction.user.tag}: ${reason}`.slice(0, 500)
            });
            if (urgent) purge = urgentPurge(interaction.guild, target.id, (await getAutoPurge(interaction.guildId)).banCleanupDays, banCall.then(() => true, () => false));
            try {
                await banCall;
            } catch (err) {
                botBans.delete(key);
                urgentBans.delete(key);
                return interaction.editReply(`ban failed.`);
            }
            setTimeout(() => botBans.delete(key), 30000).unref();

            const infraction = await createInfraction({
                guild_id: interaction.guildId,
                target_user_id: target.id,
                moderator_id: interaction.user.id,
                rule_id: resolved.ruleId,
                rule_text_snapshot: resolved.ruleId ? resolved.snapshot : (urgent ? `${reason} (urgent: messages deleted immediately, nothing saved)` : reason),
                ...(resolved.reasonColumn ? { reason: urgent ? `${resolved.reasonColumn} (urgent: messages deleted immediately, nothing saved)` : resolved.reasonColumn } : {}),
                action_type: 'ban',
                ...durationColumns(banDuration)
            });
            const timed = banDuration && !banDuration.permanent;

            const logsOn = await snapshotsOn(interaction.guildId);
            const logReady = logsOn && Boolean(await getLogChannel(interaction.guild, 'messages'));
            const askNoLog = !urgent && infraction && database && !logReady;
            const lookbackDays = askNoLog ? (await getAutoPurge(interaction.guildId)).banCleanupDays : null;
            await interaction.editReply({ components: askNoLog ? [noLogButtons(target.id, infraction.case_number)] : [], content:
                `banned **${target.username}**${timed ? ` for ${banDuration.label}` : ''}${infraction ? ` (infraction #${infraction.case_number})` : ''}.${dmNote(dm)}` +
                (timed && timedColumnsMissing() ? ' the database is missing the duration columns, so this ban will not lift itself.' : '') +
                (urgent
                    ? ' clearing their messages now, nothing is saved. if this was illegal content, report it with Discord\'s Report Message and to your national hotline.'
                    : (!database ? ' (no database configured, so no transcript or snapshot.)' : logReady ? ' building the transcript now.' : ` ${!logsOn ? NO_LOGS_CHOICE(lookbackDays) : NO_LOG_CHOICE(lookbackDays)}`))
            });

            const banLog = logInBackground(interaction.guild, {
                title: infraction ? `${urgent ? 'urgent ban' : 'member banned'}: infraction #${infraction.case_number}` : (urgent ? 'urgent ban' : 'member banned'),
                kind: 'moderation',
                color: COLORS.danger,
                fields: [
                    { name: 'user', value: who(target), inline: true },
                    { name: 'moderator', value: who(interaction.user), inline: true },
                    { name: 'rule', value: resolved.ruleId ? `\`${resolved.ruleId}\`` : 'custom', inline: true },
                    { name: 'reason', value: reason },
                    { name: 'mod note', value: options.getString('modnote') ?? '' },
                    { name: 'duration', value: banDuration ? banDuration.label : 'Permanent', inline: true },
                    { name: 'messages', value: urgent ? 'immediate deletion' : 'retained' },
                    ...(urgent ? [
                        { name: 'transcript', value: 'skipped' },
                        { name: 'attachments', value: 'skipped' }
                    ] : [])
                ]
            });

            if (purge) {
                purge.then(async (removed) => {
                    forgetCachedMessagesBy(interaction.guildId, target.id);
                    if (database) await database.from('message_index').delete().eq('guild_id', interaction.guildId).eq('user_id', target.id);
                    await interaction.followUp({ content: `cleared **${removed}** message${removed === 1 ? '' : 's'} from **${target.username}**; nothing saved`, ephemeral: true }).catch(() => null);
                }).catch(err => console.error('urgent purge error:', err));
            }

            if (!urgent && infraction && database && logReady) {
                runBanSnapshot({
                    guild: interaction.guild,
                    banLog,
                    target,
                    infraction,
                    moderatorId: interaction.user.id,
                    deleteAfter: true,
                    channelId: interaction.channelId,
                    notify: (text, files) => interaction.followUp({ content: text, ephemeral: true, ...(files ? { files } : {}) }).catch(() => null)
                }).catch(err => console.error('ban snapshot error:', err));
            }
            return;
        }

        if (commandName === 'purge') {
            if (!isMod) {
                return interaction.reply({ content: 'missing permission: **Manage Messages**', ephemeral: true });
            }
            const users = ['user1', 'user2', 'user3']
                .map(n => options.getUser(n))
                .filter((u, i, arr) => u && arr.findIndex(x => x?.id === u.id) === i);
            return runFilteredPurge(interaction, {
                count: options.getInteger('count'), users, has: options.getString('keyword'), exact: options.getBoolean('exact') ?? false,
                channels: options.getString('channels'), category: options.getChannel('category')?.id, since: options.getString('since')
            });
        }

        if (commandName === 'obliterate') {
            if (!isMod) {
                return interaction.reply({ content: 'missing permission: **Manage Messages**', ephemeral: true });
            }
            const target = options.getUser('user');
            if (target.id === client.user.id) return interaction.reply({ content: selfReply(), ephemeral: true });
            const purgeRank = await outranked(interaction, target.id);
            if (purgeRank) return interaction.reply({ content: purgeRank, ephemeral: true });
            if (userPurgeRuns.has(guildId)) return interaction.reply({ content: 'obliteration already running', ephemeral: true });
            return runUserPurge(interaction, target);
        }

        if (commandName === 'infraction') {
            if (!isMod) {
                return interaction.reply({ content: 'missing permission: **Manage Messages**', ephemeral: true });
            }
            if (!database) {
                return interaction.reply({ content: 'infractions aren\'t configured on this instance.', ephemeral: true });
            }

            const sub = options.getSubcommand();
            await interaction.deferReply({ ephemeral: true });

            if (sub === 'view') {
                const id = options.getInteger('id');
                const row = await getInfraction(guildId, id);
                if (!row) return interaction.editReply(`infraction #${id} not found.`);
                return interaction.editReply(await renderInfractionCard({ guild: interaction.guild, row }));
            }

            if (sub === 'user' || sub === 'moderator') {
                const target = options.getUser('user');
                const payload = await renderInfractionList({ guild: interaction.guild, sub, target });
                if (!payload.total) return interaction.editReply(payload);

                logInBackground(interaction.guild, {
                    title: sub === 'user' ? 'infraction history viewed' : 'moderator history viewed',
                    kind: 'citation',
                    color: COLORS.muted,
                    fields: [
                        { name: 'moderator', value: who(interaction.user), inline: true },
                        { name: 'target', value: who(target), inline: true },
                        { name: 'records', value: String(payload.total), inline: true }
                    ]
                });
                return interaction.editReply(payload);
            }

            if (sub === 'recent') {
                const recent = await recentCases(interaction.guild).catch(err => { console.error('infraction recent error:', err); return null; });
                if (!recent) return interaction.editReply('failed to fetch infractions.');
                if (!recent.rows.length) return interaction.editReply('no infractions recorded yet.');
                return interaction.editReply(renderRecentCases(interaction.guild, recent.rows, recent.labels, 0, recent.names));
            }

            if (sub === 'add') {
                const target = options.getUser('user');
                const reasonText = options.getString('reason');
                const ruleInput = options.getString('rule');
                if (target.id === client.user.id) return interaction.editReply(selfReply());
                if (target.id === interaction.user.id) return interaction.editReply(pick(QUIPS.self));
                if (target.bot) return interaction.editReply('can\'t record an infraction against a bot.');
                const warnRank = await outranked(interaction, target.id);
                if (warnRank) return interaction.editReply(warnRank);

                const durationInput = options.getString('duration');
                const parsedDuration = durationInput ? parseDuration(durationInput) : null;
                if (durationInput && !parsedDuration) return interaction.editReply(BAD_DURATION);

                const resolved = await resolveRuleFields(guildId, ruleInput, reasonText);
                if (resolved.error) return interaction.editReply(resolved.error);
                const { ruleId, snapshot, reasonColumn, reason } = resolved;

                const parent = interaction.parentMessage && interaction.parentMessage.author.id === target.id ? interaction.parentMessage : null;

                const row = await createInfraction({
                    guild_id: guildId,
                    target_user_id: target.id,
                    moderator_id: interaction.user.id,
                    rule_id: ruleId,
                    rule_text_snapshot: snapshot,
                    ...(reasonColumn ? { reason: reasonColumn } : {}),
                    action_type: 'manual',
                    message_link: parent?.url ?? null,
                    message_content: parent?.content || null,
                    ...durationColumns(parsedDuration)
                });
                if (!row) return interaction.editReply('failed to record the infraction.');
                const dm = await dmUser({ modNote: options.getString('modnote') ?? null, guild: interaction.guild, user: target, action: 'warn', reason, rule: ruleId ? snapshot : null, duration: parsedDuration, infraction: row, excerpt: parent?.content, excerptAttachments: parent?.attachments ?? null, moderator: interaction.user, silent: options.getBoolean('silent') ?? false });

                const payload = infractionAddedLog({
                    caseNumber: row.case_number,
                    moderator: interaction.user,
                    target,
                    ruleId,
                    ruleText: snapshot,
                    reason,
                    modNote: options.getString('modnote'),
                    durationLabel: parsedDuration ? parsedDuration.label : 'Permanent',
                    parent
                });

                if (parent && (await getAutoPurge(guildId)).parent) {
                    const logged = await sendLog(interaction.guild, payload);
                    if (!logged) return interaction.editReply(`recorded **#${row.case_number}**; logging failed, message left untouched.`);
                    await Promise.all([
                        parent.delete().catch(() => null),
                        interaction.editReply(`recorded infraction **#${row.case_number}** for **${target.username}** and deleted the message.${dmNote(dm)}`)
                    ]);
                    return;
                }

                logInBackground(interaction.guild, payload);
                return interaction.editReply(`recorded infraction **#${row.case_number}** for **${target.username}**.${dmNote(dm)}`);
            }

            if (sub === 'edit') {
                return editInfraction(interaction, options.getInteger('id'), {
                    reason: options.getString('reason'), rule: options.getString('rule'),
                    duration: options.getString('duration'), silent: options.getBoolean('silent')
                });
            }

            if (sub === 'void' || sub === 'restore') {
                return setInfractionVoid(interaction, options.getInteger('id'), sub === 'void', options.getString('reason'));
            }

            if (sub === 'delete') {
                return deleteInfraction(interaction, options.getInteger('id'));
            }
        }
    }

    const isRuleModal = interaction.isModalSubmit() && (interaction.customId === 'rule_add_modal' || interaction.customId.startsWith('rule_edit_modal:'));
    const isBanPrompt = interaction.isButton() && (interaction.customId.startsWith('ban_') || interaction.customId.startsWith('nolog_'));
    const isRulePage = interaction.isButton() && interaction.customId.startsWith('rulepage:');
    const canBan = perms && (perms.has(PermissionFlagsBits.BanMembers) || perms.has(PermissionFlagsBits.Administrator));
    if (!isMod && !(isRuleModal && isManager) && !(isRulePage && isManager) && !(isBanPrompt && canBan)) {
        return interaction.reply({ content: isBanPrompt ? 'missing permission: **Ban Members**' : 'missing permission.', ephemeral: true });
    }
    if (isBanPrompt && !canBan) {
        return interaction.reply({ content: 'missing permission: **Ban Members**', ephemeral: true });
    }

    if ((interaction.isMessageContextMenuCommand() && interaction.commandName === 'forward') ||
        (interaction.isModalSubmit() && interaction.customId.startsWith('forward:'))) {
        return handleForward(interaction);
    }

    if ((interaction.isMessageContextMenuCommand() && interaction.commandName === 'react') ||
        (interaction.isModalSubmit() && interaction.customId.startsWith('react_modal:'))) {
        return handleReaction(interaction, logReaction);
    }

    if (interaction.isMessageContextMenuCommand()) {
        const { commandName, targetMessage, user } = interaction;
        const targetUser = targetMessage.author;
    
        if (commandName.toLowerCase() === 'mark / purge range') {
            const start = markedpurgestarts.get(user.id); 

            if (!start || start.channelId !== interaction.channelId) {
                markedpurgestarts.set(user.id, {
                    channelId: interaction.channelId,
                    messageId: targetMessage.id
                });
                return interaction.reply({ 
                    content: 'initial point marked. right-click the endpoint and select **mark / purge range** to purge the range.', 
                    ephemeral: true 
                });
            }

            return await runRangePurge(interaction, { startId: start.messageId, endId: targetMessage.id, clearMark: true });
        }

        if (commandName === 'cite' || commandName === 'lookup') {
            const serverRules = await getServerRules(interaction.guildId);

            const options = serverRules.slice(0, 24).map(rule => {
                const desc = String(rule.desc || rule.description || '').trim();
                return {
                    label: clip(String(rule.label || rule.id), 100),
                    ...(desc ? { description: clip(desc, 100) } : {}),
                    value: rule.id
                };
            });

            options.push({
                label: 'custom',
                description: 'provide manually, reason(s) for this action.',
                value: 'custom'
            });

            const customId = `cite:${targetUser.id}:${targetMessage.id}`;
            const selectMenu = new StringSelectMenuBuilder()
                .setCustomId(customId)
                .setPlaceholder('select a rule violation')
                .addOptions(options);
            const row = new ActionRowBuilder().addComponents(selectMenu);
            return interaction.reply({
                content: `select a rule to cite for **${targetUser.username}**:`,
                components: [row],
                ephemeral: true
            });
        }

        if (commandName.toLowerCase() === 'reply') return interaction.showModal(replyModal(targetMessage.id));
    }

    if (interaction.isButton() && interaction.customId.startsWith('logid:')) {
        return interaction.reply({ content: '```\n' + interaction.customId.slice('logid:'.length) + '\n```', ephemeral: true });
    }

    if (interaction.isButton() && interaction.customId.startsWith('ar:')) {
        return handleAntiRaidButton(interaction);
    }

    if (interaction.isButton() && interaction.customId.startsWith('an:')) {
        return handleAntiNukeButton(interaction);
    }

    if (interaction.isButton() && interaction.customId.startsWith('invget:')) {
        const code = interaction.customId.slice('invget:'.length);
        return interaction.reply({ content: '```\nhttps://discord.gg/' + code + '\n```', ephemeral: true });
    }

    if (interaction.isButton() && interaction.customId.startsWith('invrev:')) {
        const code = interaction.customId.slice('invrev:'.length);
        if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild) && !interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
            return interaction.reply({ content: 'requires **Manage Server**.', ephemeral: true });
        }
        await interaction.deferReply({ ephemeral: true });
        const invites = await interaction.guild.invites.fetch().catch(() => null);
        const target = invites?.get(code);
        if (!target) return interaction.editReply(`invite \`${code}\` no longer exists.`);
        try {
            await target.delete(`revoked by ${interaction.user.tag ?? interaction.user.username} (${interaction.user.id})`);
        } catch {
            return interaction.editReply(`failed to revoke invite \`${code}\`. check bot permissions.`);
        }
        if (interaction.message) {
            const disableRevoke = (c) => {
                const j = c.toJSON();
                const walk = (node) => {
                    if (node.custom_id === `invrev:${code}`) {
                        node.disabled = true;
                        node.label = 'Revoked';
                    }
                    if (Array.isArray(node.components)) node.components.forEach(walk);
                };
                walk(j);
                return j;
            };
            await interaction.message.edit({ components: interaction.message.components.map(disableRevoke) }).catch(() => null);
        }
        return interaction.editReply(`revoked invite \`${code}\`.`);
    }

    if (interaction.isButton() && interaction.customId.startsWith('rulepage:')) {
        const [, rawPage, encodedQuery, encodedRule] = interaction.customId.split(':');
        const page = Number.parseInt(rawPage, 10) || 0;
        const serverRules = await getServerRules(interaction.guildId);
        const look = await guildLook(interaction.guild);
        if (encodedRule) {
            const ruleFilter = Buffer.from(encodedRule, 'base64url').toString('utf8');
            const { rule, block } = matchRule(serverRules, ruleFilter);
            if (!rule) return interaction.reply({ content: 'that rule no longer exists.', ephemeral: true });
            return interaction.update(renderRuleList(block ?? [rule], page, { ...look, showCount: false, ruleFilter }));
        }
        if (encodedQuery) {
            const query = Buffer.from(encodedQuery, 'base64url').toString('utf8');
            return interaction.update({ ...renderRuleSearch(serverRules, query, page, look), allowedMentions: { parse: [] } });
        }
        return interaction.update(renderRuleList(serverRules, page, look));
    }

    if (interaction.isButton() && interaction.customId.startsWith('nolog_')) {
        const [action, userId, caseNumber] = interaction.customId.split(':');
        if (action === 'nolog_keep') {
            return interaction.update({ content: `left their messages in place (infraction #${caseNumber}), decided by ${interaction.user}.`, components: [], allowedMentions: { parse: [] } });
        }
        await interaction.deferUpdate();
        const { messages } = await fetchSnapshot(interaction.guild, await collectUserRefs(interaction.guild, userId, (await getAutoPurge(interaction.guildId)).banCleanupDays));
        if (messages.length) await deleteSnapshotMessages(interaction.guild, messages);
        console.log(`purged ${messages.length} message(s) for infraction #${caseNumber} with no transcript, decided by ${interaction.user.id}`);
        return interaction.editReply({ content: `${messages.length} message(s) purged without a transcript (infraction #${caseNumber}), decided by ${interaction.user}.`, components: [], allowedMentions: { parse: [] } });
    }

    if (interaction.isButton() && /^ban_(keep|remove):/.test(interaction.customId)) {
        const [action, caseNumber, logChannelId, logMessageId] = interaction.customId.split(':');
        await interaction.deferUpdate();
        if (action === 'ban_remove') {
            const { data: row, error } = await database.from('infractions').select('evidence_urls').eq('guild_id', interaction.guildId).eq('case_number', Number(caseNumber)).maybeSingle();
            if (error || !row) return interaction.followUp({ content: 'archive removal failed.', ephemeral: true });
            const evidence = row?.evidence_urls || [];
            const remaining = [];
            let removed = 0;
            for (const ref of evidence.filter(r => r.startsWith('msg:'))) {
                const [, channelId, messageId] = ref.split(':');
                const channel = interaction.guild.channels.cache.get(channelId) ?? await interaction.guild.channels.fetch(channelId).catch(() => null);
                if (await channel?.messages.delete(messageId).then(() => true).catch(err => err.code === 10008)) removed++;
                else remaining.push(ref);
            }
            await database.from('infractions').update({ evidence_urls: [...evidence.filter(r => !r.startsWith('msg:')), ...remaining] }).eq('guild_id', interaction.guildId).eq('case_number', Number(caseNumber));
            if (remaining.length || !removed) return interaction.followUp({ content: 'archive removal failed.', ephemeral: true });
        }
        const decision = action === 'ban_keep' ? 'archived' : 'erased';
        const note = `Attachments ${decision} by <@${interaction.user.id}> (@${plainText(interaction.user.username)})`;
        await updateBanLog(interaction.guild, logChannelId, logMessageId, decision);
        const container = isV2Message(interaction.message);
        const card = new ContainerBuilder()
            .addTextDisplayComponents(textBlock(note))
            .addSeparatorComponents(divider())
            .addTextDisplayComponents(textBlock(`-# Infraction #${caseNumber} | <t:${Math.floor(Date.now() / 1000)}:f>`));
        const ping = archivePromptPing(interaction.message);
        const edit = container
            ? { flags: V2_FLAG, components: [...ping.components, card], allowedMentions: ping.allowedMentions }
            : { content: ping.content + note, embeds: [], components: [], allowedMentions: ping.allowedMentions };
        return interaction.message?.edit(edit).catch(err => console.error('archive prompt edit error:', err.message));
    }

    if (interaction.isButton() && interaction.customId.startsWith('ban_')) {
        const [action, id, logChannelId, logMessageId] = interaction.customId.split(':');
        await interaction.deferUpdate();
        const pending = database ? await claimPendingBan(id) : null;
        const containerPrompt = isV2Message(interaction.message);
        if (!pending || pending.guild_id !== interaction.guildId) {
            const note = 'prompt expired or already used.';
            return interaction.followUp({ content: note, ephemeral: true });
        }

        const summary = await finalizeBan(interaction.guild, pending, { save: action === 'ban_save', by: interaction.user, logChannelId, logMessageId });
        if (containerPrompt) return;
        return interaction.editReply({ content: `${summary} decided by ${interaction.user}.`, components: [], allowedMentions: { parse: [] } });
    }

    if (interaction.isButton() && /^inf(act|page):/.test(interaction.customId)) {
        const refused = await refuseInfractionButton(interaction, isMod);
        if (refused) return interaction.reply({ content: refused, ephemeral: true, allowedMentions: { parse: [] } });
    }

    if (interaction.isButton() && interaction.customId.startsWith('infact:')) {
        const [, action, ref] = interaction.customId.split(':');
        if (!database) return interaction.reply({ content: 'infractions aren\'t configured on this instance.', ephemeral: true });

        if (action === 'edit' || action === 'void') {
            const row = await getInfraction(interaction.guildId, Number.parseInt(ref, 10));
            if (!row) return interaction.reply({ content: `infraction #${ref} not found.`, ephemeral: true });
            const allowDuration = action === 'edit' && canEditDuration(row);
            const input = new TextInputBuilder()
                .setCustomId('text')
                .setLabel(action === 'edit' ? 'New reason' : 'Why is it being voided?')
                .setStyle(TextInputStyle.Paragraph)
                .setMaxLength(action === 'edit' ? 1000 : 500)
                .setRequired(action !== 'edit');
            if (action === 'edit') {
                const current = row[reasonKey(row)];
                input.setPlaceholder(current ? `current: ${current}`.slice(0, 100) : 'leave blank to keep the current reason');
            }
            const modal = new ModalBuilder()
                .setCustomId(`infmodal:${action}:${ref}`)
                .setTitle(`${action === 'edit' ? 'Edit' : 'Void'} infraction #${ref}`)
                .addComponents(new ActionRowBuilder().addComponents(input));
            if (action === 'edit') {
                const rule = new TextInputBuilder().setCustomId('rule').setStyle(TextInputStyle.Short)
                    .setLabel('Rule ID or none to remove').setRequired(false).setMaxLength(100)
                    .setPlaceholder(`current: ${row.rule_id || 'none'}; leave blank to keep`.slice(0, 100));
                modal.addComponents(new ActionRowBuilder().addComponents(rule));
            }
            if (allowDuration) {
                const duration = new TextInputBuilder().setCustomId('duration').setStyle(TextInputStyle.Short)
                    .setLabel('Total duration from original start').setRequired(false).setMaxLength(64)
                    .setPlaceholder(`current: ${row.duration || 'permanent'}; e.g. 3d, 12h, perm`.slice(0, 100));
                modal.addComponents(new ActionRowBuilder().addComponents(duration));
            }
            return interaction.showModal(modal);
        }

        const clickedAt = Date.now();
        await interaction.deferReply({ ephemeral: true });
        const render = async () => {
            if (action === 'view') {
                const row = await getInfraction(interaction.guildId, Number.parseInt(ref, 10));
                if (!row) return `infraction #${ref} not found.`;
                return renderInfractionCard({ guild: interaction.guild, row });
            }
            const target = await client.users.fetch(ref).catch(() => ({ id: ref, username: ref }));
            return renderInfractionList({ guild: interaction.guild, sub: 'user', target });
        };
        if (action === 'restore') return setInfractionVoid(interaction, Number.parseInt(ref, 10), false, null);
        if (action === 'view' || action === 'history') {
            let timer;
            try {
                const payload = await Promise.race([render(), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timed out')), 12000); })]);
                const shown = await interaction.editReply(payload);
                console.log(`infraction ${action} ${ref}: rendered in ${Date.now() - clickedAt}ms`);
                return shown;
            } catch (err) {
                console.error(`infraction ${action} ${ref} failed after ${Date.now() - clickedAt}ms:`, err.message);
                return interaction.editReply('interaction failed. try again.').catch(() => null);
            } finally {
                clearTimeout(timer);
            }
        }
        return interaction.editReply('unknown action.');
    }

    if (interaction.isStringSelectMenu?.() && interaction.customId === 'infopen') {
        if (!isMod) return interaction.reply({ content: 'missing permission: **Manage Messages**', ephemeral: true });
        if (!database) return interaction.reply({ content: 'infractions aren\'t configured on this instance.', ephemeral: true });
        await interaction.deferReply({ ephemeral: true });
        const row = await getInfraction(interaction.guildId, Number.parseInt(interaction.values[0], 10));
        return interaction.editReply(row ? await renderInfractionCard({ guild: interaction.guild, row }) : `infraction #${interaction.values[0]} not found.`);
    }

    if (interaction.isButton() && interaction.customId.startsWith('infpage:')) {
        const [, sub, targetId, page] = interaction.customId.split(':');
        if (!database) return interaction.update({ content: 'infractions aren\'t configured on this instance.', embeds: [], components: [] });
        await interaction.deferUpdate().catch(() => null);
        const target = await client.users.fetch(targetId).catch(() => ({ id: targetId, username: targetId }));
        const payload = await renderInfractionList({ guild: interaction.guild, sub, target, page: Number.parseInt(page, 10) || 0 });
        try {
            return await interaction.editReply(asMessage(payload));
        } catch (err) {
            console.error('history page update error:', err.message);
            return interaction.followUp({ ...asMessage(payload), ephemeral: true }).catch(() => null);
        }
    }

    if (interaction.isStringSelectMenu()) {
        const { customId, values } = interaction;
        const [action, targetUserId, targetMessageId] = customId.split(':');
        const selectedValue = values[0];

        if (selectedValue === 'custom') {
            const modal = new ModalBuilder()
                .setCustomId(`modal:${action}:${targetUserId}:${targetMessageId}`)
                .setTitle(`Custom Reason for ${action.toUpperCase()}`);

            const reasonInput = new TextInputBuilder()
                .setCustomId('reason')
                .setLabel('Reason')
                .setStyle(TextInputStyle.Paragraph)
                .setPlaceholder('type the reason here...')
                .setRequired(true);

            const row = new ActionRowBuilder().addComponents(reasonInput);
            modal.addComponents(row);

            return interaction.showModal(modal);
        }

        const serverRules = await getServerRules(interaction.guildId);
        const selectedRule = matchRule(serverRules, selectedValue).rule;
        if (!selectedRule) return interaction.reply({ content: 'rule not found.', ephemeral: true });

        await handleModerationAction(interaction, action, targetUserId, targetMessageId, selectedRule.text, selectedRule.id);
    }

    if (interaction.isModalSubmit()) {
        const { customId, fields } = interaction;

        if (isRuleModal) {
            if (!isManager) {
                return interaction.reply({ content: 'missing permission: **Manage Channels**', ephemeral: true });
            }
            if (!process.env.MONGODB_URI) return interaction.reply({ content: 'rules need a database.', flags: MessageFlags.Ephemeral });
            await interaction.deferReply({ ephemeral: true });
            const editing = customId.startsWith('rule_edit_modal:');
            const revision = customId.slice('rule_edit_modal:'.length);
            const previous = editing ? (await getServerRules(interaction.guildId)).find(rule => ruleRevision(rule) === revision) : null;
            const stale = 'rule changed or was removed. reopen `/rule edit` to try again.';
            if (editing && !previous) return interaction.editReply(stale);
            const id = previous?.id ?? fields.getTextInputValue('rule_id').trim();
            const label = fields.getTextInputValue('rule_label').trim();
            const desc = fields.getTextInputValue('rule_desc').trim();
            const text = fields.getTextInputValue('rule_text').trim();

            let rule;
            try {
                const group = editing ? fields.getTextInputValue('rule_group') : undefined;
                rule = validateRule({ id, label, desc, text, group }, previous);
            } catch (error) {
                return interaction.editReply(error.message);
            }

            if (editing) {
                if (ruleRevision(rule) === revision) return interaction.editReply('rule unchanged.');
                await initializeServerRules(interaction.guildId);
                const result = await Guild.updateOne({
                    guildId: interaction.guildId,
                    rules: { $elemMatch: { id, label: previous.label, desc: previous.desc, text: previous.text, group: previous.group ?? null } }
                }, { $set: { 'rules.$': rule, rulesConfigured: true } }, { runValidators: true });
                if (!result.matchedCount) return interaction.editReply(stale);
            } else if (!(await appendServerRules(interaction.guildId, [rule]))) {
                return interaction.editReply('that rule ID already exists.');
            }
            logInBackground(interaction.guild, {
                title: editing ? 'rule edited' : 'rule added',
                kind: 'server',
                fields: [
                    { name: 'moderator', value: who(interaction.user), inline: true },
                    { name: 'rule id', value: `\`${id}\``, inline: true },
                    { name: 'label', value: label },
                    { name: 'description', value: desc },
                    { name: 'text', value: quotedRuleText(text, 1000) }
                ]
            });
            const suffix = await syncRuleChannels(interaction.guild);
            return interaction.editReply({ content: `${editing ? 'updated' : 'added'} rule \`${id}\` (${label}).${suffix}`, allowedMentions: { parse: [] } });
        }

        if (customId.startsWith('infmodal:')) {
            const [, action, ref] = customId.split(':');
            if (!isMod) return interaction.reply({ content: 'missing permission: **Manage Messages**', ephemeral: true });
            await interaction.deferReply({ ephemeral: true });
            const text = fields.getTextInputValue('text').trim();
            const id = Number.parseInt(ref, 10);
            if (action === 'edit') return editInfraction(interaction, id, {
                reason: text, rule: fields.fields.get('rule')?.value, duration: fields.fields.get('duration')?.value?.trim()
            });
            if (!text) return interaction.editReply('that can\'t be empty.');
            return setInfractionVoid(interaction, id, true, text);
        }

        if (customId.startsWith('reply_modal:')) return handleStaffReply(interaction);

        const [, action, targetUserId, targetMessageId] = customId.split(':');
        const reason = fields.getTextInputValue('reason');

        await handleModerationAction(interaction, action, targetUserId, targetMessageId, reason, 'custom');
    }
}

client.rest.on('rateLimited', (info) => console.warn(`rate limited: ${info.method} ${info.route} for ${info.timeToReset}ms (global: ${info.global}, limit: ${info.limit})`));
client.rest.on('invalidRequestWarning', (info) => console.warn(`invalid requests: ${info.count} in this window, resets in ${info.remainingTime}ms`));

client.on(Events.InteractionCreate, (interaction) => {
    handleInteraction(interaction).catch(async (err) => {
        if (err.name === 'RateLimitError') {
            console.warn(`interaction rate limited: ${err.route} for ${err.retryAfter}ms (scope: ${err.scope})`);
            if (interaction.isChatInputCommand() && interaction.commandName === 'ping' &&
                !interaction.replied && !interaction.deferred &&
                err.route === '/interactions/:id/:token/callback') {
                await interaction.channel?.send({
                    content: 'slash ratelimited',
                    allowedMentions: { parse: [] }
                }).catch(() => {});
            }
            return;
        }
        console.error('interaction error:', err);
        if (interaction.isAutocomplete?.()) return;
        const content = `command failed. check logs.`;
        try {
            if (interaction.deferred || interaction.replied) await interaction.editReply({ content, components: [], embeds: [] });
            else await interaction.reply({ content, ephemeral: true });
        } catch { }
    });
});

async function handleModerationAction(interaction, action, targetUserId, targetMessageId, reason, ruleId = null, { silent = false, modNote = null, citationReason = null } = {}) {
    await interaction.deferReply({ ephemeral: true });

    const channel = interaction.channel;

    try {
        const targetMessage = await channel.messages.fetch(targetMessageId).catch(() => null);

        if (action === 'cite' || action === 'lookup') {
            if (!targetMessage) {
                return interaction.editReply(`original message not found.`);
            }
            if (targetMessage.author.id === client.user.id) return interaction.editReply(selfReply());
            const citeRank = await outranked(interaction, targetMessage.author.id);
            if (citeRank) return interaction.editReply(citeRank);

            const fileInfo = Array.from(targetMessage.attachments.values()).map(describeAttachment);

            const infraction = await createInfraction({
                guild_id: interaction.guildId,
                target_user_id: targetMessage.author.id,
                moderator_id: interaction.user.id,
                rule_id: ruleId,
                rule_text_snapshot: reason,
                reason: citationReason,
                action_type: 'lookup',
                message_link: targetMessage.url,
                message_content: targetMessage.content || null,
                evidence_urls: []
            });
            const caseTag = infraction ? ` (infraction #${infraction.case_number})` : '';
            const dm = await dmUser({ guild: interaction.guild, user: targetMessage.author, action: 'cite', reason: ruleId && ruleId !== 'custom' ? citationReason : reason, rule: ruleId && ruleId !== 'custom' ? reason : null, excerpt: targetMessage.content, excerptAttachments: targetMessage.attachments ?? null, infraction, moderator: interaction.user, modNote, silent });

            const notice = `staff notice for <@${targetMessage.author.id}>${caseTag}:\n${dashBullets(reason)}`;
            const noticePromise = notice.length <= 2000
                ? targetMessage.reply(notice)
                : targetMessage.reply({
                    content: `staff notice for <@${targetMessage.author.id}>${caseTag}. see the attached text.`,
                    files: [new AttachmentBuilder(Buffer.from(reason), { name: 'staff-notice.txt' })],
                    allowedMentions: { users: [targetMessage.author.id], repliedUser: false }
                });
            noticePromise.catch(() => null);
            const logPromise = sendLog(interaction.guild, {
                title: infraction ? `rule citation: infraction #${infraction.case_number}` : 'rule citation',
                kind: 'citation',
                color: COLORS.danger,
                fields: [
                    { name: 'moderator', value: who(interaction.user), inline: true },
                    { name: 'cited user', value: who(targetMessage.author), inline: true },
                    { name: 'channel', value: `<#${interaction.channelId}>`, inline: true },
                    { name: 'rule', value: ruleId === 'custom' ? 'custom' : `\`${ruleId}\``, inline: true },
                    { name: 'sent at', value: targetMessage.createdAt.toISOString(), inline: true },
                    { name: 'message id', value: targetMessage.id, inline: true },
                    { name: 'staff notice', value: ruleId === 'custom' ? clip(reason) : quotedRuleText(reason, 1000) },
                    { name: 'reason', value: citationReason },
                    { name: 'cited message', value: clip(targetMessage.content) || '*(no text)*' },
                    { name: 'files (not saved)', value: fileInfo.join('\n') },
                    { name: 'embeds / stickers', value: (targetMessage.embeds.length || targetMessage.stickers.size) ? `${targetMessage.embeds.length} embed(s), ${targetMessage.stickers.size} sticker(s)` : '' },
                    { name: 'was a reply to', value: targetMessage.reference?.messageId },
                    { name: 'jump', value: targetMessage.url }
                ]
            });
            const [, logged] = await Promise.all([noticePromise, logPromise]);
            if (!logged) {
                return interaction.editReply('logging failed; citation and parent message left untouched.');
            }
            if (infraction) {
                const citeChan = await getLogChannel(interaction.guild, 'citation').catch(() => null);
                const modChan = await getLogChannel(interaction.guild, 'moderation').catch(() => null);
                if (modChan && modChan.id !== citeChan?.id) {
                    logInBackground(interaction.guild, infractionAddedLog({
                        caseNumber: infraction.case_number,
                        moderator: interaction.user,
                        target: targetMessage.author,
                        ruleId,
                        ruleText: reason,
                        reason: citationReason || (ruleId === 'custom' ? reason : ''),
                        modNote,
                        jumpUrl: logged?.url || null
                    }));
                }
            }

            if (!(await getAutoPurge(interaction.guildId)).parent) {
                return interaction.editReply(`rule citation posted${caseTag}. the cited message was left in place (parent auto-purge is off).${dmNote(dm)}`);
            }
            await Promise.all([
                targetMessage.delete().catch(() => null),
                interaction.editReply(`rule citation posted${caseTag} & parent message deleted.${dmNote(dm)}`)
            ]);
            return;
        }
    } catch (error) {
        console.error(error);
        return interaction.editReply(`command failed.`);
    }
}

function purgeKeywordMatcher(keyword, exact) {
    if (keyword === null) return null;
    const needle = keyword.toLowerCase();
    if (!exact) return content => content.toLowerCase().includes(needle);
    const literal = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const word = '[\\p{L}\\p{M}\\p{N}\\p{Pc}]';
    const pattern = new RegExp(`(?<!${word})${literal}(?!${word})`, 'u');
    return content => pattern.test(content.toLowerCase());
}

async function collectRecentMessages(channel, beforeId, count, userIds = [], matchesKeyword = null) {
    const out = [];
    let before = beforeId;
    let scanned = 0;
    const scanLimit = userIds.length && matchesKeyword === null ? 3000 : count;
    while (out.length < count && scanned < scanLimit) {
        const limit = Math.min(100, scanLimit - scanned);
        const batch = await channel.messages.fetch({ limit, before });
        if (batch.size === 0) break;
        scanned += batch.size;
        for (const m of batch.values()) {
            if (out.length >= count || (userIds.length && !userIds.includes(m.author.id))) continue;
            if (matchesKeyword && !matchesKeyword(m.content ?? '')) continue;
            out.push(m);
        }
        if (batch.size < limit) break;
        before = batch.last().id;
    }
    return out;
}

async function collectUserMessagesInChannel(channel, userIds, count, beforeId) {
    const found = new Map();
    const searched = await searchUserMessages(channel.guild, userIds, {
        channelId: channel.id,
        beforeId,
        shouldStop: () => found.size >= count,
        onPage: async (_, list) => list.forEach(m => found.set(m.id, m))
    });
    if (!searched.ok) return null;
    const recent = await channel.messages.fetch({ limit: 100, ...(beforeId ? { before: beforeId } : {}) }).catch(() => null);
    for (const m of recent?.values?.() ?? []) if (userIds.includes(m.author.id)) found.set(m.id, m);
    return [...found.values()].sort((x, y) => y.createdTimestamp - x.createdTimestamp).slice(0, count);
}

async function runCountPurge(interaction, { count, users = [], beforeId, extraMessages = [], keyword = null, exact = false, commandMessage = null }) {
    await interaction.deferReply({ ephemeral: true });
    if (await isSealedLogChannel(interaction.guildId, interaction.channelId, interaction.memberPermissions)) {
        return interaction.editReply('log channels are sealed. admin required.');
    }
    if (!interaction.channel.permissionsFor(interaction.guild.members.me).has(PermissionFlagsBits.ManageMessages)) {
        return interaction.editReply('missing **Manage Messages** in this channel');
    }
    if (exact && keyword === null) return interaction.editReply('exact matching requires a keyword.');
    if (keyword !== null) {
        keyword = keyword.trim();
        if (!keyword || keyword.length > 200) return interaction.editReply('invalid keyword (1–200 chars)');
    }
    try {
        const userIds = users.map(u => u.id);
        const collected = (keyword === null && userIds.length ? await collectUserMessagesInChannel(interaction.channel, userIds, count, beforeId) : null) ?? await collectRecentMessages(interaction.channel, beforeId, count, userIds, purgeKeywordMatcher(keyword, exact));
        if (collected.length === 0) return interaction.editReply('no matching messages found.');
        const toDelete = [...collected, ...extraMessages].sort((a, b) => a.createdTimestamp - b.createdTimestamp);
        return await executePurge(interaction, toDelete, {
            label: keyword === null ? 'purge count' : 'purge keyword',
            commandMessage,
            detailFields: [
                { name: 'mode', value: `last ${count}${keyword === null ? '' : ' channel messages scanned'}${users.length ? ` from ${users.map(u => u.username).join(', ')}` : ''}`, inline: true },
                ...(keyword === null ? [] : [{ name: 'keyword', value: plainText(keyword) }, { name: 'match', value: exact ? 'whole word or phrase' : 'substring', inline: true }])
            ]
        });
    } catch (error) {
        console.error(error);
        return interaction.editReply(`failed to purge messages.`);
    }
}

async function runFilteredPurge(interaction, args) {
    const { count, users, has, exact, replyFilter, channels, since } = args;
    const beforeId = interaction.sourceMessage?.id || interaction.id;
    if (count && !channels && !args.category && !since && !replyFilter) {
        const commandMessage = interaction.sourceMessage && !has ? interaction.sourceMessage : null;
        return runCountPurge(interaction, { count, users, keyword: has ?? null, exact, beforeId, commandMessage });
    }
    await interaction.deferReply({ ephemeral: true });
    const fail = content => interaction.editReply({ content, components: [] });
    if (channels && args.category) return fail('use either `--channels` or `--category`.');
    if (!count && !has?.trim() && !since && !replyFilter && !(users?.length && (channels || args.category))) return fail('specify a count, `--has` or `--since`.');
    if (has != null && !has.trim()) return fail('invalid keyword (1–200 chars)');
    if (exact && !has) return fail('exact matching requires --has or --keyword.');
    const lookback = since?.trim() ?? (count ? null : '24h');
    const duration = parseDuration(lookback);
    if (lookback !== null && (!duration || duration.permanent || duration.ms > CACHE_DAYS * 86400e3)) {
        return fail(`invalid lookback. use a duration up to ${CACHE_DAYS}d.`);
    }
    const selected = scopedPurge.channelIds(channels);
    if (!selected) return fail('use `all`, channel mentions or channel IDs.');
    const { guild, user } = interaction;
    try {
        const member = await guild.members.fetch({ user: user.id, force: true });
        const guildCfgNuke = process.env.MONGODB_URI ? await getCachedGuildConfig(guild.id) : config;
        const isAdminNuke = interaction.memberPermissions?.has(PermissionFlagsBits.Administrator) || guild.ownerId === user.id;
        const allowed = c => scopedPurge.canPurge(c, member) && scopedPurge.canPurge(c, guild.members.me)
            && (isAdminNuke || !isProtectedChannel(c.id, guildCfgNuke, Object.values(LOG_KINDS)));
        const { category, error: categoryError } = args.category ? scopedPurge.resolveCategory(args.category, interaction.channel, member) : {};
        if (categoryError) return fail(categoryError);
        let targets;
        if (selected === 'all' || category) {
            targets = (await purgeableChannels(guild, category?.id)).channels.filter(allowed);
        } else {
            targets = selected.length ? await Promise.all(selected.map(id => guild.channels.fetch(id).catch(() => null))) : [interaction.channel];
            if (!targets.every(allowed)) return fail('invalid channel or missing permissions.');
        }
        if (!targets.length) return fail('no accessible channels.');
        const sinceMs = duration ? snowflakeTime(beforeId) - duration.ms : 0;
        const test = replyFilter?.test ?? purgeKeywordMatcher(has?.trim() ?? null, exact);
        const label = replyFilter?.label || has?.trim();
        if (targets.length > 1) {
            const cutoff = new Date(Math.max(sinceMs, Date.now() - CACHE_DAYS * 86400e3)).toISOString();
            const author = users.length ? ` AND author_id IN (${users.map(() => '?').join(',')})` : '';
            const rows = database.db.prepare(`SELECT channel_id, max(created_at) AS latest FROM message_cache
                WHERE guild_id = ? AND created_at >= ?${author} GROUP BY channel_id ORDER BY latest DESC`)
                .all(guild.id, cutoff, ...users.map(u => u.id));
            const priority = new Map(rows.map((row, i) => [row.channel_id, i]));
            targets.sort((a, b) => (priority.get(a.id) ?? Infinity) - (priority.get(b.id) ?? Infinity));
        }
        const { messages, error } = await scopedPurge.collectScoped(targets, {
            beforeId, sinceMs, users, test, count, deadline: Date.now() + 10 * 60_000
        });
        if (error) return fail(error);
        if (!messages.length) return fail('no matching messages found.');
        return await executePurge(interaction, messages, {
            label: 'filtered purge', scoped: { users, label, since: lookback, count, exact, category },
            detailFields: [
                { name: 'category', value: category ? `${plainText(category.name)} (${category.id})` : '' },
                { name: 'users', value: users.map(u => `<@${u.id}>`).join(', ') },
                { name: 'filter', value: label ? plainText(clip(label, 200)) : '' },
                { name: 'lookback', value: lookback || '' }
            ]
        });
    } catch (err) {
        console.error('filtered purge failed:', err.message);
        return fail('failed to purge messages.');
    }
}

const userPurgeRuns = new Map();
const USER_PURGE_CHECKPOINTS_DIR = nodePath.join(DATA_DIR, 'purge-checkpoints');
const USER_PURGE_TRANSCRIPT_BYTES = 3 * 1024 * 1024;
const USER_PURGE_WORKERS = 4;
const USER_PURGE_BACKLOG = 5000;
const INTERACTION_LIFETIME_MS = 14 * 60 * 1000;

function writeUserPurgeCheckpoint(job) {
    try {
        const s = job.state;
        if (s.lines.length <= job.checkpointed && s.deleted === job.lastSavedDeleted && s.scanned === job.lastSavedScanned && s.errors === job.lastSavedErrors) return;
        fs.mkdirSync(USER_PURGE_CHECKPOINTS_DIR, { recursive: true });
        if (s.lines.length > job.checkpointed) {
            fs.appendFileSync(job.txtFile, s.lines.slice(job.checkpointed).join('\n') + '\n');
            job.checkpointed = s.lines.length;
        }
        const meta = {
            guildId: job.guild.id,
            targetId: job.target.id,
            targetUsername: job.target.username,
            moderatorId: job.moderator.id,
            moderatorUsername: job.moderator.username,
            started: job.started,
            deleted: s.deleted,
            scanned: s.scanned,
            errors: s.errors,
            truncated: s.truncated,
            searchedOk: job.searchedOk,
            channelsDone: job.channelsDone,
            channelsTotal: job.channelsTotal,
            skipped: job.skipped,
            hasTranscript: job.checkpointed > 0,
            savedAt: Date.now()
        };
        const tmp = `${job.metaFile}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(meta));
        fs.renameSync(tmp, job.metaFile);
        job.lastSavedDeleted = s.deleted;
        job.lastSavedScanned = s.scanned;
        job.lastSavedErrors = s.errors;
    } catch (err) {
        console.error('user purge checkpoint error:', err.message);
    }
}

function clearUserPurgeCheckpoint(metaFile, txtFile) {
    for (const file of [metaFile, txtFile]) {
        try { fs.unlinkSync(file); } catch (err) { if (err.code !== 'ENOENT') console.error('user purge checkpoint cleanup error:', err.message); }
    }
}

function userPurgeTranscriptHeader(meta) {
    return `user purge for ${meta.targetUsername} (${meta.targetId}) by ${meta.moderatorUsername} (${meta.moderatorId}) // ${meta.deleted} deleted // newest first within each channel${meta.truncated ? ' // truncated (size limit)' : ''}\n---`;
}

async function logUserPurgeEnd(job, reason) {
    if (job.logged) return true;
    job.logged = true;
    const s = job.state;
    const meta = {
        targetId: job.target.id,
        targetUsername: job.target.username,
        moderatorId: job.moderator.id,
        moderatorUsername: job.moderator.username,
        deleted: s.deleted,
        truncated: s.truncated
    };
    const fields = [
        { name: 'moderator', value: who(job.moderator), inline: true },
        { name: 'user', value: who(job.target), inline: true },
        { name: 'deleted', value: String(s.deleted), inline: true },
        { name: 'scanned', value: String(s.scanned), inline: true },
        { name: 'found by', value: job.searchedOk ? 'discord search' : 'channel scan', inline: true },
        { name: 'channels', value: job.searchedOk ? 'all' : `${job.channelsDone}/${job.channelsTotal}${job.skipped ? `; ${job.skipped} skipped` : ''}`, inline: true },
        { name: 'failures', value: String(s.errors), inline: true },
        { name: 'took', value: formatDuration(Date.now() - job.started), inline: true }
    ];
    if (reason === 'shutdown') fields.push({ name: 'reason', value: 'process restart', inline: true });
    const body = s.lines.length ? s.lines.join('\n') : '';
    const sent = await sendLog(job.guild, {
        title: reason === 'completed' ? 'obliteration completed' : 'obliteration stopped',
        kind: 'purge',
        color: COLORS.danger,
        fields,
        ...(body ? { file: { name: `obliterate-${job.target.id}-${Date.now()}.txt`, content: `${userPurgeTranscriptHeader(meta)}\n${body}` } } : {})
    }).catch(() => false);
    if (sent) clearUserPurgeCheckpoint(job.metaFile, job.txtFile);
    else job.logged = false;
    return sent;
}

async function flushActiveUserPurges() {
    const jobs = [...userPurgeRuns.values()];
    if (!jobs.length) return;
    await Promise.all(jobs.map(async (job) => {
        if (!job.startedLogged) return;
        job.state.cancelled = true;
        writeUserPurgeCheckpoint(job);
        await logUserPurgeEnd(job, 'shutdown');
    }));
}

async function recoverUserPurgeCheckpoints() {
    let entries;
    try { entries = fs.readdirSync(USER_PURGE_CHECKPOINTS_DIR); } catch (err) {
        if (err.code === 'ENOENT') return;
        throw err;
    }
    for (const name of entries) {
        if (!name.endsWith('.json')) continue;
        const metaFile = nodePath.join(USER_PURGE_CHECKPOINTS_DIR, name);
        const txtFile = metaFile.replace(/\.json$/, '.txt');
        let meta;
        try { meta = JSON.parse(fs.readFileSync(metaFile, 'utf8')); } catch { clearUserPurgeCheckpoint(metaFile, txtFile); continue; }
        const guild = client.guilds.cache.get(meta.guildId) ?? await client.guilds.fetch(meta.guildId).catch(() => null);
        if (!guild) { clearUserPurgeCheckpoint(metaFile, txtFile); continue; }
        let body = '';
        try { body = fs.readFileSync(txtFile, 'utf8').trimEnd(); } catch (err) { if (err.code !== 'ENOENT') console.error('user purge transcript read error:', err.message); }
        const sent = await sendLog(guild, {
            title: 'obliteration stopped',
            kind: 'purge',
            color: COLORS.danger,
            fields: [
                { name: 'moderator', value: who({ id: meta.moderatorId, username: meta.moderatorUsername }), inline: true },
                { name: 'user', value: who({ id: meta.targetId, username: meta.targetUsername }), inline: true },
                { name: 'deleted', value: String(meta.deleted ?? 0), inline: true },
                { name: 'scanned', value: String(meta.scanned ?? 0), inline: true },
                { name: 'found by', value: meta.searchedOk ? 'discord search' : 'channel scan', inline: true },
                { name: 'channels', value: meta.searchedOk ? 'all' : `${meta.channelsDone ?? 0}/${meta.channelsTotal ?? 0}${meta.skipped ? `; ${meta.skipped} skipped` : ''}`, inline: true },
                { name: 'failures', value: String(meta.errors ?? 0), inline: true },
                { name: 'took', value: formatDuration((meta.savedAt ?? Date.now()) - (meta.started ?? Date.now())), inline: true },
                { name: 'reason', value: 'process restart', inline: true }
            ],
            ...(body ? { file: { name: `obliterate-${meta.targetId}-${Date.now()}.txt`, content: `${userPurgeTranscriptHeader(meta)}\n${body}` } } : {})
        }).catch(() => false);
        if (sent) clearUserPurgeCheckpoint(metaFile, txtFile);
    }
}

async function purgeableChannels(guild, categoryId) {
    const me = guild.members.me;
    const need = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.ManageMessages];
    const channels = new Map();
    let skipped = 0;
    const add = (c) => {
        if (categoryId && scopedPurge.parentCategory(c) !== categoryId) return;
        if (channels.has(c.id)) return;
        if (c.permissionsFor?.(me)?.has(need)) channels.set(c.id, c);
        else skipped++;
    };
    const parents = [...guild.channels.cache.values()].filter(c => !categoryId || c.parentId === categoryId);
    parents.filter(c => c.isTextBased() && !c.isThread()).forEach(add);
    const active = await guild.channels.fetchActiveThreads().catch(() => null);
    active?.threads?.forEach(add);
    for (const parent of parents.filter(c => c.threads?.fetchArchived)) {
        let before;
        for (let page = 0; page < 10; page++) {
            const archived = await parent.threads.fetchArchived({ type: 'public', limit: 100, ...(before ? { before } : {}) }).catch(() => null);
            if (!archived?.threads?.size) break;
            archived.threads.forEach(add);
            if (!archived.hasMore) break;
            before = archived.threads.last();
        }
    }
    return { channels: [...channels.values()], skipped };
}

async function deleteUserMessages(channel, messages, state) {
    const edge = Date.now() - 13.9 * 24 * 60 * 60 * 1000;
    const recent = messages.filter(m => m.createdTimestamp > edge);
    const old = messages.filter(m => m.createdTimestamp <= edge);
    if (state.cancelled) return;
    if (recent.length > 1) {
        const ids = recent.map(m => m.id);
        try {
            const done = await deleteWithPurgeLog(ids, () => channel.bulkDelete(ids, true));
            state.deleted += done.size;
        } catch { state.errors++; }
    } else if (recent.length) old.unshift(recent[0]);
    for (const m of old) {
        if (state.cancelled) break;
        try {
            await deleteWithPurgeLog([m.id], () => m.delete());
            state.deleted++;
        } catch { state.errors++; }
    }
}

async function eraseUserMessages(channel, messages, state) {
    for (const m of messages) {
        if (state.bytes < USER_PURGE_TRANSCRIPT_BYTES) {
            let extras = '';
            if (m.attachments.size > 0) extras += ` [files: ${Array.from(m.attachments.values()).map(describeAttachment).join(', ')}]`;
            if (m.embeds.length > 0) extras += ` [${m.embeds.length} embed(s)]`;
            if (m.stickers.size > 0) extras += ` [stickers: ${m.stickers.map(st => st.name).join(', ')}]`;
            if (m.reference?.messageId) extras += ` [reply to ${m.reference.messageId}]`;
            const line = `[${m.createdAt.toISOString()}] #${channel.name ?? channel.id} <${m.id}>: ${messageText(m)}${extras}`;
            state.lines.push(line);
            state.bytes += line.length + 1;
        } else {
            state.truncated = true;
        }
    }
    await deleteUserMessages(channel, messages, state);
}

async function purgeUserInChannel(channel, userId, state) {
    let before;
    while (!state.cancelled) {
        const batch = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) }).catch(() => { state.errors++; return null; });
        if (!batch?.size) break;
        state.scanned += batch.size;
        const mine = [...batch.values()].filter(m => m.author.id === userId);
        if (mine.length) await eraseUserMessages(channel, mine, state);
        before = batch.last().id;
    }
}

async function runUserPurge(interaction, target) {
    const guild = interaction.guild;
    await interaction.deferReply({ ephemeral: true });

    const confirmRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('userpurge_confirm').setLabel(`obliterate ${target.username}`.slice(0, 80)).setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId('userpurge_cancel').setLabel('cancel').setStyle(ButtonStyle.Secondary)
    );
    const prompt = await interaction.editReply({
        content: `obliterate all messages from **${target.username}**? irreversible; >14d deleted individually; transcript logged after completion. (Y/N)`,
        components: [confirmRow]
    });
    const decision = await scopedPurge.confirm(interaction, prompt, 'userpurge_confirm', 60000);
    const respond = payload => decision?.component ? decision.component.update(payload) : interaction.editReply(payload);
    if (decision?.busy) return respond({ content: 'another confirmation is pending in this channel', components: [] });
    if (!decision) return respond({ content: 'confirmation timed out; nothing deleted', components: [] });
    if (!decision.yes) return respond({ content: 'cancelled', components: [] });
    if (userPurgeRuns.has(guild.id)) return respond({ content: 'obliteration already running', components: [] });

    const started = Date.now();
    const state = { deleted: 0, scanned: 0, errors: 0, cancelled: false, truncated: false, lines: [], bytes: 0 };
    const job = {
        guild,
        target,
        moderator: interaction.user,
        started,
        state,
        searchedOk: false,
        channelsDone: 0,
        channelsTotal: 0,
        skipped: 0,
        logged: false,
        startedLogged: false,
        checkpointed: 0,
        lastSavedDeleted: -1,
        lastSavedScanned: -1,
        lastSavedErrors: -1,
        metaFile: nodePath.join(USER_PURGE_CHECKPOINTS_DIR, `${guild.id}.json`),
        txtFile: nodePath.join(USER_PURGE_CHECKPOINTS_DIR, `${guild.id}.txt`)
    };
    userPurgeRuns.set(guild.id, job);
    let ticker;
    let collector;
    try {
        const startLogged = await sendLog(guild, {
            title: 'obliteration initiated',
            kind: 'purge',
            color: COLORS.danger,
            fields: [
                { name: 'moderator', value: who(interaction.user), inline: true },
                { name: 'user', value: who(target), inline: true },
                { name: 'scope', value: 'all accessible channels + threads; all time' }
            ]
        });
        if (!startLogged) return respond({ content: 'logging failed; aborted', components: [] });
        job.startedLogged = true;

        const stopRow = new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('userpurge_stop').setLabel('stop').setStyle(ButtonStyle.Secondary));
        await respond({ content: `scanning **${target.username}**…`, components: [stopRow] });
        collector = prompt.createMessageComponentCollector({ filter: i => i.user.id === interaction.user.id && i.customId === 'userpurge_stop', time: INTERACTION_LIFETIME_MS });
        collector.on('collect', i => {
            state.cancelled = true;
            i.update({ content: 'stopping after current batch…', components: [] }).catch(() => null);
        });

        let channels = [];
        let skipped = 0;
        let done = 0;
        let searching = true;
        let searchDone = false;
        let handedOff = false;
        ticker = setInterval(() => {
            writeUserPurgeCheckpoint(job);
            if (state.cancelled || handedOff) return;
            if (Date.now() - started > INTERACTION_LIFETIME_MS) {
                handedOff = true;
                interaction.editReply({ content: `purging **${target.username}**: ${state.deleted.toLocaleString()}/${state.scanned.toLocaleString()} deleted; updates stop here (15m limit); final result logged after completion`, components: [] }).catch(() => null);
                return;
            }
            const status = searching ? (searchDone ? '' : '; scanning…') : `; ${done}/${channels.length}ch`;
            const slow = searchDone && state.deleted < state.scanned ? '; >14d deleted individually' : '';
            interaction.editReply({ content: `purging **${target.username}**: ${state.deleted.toLocaleString()}/${state.scanned.toLocaleString()} deleted${status}${slow}`, components: [stopRow] }).catch(() => null);
        }, 5000);

        const queues = new Map();
        let pending = 0;
        const searched = await searchUserMessages(guild, target.id, {
            shouldStop: () => state.cancelled,
            onPage: async (channel, found) => {
                state.scanned += found.length;
                pending += found.length;
                const chain = (queues.get(channel.id) || Promise.resolve())
                    .then(() => (state.cancelled ? null : eraseUserMessages(channel, found, state)))
                    .catch(err => { state.errors++; console.error('user purge delete error:', err.message); })
                    .finally(() => { pending -= found.length; });
                queues.set(channel.id, chain);
                while (pending > USER_PURGE_BACKLOG && !state.cancelled) await new Promise(resolve => setTimeout(resolve, 1000));
            }
        });
        job.searchedOk = searched.ok;
        searchDone = true;
        await Promise.all(queues.values());
        searching = false;
        if (!searched.ok) {
            console.error('user purge search failed, scanning channels instead:', searched.error);
            ({ channels, skipped } = await purgeableChannels(guild));
            job.channelsTotal = channels.length;
            job.skipped = skipped;
            let next = 0;
            const worker = async () => {
                while (next < channels.length && !state.cancelled) {
                    const channel = channels[next++];
                    await purgeUserInChannel(channel, target.id, state).catch(err => { state.errors++; console.error('user purge channel error:', err.message); });
                    done++;
                    job.channelsDone = done;
                }
            };
            await Promise.all(Array.from({ length: USER_PURGE_WORKERS }, worker));
        }

        if (shuttingDown) {
            writeUserPurgeCheckpoint(job);
            return;
        }
        forgetCachedMessagesBy(guild.id, target.id);
        if (database) await database.from('message_index').delete().eq('guild_id', guild.id).eq('user_id', target.id);

        await logUserPurgeEnd(job, state.cancelled ? 'stopped' : 'completed');
        await interaction.editReply({ content: `${state.cancelled ? 'stopped' : 'done'}: **${state.deleted.toLocaleString()}** deleted from **${target.username}**; ${searched.ok ? `search (${state.scanned.toLocaleString()} matches)` : `scan (${state.scanned.toLocaleString()} in ${done}/${channels.length}ch${skipped ? `; ${skipped} skipped` : ''})`}${state.errors ? `; ${state.errors} failed` : ''}`, components: [] }).catch(() => null);
    } catch (error) {
        console.error('user purge error:', error);
        if (job.startedLogged) {
            writeUserPurgeCheckpoint(job);
            await logUserPurgeEnd(job, 'stopped');
        }
        await interaction.editReply({ content: `stopped; ${state.deleted} deleted`, components: [] }).catch(() => null);
    } finally {
        clearInterval(ticker);
        collector?.stop();
        if (userPurgeRuns.get(guild.id) === job) userPurgeRuns.delete(guild.id);
    }
}

function editDistance(a, b) {
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
    for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) {
        for (let j = 1; j <= b.length; j++) {
            d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
            if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
        }
    }
    return d[a.length][b.length];
}

function fuzzyMatch(input, words) {
    const x = String(input ?? '').toLowerCase();
    if (!/^[a-z0-9_-]{2,}$/.test(x)) return null;
    if (Object.hasOwn(words, x)) return { match: words[x], exact: true };

    const limit = x.length <= 5 ? 1 : 2;
    const scored = new Map();
    for (const [word, canonical] of Object.entries(words)) {
        if (word !== canonical) continue;
        let d = editDistance(x, word);
        if (x.length >= 3 && word.startsWith(x)) d = Math.min(d, 0.5);
        if (d <= limit) scored.set(canonical, Math.min(scored.get(canonical) ?? Infinity, d));
    }
    if (!scored.size) return null;
    const best = Math.min(...scored.values());
    const winners = [...scored].filter(([, d]) => d === best).map(([c]) => c);
    return winners.length === 1 ? { match: winners[0] } : { ambiguous: winners };
}

const COMMAND_WORDS = {
    help: 'help', ping: 'ping', cite: 'cite', lookup: 'cite', purge: 'purge', ban: 'ban', massban: 'massban', lock: 'lock', unlock: 'unlock',
    kick: 'kick', softban: 'softban', mute: 'mute', m: 'mute', timeout: 'mute', unmute: 'unmute', untimeout: 'unmute', unban: 'unban', pardon: 'unban', setnick: 'setnick', nick: 'setnick', slowmode: 'slowmode', slow: 'slowmode', sendmessage: 'sendmessage', say: 'sendmessage', scheduled: 'scheduled', forward: 'forward',
    userdms: 'userdms', dms: 'userdms', nativeinfractions: 'nativeinfractions', watchdog: 'watchdog', warden: 'warden', sentinel: 'sentinel', vanguard: 'vanguard', banner: 'banner', antiraid: 'antiraid', 'anti-raid': 'antiraid', antinuke: 'antinuke', 'anti-nuke': 'antinuke', honeypot: 'honeypot', appeals: 'appeals', appeal: 'appeals', modrole: 'modrole', perms: 'perms', role: 'role', roles: 'roles', modmail: 'modmail', mm: 'modmail', reply: 'reply', r: 'reply', sreply: 'sreply', sr: 'sreply', areply: 'sreply', ar: 'sreply', modreply: 'modreply', mr: 'modreply', close: 'close', serverinfo: 'serverinfo', si: 'serverinfo', server: 'serverinfo', guildinfo: 'serverinfo', whois: 'whois', userinfo: 'whois', ui: 'whois', avatar: 'avatar', av: 'avatar', avatarconfig: 'avatarconfig', responses: 'responses', invites: 'invites', invite: 'invites', note: 'note', notes: 'note', modstats: 'modstats', voice: 'voice', move: 'voice', joingate: 'joingate', gate: 'joingate', lockdown: 'lockdown', setlog: 'setlog', logchannels: 'logchannels', prefix: 'prefix', autopurge: 'autopurge', autocorrect: 'autocorrect', requirerule: 'requirerule', messagelogs: 'messagelogs', bancleanup: 'bancleanup', timezone: 'timezone', tz: 'timezone',
    audit: 'security-audit', securityaudit: 'security-audit', 'security-audit': 'security-audit', obliterate: 'obliterate',
    rule: 'rule', rules: 'rule', infraction: 'infraction', infractions: 'infraction', inf: 'infraction', warn: 'warn', unwarn: 'unwarn', warns: 'warns', cases: 'infraction', case: 'infraction', modlog: 'infraction', modlogs: 'infraction', history: 'history',
    alias: 'alias', aliases: 'alias'
};
const INFRACTION_SUBS = { view: 'view', show: 'view', user: 'user', history: 'user', list: 'user', moderator: 'moderator', mod: 'moderator', recent: 'recent', latest: 'recent', add: 'add', new: 'add', edit: 'edit', void: 'void', delete: 'delete', del: 'delete', remove: 'delete', rm: 'delete', restore: 'restore', unvoid: 'restore' };
const ALIAS_SUBS = { add: 'add', new: 'add', create: 'add', remove: 'remove', rm: 'remove', delete: 'remove', del: 'remove', list: 'list', ls: 'list' };
const RULE_SUBS = { add: 'add', remove: 'remove', rm: 'remove', delete: 'remove', list: 'list', ls: 'list' };
const PREFIX_SUBS = { show: 'show', set: 'set', reset: 'reset', default: 'reset' };
const ON_OFF = { on: 'on', enable: 'on', true: 'on', yes: 'on', off: 'off', disable: 'off', false: 'off', no: 'off' };
const AUTOPURGE_TARGETS = { commands: 'commands', command: 'commands', parent: 'parent', parents: 'parent', result: 'result', results: 'result', prompt: 'result' };
const LOG_WORDS = { general: 'general', citation: 'citation', citations: 'citation', purge: 'purge', purges: 'purge', moderation: 'moderation', security: 'security', sec: 'security', blackbox: 'blackbox', bb: 'blackbox', honeypot: 'honeypot', hp: 'honeypot', messages: 'messages', members: 'members', invites: 'invites', invite: 'invites', voice: 'voice', server: 'server' };

const MANAGER_COMMANDS = ['setlog', 'logchannels', 'prefix', 'autopurge', 'autocorrect', 'avatarconfig', 'responses', 'nativeinfractions', 'requirerule', 'messagelogs', 'userdms', 'watchdog', 'honeypot', 'appeals', 'modrole', 'bancleanup', 'timezone', 'alias', 'rule', 'lock', 'unlock', 'slowmode', 'joingate', 'warden', 'sentinel', 'lockdown'];
const COMMAND_PERMS = {
    ban: ['BanMembers', 'Ban Members'],
    massban: ['BanMembers', 'Ban Members'],
    softban: ['BanMembers', 'Ban Members'],
    unban: ['BanMembers', 'Ban Members'],
    kick: ['KickMembers', 'Kick Members'],
    mute: ['ModerateMembers', 'Timeout Members'],
    unmute: ['ModerateMembers', 'Timeout Members'],
    setnick: ['ManageNicknames', 'Manage Nicknames'],
    role: ['ManageRoles', 'Manage Roles'],
    voice: ['MoveMembers', 'Move Members'],
    'security-audit': ['ManageGuild', 'Manage Server'],
    banner: ['ManageGuild', 'Manage Server'],
    perms: ['Administrator', 'Administrator'],
    antiraid: ['ManageGuild', 'Manage Server'],
    antinuke: ['ManageGuild', 'Manage Server'],
    vanguard: ['ManageGuild', 'Manage Server'],
    sendmessage: ['Administrator', 'Administrator'],
    scheduled: ['Administrator', 'Administrator'],
    forward: ['Administrator', 'Administrator'],
    ping: null,
    serverinfo: null,
    roles: null,
    ...Object.fromEntries(MANAGER_COMMANDS.map(c => [c, ['ManageChannels', 'Manage Channels']]))
};
const MASSBAN_MAX = 25;
const missingCommandPerm = (perms, command) => {
    if (COMMAND_PERMS[command] === null) return null;
    const [flag, label] = COMMAND_PERMS[command] ?? ['ManageMessages', 'Manage Messages'];
    return perms.has(PermissionFlagsBits.Administrator) || perms.has(PermissionFlagsBits[flag]) ? null : label;
};

const defaultPrefix = () => config.prefix || process.env.PREFIX || '!';
const prefixCache = new Map();

const HELP_GROUPS = [
    ['moderation', ['ban', 'massban', 'unban', 'kick', 'softban', 'mute', 'unmute', 'purge', 'obliterate', 'cite', 'lock', 'unlock', 'lockdown', 'setnick', 'role', 'slowmode', 'voice', 'sendmessage', 'scheduled', 'forward']],
    ['members', ['whois', 'invites', 'note', 'modmail', 'reply', 'modreply', 'close', 'modstats']],
    ['infractions', ['infraction', 'warn', 'unwarn', 'warns', 'alias']],
    ['server', ['setlog', 'logchannels', 'prefix', 'autopurge', 'autocorrect', 'requirerule', 'messagelogs', 'userdms', 'nativeinfractions', 'watchdog', 'warden', 'sentinel', 'vanguard', 'banner', 'honeypot', 'appeals', 'modrole', 'bancleanup', 'timezone', 'rule', 'perms']],
    ['utility', ['ping', 'help', 'serverinfo', 'roles', 'security-audit']]
];
const COMMAND_HELP = require('./help');

const ruleLabel = (id, title) => {
    const m = String(id).match(/^r(\d+)(?:_(\d+))?$/i);
    return m ? `**Rule ${m[1]}${m[2] !== undefined ? `.${m[2]}` : ''}** / ${title} \`${id}\`` : `**${id}** / ${title}`;
};
const guildLook = async (guild) => ({ name: guild?.name, icon: guild?.iconURL?.({ extension: 'png', size: 256 }), prefix: guild?.id ? await getPrefix(guild.id) : undefined });
const RULES_PAGE_BUDGET = 3200;
const RULES_PER_PAGE = 12;
const ruleBody = (text) => listify(plainRuleText(text)).split('\n').filter((line, i) => !(i === 0 && /^\*\*rule\b/i.test(line.trim()))).join('\n').trim();

const RULE_SEARCH_MAX_BYTES = 60;

function renderRuleSearch(serverRules, query, page, look) {
    const needle = query.toLowerCase();
    const matches = serverRules.filter(rule => [rule.label, rule.desc, rule.text].some(value => value?.toLowerCase().includes(needle)));
    if (!matches.length) {
        const message = `no rules match **${plainText(query)}**.`;
        return USE_CONTAINERS ? { flags: V2_FLAG, components: [noticeContainer(message)] } : { content: message, components: [] };
    }
    return renderRuleList(matches, page, { ...look, query });
}

function renderRuleList(serverRules, page = 0, { name: serverName = '', icon: serverIcon, showCount = true, query, ruleFilter } = {}) {
    if (!serverRules.length) return { content: 'no rules set.' };
    if (!USE_CONTAINERS) return { content: `**configured rules:**\n${serverRules.map(r => `- **${r.id}** (${r.label}): ${r.desc}`).join('\n')}` };
    const entry = (r) => {
        const body = ruleBody(r.text) || r.desc || '';
        return `${ruleLabel(r.id, plainText(stripRulePrefix(r.label) || r.label))}${body ? `\n${clip(body, 3000).split('\n').map(l => (l ? `> ${l}` : '>')).join('\n')}` : ''}`;
    };
    const idOf = (id) => String(id).match(/^r(\d+)(?:_(\d+))?$/i);
    const units = [];
    const byTop = new Map();
    for (const r of serverRules) {
        const m = idOf(r.id);
        if (!m) { units.push({ rules: [], plain: [r] }); continue; }
        const top = Number(m[1]);
        if (!byTop.has(top)) { const unit = { top, head: null, subs: [], group: null, plain: null, rules: [] }; byTop.set(top, unit); units.push(unit); }
        const unit = byTop.get(top);
        if (m[2] === undefined) unit.head = r; else unit.subs.push({ r, n: Number(m[2]) });
        unit.group = unit.group || r.group || null;
        unit.rules.push(r);
    }
    for (const u of units) {
        if (u.plain) { u.items = u.plain.map(entry); u.size = u.items.reduce((n, x) => n + x.length + 1, 0); u.count = 1; continue; }
        u.subs.sort((x, y) => x.n - y.n);
        const heading = u.head
            ? `### Rule ${u.top} / ${plainText(stripRulePrefix(u.head.label) || u.head.label)} \`r${u.top}\``
            : (u.subs.length && (u.subs.length > 1 || ruleFilter === `r${u.top}`) ? `### Rule ${u.top}${u.group ? ` / ${plainText(u.group)}` : ''} \`r${u.top}\`` : null);
        const headBody = u.head ? (ruleBody(u.head.text) || u.head.desc || '') : '';
        u.items = [
            ...(heading ? [heading] : []),
            ...(headBody ? [clip(headBody, 3000).split('\n').map(l => (l ? `> ${l}` : '>')).join('\n')] : []),
            ...u.subs.map(x => entry(x.r))
        ];
        u.size = u.items.reduce((n, x) => n + x.length + 1, 0);
        u.count = u.rules.length;
    }
    const pages = [];
    let current = [];
    let size = 0;
    for (const u of units) {
        if (current.length && (current.reduce((n, x) => n + x.count, 0) + u.count > RULES_PER_PAGE || size + u.size > RULES_PAGE_BUDGET)) { pages.push(current); current = []; size = 0; }
        current.push(u);
        size += u.size;
    }
    if (current.length) pages.push(current);
    const at = Math.min(Math.max(page, 0), pages.length - 1);
    const heading = `## ${serverName ? `${plainText(serverName)} Rules` : 'Rules'}`;
    const count = `-# ${serverRules.length} ${serverRules.length === 1 ? 'rule' : 'rules'}${query ? ` matching “${plainText(query)}”` : ''}`;
    const container = containerHeader(new ContainerBuilder(), showCount ? `${heading}\n${count}` : heading, serverIcon || okiteIcon());
    container.addSeparatorComponents(divider());
    pages[at].forEach((u, i) => {
        if (i > 0) container.addSeparatorComponents(divider());
        u.items.forEach(text => container.addTextDisplayComponents(textBlock(text)));
    });
    const components = [container];
    if (pages.length > 1) {
        container.addSeparatorComponents(divider()).addTextDisplayComponents(textBlock(`-# page ${at + 1}/${pages.length}`));
        const suffix = query ? `:${Buffer.from(query).toString('base64url')}` : ruleFilter ? `::${Buffer.from(ruleFilter).toString('base64url')}` : '';
        components.push(new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`rulepage:${at - 1}${suffix}`).setLabel('Previous').setStyle(ButtonStyle.Secondary).setDisabled(at === 0),
            new ButtonBuilder().setCustomId(`rulepage:${at + 1}${suffix}`).setLabel('Next').setStyle(ButtonStyle.Secondary).setDisabled(at >= pages.length - 1)
        ));
    }
    return { flags: V2_FLAG, components };
}

const ALIAS_SYNTAX = { history: { base: 'infraction', syntax: 'history <user>' } };

function helpFor(word) {
    const special = ALIAS_SYNTAX[word];
    const name = special?.base ?? (COMMAND_HELP[word] ? word : COMMAND_WORDS[word]);
    if (!name) return null;
    const own = COMMAND_HELP[name];
    const h = own ?? Object.values(COMMAND_HELP).find(e => e.syntax.split('\n').some(l => l.split(' ')[0] === name));
    if (!h) return null;
    const rename = (l) => (l.split(' ')[0] === name && word !== name ? `${word}${l.slice(name.length)}` : l);
    const lines = special ? [special.syntax] : h.syntax.split('\n').filter(l => (own && word === name) || l.split(' ')[0] === name).map(rename);
    return { h, title: word, aliasOf: word !== name ? name : null, syntax: lines.join('\n') };
}

function aliasHelp(prefix, word, template) {
    const [first, second] = String(template).toLowerCase().split(/\s+/);
    const sub = { 'infraction add': 'warn', 'infraction void': 'unwarn', 'infraction view': 'warns' }[`${COMMAND_WORDS[first] ?? first} ${INFRACTION_SUBS[second] ?? second}`];
    const base = helpFor(sub ?? first);
    if (!base) return null;
    const slots = [...String(template).matchAll(/<[^>]+>|\$([1-9*])/g)].map(m => (m[1] ? (m[1] === '*' ? '[more...]' : `<arg${m[1]}>`) : m[0]));
    const open = !/\$\*|<[^>]+\.\.\.>/.test(template);
    const syntax = [word, ...slots, ...(open ? ['[more...]'] : [])].join(' ');
    return { h: base.h, title: word, note: `server alias for \`${prefix}${template}\``, syntax };
}

function renderHelp(prefix, wanted, aliases = null) {
    return USE_CONTAINERS ? renderHelpContainer(prefix, wanted, aliases) : renderHelpEmbed(prefix, wanted, aliases);
}

function renderHelpContainer(prefix, wanted, aliases = null) {
    const word = String(wanted || '').trim().toLowerCase().replace(/^[!?./]/, '');
    const found = word ? (helpFor(word) ?? (aliases?.has(word) ? aliasHelp(prefix, word, aliases.get(word)) : null)) : null;
    const container = new ContainerBuilder();
    const quote = (lines) => lines.map(l => `> ${l}`).join('\n');
    if (found) {
        const { h } = found;
        const [label, ...details] = h.desc.split('\n');
        containerHeader(container, [`## ${prefix}${found.title}`, ...(found.note ? [`-# ${found.note}`] : found.aliasOf ? [`-# alias of \`${prefix}${found.aliasOf}\``] : []), label, quote(details)].join('\n'), okiteIcon());
        const syntax = `${prefix}${found.syntax.replace(/\n/g, `\n${prefix}`)}`;
        container.addSeparatorComponents(divider()).addTextDisplayComponents(textBlock(`Syntax\n${codeBlock(syntax)}\n> **needs:** ${h.perm}`));
        container.addSeparatorComponents(divider()).addTextDisplayComponents(textBlock('-# <> required, [] optional'));
        return { flags: V2_FLAG, components: [container] };
    }
    container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(`attachment://${BANNER_NAME}`)));
    containerHeader(container, `## available commands\n> use \`${prefix}help <command>\` for details. every command also works as a slash command.`, okiteIcon());
    const groups = [...HELP_GROUPS, ...(aliases?.size ? [['server aliases', [...aliases.keys()].sort()]] : [])];
    const body = groups.map(([group, names]) => `**${group}**\n${names.map(n => `\`${n}\``).join(' ')}`).join('\n\n');
    container.addSeparatorComponents(divider()).addTextDisplayComponents(textBlock(body));
    if (word) container.addSeparatorComponents(divider()).addTextDisplayComponents(textBlock(`-# no command called "${word.slice(0, 30)}"`));
    return { flags: V2_FLAG, components: [container], files: [bannerFile()] };
}

function renderHelpEmbed(prefix, wanted, aliases = null) {
    const word = String(wanted || '').trim().toLowerCase().replace(/^[!?./]/, '');
    const found = word ? (helpFor(word) ?? (aliases?.has(word) ? aliasHelp(prefix, word, aliases.get(word)) : null)) : null;
    const embed = new EmbedBuilder().setColor(COLORS.brand);
    if (found) {
        const { h } = found;
        const [label, ...details] = h.desc.split('\n');
        const lines = [...(found.note ? [`-# ${found.note}`] : found.aliasOf ? [`-# alias of \`${prefix}${found.aliasOf}\``] : []), [label, ...details.map(l => `> ${l}`)].join('\n'), '', `**Syntax**\n\`\`\`\n${prefix}${found.syntax.replace(/\n/g, `\n${prefix}`)}\n\`\`\``, `> **needs:** ${h.perm}`];
        return { embeds: [embed.setTitle(`${prefix}${found.title}`).setDescription(lines.join('\n')).setFooter({ text: '<> required, [] optional' })] };
    }
    const groups = [...HELP_GROUPS, ...(aliases?.size ? [['server aliases', [...aliases.keys()].sort()]] : [])];
    const body = groups.map(([group, names]) => `**${group}**\n${names.map(n => `\`${n}\``).join(' ')}`).join('\n\n');
    embed.setTitle('available commands').setDescription(`> use \`${prefix}help <command>\` for details. every command also works as a slash command.\n\n${body}`);
    if (word) embed.setFooter({ text: `no command called "${word.slice(0, 30)}"` });
    return { embeds: [embed] };
}

const autoPurgeCache = new Map();

async function getAutoPurge(guildId) {
    if (autoPurgeCache.has(guildId)) return autoPurgeCache.get(guildId);
    let settings = { commands: !!config.autoPurge, parent: config.autoPurgeParent !== false, result: !!config.autoPurgeResult, correct: !!config.autoCorrect, requireRule: !!config.requireRule, messageLogs: !!config.messageLogs, banCleanup: config.banCleanup !== false, banCleanupDays: config.banCleanupDays || 7, timezone: config.timezone || null };
    if (process.env.MONGODB_URI) {
        const doc = await Guild.findOne({ guildId }).lean().catch(() => null);
        if (doc) settings = { commands: !!doc.autoPurge, parent: doc.autoPurgeParent !== false, result: !!doc.autoPurgeResult, correct: !!doc.autoCorrect, requireRule: !!doc.requireRule, messageLogs: !!doc.messageLogs, banCleanup: doc.banCleanup !== false, banCleanupDays: doc.banCleanupDays || 7, timezone: doc.timezone || null };
    }
    autoPurgeCache.set(guildId, settings);
    return settings;
}

async function setAutoPurge(guildId, target, enabled) {
    const key = target === 'parent' ? 'autoPurgeParent' : target === 'result' ? 'autoPurgeResult' : target === 'correct' ? 'autoCorrect' : target === 'rule' ? 'requireRule' : target === 'messagelogs' ? 'messageLogs' : target === 'bancleanup' ? 'banCleanup' : target === 'bancleanupdays' ? 'banCleanupDays' : target === 'timezone' ? 'timezone' : 'autoPurge';
    if (process.env.MONGODB_URI) {
        await Guild.findOneAndUpdate({ guildId }, { [key]: enabled }, { upsert: true, new: true });
    } else {
        config[key] = enabled;
        fs.writeFileSync('./config.json', JSON.stringify(config, null, 4));
    }
    autoPurgeCache.delete(guildId);
    if (!process.env.MONGODB_URI) autoPurgeCache.clear();
}

const messageLogsOn = async (guildId) => (await getAutoPurge(guildId)).messageLogs;
const snapshotsOn = async (guildId) => { const s = await getAutoPurge(guildId); return s.messageLogs || s.banCleanup; };

async function getPrefix(guildId) {
    if (prefixCache.has(guildId)) return prefixCache.get(guildId);
    let prefix = defaultPrefix();
    if (process.env.MONGODB_URI) {
        const guildConfig = await readPrefixConfig(() => Guild.findOne({ guildId }).lean().exec());
        if (guildConfig?.prefix) prefix = guildConfig.prefix;
    }
    prefixCache.set(guildId, prefix);
    return prefix;
}

async function readPrefixConfig(read) {
    let timer;
    try {
        return await Promise.race([
            read(),
            new Promise((_, reject) => {
                timer = setTimeout(() => reject(new Error('server settings timed out')), 2500);
            })
        ]);
    } finally {
        clearTimeout(timer);
    }
}

async function setPrefix(guildId, prefix) {
    if (process.env.MONGODB_URI) {
        await Guild.findOneAndUpdate({ guildId }, { prefix: prefix ?? null }, { upsert: true, new: true });
    } else {
        config.prefix = prefix ?? undefined;
        fs.writeFileSync('./config.json', JSON.stringify(config, null, 4));
        prefixCache.clear();
        return;
    }
    prefixCache.set(guildId, prefix ?? defaultPrefix());
}

const MAX_ALIASES = 50;
const aliasCache = new Map();

async function getAliases(guildId) {
    if (aliasCache.has(guildId)) return aliasCache.get(guildId);
    let list = Object.entries(config.aliases || {}).map(([name, command]) => ({ name, command }));
    if (process.env.MONGODB_URI) {
        const doc = await Guild.findOne({ guildId }).lean().catch(() => null);
        if (doc) list = doc.aliases || [];
    }
    const map = new Map(list.map(a => [a.name, a.command]));
    aliasCache.set(guildId, map);
    return map;
}

async function saveAliases(guildId, map) {
    if (process.env.MONGODB_URI) {
        await Guild.findOneAndUpdate({ guildId }, { aliases: [...map].map(([name, command]) => ({ name, command })) }, { upsert: true, new: true });
        aliasCache.set(guildId, new Map(map));
    } else {
        config.aliases = Object.fromEntries(map);
        fs.writeFileSync('./config.json', JSON.stringify(config, null, 4));
        aliasCache.clear();
    }
}

function expandAlias(rawTemplate, argText) {
    const taken = new Set([...rawTemplate.matchAll(/\$([1-9])/g)].map(m => Number(m[1])));
    let slot = 0;
    const template = rawTemplate.replace(/<([a-z][\w .-]*?)(\.\.\.)?>/gi, (_, __, rest) => {
        if (rest) return '$*';
        do slot++; while (taken.has(slot));
        return `$${slot}`;
    });
    const args = argText.trim() ? argText.trim().split(/\s+/) : [];
    const used = [...template.matchAll(/\$([1-9])/g)].map(m => Number(m[1]));
    const remainder = restAfter(argText, used.length ? Math.max(...used) : 0);
    const placed = template.replace(/\$([1-9])/g, (_, n) => args[Number(n) - 1] ?? '');
    return (placed.includes('$*') ? placed.split('$*').join(remainder) : `${placed} ${remainder}`).trim();
}

function aliasSlotNotes(template) {
    const taken = new Set([...template.matchAll(/\$([1-9])/g)].map(m => Number(m[1])));
    let slot = 0;
    const notes = [];
    for (const m of template.matchAll(/\$([1-9])|\$\*|<([a-z][\w .-]*?)(\.\.\.)?>/gi)) {
        if (m[1]) notes.push(`\`${m[0]}\` = word ${m[1]}`);
        else if (m[0] === '$*' || m[3]) notes.push(`\`${m[0]}\` = all the words`);
        else { do slot++; while (taken.has(slot)); notes.push(`\`${m[0]}\` = word ${slot}`); }
    }
    const used = new Set([...taken, ...Array.from({ length: slot }, (_, i) => i + 1)]);
    const top = Math.max(0, ...used);
    const skipped = Array.from({ length: top }, (_, i) => i + 1).filter(n => !used.has(n));
    const warning = skipped.length && !template.includes('$*') && !/\.\.\.>/.test(template)
        ? ` dropped unused word ${skipped.join(', ')}`
        : '';
    return notes.length
        ? `the arguments after it are augmented to the command. ${notes.join(', ')}. any words left over are augmented to the end.${warning}`
        : 'the arguments after it are augmented to the command.';
}

function checkAlias(name, command, existing) {
    if (!/^[a-z0-9_-]{1,20}$/.test(name)) return 'an alias name is 1 to 20 lowercase letters, numbers, `-` or `_`.';
    if (COMMAND_WORDS[name]) return `\`${name}\` is already a command, so it can't be an alias.`;
    if (!existing.has(name) && existing.size >= MAX_ALIASES) return `a server can have at most ${MAX_ALIASES} aliases.`;
    const first = command.trim().split(/\s+/)[0]?.toLowerCase();
    if (!first || !COMMAND_WORDS[first]) return `unknown command \`${first || ''}\`.`;
    if (COMMAND_WORDS[first] === 'alias') return 'an alias can\'t run the alias command.';
    if (command.length > 200) return 'command too long (200 chars)';
    return null;
}

const restAfter = (text, count) => {
    let rest = text.trim();
    for (let i = 0; i < count; i++) rest = rest.replace(/^\S+\s*/, '');
    return rest;
};

async function resolvePrefixUser(token) {
    const id = token?.match(/^<@!?(\d+)>$/)?.[1] || (/^\d{17,20}$/.test(token || '') ? token : null);
    return id ? client.users.fetch(id).catch(() => null) : null;
}

function resolvePrefixChannel(guild, token) {
    const id = token?.match(/^<#(\d+)>$/)?.[1] || (/^\d{17,20}$/.test(token || '') ? token : null);
    return id ? guild.channels.cache.get(id) ?? null : null;
}

async function getReplyMessage(message) {
    if (!message.reference?.messageId) return null;
    const target = await message.channel.messages.fetch(message.reference.messageId).catch(() => null);
    return target && !target.author.bot ? target : null;
}

async function getReplyAuthor(message) {
    return (await getReplyMessage(message))?.author ?? null;
}

const nameScore = (typed, name) => {
    if (name && String(typed).toLowerCase() === name.toLowerCase()) return 1;
    const a = String(typed).toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
    const b = String(name ?? '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
    if (!a || !b) return 0;
    if (a === b) return 1;
    if (b.startsWith(a)) return a.length >= 3 ? 0.92 : 0.7;
    if (b.includes(a) && a.length >= 3) return 0.8;
    return Math.max(0, 1 - editDistance(a, b) / Math.max(a.length, b.length));
};

async function findDepartedUsers(guild, typed) {
    const found = new Map();
    const since = new Date(Date.now() - 30 * 86400e3);
    for (const d of await departureStore.find({ guildId: guild.id, leftAt: { $gte: since } }, { sort: { leftAt: -1 }, limit: 2000 }).catch(() => [])) {
        const score = Math.max(...[d.username, d.globalName, d.nickname].map(n => nameScore(typed, n)));
        if (score >= 0.6 && !found.has(d.userId)) found.set(d.userId, { id: d.userId, name: d.username, score, at: d.leftAt, left: true });
    }
    if (database) {
        const { data } = await database.from('message_cache').select('author_id,author_name,created_at').eq('guild_id', guild.id).ilike('author_name', `%${String(typed).replace(/[%_\\]/g, '')}%`).order('created_at', { ascending: false }).limit(200).then(r => r, () => ({ data: [] }));
        for (const r of data || []) {
            if (found.has(r.author_id) || guild.members.cache.has(r.author_id)) continue;
            const score = nameScore(typed, r.author_name);
            if (score >= 0.6) found.set(r.author_id, { id: r.author_id, name: r.author_name, score, at: r.created_at, left: false });
        }
    }
    const list = [...found.values()].sort((x, y) => y.score - x.score || new Date(y.at) - new Date(x.at));
    const best = list[0]?.score ?? 0;
    return list.filter(u => u.score >= best - 0.12).slice(0, 5);
}

async function findSimilarMembers(guild, typed, banned = false) {
    const pool = new Map();
    if (banned) {
        for (const ban of (await guild.bans.fetch().catch(() => new Map())).values()) pool.set(ban.user.id, { user: ban.user, names: [ban.user.username, ban.user.globalName] });
    } else {
        const queryName = typed.replace(/^@/, '') || typed;
        const queries = new Set([queryName.slice(0, 32), queryName.replace(/\s+/g, '_').slice(0, 32), queryName.split(/\s+/)[0].slice(0, 32)]);
        const found = await Promise.race([
            Promise.all([...queries].map(query => guild.members.search({ query, limit: 25 }).catch(() => new Map()))),
            new Promise(resolve => setTimeout(() => resolve([]), 3000))
        ]);
        for (const m of [...found.flatMap(results => [...results.values()]), ...guild.members.cache.values()]) {
            pool.set(m.id, { user: m.user, names: [m.user.username, m.user.globalName, m.nickname] });
        }
    }
    const scored = [];
    for (const { user, names } of pool.values()) {
        const score = Math.max(...names.map(n => nameScore(typed, n)));
        if (score >= 0.6) {
            const displayName = plainText(names[2] || names[1] || user.username);
            const username = plainText(user.username);
            scored.push({ user, score, label: `**${displayName}** (@${username})`, chosen: `**${displayName}** (@${username} / \`${user.id}\`)` });
        }
    }
    scored.sort((x, y) => y.score - x.score);
    return scored.filter(m => m.score >= scored[0].score - 0.12).slice(0, 5);
}

function userConfirmationPayload(message, matches) {
    const single = matches.length === 1;
    const content = single
        ? `did you mean ${matches[0].label}? (Y/N)`
        : `multiple matches. select **1–${matches.length}** or **n** to cancel.\n${matches.map((match, index) => `${index + 1}. ${match.label} / \`${match.user.id}\``).join('\n')}`;

    const picks = matches.map((_, index) => new ButtonBuilder()
        .setCustomId(`suggest_pick:${message.id}:${index}`)
        .setLabel(single ? 'Y' : String(index + 1))
        .setStyle(ButtonStyle.Primary));
    const cancel = new ButtonBuilder()
        .setCustomId(`suggest_no:${message.id}`)
        .setLabel(single ? 'N' : 'Cancel')
        .setStyle(ButtonStyle.Secondary);
    const rows = picks.length < 5
        ? [new ActionRowBuilder().addComponents(...picks, cancel)]
        : [new ActionRowBuilder().addComponents(picks), new ActionRowBuilder().addComponents(cancel)];
    return { content, components: rows, allowedMentions: { parse: [], repliedUser: false } };
}

async function confirmUser(message, matches, verb = 'using') {
    return scopedPurge.withPrompt(message.channelId, message.author.id, () => promptUser(message, matches, verb), async () => {
        await message.reply('another confirmation is pending in this channel.').catch(() => null);
        return null;
    });
}

async function promptUser(message, matches, verb) {
    const single = matches.length === 1;
    const sent = await message.reply(userConfirmationPayload(message, matches)).catch(() => null);
    if (!sent) return null;
    return new Promise(resolve => {
        let settled = false;
        const finish = (pick, interaction) => {
            if (settled) return;
            settled = true;
            texts.stop('answered');
            buttons.stop('answered');
            const edit = { content: pick ? `alright. ${verb} ${pick.chosen}.` : 'no action executed.', embeds: [], components: [], allowedMentions: { parse: [] } };
            (interaction ? interaction.update(edit) : sent.edit(edit)).catch(() => null);
            resolve(pick ? { ...pick, promptMessage: sent } : null);
        };
        const asPick = (text) => {
            const t = text.trim().toLowerCase();
            if (single && (t === 'y' || t === 'yes')) return matches[0];
            const n = Number(t);
            return !single && Number.isInteger(n) && n >= 1 && n <= matches.length ? matches[n - 1] : null;
        };
        const texts = message.channel.createMessageCollector({ filter: m => m.author.id === message.author.id && (asPick(m.content) || /^(n|no)$/i.test(m.content.trim())), max: 1, time: 60_000 });
        texts.on('collect', m => finish(asPick(m.content)));
        const buttons = sent.createMessageComponentCollector({ time: 60_000 });
        buttons.on('collect', i => {
            if (i.user.id !== message.author.id) return i.reply({ content: 'only the invoking moderator can respond.', ephemeral: true }).catch(() => null);
            finish(i.customId.startsWith('suggest_pick') ? matches[Number(i.customId.split(':')[2])] : null, i);
        });
        texts.on('end', (_, reason) => { if (reason === 'time') finish(null); });
    });
}

function extractRuleFlag(text) {
    const flags = [...text.matchAll(/(?:^|\s)(?:--(?:rule|r)|-r)(?=\s|$)/gi)];
    if (!flags.length) return { text, rule: null };
    if (flags.length > 1) return { error: 'give only one rule with --rule or -r.' };
    const flag = flags[0];
    const afterFlag = text.slice(flag.index + flag[0].length);
    const lead = /^\s+/.exec(afterFlag);
    if (!lead) return { error: 'give a rule ID or `has:<keyword>` after --rule or -r.' };
    const rest = afterFlag.slice(lead[0].length);
    let value = '';
    let consumed = lead[0].length;
    if (rest[0] === '"' || rest[0] === '\'') {
        const q = rest[0];
        const close = rest.indexOf(q, 1);
        if (close === -1) return { error: 'unclosed quote in --rule value.' };
        value = rest.slice(1, close).trim();
        consumed += close + 1;
    } else if (/^has:(["'])/i.test(rest)) {
        const q = rest[4];
        const close = rest.indexOf(q, 5);
        if (close === -1) return { error: 'unclosed quote in --rule `has:` value.' };
        value = `has:${rest.slice(5, close)}`;
        consumed += close + 1;
    } else {
        const tok = /^(\S+)/.exec(rest);
        if (!tok || tok[1].startsWith('-')) return { error: 'give a rule ID or `has:<keyword>` after --rule or -r.' };
        value = tok[1];
        consumed += tok[1].length;
    }
    if (!value) return { error: 'give a rule ID or `has:<keyword>` after --rule or -r.' };
    const before = text.slice(0, flag.index).trimEnd();
    const after = afterFlag.slice(consumed).trimStart();
    return { rule: value, text: [before, after].filter(Boolean).join(' ') };
}

async function pickPrefixMember(message, command, target) {
    const banned = command === 'unban';
    let used = target.name;
    let matches = used.length <= 64 ? await findSimilarMembers(message.guild, used, banned) : [];
    if (target.allowTail && used !== target.first && !matches.some(m => m.score === 1)) {
        const first = await findSimilarMembers(message.guild, target.first, banned);
        if (first.some(m => m.score === 1) || !matches.length) {
            used = target.first;
            matches = first;
        }
    }
    if (!matches.length) return { missing: used };
    const verb = {
        ban: 'banning', unban: 'unbanning', kick: 'kicking', softban: 'softbanning',
        mute: 'muting', unmute: 'unmuting', obliterate: 'obliterating messages from',
        whois: 'looking up', invites: 'looking up', purge: 'purging messages from', massban: 'selecting'
    }[command] ?? 'using';
    const chosen = await confirmUser(message, matches, verb);
    return chosen && { ...chosen, used };
}

function extractUserFlag(text) {
    const flags = [...text.matchAll(/(?:^|\s)(?:--users?|-u)(?=\s|$)/g)];
    if (!flags.length) return { text, user: null };
    if (flags.length > 1) return { error: 'specify only one user with --user or -u.' };
    const flag = flags[0];
    const afterFlag = text.slice(flag.index + flag[0].length);
    const lead = /^\s+/.exec(afterFlag);
    if (!lead) return { error: 'give a user after --user or -u.' };
    const rest = afterFlag.slice(lead[0].length);
    let value = '';
    let consumed = lead[0].length;
    if (rest[0] === '"' || rest[0] === '\'') {
        const q = rest[0];
        const close = rest.indexOf(q, 1);
        if (close === -1) return { error: 'unclosed quote in --user value.' };
        value = rest.slice(1, close).trim();
        consumed += close + 1;
    } else {
        const tok = /^(\S+)/.exec(rest);
        if (!tok || tok[1].startsWith('-')) return { error: 'give a user after --user or -u.' };
        value = tok[1];
        consumed += tok[1].length;
    }
    if (!value) return { error: 'give a user after --user or -u.' };
    const before = text.slice(0, flag.index).trimEnd();
    const after = afterFlag.slice(consumed).trimStart();
    return { user: value, text: [before, after].filter(Boolean).join(' ') };
}

function moderationText(text, allowNote = false, allowDuration = false) {
    text = expandModerationOptions(text);
    const flags = [...text.matchAll(/(?:^|\s)(--(?:reason|duration|duraiton|mn|modnote|silent|rule|r|urgent|quiet|users?)|-[sUu])(?=\s|$)/gi)];
    const result = { text, reason: null, modNote: null };
    for (let i = flags.length - 1; i >= 0; i--) {
        const flag = flags[i];
        const option = flag[1].toLowerCase();
        let key;
        if (option === '--reason') key = 'reason';
        if (allowNote && ['--mn', '--modnote'].includes(option)) key = 'modNote';
        if (option === '--duration' || option === '--duraiton') {
            if (!allowDuration) return { error: 'this command doesn’t take `--duration`.' };
            key = 'duration';
        }
        if (!key) continue;
        if (result[key]) return { error: `specify \`${flag[1]}\` only once.` };
        const start = flag.index + flag[0].length;
        let end = flags[i + 1]?.index ?? text.length;
        let value = text.slice(start, end).trim();
        if (!value) return { error: `missing value for \`${flag[1]}\`.` };
        if (key === 'duration' && !parseDuration(value)) {
            const token = /^\s+(\S+)/.exec(text.slice(start, end));
            if (!token || !parseDuration(token[1])) return { error: BAD_DURATION };
            value = token[1];
            end = start + token[0].length;
        }
        result[key] = value;
        result.text = result.text.slice(0, flag.index) + result.text.slice(end);
    }
    result.text = result.text.trim();
    return result;
}

async function parsePrefixCommand(message, name, argText, PREFIX, fuzzy = false) {
    argText = argText.replace(/(^|\s)[\u2012-\u2015\u2212]+(?=[a-z])/gi, '$1--');
    if (name === 'modmail' && /^close(?:\s|$)/i.test(argText)) return parsePrefixCommand(message, 'close', restAfter(argText, 1), PREFIX);
    const noteCapable = ['ban', 'kick', 'softban', 'mute', 'unmute', 'infraction'].includes(name);
    const reasonCapable = ['ban', 'kick', 'softban', 'mute', 'unmute', 'unban', 'close', 'lockdown'].includes(name)
        || (name === 'role' && /^(add|give|remove|rm|take)\s/i.test(argText))
        || (name === 'infraction' && /^(add|new|void|delete|del|remove|rm)\s/i.test(argText));
    const durationAllowed = name === 'ban' || name === 'mute'
        || (name === 'role' && /^(add|give)\s/i.test(argText))
        || (name === 'infraction' && /^(add|new)\s/i.test(argText));
    const parsedText = reasonCapable ? moderationText(argText, noteCapable, durationAllowed) : { text: argText };
    if (parsedText.error) return { error: parsedText.error };
    argText = parsedText.text;
    const explicitReason = parsedText.reason;
    const modNote = parsedText.modNote ?? null;
    const silentFlag = /(^|\s)(--silent|-s)(?=\s|$)/gi;
    const silent = noteCapable && /(^|\s)(--silent|-s)(?=\s|$)/i.test(argText);
    if (silent) argText = argText.replace(silentFlag, '$1').trim();
    let explicitUserToken = null;
    if (['ban', 'kick', 'softban', 'mute', 'unmute', 'unban', 'obliterate', 'setnick', 'infraction'].includes(name)) {
        const uFlag = extractUserFlag(argText);
        if (uFlag.error) return fail(uFlag.error);
        if (uFlag.user) {
            explicitUserToken = uFlag.user;
            argText = uFlag.text;
        }
    }
    const args = argText.trim() ? argText.trim().split(/\s+/) : [];
    const values = { silent, modnote: modNote };
    if (parsedText.duration) values.duration = parsedText.duration;
    let subcommand = null;
    const fail = (error) => ({ error });

    const sub = (word, map) => {
        if (word === undefined) return { value: undefined };
        const hit = fuzzyMatch(word, map);
        if (!hit) return { value: word };
        if (hit.exact) return { value: hit.match };
        if (!fuzzy) return { value: word };
        if (hit.ambiguous) return { error: `did you mean ${hit.ambiguous.map(w => `\`${w}\``).join(' or ')}?` };
        (message.__corrections ||= []).push([word, hit.match]);
        return { value: hit.match };
    };

    const replyUser = await getReplyAuthor(message);
    const stripToken = (raw, tok) => raw.replace(new RegExp(`(^|\\s)${tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=\\s|$)`), '$1').replace(/\s{2,}/g, ' ').trim();
    const takeUser = async (i) => {
        if (explicitUserToken) {
            const target = await resolvePrefixUser(explicitUserToken);
            if (!target) return { user: null, used: 0, error: `user \`${explicitUserToken}\` not found.` };
            return { user: target, used: 0 };
        }
        const user = await resolvePrefixUser(args[i]);
        if (user) return { user, used: 1 };
        if (directUser.test(args[i])) return { user: null, used: 0 };
        const explicitHits = [...new Set(args.slice(i).filter(tok => directUser.test(tok)))];
        if (explicitHits.length === 1) {
            const tok = explicitHits[0];
            const idx = args.indexOf(tok, i);
            const prefix = args.slice(i, idx);
            const onlyFlagsOrDur = prefix.every(p => parseDuration(p) || /^(?:--urgent|-U|urgent|--silent|-s)$/i.test(p));
            if (replyUser && !onlyFlagsOrDur) {
                return { user: null, used: 0, error: `ambiguous target while replying: put ${tok} right after \`${PREFIX}${name}\` (or put text after \`--reason\`).` };
            }
            const target = await resolvePrefixUser(tok);
            if (!target) return { user: null, used: 0 };
            if (onlyFlagsOrDur) {
                args.splice(idx, 1);
                return { user: target, used: 0, strippedToken: tok };
            }
            return { user: target, used: 0, error: `put ${tok} right after \`${PREFIX}${name}\`.` };
        }
        if (explicitHits.length > 1 && replyUser) {
            return { user: null, used: 0, error: `multiple users mentioned while replying: put the target right after \`${PREFIX}${name}\` (or put other mentions after \`--reason\`).` };
        }
        return { user: replyUser, used: 0 };
    };

    if (['ban', 'kick', 'softban', 'mute', 'unmute', 'unban'].includes(name)) {
        const { user, used, strippedToken, error: targetErr } = await takeUser(0);
        if (targetErr) return fail(targetErr);
        if (!user) return fail(`syntax: \`${PREFIX}${name} <user | --user|-u <user>>${durationAllowed ? ' [duration | --duration <time>]' : ''}${name === 'ban' ? ' [--urgent|-U]' : ''}${name === 'unmute' || name === 'unban' ? '' : ' [--rule <id>]'}${name === 'unban' ? '' : ' [--silent]'} [--reason <text>]${name === 'unban' ? '' : ' [-mn <note>]'}\` (or reply to their message)`);
        if (strippedToken) argText = stripToken(argText, strippedToken);
        values.user = user;
        const extracted = extractRuleFlag(restAfter(argText, used));
        if (extracted.error) return fail(extracted.error);
        if (extracted.rule && (name === 'unban' || name === 'unmute')) return fail(`--rule and -r only apply when issuing a punishment. ${name} takes a reason.`);
        values.rule = extracted.rule;
        const tail = extracted.text.split(/\s+/);
        let i = 0;
        while (tail[i]) {
            const word = tail[i].toLowerCase();
            if (name === 'ban' && (tail[i] === '-U' || ['--urgent', 'urgent'].includes(word))) { values.urgent = true; i++; continue; }
            if (durationAllowed && parseDuration(tail[i])) {
                if (parsedText.duration) return fail('specify the duration only once.');
                if (values.duration) break;
                values.duration = tail[i++];
                continue;
            }
            if (!values.rule && !['unmute', 'unban'].includes(name) && /^r?\d+(?:[._]\d+)*$/.test(word)) {
                values.rule = word;
                i++;
                continue;
            }
            break;
        }
        values.urgent = values.urgent ?? false;
        const raw = restAfter(extracted.text, i);
        if (explicitReason && raw) return fail('put the full reason after `--reason`.');
        values.reason = explicitReason || raw || null;
        return { commandName: name, subcommand, values };
    }

    if (name === 'obliterate') {
        const { user, error: targetErr } = await takeUser(0);
        if (targetErr) return fail(targetErr);
        if (!user) return fail(`syntax: \`${PREFIX}obliterate <user>\` (or reply to their message)`);
        values.user = user;
        return { commandName: 'obliterate', subcommand, values };
    }

    if (name === 'setnick') {
        const { user, used, strippedToken, error: targetErr } = await takeUser(0);
        if (targetErr) return fail(targetErr);
        if (!user) return fail(`syntax: \`${PREFIX}setnick <user> <nickname>\` (or reply to their message)`);
        if (strippedToken) argText = stripToken(argText, strippedToken);
        values.user = user;
        values.nickname = restAfter(argText, used) || null;
        return { commandName: 'setnick', subcommand, values };
    }

    if (name === 'slowmode') {
        const first = args[0]?.toLowerCase();
        if (!first) return fail(`syntax: \`${PREFIX}slowmode <time>\` (like \`5s\`, \`10s\`, \`2m\`, or \`off\`), \`${PREFIX}slowmode revert\`, each with an optional #channel`);
        const channelToken = args.find((a, i) => i > 0 && /^<#\d+>$/.test(a));
        if (channelToken) values.channel = resolvePrefixChannel(message.guild, channelToken);
        if (first === 'revert') return { commandName: 'slowmode', subcommand: 'revert', values };
        values.time = first;
        return { commandName: 'slowmode', subcommand: 'set', values };
    }

    if (name === 'scheduled') {
        const sub = (args[0] || 'list').toLowerCase();
        if (['list', 'ls'].includes(sub)) return { commandName: 'scheduled', subcommand: 'list', values };
        if (['cancel', 'rm', 'delete', 'del'].includes(sub)) {
            if (!args[1]) return fail(`syntax: \`${PREFIX}scheduled cancel <id>\``);
            values.id = args[1].trim();
            return { commandName: 'scheduled', subcommand: 'cancel', values };
        }
        return fail(`syntax: \`${PREFIX}scheduled [list]\` or \`${PREFIX}scheduled cancel <id>\``);
    }

    if (name === 'sendmessage') {
        if (args[0]?.toLowerCase() === 'cancel' && /^[0-9a-f-]{6,36}$/i.test(args[1] || '') && !message.attachments.size && args.length === 2) {
            values.id = args[1].trim();
            return { commandName: 'scheduled', subcommand: 'cancel', values };
        }
        const explicit = args[0] ? resolvePrefixChannel(message.guild, args[0]) : null;
        const channel = explicit || message.channel;
        const rawBody = explicit ? restAfter(argText, 1) : argText;
        const extracted = extractScheduleFlag(rawBody);
        if (extracted.error) return fail(extracted.error);
        const text = extracted.text;
        const files = [...message.attachments.values()].slice(0, RELAY_FILE_SLOTS.length);
        if (!channel?.isTextBased?.() || (!text && !files.length)) return fail(`syntax: \`${PREFIX}sendmessage [#channel] [message] [--schedule|-s <time>]\` (attach pictures, videos or files to your message to relay them)`);
        values.channel = channel;
        values.message = text || null;
        if (extracted.schedule) values.schedule = extracted.schedule;
        files.forEach((file, i) => { values[RELAY_FILE_SLOTS[i]] = file; });
        return { commandName: 'sendmessage', subcommand, values };
    }

    if (name === 'lock' || name === 'unlock') {
        if (args[0]) {
            values.channel = resolvePrefixChannel(message.guild, args[0]);
            if (!values.channel) return fail(`syntax: \`${PREFIX}${name} [#channel]\``);
        }
        return { commandName: name, subcommand, values };
    }

    if (name === 'autocorrect') {
        const state = sub(args[0], { ...ON_OFF, show: 'show' });
        if (state.error) return fail(state.error);
        if (state.value === 'on' || state.value === 'off') values.enabled = state.value === 'on';
        else if (state.value !== undefined && state.value !== 'show') return fail(`syntax: \`${PREFIX}autocorrect\` to show, or \`${PREFIX}autocorrect on|off\``);
        return { commandName: 'autocorrect', subcommand, values };
    }

    if (name === 'timezone') {
        if (args.length) values.zone = args.join(' ');
        return { commandName: 'timezone', subcommand, values };
    }

    if (name === 'bancleanup') {
        for (const word of args) {
            const day = word.match(/^(\d{1,2})d?$/i);
            if (day) values.days = Number(day[1]);
            else if (ON_OFF[word.toLowerCase()]) values.enabled = ON_OFF[word.toLowerCase()] === 'on';
            else if (word.toLowerCase() !== 'show') return fail(`syntax: \`${PREFIX}bancleanup\` to show, or \`${PREFIX}bancleanup on|off [days]\` (1 to 30 days)`);
        }
        if (values.days !== undefined && (values.days < 1 || values.days > 30)) return fail('days must be between 1 and 30.');
        return { commandName: 'bancleanup', subcommand, values };
    }

    if (name === 'reply' || name === 'sreply' || name === 'modreply') {
        const text = argText.trim();
        [...message.attachments.values()].slice(0, RELAY_FILE_SLOTS.length).forEach((a, i) => { values[RELAY_FILE_SLOTS[i]] = a; });
        if (!text && !message.attachments.size) return fail(`syntax: \`${PREFIX}${name} <message>\` inside a modmail ticket thread${name === 'reply' ? ` (\`${PREFIX}modreply\` sends it with your name)` : ''}`);
        values.message = text;
        if (name === 'sreply') values.as_server = true;
        if (name === 'modreply') values.as_server = false;
        return { commandName: 'modmail', subcommand: 'reply', values };
    }

    if (name === 'close') {
        const quiet = /(^|\s)(--silent|-s)(?=\s|$)/i;
        values.silent = quiet.test(argText);
        values.reason = explicitReason || argText.replace(quiet, '$1').trim() || null;
        return { commandName: 'modmail', subcommand: 'close', values };
    }

    if (name === 'modmail') {
        const first = args[0]?.toLowerCase();
        const syntax = `syntax: \`${PREFIX}modmail\` to show, \`${PREFIX}modmail setup #channel\`, \`${PREFIX}modmail off\`, \`${PREFIX}modmail greeting <text|reset>\`, \`${PREFIX}modmail closing <text|reset>\`, \`${PREFIX}modmail block|unblock @user\` or \`${PREFIX}modmail open @user <message>\``;
        if (!first || ['settings', 'show'].includes(first)) return { commandName: 'modmail', subcommand: 'settings', values };
        if (first === 'off') return { commandName: 'modmail', subcommand: 'off', values };
        if (first === 'panel') {
            const next = args[1]?.toLowerCase();
            if (next === 'off' || next === 'disable') { values.off = true; return { commandName: 'modmail', subcommand: 'panel', values }; }
            if (next === 'customize' || next === 'edit') { values.customize = true; return { commandName: 'modmail', subcommand: 'panel', values }; }
            const channel = resolvePrefixChannel(message.guild, args[1]);
            if (!channel) return fail(`syntax: \`${PREFIX}modmail panel #channel\`, \`${PREFIX}modmail panel customize\` or \`${PREFIX}modmail panel off\``);
            values.channel = channel;
            return { commandName: 'modmail', subcommand: 'panel', values };
        }
        if (first === 'setup') {
            const channel = resolvePrefixChannel(message.guild, args[1]);
            if (!channel) return fail(syntax);
            values.channel = channel;
            for (const word of args.slice(2).map(w => w.toLowerCase())) {
                if (word === 'server' || word === 'asserver') values.as_server = true;
                if (word === 'signed') values.as_server = false;
                if (word === 'noping') values.ping = false;
                if (word === 'ping') values.ping = true;
            }
            return { commandName: 'modmail', subcommand: 'setup', values };
        }
        if (first === 'greeting' || first === 'closing') {
            values.text = restAfter(argText, 1) || 'reset';
            return { commandName: 'modmail', subcommand: first, values };
        }
        if (first === 'block' || first === 'unblock') {
            const user = await resolvePrefixUser(args[1]);
            if (!user) return fail(syntax);
            values.user = user;
            return { commandName: 'modmail', subcommand: first, values };
        }
        if (first === 'open') {
            const user = await resolvePrefixUser(args[1]);
            const text = restAfter(argText, 2);
            if (!user || (!text && !message.attachments.size)) return fail(`syntax: \`${PREFIX}modmail open @user <message>\``);
            [...message.attachments.values()].slice(0, RELAY_FILE_SLOTS.length).forEach((a, i) => { values[RELAY_FILE_SLOTS[i]] = a; });
            values.user = user;
            values.message = text;
            return { commandName: 'modmail', subcommand: 'open', values };
        }
        return fail(syntax);
    }

    if (name === 'avatarconfig') {
        const state = sub(args[0], { ...ON_OFF, status: 'show', show: 'show' });
        if (state.error) return fail(state.error);
        if (state.value === 'on' || state.value === 'off') values.enabled = state.value === 'on';
        else if (state.value !== undefined && state.value !== 'show') return fail(`syntax: \`${PREFIX}avatarconfig [on|off]\``);
        return { commandName: 'avatarconfig', subcommand: null, values };
    }
    if (name === 'responses') {
        const state = sub(args[0], { ...ON_OFF, status: 'show', show: 'show' });
        if (state.error) return fail(state.error);
        if (state.value === 'on' || state.value === 'off') values.enabled = state.value === 'on';
        else if (state.value !== undefined && state.value !== 'show') return fail(`syntax: \`${PREFIX}responses [on|off]\``);
        return { commandName: 'responses', subcommand: null, values };
    }
    if (name === 'nativeinfractions') {
        const first = args[0]?.toLowerCase();
        if (!first || first === 'status' || first === 'show') return { commandName: 'nativeinfractions', subcommand: null, values };
        const keyMap = { ban: 'bans', bans: 'bans', kick: 'kicks', kicks: 'kicks', mute: 'mutes', mutes: 'mutes' };
        const key = keyMap[first];
        const state = args[1] ? ON_OFF[args[1].toLowerCase()] : null;
        if (!key || !state) return fail(`syntax: \`${PREFIX}nativeinfractions [bans|kicks|mutes on|off]\``);
        values[key] = state === 'on';
        return { commandName: 'nativeinfractions', subcommand: null, values };
    }

    if (name === 'avatar') {
        const first = args[0]?.toLowerCase();
        if (ON_OFF[first] && args.length === 1) {
            values.enabled = ON_OFF[first] === 'on';
            return { commandName: 'avatarconfig', subcommand: null, values };
        }
        const raw = argText.replace(/^(?:--user|-u)\s+/i, '').trim();
        if (raw) {
            const user = await resolvePrefixUser(raw);
            if (!user) return fail('user not found.');
            values.user = user;
        }
        return { commandName: 'avatar', subcommand: null, values };
    }

    if (name === 'whois') {
        const { user } = await takeUser(0);
        if (args.length && !user) return fail('user not found.');
        values.user = user ?? message.author;
        return { commandName: 'whois', subcommand, values };
    }

    if (name === 'invites') {
        const first = args[0]?.toLowerCase();
        if (!first) {
            values.user = message.author;
            return { commandName: 'invites', subcommand: 'user', values };
        }
        if (['top', 'lb', 'leaderboard'].includes(first)) {
            return { commandName: 'invites', subcommand: 'leaderboard', values };
        }
        if (['source', 'from', 'who'].includes(first)) {
            const { user } = await takeUser(1);
            if (!user) return fail(`syntax: \`${PREFIX}invites source <user>\``);
            values.user = user;
            return { commandName: 'invites', subcommand: 'source', values };
        }
        const { user } = await takeUser(0);
        if (!user) return fail('user not found.');
        values.user = user;
        return { commandName: 'invites', subcommand: 'user', values };
    }

    if (name === 'note') {
        const first = args[0]?.toLowerCase();
        const syntax = `syntax: \`${PREFIX}note @user <text>\`, \`${PREFIX}note @user\` to list, or \`${PREFIX}note remove @user <number>\``;
        if (['remove', 'rm', 'delete', 'del'].includes(first)) {
            const user = await resolvePrefixUser(args[1]);
            if (!user || !/^\d+$/.test(args[2] || '')) return fail(syntax);
            values.user = user;
            values.number = Number(args[2]);
            return { commandName: 'note', subcommand: 'remove', values };
        }
        const at = ['list', 'ls', 'add'].includes(first) ? 1 : 0;
        const user = await resolvePrefixUser(args[at]);
        if (!user) return fail(syntax);
        values.user = user;
        const text = restAfter(argText, at + 1);
        if (!text || first === 'list' || first === 'ls') return { commandName: 'note', subcommand: 'list', values };
        values.text = text;
        return { commandName: 'note', subcommand: 'add', values };
    }

    if (name === 'modstats') {
        for (const word of args) {
            const days = word.match(/^(\d{1,3})d?$/i);
            if (days) values.days = Number(days[1]);
            else {
                const user = await resolvePrefixUser(word);
                if (user) values.moderator = user;
                else return fail(`syntax: \`${PREFIX}modstats [days] [@mod]\``);
            }
        }
        return { commandName: 'modstats', subcommand, values };
    }

    if (name === 'roles') return { commandName: 'roles', subcommand, values };
    if (name === 'serverinfo') return { commandName: 'serverinfo', subcommand, values };

    if (name === 'voice') {
        const rest = args[0]?.toLowerCase() === 'move' ? args.slice(1) : args;
        const syntax = `syntax: \`${PREFIX}move #to-channel [@user | #from-channel]\` (no user or channel moves everyone in your voice channel)`;
        const to = resolvePrefixChannel(message.guild, rest[0]);
        if (!to) return fail(syntax);
        values.to = to;
        if (rest[1]) {
            const from = resolvePrefixChannel(message.guild, rest[1]);
            const user = from ? null : await resolvePrefixUser(rest[1]);
            if (!from && !user) return fail(syntax);
            if (from) values.from = from;
            if (user) values.user = user;
        }
        return { commandName: 'voice', subcommand: 'move', values };
    }

    if (name === 'warden') {
        const first = args[0]?.toLowerCase();
        if (!first || first === 'status') { values.__group = 'overview'; return { commandName: 'warden', subcommand: 'status', values }; }
        if (first === 'gate' || first === 'joingate') return parsePrefixCommand(message, 'joingate', restAfter(argText, 1), PREFIX);
        if (first === 'antiraid' || first === 'anti-raid') return parsePrefixCommand(message, 'antiraid', restAfter(argText, 1), PREFIX);
        if (first === 'velocity') {
            const sub = args[1]?.toLowerCase();
            values.__group = 'velocity';
            if (!sub || sub === 'status') return { commandName: 'warden', subcommand: 'status', values };
            if (ON_OFF[sub] === 'on') return { commandName: 'warden', subcommand: 'on', values };
            if (ON_OFF[sub] === 'off') return { commandName: 'warden', subcommand: 'off', values };
            if (sub === 'joins' && /^\d+$/.test(args[2] || '')) { values.count = Number(args[2]); return { commandName: 'warden', subcommand: 'joins', values }; }
            if (sub === 'window' && /^\d+$/.test(args[2] || '')) { values.seconds = Number(args[2]); return { commandName: 'warden', subcommand: 'window', values }; }
            if (sub === 'churn' && /^\d+$/.test(args[2] || '')) { values.count = Number(args[2]); return { commandName: 'warden', subcommand: 'churn', values }; }
            if (sub === 'pingmodrole' && ON_OFF[args[2]?.toLowerCase()]) { values.enabled = ON_OFF[args[2].toLowerCase()] === 'on'; return { commandName: 'warden', subcommand: 'pingmodrole', values }; }
            return fail(`syntax: \`${PREFIX}warden velocity [status|on|off|joins <4-50>|window <5-120>|churn <2-10>|pingmodrole on|off]\``);
        }
        return fail(`syntax: \`${PREFIX}warden gate ...\`, \`${PREFIX}warden antiraid ...\` or \`${PREFIX}warden velocity ...\``);
    }

    if (name === 'sentinel') {
        const first = args[0]?.toLowerCase();
        if (!first || first === 'status') return { commandName: 'sentinel', subcommand: 'status', values };
        if (ON_OFF[first] === 'on') return { commandName: 'sentinel', subcommand: 'on', values };
        if (ON_OFF[first] === 'off') return { commandName: 'sentinel', subcommand: 'off', values };
        if (first === 'flood' && /^\d+$/.test(args[1] || '')) {
            values.count = Number(args[1]);
            if (args[2] && /^\d+$/.test(args[2])) values.seconds = Number(args[2]);
            return { commandName: 'sentinel', subcommand: 'flood', values };
        }
        if ((first === 'duplicate-payloads' || first === 'duplicate' || first === 'dup') && /^\d+$/.test(args[1] || '')) {
            values.count = Number(args[1]);
            if (args[2] && /^\d+$/.test(args[2])) values.seconds = Number(args[2]);
            if (args[3] && /^\d+$/.test(args[3])) values.minlength = Number(args[3]);
            return { commandName: 'sentinel', subcommand: 'duplicate-payloads', values };
        }
        if (first === 'wall' && /^\d+$/.test(args[1] || '')) { values.lines = Number(args[1]); return { commandName: 'sentinel', subcommand: 'wall', values }; }
        if (first === 'chars' && /^\d+$/.test(args[1] || '')) { values.count = Number(args[1]); return { commandName: 'sentinel', subcommand: 'chars', values }; }
        if (first === 'threads' && /^\d+$/.test(args[1] || '')) { values.count = Number(args[1]); return { commandName: 'sentinel', subcommand: 'threads', values }; }
        if (first === 'voice' && /^\d+$/.test(args[1] || '')) { values.joins = Number(args[1]); return { commandName: 'sentinel', subcommand: 'voice', values }; }
        if (first === 'mentions' && /^\d+$/.test(args[1] || '')) { values.count = Number(args[1]); return { commandName: 'sentinel', subcommand: 'mentions', values }; }
        if (first === 'files' && ON_OFF[args[1]?.toLowerCase()]) { values.enabled = ON_OFF[args[1].toLowerCase()] === 'on'; return { commandName: 'sentinel', subcommand: 'files', values }; }
        if (first === 'pingmodrole' && ON_OFF[args[1]?.toLowerCase()]) { values.enabled = ON_OFF[args[1].toLowerCase()] === 'on'; return { commandName: 'sentinel', subcommand: 'pingmodrole', values }; }
        if (first === 'action' && ['mute', 'warn', 'kick', 'softban'].includes(args[1]?.toLowerCase())) {
            values.type = args[1].toLowerCase();
            if (args[2]) values.duration = args[2];
            return { commandName: 'sentinel', subcommand: 'action', values };
        }
        return fail(`syntax: \`${PREFIX}sentinel [status|on|off|flood <3-20> [2-60]|duplicate-payloads <0|2-20> [2-120] [min]|wall <0|5-200>|chars <0-4000>|threads <0|2-20>|voice <0|2-30>|mentions <2-30>|files on|off|pingmodrole on|off|action mute|warn|kick|softban [dur]]\``);
    }

    if (name === 'vanguard') {
        const first = args[0]?.toLowerCase();
        if (!first || first === 'status') { values.__group = 'overview'; return { commandName: 'vanguard', subcommand: 'status', values }; }
        if (first === 'antinuke' || first === 'anti-nuke') return parsePrefixCommand(message, 'antinuke', restAfter(argText, 1), PREFIX);
        if (first === 'integrity') {
            const sub = args[1]?.toLowerCase();
            values.__group = 'integrity';
            if (!sub || sub === 'status') return { commandName: 'vanguard', subcommand: 'status', values };
            if (ON_OFF[sub] === 'on') return { commandName: 'vanguard', subcommand: 'on', values };
            if (ON_OFF[sub] === 'off') return { commandName: 'vanguard', subcommand: 'off', values };
            if (['bots', 'kickbots', 'webhooks', 'deletewebhooks', 'perms'].includes(sub) && ON_OFF[args[2]?.toLowerCase()]) {
                values.enabled = ON_OFF[args[2].toLowerCase()] === 'on';
                return { commandName: 'vanguard', subcommand: sub, values };
            }
            if (sub === 'creates' && /^\d+$/.test(args[2] || '')) { values.limit = Number(args[2]); return { commandName: 'vanguard', subcommand: 'creates', values }; }
            return fail(`syntax: \`${PREFIX}vanguard integrity [status|on|off|bots|kickbots|webhooks|deletewebhooks|perms on|off|creates <1-20>]\``);
        }
        return fail(`syntax: \`${PREFIX}vanguard antinuke ...\` or \`${PREFIX}vanguard integrity ...\``);
    }

    if (name === 'joingate') {
        const first = args[0]?.toLowerCase();
        const syntax = `syntax: \`${PREFIX}joingate\` to show, \`${PREFIX}joingate on|off\`, \`${PREFIX}joingate days <1-365>\`, \`${PREFIX}joingate action kick|mute|log\`, \`${PREFIX}joingate mute <duration>\`, \`${PREFIX}joingate noavatar on|off\`, \`${PREFIX}joingate quips on|off\`, \`${PREFIX}joingate whitelist|unblacklist @user\` or \`${PREFIX}joingate blacklist @user [reason]\``;
        if (!first || first === 'show' || first === 'status') return { commandName: 'joingate', subcommand, values };
        if (ON_OFF[first]) { values.enabled = ON_OFF[first] === 'on'; return { commandName: 'joingate', subcommand, values }; }
        if (first === 'days' && /^\d+$/.test(args[1] || '')) { values.days = Number(args[1]); return { commandName: 'joingate', subcommand, values }; }
        if (first === 'action' && ['kick', 'mute', 'log'].includes(args[1]?.toLowerCase())) { values.action = args[1].toLowerCase(); return { commandName: 'joingate', subcommand, values }; }
        if (first === 'mute' && args[1]) { values.mute = args[1]; return { commandName: 'joingate', subcommand, values }; }
        if (first === 'noavatar' && ON_OFF[args[1]?.toLowerCase()]) { values.noavatar = ON_OFF[args[1].toLowerCase()] === 'on'; return { commandName: 'joingate', subcommand, values }; }
        if (first === 'quips' && ON_OFF[args[1]?.toLowerCase()]) { values.quips = ON_OFF[args[1].toLowerCase()] === 'on'; return { commandName: 'joingate', subcommand, values }; }
        if (['whitelist', 'blacklist', 'unblacklist', 'allow', 'unallow'].includes(first)) {
            const user = await resolvePrefixUser(args[1]);
            if (!user) return fail(syntax);
            const key = (first === 'allow' || first === 'whitelist') ? 'whitelist' : first === 'unblacklist' ? 'unblacklist' : first === 'unallow' ? 'unallow' : 'blacklist';
            values[key] = user;
            if (key === 'blacklist') {
                const reasonText = restAfter(argText, 2).trim();
                if (reasonText) values.reason = reasonText.slice(0, 200);
            }
            return { commandName: 'joingate', subcommand, values };
        }
        return fail(syntax);
    }

    if (name === 'antinuke') {
        const first = args[0]?.toLowerCase();
        if (!first || first === 'status') return { commandName: 'antinuke', subcommand: 'status', values };
        if (ON_OFF[first] === 'on') return { commandName: 'antinuke', subcommand: 'on', values };
        if (ON_OFF[first] === 'off') return { commandName: 'antinuke', subcommand: 'off', values };
        if (first === 'proxy') {
            const state = ON_OFF[args[1]?.toLowerCase()];
            if (!state) return fail(`syntax: \`${PREFIX}antinuke proxy on|off\``);
            values.enabled = state === 'on';
            return { commandName: 'antinuke', subcommand: 'proxy', values };
        }
        if (first === 'strip') {
            const state = ON_OFF[args[1]?.toLowerCase()];
            if (!state) return fail(`syntax: \`${PREFIX}antinuke strip on|off\``);
            values.enabled = state === 'on';
            return { commandName: 'antinuke', subcommand: 'strip', values };
        }
        if (first === 'includeadmins') {
            const state = ON_OFF[args[1]?.toLowerCase()];
            if (!state) return fail(`syntax: \`${PREFIX}antinuke includeadmins on|off\``);
            values.enabled = state === 'on';
            return { commandName: 'antinuke', subcommand: 'includeadmins', values };
        }
        if (first === 'limits') {
            const b = args[1] !== undefined ? Number(args[1]) : null;
            const k = args[2] !== undefined ? Number(args[2]) : null;
            const w = args[3] !== undefined ? Number(args[3]) : null;
            const m = args[4] !== undefined ? Number(args[4]) : null;
            const mw = args[5] !== undefined ? Number(args[5]) : null;
            if ((b !== null && (!Number.isInteger(b) || b < 1 || b > 50)) || (k !== null && (!Number.isInteger(k) || k < 1 || k > 50)) || (w !== null && (!Number.isInteger(w) || w < 1 || w > 60)) || (m !== null && (!Number.isInteger(m) || m < 1 || m > 100)) || (mw !== null && (!Number.isInteger(mw) || mw < 1 || mw > 180)) || (b === null && k === null && w === null && m === null && mw === null)) {
                return fail(`syntax: \`${PREFIX}antinuke limits <bans 1-50> [kicks 1-50] [window 1-60] [mutes 1-100] [mutewindow 1-180]\``);
            }
            if (b !== null) values.bans = b;
            if (k !== null) values.kicks = k;
            if (w !== null) values.window = w;
            if (m !== null) values.mutes = m;
            if (mw !== null) values.mutewindow = mw;
            return { commandName: 'antinuke', subcommand: 'limits', values };
        }
        if (first === 'restore') {
            const target = readTarget(restAfter(argText, 1));
            if (!target?.name) return fail(`syntax: \`${PREFIX}antinuke restore <@user|id>\``);
            const u = await resolvePrefixUser(target.name);
            if (!u) return fail('user not found.');
            values.user = u;
            return { commandName: 'antinuke', subcommand: 'restore', values };
        }
        return fail(`syntax: \`${PREFIX}antinuke [status|on|off|proxy|strip|includeadmins|limits|restore]\``);
    }

    if (name === 'antiraid') {
        const first = args[0]?.toLowerCase();
        if (!first || first === 'status') return { commandName: 'antiraid', subcommand: 'status', values };
        if (ON_OFF[first] === 'on') return { commandName: 'antiraid', subcommand: 'on', values };
        if (ON_OFF[first] === 'off') return { commandName: 'antiraid', subcommand: 'off', values };
        if (first === 'lift') return { commandName: 'antiraid', subcommand: 'lift', values };
        if (first === 'threshold') {
            const n = Number(args[1]);
            if (!Number.isInteger(n) || n < 2 || n > 20) return fail(`syntax: \`${PREFIX}antiraid threshold <2-20>\``);
            values.joins = n;
            return { commandName: 'antiraid', subcommand: 'threshold', values };
        }
        if (first === 'window') {
            const n = Number(args[1]);
            if (!Number.isInteger(n) || n < 10 || n > 600) return fail(`syntax: \`${PREFIX}antiraid window <10-600>\``);
            values.seconds = n;
            return { commandName: 'antiraid', subcommand: 'window', values };
        }
        if (first === 'chain') {
            const st = ON_OFF[args[1]?.toLowerCase()];
            if (!st) return fail(`syntax: \`${PREFIX}antiraid chain on|off\``);
            values.enabled = st === 'on';
            return { commandName: 'antiraid', subcommand: 'chain', values };
        }
        if (first === 'slowmode') {
            const raw = args[1]?.toLowerCase();
            const n = raw === 'off' ? 0 : Number(raw);
            if (!Number.isInteger(n) || (n !== 0 && (n < 5 || n > 60))) return fail(`syntax: \`${PREFIX}antiraid slowmode <5-60|off>\``);
            values.seconds = n;
            return { commandName: 'antiraid', subcommand: 'slowmode', values };
        }
        if (first === 'pingmodrole') {
            const st = ON_OFF[args[1]?.toLowerCase()];
            if (!st) return fail(`syntax: \`${PREFIX}antiraid pingmodrole on|off\``);
            values.enabled = st === 'on';
            return { commandName: 'antiraid', subcommand: 'pingmodrole', values };
        }
        return fail(`syntax: \`${PREFIX}antiraid [status|on|off|threshold|window|chain|slowmode|pingmodrole|lift]\``);
    }

    if (name === 'lockdown') {
        const first = args[0]?.toLowerCase();
        if (!first || first === 'status') return { commandName: 'lockdown', subcommand: 'status', values };
        if (ON_OFF[first] === 'on') {
            const quiet = /(^|\s)--quiet(?=\s|$)/i;
            const rest = restAfter(argText, 1);
            values.notice = !quiet.test(rest);
            values.reason = explicitReason || rest.replace(quiet, '$1').trim() || null;
            return { commandName: 'lockdown', subcommand: 'on', values };
        }
        if (ON_OFF[first] === 'off') return { commandName: 'lockdown', subcommand: 'off', values };
        return fail(`syntax: \`${PREFIX}lockdown on [--reason <text>] [--quiet]\`, \`${PREFIX}lockdown off\` or \`${PREFIX}lockdown\` for the status`);
    }

    if (name === 'role') {
        const first = args[0]?.toLowerCase();
        const syntax = `syntax: \`${PREFIX}role add @user <role> [duration | --duration <time>] [--reason <text>]\`, \`${PREFIX}role remove @user <role> [--reason <text>]\` or \`${PREFIX}role create <name> [#color]\``;
        if (first === 'create' || first === 'new') {
            const rest = args.slice(1);
            if (/^#?[0-9a-f]{6}$/i.test(rest.at(-1) || '') && rest.length > 1) values.color = rest.pop();
            if (!rest.length) return fail(syntax);
            values.name = rest.join(' ');
            return { commandName: 'role', subcommand: 'create', values };
        }
        const sub = ['add', 'give'].includes(first) ? 'add' : ['remove', 'rm', 'take'].includes(first) ? 'remove' : null;
        if (!sub) return fail(syntax);
        const user = await resolvePrefixUser(args[1]);
        let roleText = args.slice(2).join(' ').trim();
        const lastWord = args.length > 3 ? args.at(-1) : null;
        const length = sub === 'add' && lastWord ? parseDuration(lastWord) : null;
        if (length && !length.permanent) {
            if (parsedText.duration) return fail('specify the duration only once.');
            values.duration = lastWord;
            roleText = args.slice(2, -1).join(' ').trim();
        }
        const roleId = roleText.match(/^<@&(\d+)>$/)?.[1]
            || (/^\d{17,20}$/.test(roleText) ? roleText : null)
            || message.guild.roles.cache.find(r => r.name.toLowerCase() === roleText.toLowerCase())?.id;
        if (!user || !roleId || !message.guild.roles.cache.has(roleId)) return fail(syntax);
        values.user = user;
        values.role = roleId;
        values.reason = explicitReason;
        return { commandName: 'role', subcommand: sub, values };
    }

    if (name === 'perms') return { commandName: 'perms', subcommand, values };

    if (name === 'modrole') {
        const first = args[0]?.toLowerCase();
        if (!first || first === 'show') return { commandName: 'modrole', subcommand, values };
        if (first === 'off' || first === 'none') { values.off = true; return { commandName: 'modrole', subcommand, values }; }
        const roleId = args[0].match(/^<@&(\d+)>$/)?.[1] || (/^\d{17,20}$/.test(args[0]) ? args[0] : null);
        if (!roleId || !message.guild.roles.cache.has(roleId)) return fail(`syntax: \`${PREFIX}modrole @role\`, \`${PREFIX}modrole off\` or \`${PREFIX}modrole\` to show`);
        values.role = roleId;
        return { commandName: 'modrole', subcommand, values };
    }

    if (name === 'watchdog') {
        const first = args[0]?.toLowerCase();
        if (!first || first === 'show') return { commandName: 'watchdog', subcommand, values };
        if (ON_OFF[first]) values.enabled = ON_OFF[first] === 'on';
        else if (['channels', 'seconds'].includes(first) && /^\d+$/.test(args[1] || '')) values[first] = Number(args[1]);
        else if (['minchars', 'chars', 'minlength'].includes(first) && /^\d+$/.test(args[1] || '')) values.minchars = Number(args[1]);
        else if (first === 'mute' && args[1]) values.mute = args[1];
        else if (first === 'action' && WATCHDOG_ACTIONS.includes(args[1]?.toLowerCase())) values.action = args[1].toLowerCase();
        else if (first === 'pingmodrole' && ON_OFF[args[1]?.toLowerCase()]) values.pingmodrole = ON_OFF[args[1].toLowerCase()] === 'on';
        else return fail(`syntax: \`${PREFIX}watchdog\` to show, \`${PREFIX}watchdog on|off\`, \`${PREFIX}watchdog action mute|softban|kick|ban\`, \`${PREFIX}watchdog channels <2-10>\`, \`${PREFIX}watchdog seconds <5-300>\`, \`${PREFIX}watchdog minchars <1-200>\`, \`${PREFIX}watchdog mute <duration>\` or \`${PREFIX}watchdog pingmodrole on|off\``);
        return { commandName: 'watchdog', subcommand, values };
    }

    if (name === 'honeypot') {
        const first = args[0]?.toLowerCase();
        if (!first || first === 'show') return { commandName: 'honeypot', subcommand, values };
        if (ON_OFF[first] === 'off') { values.off = true; return { commandName: 'honeypot', subcommand, values }; }
        if (ON_OFF[first] === 'on') { values.off = false; return { commandName: 'honeypot', subcommand, values }; }
        if (first === 'customize' || first === 'edit') { values.customize = true; return { commandName: 'honeypot', subcommand, values }; }
        for (let i = 0; i < args.length; i++) {
            const word = args[i];
            const channel = resolvePrefixChannel(message.guild, word);
            if (channel) values.channel = channel;
            else if (['softban', 'ban', 'mute'].includes(word.toLowerCase())) values.action = word.toLowerCase();
            else if (word.toLowerCase() === 'invite' && ON_OFF[args[i + 1]?.toLowerCase()]) values.invite = ON_OFF[args[++i].toLowerCase()] === 'on';
            else return fail(`syntax: \`${PREFIX}honeypot\` to show, \`${PREFIX}honeypot on|off\`, \`${PREFIX}honeypot #channel [softban|ban|mute]\` or \`${PREFIX}honeypot invite on|off\``);
        }
        return { commandName: 'honeypot', subcommand, values };
    }

    if (name === 'appeals') {
        const first = args[0]?.toLowerCase();
        const syntax = `syntax: \`${PREFIX}appeals\` to list, \`${PREFIX}appeals setup #channel\`, \`${PREFIX}appeals off\`, \`${PREFIX}appeals add <question> | <hint>\` or \`${PREFIX}appeals remove <number>\``;
        if (!first || first === 'list' || first === 'show') return { commandName: 'appeals', subcommand: 'list', values };
        if (first === 'off') return { commandName: 'appeals', subcommand: 'off', values };
        if (first === 'setup' || resolvePrefixChannel(message.guild, args[0])) {
            const channel = resolvePrefixChannel(message.guild, first === 'setup' ? args[1] : args[0]);
            if (!channel) return fail(syntax);
            values.channel = channel;
            return { commandName: 'appeals', subcommand: 'setup', values };
        }
        if (first === 'add') {
            const [question, hint] = restAfter(argText, 1).split('|').map(t => t.trim());
            if (!question) return fail(syntax);
            values.question = question;
            values.hint = hint || null;
            return { commandName: 'appeals', subcommand: 'add', values };
        }
        if (['block', 'unblock'].includes(first)) {
            const user = await resolvePrefixUser(args[1]);
            if (!user) return fail(`syntax: \`${PREFIX}appeals ${first} @user\``);
            values.user = user;
            return { commandName: 'appeals', subcommand: first, values };
        }
        if (['remove', 'rm', 'delete'].includes(first) && /^\d+$/.test(args[1] || '')) {
            values.number = Number(args[1]);
            return { commandName: 'appeals', subcommand: 'remove', values };
        }
        return fail(syntax);
    }

    if (name === 'userdms') {
        const first = args[0]?.toLowerCase();
        const state = ON_OFF[args[1]?.toLowerCase()];
        const actionWords = { ban: 'ban', kick: 'kick', mute: 'mute', timeout: 'mute', unmute: 'unmute', warn: 'warn', warning: 'warn', cite: 'cite', citation: 'cite', void: 'void', delete: 'void', removal: 'void' };
        if (!first || first === 'show') return { commandName: 'userdms', subcommand, values };
        if (ON_OFF[first]) values.enabled = ON_OFF[first] === 'on';
        else if (['moderator', 'mod'].includes(first) && state) values.show_moderator = state === 'on';
        else if (actionWords[first] && state) { values.action = actionWords[first]; values.send = state === 'on'; }
        else return fail(`syntax: \`${PREFIX}userdms\` to show, \`${PREFIX}userdms on|off\`, \`${PREFIX}userdms <ban|kick|mute|unmute|warn|cite|void> on|off\`, or \`${PREFIX}userdms moderator on|off\``);
        return { commandName: 'userdms', subcommand, values };
    }

    if (name === 'messagelogs') {
        const state = sub(args[0], { ...ON_OFF, show: 'show' });
        if (state.error) return fail(state.error);
        if (state.value === 'on' || state.value === 'off') values.enabled = state.value === 'on';
        else if (state.value !== undefined && state.value !== 'show') return fail(`syntax: \`${PREFIX}messagelogs\` to show, or \`${PREFIX}messagelogs on|off\``);
        return { commandName: 'messagelogs', subcommand, values };
    }

    if (name === 'requirerule') {
        const state = sub(args[0], { ...ON_OFF, show: 'show' });
        if (state.error) return fail(state.error);
        if (state.value === 'on' || state.value === 'off') values.enabled = state.value === 'on';
        else if (state.value !== undefined && state.value !== 'show') return fail(`syntax: \`${PREFIX}requirerule\` to show, or \`${PREFIX}requirerule on|off\``);
        return { commandName: 'requirerule', subcommand, values };
    }

    if (name === 'autopurge') {
        subcommand = null;
        if (!args[0]) return { commandName: 'autopurge', subcommand, values };
        const target = sub(args[0], AUTOPURGE_TARGETS);
        const state = sub(args[1], ON_OFF);
        if (target.error || state.error) return fail(target.error || state.error);
        if (!['commands', 'parent', 'result'].includes(target.value?.toLowerCase()) || !['on', 'off'].includes(state.value || '')) {
            return fail(`syntax: \`${PREFIX}autopurge\` to show, or \`${PREFIX}autopurge commands|parent|result on|off\``);
        }
        values.target = target.value.toLowerCase();
        values.enabled = state.value === 'on';
        return { commandName: 'autopurge', subcommand, values };
    }

    if (name === 'ping') return { commandName: 'ping', subcommand, values };

    if (name === 'security-audit') return { commandName: 'security-audit', subcommand, values };

    if (name === 'logchannels') return { commandName: 'logchannels', subcommand, values };

    if (name === 'prefix') {
        const picked = sub(args[0], PREFIX_SUBS);
        if (picked.error) return fail(picked.error);
        subcommand = picked.value?.toLowerCase() || 'show';
        if (subcommand === 'set') {
            values.prefix = args[1];
            if (!values.prefix) return fail(`syntax: \`${PREFIX}prefix set <prefix>\``);
        } else if (subcommand !== 'reset' && subcommand !== 'show') {
            return fail(`syntax: \`${PREFIX}prefix\`, \`${PREFIX}prefix set <prefix>\` or \`${PREFIX}prefix reset\``);
        }
        return { commandName: 'prefix', subcommand, values };
    }

    if (name === 'setlog' && sub(args[0], { reset: 'reset', clear: 'reset' }).value === 'reset') {
        const picked = sub(args[1], LOG_WORDS);
        if (picked.error) return fail(picked.error);
        const type = (picked.value || 'general').toLowerCase();
        if (!Object.keys(LOG_KINDS).includes(type)) return fail(`type must be one of: ${Object.keys(LOG_KINDS).join(', ')}.`);
        values.reset = true;
        values.type = type;
        return { commandName: 'setlog', subcommand, values };
    }

    if (name === 'setlog') {
        values.channel = resolvePrefixChannel(message.guild, args[0]);
        if (!values.channel) return fail(`syntax: \`${PREFIX}setlog <#channel> [${Object.keys(LOG_KINDS).join('|')}]\``);
        if (args[1]) {
            const picked = sub(args[1], LOG_WORDS);
            if (picked.error) return fail(picked.error);
            if (!Object.keys(LOG_KINDS).includes(picked.value.toLowerCase())) return fail(`type must be one of: ${Object.keys(LOG_KINDS).join(', ')}.`);
            values.type = picked.value.toLowerCase();
        }
        return { commandName: 'setlog', subcommand, values };
    }

    if (name === 'alias') {
        const picked = sub(args[0], ALIAS_SUBS);
        if (picked.error) return fail(picked.error);
        subcommand = picked.value?.toLowerCase() || 'list';
        if (subcommand === 'add') {
            values.name = args[1]?.toLowerCase();
            values.command = restAfter(argText, 2);
            if (!values.name || !values.command) return fail(`syntax: \`${PREFIX}alias add <name> <command...>\`, for example \`${PREFIX}alias add warn infraction add\``);
        } else if (subcommand === 'remove') {
            values.name = args[1]?.toLowerCase();
            if (!values.name) return fail(`syntax: \`${PREFIX}alias remove <name>\``);
        } else if (subcommand !== 'list') {
            return fail(`syntax: \`${PREFIX}alias list\`, \`${PREFIX}alias add <name> <command...>\` or \`${PREFIX}alias remove <name>\``);
        }
        return { commandName: 'alias', subcommand, values };
    }

    if (name === 'rule') {
        const first = args[0]?.toLowerCase();
        const isSub = Boolean(first && RULE_SUBS[first]);
        const picked = isSub ? sub(args[0], RULE_SUBS) : (!first || /^(--has|-h)$/.test(first) || /^r?\d+(?:[._]\d+)*$/i.test(first) ? { value: 'list' } : sub(args[0], RULE_SUBS));
        if (picked.error) return fail(picked.error);
        subcommand = picked.value?.toLowerCase();
        const base = isSub ? 1 : 0;
        if (subcommand === 'remove') {
            values.id = args[1];
            if (!values.id) return fail(`syntax: \`${PREFIX}rule remove <id|all>\``);
        } else if (subcommand === 'list') {
            if (/^(--has|-h)$/i.test(args[base] || '')) {
                values.query = restAfter(argText, base + 1).trim().replace(/^"([^"]+)"$/, '$1').trim();
                if (!values.query) return fail(`syntax: \`${PREFIX}rule [list] --has|-h <word or phrase>\``);
                if (Buffer.byteLength(values.query) > RULE_SEARCH_MAX_BYTES) return fail('search phrase is too long. use a shorter word or phrase.');
            } else {
                values.id = restAfter(argText, base) || null;
            }
        } else if (subcommand !== 'add') {
            return fail(`syntax: \`${PREFIX}rule [list] [id | --has|-h <word or phrase>]\` or \`${PREFIX}rule remove <id|all>\``);
        }
        return { commandName: 'rule', subcommand, values };
    }

    if (name === 'infraction' || name === 'infractions' || name === 'inf') {
        const looksLikeUser = (t) => /^(<@!?\d+>|\d{17,20})$/.test(t || '');
        const first = sub(args[0], INFRACTION_SUBS);
        if (first.error) return fail(first.error);
        if (first.value !== undefined && !looksLikeUser(args[0])) args[0] = first.value;
        if (/^#?\d{1,7}$/.test(args[0] || '')) args.splice(0, 1, 'view', args[0].replace('#', ''));
        if (looksLikeUser(args[0])) args.unshift('user');
        else if (['history', 'list'].includes(args[0]?.toLowerCase())) args[0] = 'user';
        else if (args[0]?.toLowerCase() === 'view' && looksLikeUser(args[1])) args[0] = 'user';
        else if (!args[0] && replyUser) args.push('user');
        else if (!args[0]) args.push('recent');

        subcommand = args[0]?.toLowerCase();
        if (['view', 'edit', 'void', 'restore', 'delete'].includes(subcommand)) {
            values.id = Number.parseInt(String(args[1] ?? '').replace(/^#/, ''), 10);
            if (subcommand === 'edit') {
                if (!/^#?[1-9]\d*$/.test(args[1] || '') || !args[2]) return fail(`syntax: \`${PREFIX}infraction edit <id> [--rule <id|none>] [--reason <text>] [--duration <time>] [--silent]\``);
                const edit = editArgs(restAfter(argText, 2));
                if (edit.error) return fail(edit.error);
                Object.assign(values, edit);
            } else if (!Number.isInteger(values.id) || values.id < 1) return fail(`syntax: \`${PREFIX}infraction ${subcommand} <id>${subcommand === 'void' ? ' --reason <text>' : ''}${subcommand === 'void' || subcommand === 'delete' ? ' [--silent] [-mn <note>]' : ''}\`${subcommand === 'view' ? ` (for a user's history use \`${PREFIX}infraction user @user\`)` : ''}`);
            if (subcommand === 'void') {
                values.reason = explicitReason || restAfter(argText, 2);
                if (!values.reason) return fail(`a reason is required: \`${PREFIX}infraction ${subcommand} ${values.id} --reason <text>\``);
            }
        } else if (subcommand === 'user' || subcommand === 'moderator') {
            const { user } = await takeUser(1);
            if (!user) return fail(`syntax: \`${PREFIX}infraction ${subcommand} <user>\` (or reply to their message)`);
            values.user = user;
        } else if (subcommand === 'add') {
            const { user, used, strippedToken, error: targetErr } = await takeUser(1);
            if (targetErr) return fail(targetErr);
            if (strippedToken) argText = stripToken(argText, strippedToken);
            values.user = user;
            const extracted = extractRuleFlag(restAfter(argText, 1 + used));
            if (extracted.error) return fail(extracted.error);
            values.rule = extracted.rule;
            const tail = extracted.text.split(/\s+/);
            let skip = 0;
            const allRules = extracted.rule || !tail[0] ? [] : await getServerRules(message.guildId);
            while (tail[skip]) {
                const word = tail[skip].toLowerCase();
                if (!values.rule && (word === 'custom' || matchRule(allRules, word).rule)) {
                    values.rule = tail[skip++];
                    continue;
                }
                if (parseDuration(tail[skip])) {
                    if (parsedText.duration) return fail('specify the duration only once.');
                    if (values.duration) break;
                    values.duration = tail[skip++];
                    continue;
                }
                break;
            }
            let reasonText = restAfter(extracted.text, skip);
            if (!values.duration && reasonText) {
                const words = reasonText.split(/\s+/);
                if (parseDuration(words.at(-1))) { values.duration = words.pop(); reasonText = words.join(' '); }
            }
            if (explicitReason && reasonText) return fail('put the full reason after `--reason`.');
            values.reason = explicitReason || reasonText || null;
            if (!values.user) return fail(`syntax: \`${PREFIX}infraction add <user> [rule|custom] [duration | --duration <time>] [--silent] [--reason <text>] [-mn <note>]\` (no reason is recorded as "not specified", no duration as permanent)`);
            const parent = used === 0 ? await getReplyMessage(message) : null;
            if (parent && parent.author.id === values.user.id) values.parentMessage = parent;
        } else if (subcommand !== 'recent') {
            return fail(`syntax: \`${PREFIX}infraction view|user|moderator|recent|add|edit|void|restore|delete\``);
        }
        return { commandName: 'infraction', subcommand, values };
    }

    return null;
}

function isReadOnlyCommand(commandName, subcommand, values = {}) {
    if (['ping', 'help', 'logchannels', 'security-audit', 'avatar'].includes(commandName)) return true;
    if (commandName === 'avatarconfig' || commandName === 'responses') return values.enabled === undefined || values.enabled === null;
    if (commandName === 'nativeinfractions') return ['bans', 'kicks', 'mutes'].every(k => values[k] === undefined || values[k] === null);
    if (commandName === 'scheduled') return subcommand === 'list';
    if (commandName === 'infraction') return ['view', 'user', 'moderator', 'recent'].includes(subcommand);
    if (commandName === 'rule' || commandName === 'alias') return subcommand === 'list';
    if (commandName === 'prefix') return !subcommand || subcommand === 'show';
    if (commandName === 'autopurge' || commandName === 'autocorrect' || commandName === 'requirerule' || commandName === 'messagelogs') return values.enabled === undefined || values.enabled === null;
    if (commandName === 'userdms') return values.enabled === undefined && values.action === undefined && values.show_moderator === undefined;
    if (commandName === 'watchdog') return ['enabled', 'channels', 'seconds', 'minchars', 'mute', 'action', 'pingmodrole'].every(k => values[k] === undefined);
    if (commandName === 'honeypot') return !values.channel && !values.action && values.off === undefined && values.invite === undefined && !values.customize;
    if (commandName === 'modrole') return !values.role && !values.off;
    if (commandName === 'appeals') return subcommand === 'list';
    if (commandName === 'bancleanup') return values.enabled === undefined && !values.days;
    if (commandName === 'timezone') return !values.zone;
    if (commandName === 'perms') return true;
    if (['whois', 'roles', 'modstats', 'serverinfo'].includes(commandName)) return true;
    if (commandName === 'note' || commandName === 'modmail' || commandName === 'lockdown') return ['list', 'settings', 'status', 'reply'].includes(subcommand);
    if (commandName === 'joingate') return ['enabled', 'days', 'action', 'mute', 'noavatar', 'quips', 'whitelist', 'blacklist', 'reason', 'unblacklist', 'unallow'].every(k => values[k] === undefined);
    if (['warden', 'sentinel', 'vanguard', 'antiraid', 'antinuke'].includes(commandName)) return subcommand === 'status';
    return false;
}

function createPrefixInteraction(message, commandName, subcommand, values) {
    let sent = message.__promptMessage ?? null;

    const isContainerPayload = (p) => typeof p === 'object' && p !== null && (Number(p.flags ?? 0) & V2_FLAG) !== 0;
    const toPayload = (payload) => {
        const p = typeof payload === 'string' ? { content: payload } : { ...payload };
        delete p.ephemeral;
        if (isContainerPayload(p)) {
            p.flags = Number(p.flags) & ~MessageFlags.Ephemeral;
            if (message.__correctionNote) p.components = [textBlock(message.__correctionNote), ...(p.components || [])];
        } else if (message.__correctionNote) p.content = p.content ? `${message.__correctionNote}\n${p.content}` : message.__correctionNote;
        p.allowedMentions = { parse: [], repliedUser: false };
        return p;
    };
    let placeholder = null;
    let placeholderTimer = null;
    const send = async (payload) => {
        clearTimeout(placeholderTimer);
        if (placeholder) await placeholder;
        if (sent && (isContainerPayload(payload) || sent.flags?.has?.(V2_FLAG))) {
            await sent.delete().catch(() => null);
            sent = await message.reply(toPayload(payload));
        } else if (sent) {
            sent = await sent.edit({ content: null, embeds: [], components: [], ...toPayload(payload) });
        } else {
            sent = await message.reply(toPayload(payload));
        }
        return sent;
    };

    return {
        commandName,
        guild: message.guild,
        guildId: message.guildId,
        channel: message.channel,
        channelId: message.channelId,
        user: message.author,
        sourceMessage: message,
        member: message.member,
        memberPermissions: message.member.permissions,
        replied: false,
        deferred: false,
        parentMessage: values.parentMessage ?? null,
        options: {
            getSubcommandGroup: () => values.__group ?? null,
            getSubcommand: () => subcommand,
            getUser: (n) => values[n] ?? null,
            getString: (n) => values[n] ?? null,
            getInteger: (n) => values[n] ?? null,
            getBoolean: (n) => values[n] ?? null,
            getChannel: (n) => values[n] ?? null,
            getAttachment: (n) => values[n] ?? null
        },
        isChatInputCommand: () => true,
        isMessageContextMenuCommand: () => false,
        isStringSelectMenu: () => false,
        isModalSubmit: () => false,
        isButton: () => false,
        async deferReply() {
            this.deferred = true;
            placeholderTimer = setTimeout(() => {
                placeholder = (sent ? sent.edit({ content: 'working…', embeds: [], components: [], allowedMentions: { parse: [] } }) : message.reply(toPayload('working…'))).then(m => { sent = m; }).catch(() => null);
            }, 1200);
            placeholderTimer.unref();
        },
        async reply(payload) { this.replied = true; return send(payload); },
        async editReply(payload) { return send(payload); },
        async followUp(payload) { return send(payload); },
        async showModal() { return send('that one needs the slash command.'); },
        async cleanup() {
            clearTimeout(placeholderTimer);
            if (this.keep || !actionScope.getStore()?.acted || isReadOnlyCommand(commandName, subcommand, values)) return;
            const autoPurge = await getAutoPurge(message.guildId).catch(() => ({ commands: false }));
            if (autoPurge.result && (commandName === 'purge' || commandName === 'mark / purge range')) {
                const reply = sent;
                setTimeout(() => reply?.delete().catch(err => {
                    if (err?.code !== 10008) console.error('autopurge result delete error:', commandName, message.channelId, err?.code ?? '', err?.message ?? err);
                }), 5000).unref();
            }
            if (!autoPurge.commands) return;
            const deletes = [];
            if (sent) deletes.push(sent.delete().catch(err => {
                if (err?.code !== 10008) console.error('autopurge reply delete error:', commandName, message.channelId, err?.code ?? '', err?.message ?? err);
            }));
            if (!this.sourceDeleted) deletes.push(message.delete().catch(err => {
                if (err?.code !== 10008) console.error('autopurge command delete error:', commandName, message.channelId, err?.code ?? '', err?.message ?? err);
            }));
            await Promise.all(deletes);
        }
    };
}

async function getServerRules(guildId) {
    if (!process.env.MONGODB_URI) return rules;
    const guildConfig = await Guild.findOne({ guildId }).select('rules rulesConfigured').lean();
    return effectiveRules(guildConfig, rules);
}

async function initializeServerRules(guildId) {
    await Guild.updateOne({ guildId }, { $setOnInsert: { guildId } }, { upsert: true });
    await Guild.updateOne({ guildId, rulesConfigured: { $ne: true }, 'rules.0': { $exists: false } }, { $set: { rules, rulesConfigured: true } });
}

async function appendServerRules(guildId, additions) {
    await initializeServerRules(guildId);
    const ids = additions.map(({ id }) => exactRuleId(id));
    const result = await Guild.updateOne({ guildId, 'rules.id': { $nin: ids } }, {
        $push: { rules: { $each: additions } }, $set: { rulesConfigured: true }
    }, { runValidators: true });
    return result.modifiedCount > 0;
}

const ruleChannelTasks = new Map();

async function queueRuleChannelTask(guildId, run) {
    const previous = ruleChannelTasks.get(guildId) ?? Promise.resolve();
    const task = previous.then(run, run);
    ruleChannelTasks.set(guildId, task);
    try {
        return await task;
    } finally {
        if (ruleChannelTasks.get(guildId) === task) ruleChannelTasks.delete(guildId);
    }
}

async function loadRuleChannels(guildId) {
    const key = `rules_posts:${guildId}`;
    const { data, error } = await database.from('bot_state').select('value').eq('key', key).maybeSingle();
    if (error) throw error;
    const channels = data?.value ?? {};
    const save = async () => {
        const { error: saveError } = await database.from('bot_state').upsert({
            key, value: channels, updated_at: new Date().toISOString()
        }, { onConflict: 'key' });
        if (saveError) throw saveError;
    };
    return { channels, save };
}

async function syncRuleChannels(guild) {
    return queueRuleChannelTask(guild.id, async () => {
        const { channels, save } = await loadRuleChannels(guild.id);
        const channelIds = Object.keys(channels);
        if (!channelIds.length) return '';
        const groups = groupRulesForChannel(await getServerRules(guild.id));
        const updated = [];
        const failed = [];
        for (const channelId of channelIds) {
            try {
                const channel = await guild.channels.fetch(channelId, { force: true }).catch(error => {
                    if (error.code === 10003) return null;
                    throw error;
                });
                if (!channel) {
                    delete channels[channelId];
                    await save();
                    continue;
                }
                await publishRuleGroups(channel, groups, channels[channelId], save);
                updated.push(`<#${channelId}>`);
            } catch (error) {
                console.error(`rule sync error (${guild.id}/${channelId}):`, error.message);
                failed.push(`<#${channelId}>`);
            }
        }
        const success = updated.length ? ` updated ${updated.join(', ')}.` : '';
        const failure = failed.length ? ` could not update ${failed.join(', ')}.` : '';
        return clip(success + failure, 1500);
    }).catch(error => {
        console.error(`rule sync error (${guild.id}):`, error.message);
        return ' could not update the rules channel.';
    });
}

async function setupRuleChannel(interaction) {
    const { guild, guildId, options } = interaction;
    const channel = options.getChannel('channel', true);
    const reply = (content) => interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
    if (![ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(channel?.type)) return reply('pick a text channel.');
    if (!channel.permissionsFor(interaction.member)?.has(PermissionFlagsBits.ViewChannel)) return reply('you cannot view that channel.');
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    return queueRuleChannelTask(guildId, async () => {
        const serverRules = await getServerRules(guildId);
        if (!serverRules.length) return interaction.editReply('no rules to post.');
        const groups = groupRulesForChannel(serverRules);
        const needed = ['ViewChannel', 'SendMessages', 'ReadMessageHistory', 'CreatePublicThreads', 'SendMessagesInThreads'];
        if (groups.some(group => group.rules.some(rule => rulePost(rule, group.rules.length > 1).files?.length))) needed.push('AttachFiles');
        const permissions = channel.permissionsFor(guild.members.me);
        const missing = needed.filter(name => !permissions?.has(PermissionFlagsBits[name]));
        if (missing.length) {
            return interaction.editReply(`okite needs ${missing.map(name => name.replace(/([a-z])([A-Z])/g, '$1 $2')).join(', ')} in <#${channel.id}>.`);
        }
        const { channels, save } = await loadRuleChannels(guildId);
        const board = channels[channel.id] ??= {};
        const count = await publishRuleGroups(channel, groups, board, save);
        return interaction.editReply({ content: `posted ${count} ${count === 1 ? 'rule' : 'rules'} in ${groups.length} ${groups.length === 1 ? 'thread' : 'threads'} in <#${channel.id}>.`, allowedMentions: { parse: [] } });
    }).catch(error => {
        console.error('rule setup error:', error.message);
        return interaction.editReply('could not finish rules setup. run it again to continue.').catch(() => null);
    });
}

async function handlePrefixMessage(message, relayPrefix) {
    try {
        await actionScope.run({ acted: false }, () => runPrefixMessage(message, relayPrefix));
    } catch (err) {
        console.error('prefix command error:', err);
        const perms = message.member?.permissions;
        const staff = perms && (perms.has(PermissionFlagsBits.ManageMessages) || perms.has(PermissionFlagsBits.ManageChannels)
            || perms.has(PermissionFlagsBits.BanMembers) || perms.has(PermissionFlagsBits.KickMembers)
            || perms.has(PermissionFlagsBits.ModerateMembers) || perms.has(PermissionFlagsBits.Administrator));
        const prefix = prefixCache.get(message.guildId) ?? defaultPrefix();
        if (staff && message.content?.startsWith(prefix)) {
            message.reply({
                content: `command failed. check logs.`,
                allowedMentions: { parse: [], repliedUser: false }
            }).catch(() => null);
        }
    }
}

async function runPrefixMessage(message, relayPrefix) {
    if (!message.guild || message.author.bot) return;
    const PREFIX = relayPrefix ?? await getPrefix(message.guildId);
    if (!message.content.startsWith(PREFIX)) return;
    if (!message.member) message.member = await message.guild.members.fetch(message.author.id).catch(() => null);
    if (!message.member) return;

    let [rawName, ...rest] = message.content.slice(PREFIX.length).trim().split(/\s+/);
    let name = rawName?.toLowerCase();
    if (!name) return;
    let argText = message.content.slice(PREFIX.length).trim().slice(rawName.length).trim();
    const reply = (text) => message.reply({ content: text, allowedMentions: { parse: [], repliedUser: false } }).catch(() => null);

    const perms = message.member.permissions;
    const isMod = perms.has(PermissionFlagsBits.ManageMessages) || perms.has(PermissionFlagsBits.Administrator);

    if (name === 'av' || name === 'avatar') {
        const firstArg = argText.trim().toLowerCase();
        if (ON_OFF[firstArg] && perms.has(PermissionFlagsBits.ManageChannels) || ON_OFF[firstArg] && perms.has(PermissionFlagsBits.Administrator)) {
            return handleInteraction(createPrefixInteraction(message, 'avatarconfig', null, { enabled: ON_OFF[firstArg] === 'on' }));
        }
        const parsed = await parsePrefixCommand(message, 'avatar', argText, PREFIX);
        if (parsed?.error) return reply(parsed.error);
        if (parsed.commandName === 'avatarconfig') return;
        const avCfg = process.env.MONGODB_URI ? await getCachedGuildConfig(message.guildId).catch(() => null) : config;
        if (!avCfg?.avatarCommandEnabled) return;
        return handleInteraction(createPrefixInteraction(message, 'avatar', null, parsed.values));
    }
    const hasProxy = await canUseProxyMod(message.guild, message.member);
    const hasAnyStaffPerm = isMod || hasProxy || perms.has(PermissionFlagsBits.ManageChannels) || perms.has(PermissionFlagsBits.BanMembers)
        || perms.has(PermissionFlagsBits.KickMembers) || perms.has(PermissionFlagsBits.ModerateMembers);
    if (!hasAnyStaffPerm) return;
    if (name === 'ping') return handleInteraction(createPrefixInteraction(message, 'ping', null, {}));

    const [settings, aliases] = await Promise.all([
        readPrefixConfig(() => getAutoPurge(message.guildId)),
        readPrefixConfig(() => getAliases(message.guildId))
    ]);
    const corrections = [];
    let command = COMMAND_WORDS[name];
    if (relayPrefix && (!Object.hasOwn(COMMAND_WORDS, name) || command === 'sendmessage')) return;
    const expand = (aliasName) => {
        const expanded = expandAlias(aliases.get(aliasName), argText);
        const [first, ...tail] = expanded.split(/\s+/);
        name = first.toLowerCase();
        rest = tail;
        argText = expanded.slice(first.length).trim();
        command = COMMAND_WORDS[name];
    };
    if (!command && aliases.has(name)) {
        expand(name);
    } else if (!command && settings.correct) {
        const words = aliases.size ? { ...COMMAND_WORDS, ...Object.fromEntries([...aliases.keys()].map(n => [n, n])) } : COMMAND_WORDS;
        const hit = fuzzyMatch(name, words);
        if (hit?.ambiguous) return reply(`did you mean ${hit.ambiguous.map(c => `\`${PREFIX}${c === 'history' ? 'infraction' : c}\``).join(' or ')}?`);
        if (hit?.match && aliases.has(hit.match)) { corrections.push([`${PREFIX}${name}`, `${PREFIX}${hit.match}`]); expand(hit.match); }
        else if (hit?.match) { command = hit.match; corrections.push([`${PREFIX}${name}`, `${PREFIX}${command}`]); }
    }
    if (!command) return;
    if (command === 'history') { command = 'infraction'; argText = `user ${argText}`.trim(); }
    if (command === 'warn') { command = 'infraction'; argText = `add ${argText}`.trim(); }
    if (command === 'warns') { command = 'infraction'; argText = `view ${argText}`.trim(); }
    if (command === 'unwarn') {
        command = 'infraction';
        argText = `void ${argText}${/^#?\d+$/.test(argText) ? ' no reason given' : ''}`.trim().replace(/^void #/, 'void ');
    }
    const lacking = missingCommandPerm(perms, command);
    if (lacking && !((PROXY_MOD_COMMANDS.includes(command) || command === 'help') && hasProxy)) return reply(`missing permission: **${lacking}** for \`${PREFIX}${command}\`.`);
    message.__corrections = corrections;
    const noteFor = (fixes) => `corrected ${fixes.map(([from, to]) => `\`${from}\` → \`${to}\``).join(', ')}`;
    if (corrections.length) message.__correctionNote = noteFor(corrections);

    if (command === 'forward') {
        const source = parseForward(message, argText, PREFIX);
        if (source.error) return reply(source.error);
        const interaction = createPrefixInteraction(message, command, null, {});
        await handleForward(interaction, source);
        return interaction.cleanup();
    }

    if (command === 'help') {
        if (!isMod && !hasProxy) return;
        return message.reply({ ...renderHelp(PREFIX, rest[0], aliases), allowedMentions: { parse: [], repliedUser: false } }).catch(() => null);
    }

    if (command === 'cite') {
        if (!isMod) return;
        if (!message.reference?.messageId) return reply(`reply to the message you want to cite: \`${PREFIX}cite <rule id>\` or \`${PREFIX}cite custom --reason <text>\``);

        const target = await message.channel.messages.fetch(message.reference.messageId).catch(() => null);
        if (!target) return reply('couldn\'t find the message you replied to.');
        if (target.author.bot) return reply('can\'t cite a bot\'s message.');

        const citation = moderationText(argText, true);
        if (citation.error) return reply(citation.error);
        argText = citation.text;
        rest = argText.split(/\s+/);
        const silentCite = /(^|\s)(--silent|-s)(?=\s|$)/i.test(argText);
        if (silentCite) {
            argText = argText.replace(/(^|\s)(--silent|-s)(?=\s|$)/gi, '$1').trim();
            rest = argText ? argText.split(/\s+/) : [];
        }
        const hasFlag = /^(?:--has|-h)(?:\s+([\s\S]+))?$/i.exec(argText.trim());
        let text, ruleId;
        if (hasFlag) {
            const query = (hasFlag[1] || '').trim().replace(/^(["'])([\s\S]*)\1$/, '$2').trim();
            if (!query) return reply(`syntax: \`${PREFIX}cite --has|-h <word or phrase>\``);
            const matched = resolveRuleMatch(await getServerRules(message.guildId), `has:${query}`);
            if (matched.error) return reply(matched.error);
            text = matched.rule.text || matched.rule.desc;
            ruleId = matched.rule.id;
        } else {
            const extracted = extractRuleFlag(argText);
            if (extracted.error) return reply(extracted.error);
            let first = extracted.rule;
            if (!first) {
                if (/^has:(["'])/i.test(argText)) {
                    const q = argText[4];
                    const close = argText.indexOf(q, 5);
                    if (close === -1) return reply('unclosed quote in `has:` value.');
                    first = `has:${argText.slice(5, close)}`;
                } else {
                    first = rest[0];
                }
            }
            if (!first) return reply(`syntax: \`${PREFIX}cite <rule id | has:keyword | --has <phrase>>\` or \`${PREFIX}cite custom --reason <text>\``);
            if (first.toLowerCase() === 'custom') {
                text = citation.reason || (extracted.rule ? extracted.text : restAfter(argText, 1));
                ruleId = 'custom';
                if (!text) return reply(`syntax: \`${PREFIX}cite custom --reason <text>\``);
            } else {
                const matched = resolveRuleMatch(await getServerRules(message.guildId), first);
                if (matched.error) return reply(matched.error);
                if (!matched.rule) return reply(`rule \`${plainText(clip(first, 80))}\` not found. try \`/rule list\`.`);
                text = matched.rule.text || matched.rule.desc;
                ruleId = matched.rule.id;
            }
        }

        const interaction = createPrefixInteraction(message, 'lookup', null, {});
        await handleModerationAction(interaction, 'lookup', target.author.id, target.id, text, ruleId, {
            silent: silentCite, modNote: citation.modNote, citationReason: ruleId === 'custom' ? null : citation.reason
        });
        message.delete().catch(() => null);
        await interaction.cleanup();
        return;
    }

    if (command === 'purge') {
        if (!isMod) return;

        const replyId = message.reference?.messageId && (!message.reference.channelId || message.reference.channelId === message.channelId)
            ? message.reference.messageId : null;

        if (argText) {
            const args = scopedPurge.purgeArgs(argText);
            if (args.error) return reply(args.error);
            const hasUsers = Boolean(args.targets || args.users);
            const isReplyRange = Boolean(replyId && !args.count && !args.channels && !args.category && !args.since && !args.same && !args.links);
            const isScopedUsers = Boolean(hasUsers && (args.channels || args.category));
            if (!isReplyRange && !isScopedUsers && !args.count && !args.has && !args.since && !args.same && !args.links) {
                return reply('reply to a message, or specify a count, `--has` or `--since`.');
            }
            const filterUsers = [];
            if (args.same || args.links) {
                const parent = await getReplyMessage(message);
                args.replyFilter = scopedPurge.replyFilter(parent, args.links);
                if (args.replyFilter.error) return reply(args.replyFilter.error);
                filterUsers.push(parent.author);
            }
            let tail = [args.targets, args.users].filter(Boolean).join(' ');
            while (tail) {
                if (filterUsers.length >= 10) return reply('pick up to 10 users.');
                const target = readTarget(tail);
                if (target.error) return reply(target.error);
                tail = target.tail;
                const chosen = directUser.test(target.name) ? { user: await resolvePrefixUser(target.name) } : await pickPrefixMember(message, command, target);
                if (!chosen) return;
                const u = chosen.user;
                if (!u) return reply('user not found. quote multi-word names.');
                if (!filterUsers.some(f => f.id === u.id)) filterUsers.push(u);
            }

            const interaction = createPrefixInteraction(message, 'purge', null, {});
            if (isReplyRange) {
                await runRangePurge(interaction, { startId: replyId, endId: message.id, users: filterUsers, has: args.has ?? null, exact: Boolean(args.exact) });
            } else {
                await runFilteredPurge(interaction, { ...args, users: filterUsers });
            }
            return interaction.cleanup();
        }

        if (!replyId) {
            return reply(`\`${PREFIX}purge <count> [user ...]\` deletes the latest messages, or reply to the first message you want gone with \`${PREFIX}purge\` to delete from it through your command.`);
        }
        const interaction = createPrefixInteraction(message, 'purge', null, {});
        await runRangePurge(interaction, { startId: replyId, endId: message.id });
        return interaction.cleanup();
    }

    if (command === 'massban') {
        const targets = [];
        const expanded = expandModerationOptions(argText);
        const hasReason = /(?:^|\s)--reason(?:\s|$)/i.test(expanded);
        let userText = '';
        let tail = expanded;
        const uMatch = /(?:^|\s)(--users?)(?=\s|$)/i.exec(expanded);
        if (uMatch) {
            const start = uMatch.index + uMatch[0].length;
            const nextFlag = /\s+(?:--(?:reason|duration|duraiton|mn|modnote|silent|rule|r|urgent|quiet)|-[sU])(?=\s|$)/i.exec(expanded.slice(start));
            const end = nextFlag ? start + nextFlag.index : expanded.length;
            userText = expanded.slice(start, end).trim();
            tail = [expanded.slice(0, uMatch.index).trim(), expanded.slice(end).trim()].filter(Boolean).join(' ');
            if (!userText) return reply(`syntax: \`${PREFIX}massban --users|-u <user ...>\``);
            let uTail = userText;
            while (uTail) {
                const target = readTarget(uTail);
                if (target.error) return reply(target.error);
                if (targets.length >= MASSBAN_MAX) return reply(`up to ${MASSBAN_MAX} users at a time.`);
                const direct = directUser.test(target.name);
                const chosen = direct ? { user: await resolvePrefixUser(target.name) } : await pickPrefixMember(message, command, target);
                if (!chosen) return;
                const u = chosen.user;
                if (!u) return reply(`user \`${target.name}\` not found. quote multi-word names.`);
                uTail = target.tail;
                if (!targets.some(t => t.id === u.id)) targets.push(u);
            }
        } else {
            while (tail) {
                const target = readTarget(tail);
                if (target.error) return reply(target.error);
                const direct = directUser.test(target.name);
                if (!direct && !target.quoted && (target.name.startsWith('-') || parseDuration(target.name) || (targets.length >= 2 && (/^r?\d+(?:[._]\d+)*$/i.test(target.name) || !hasReason)))) break;
                if (targets.length >= MASSBAN_MAX) return reply(`up to ${MASSBAN_MAX} users at a time.`);
                const chosen = direct ? { user: await resolvePrefixUser(target.name) } : await pickPrefixMember(message, command, target);
                if (!chosen) return;
                const u = chosen.user;
                if (!u) return reply('user not found. quote multi-word names.');
                tail = target.tail;
                if (!targets.some(t => t.id === u.id)) targets.push(u);
            }
        }
        if (targets.length < 2) return reply(`syntax: \`${PREFIX}massban <user ... | --users|-u <user ...>> [duration | --duration <time>] [--urgent|-U] [--silent] [--rule <id>] [--reason <text>] [-mn <note>]\` (2 to ${MASSBAN_MAX} users, quote names after the second user)`);
        const parsedBan = await parsePrefixCommand(message, 'ban', `${targets[0].id} ${tail}`.trim(), PREFIX, settings.correct);
        if (!parsedBan || parsedBan.error) return reply(parsedBan?.error ?? 'invalid syntax.');
        const { values } = parsedBan;
        const names = targets.map(t => `**${plainText(t.username)}**`).join(', ');
        const prompt = await message.reply({
            content: `ban ${targets.length} users${values.duration ? ` for ${parseDuration(values.duration).label}` : ''}${values.urgent ? ' (urgent)' : ''}? ${names} (Y/N)`,
            components: [new ActionRowBuilder().addComponents(
                new ButtonBuilder().setCustomId(`suggest_pick:${message.id}:0`).setLabel(`Ban ${targets.length}`).setStyle(ButtonStyle.Danger),
                new ButtonBuilder().setCustomId(`suggest_no:${message.id}`).setLabel('Cancel').setStyle(ButtonStyle.Secondary)
            )],
            allowedMentions: { parse: [], repliedUser: false }
        }).catch(() => null);
        if (!prompt) return;
        const decision = await scopedPurge.confirm({ channelId: message.channelId, channel: message.channel, user: message.author }, prompt, `suggest_pick:${message.id}:0`, 60_000);
        const finish = content => (decision?.component
            ? decision.component.update({ content, components: [] })
            : prompt.edit({ content, components: [] })).catch(() => null);
        if (!decision?.yes) {
            if (decision?.busy) return finish('another confirmation is pending in this channel.');
            return finish(decision ? 'no action executed.' : 'confirmation timed out.');
        }
        await finish(`banning ${targets.length} users…`);
        const lines = [];
        for (const target of targets) {
            const sub = createPrefixInteraction(message, 'ban', null, { ...values, user: target });
            let last = null;
            const keep = (payload) => { const text = typeof payload === 'string' ? payload : payload?.content; if (text && !sub.done) last = text; return null; };
            sub.deferReply = async () => { sub.deferred = true; };
            sub.reply = async (p) => { keep(p); sub.done = true; };
            sub.editReply = async (p) => { keep(p); sub.done = true; };
            sub.followUp = async () => null;
            await handleInteraction(sub).catch(err => { last = 'ban failed.'; });
            const text = String(last ?? 'no answer.').split('\n')[0];
            lines.push(/^banned \*\*/.test(text) ? text : `**${plainText(target.username)}**: ${text}`);
        }
        const banned = lines.filter(l => /^banned \*\*/.test(l)).length;
        message.__promptMessage = prompt;
        const done = createPrefixInteraction(message, 'massban', null, {});
        await done.editReply(clip(`banned ${banned} of ${targets.length}.\n${lines.map(l => `\`-\` ${l}`).join('\n')}`, 2000));
        return done.cleanup();
    }

    const target = prefixTarget(command, argText, {
        subs: INFRACTION_SUBS, duration: parseDuration, replying: !!message.reference?.messageId,
        isChannel: token => resolvePrefixChannel(message.guild, token)
    });
    if (target?.error) return reply(target.error);
    if (target?.text) argText = target.text;
    if (target?.name) {
        const chosen = await pickPrefixMember(message, command, target);
        if (!chosen) return;
        if (chosen.missing) {
            const typed = clip(chosen.missing, 32);
            const usage = `\`${PREFIX}${command} <id>${['ban', 'unban'].includes(command) ? ' [--reason <text>]' : ''}\``;
            const gone = await findDepartedUsers(message.guild, typed).catch(() => []);
            if (!gone.length) return reply(`no member named \`${typed}\`. if they left the server, use their user ID instead: ${usage}.`);
            const lines = gone.map(u => `\`-\` @${plainText(u.name ?? 'unknown')} \`${u.id}\` / ${u.left ? 'left' : 'last seen'} <t:${unix(u.at)}:R>`);
            return reply(`no member named \`${typed}\`. former members:\n${lines.join('\n')}\nuse their ID: ${usage}.`);
        }
        message.__promptMessage = chosen.promptMessage;
        argText = target.replace(chosen.user.id, chosen.used);
    }
    const parsed = await parsePrefixCommand(message, command, argText, PREFIX, !relayPrefix && settings.correct);
    if (!parsed) return;
    if (parsed.error) return reply(parsed.error);

    const fixes = (message.__corrections || []).filter((f, i, all) => all.findIndex(g => g[0] === f[0] && g[1] === f[1]) === i);
    if (fixes.length) message.__correctionNote = noteFor(fixes);

    const interaction = createPrefixInteraction(message, parsed.commandName, parsed.subcommand, parsed.values);
    await handleInteraction(interaction);
    await interaction.cleanup();
}

const CATCHUP_ENABLED = process.env.CATCHUP !== 'off';
const CATCHUP_MIN_GAP_MS = (Number(process.env.CATCHUP_MIN_GAP_SECONDS) || 30) * 1000;
const CATCHUP_MAX_REQUESTS = Number(process.env.CATCHUP_MAX_REQUESTS) || 300;
const CATCHUP_HISTORY_PAGE_DELAY_MS = 1500;
const CATCHUP_MESSAGE_WINDOW_MS = 24 * 3600e3;

function diffSnapshots(prev, cur) {
    const byId = (list) => new Map((list || []).map(x => [x.id, x]));
    const [pc, cc, pr, cr] = [byId(prev.channels), byId(cur.channels), byId(prev.roles), byId(cur.roles)];
    const renamed = (before, now) => [...now.values()].filter(x => before.has(x.id) && before.get(x.id).name !== x.name).map(x => ({ id: x.id, from: before.get(x.id).name, to: x.name }));
    return {
        channelsCreated: [...cc.values()].filter(c => !pc.has(c.id)),
        channelsDeleted: [...pc.values()].filter(c => !cc.has(c.id)),
        channelsRenamed: renamed(pc, cc),
        rolesCreated: [...cr.values()].filter(r => !pr.has(r.id)),
        rolesDeleted: [...pr.values()].filter(r => !cr.has(r.id)),
        rolesRenamed: renamed(pr, cr),
        memberCount: prev.memberCount != null && cur.memberCount != null && prev.memberCount !== cur.memberCount ? { from: prev.memberCount, to: cur.memberCount } : null
    };
}

async function fetchAuditSince(guild, since, budget) {
    const out = [];
    let before;
    while (budget.left > 0 && out.length < 500) {
        budget.left--;
        let logs;
        try { logs = await guild.fetchAuditLogs({ limit: 100, before }); }
        catch (err) { return { entries: out, error: 'request failed' }; }
        const list = [...logs.entries.values()];
        if (!list.length) break;
        out.push(...list.filter(e => e.createdTimestamp > since));
        const oldest = list.at(-1);
        if (oldest.createdTimestamp <= since || list.length < 100) break;
        before = oldest.id;
    }
    return { entries: out };
}

function describeAuditEntry(entry) {
    const at = `<t:${Math.floor(entry.createdTimestamp / 1000)}:f>`;
    const exec = entry.executor ? who(entry.executor) : 'unknown';
    const user = entry.target?.id ? who(entry.target) : `<@${entry.targetId}>`;
    const base = { entry, kind: 'moderation' };
    switch (entry.action) {
        case AuditLogEvent.MemberBanAdd:
            return { ...base, title: 'member banned', color: COLORS.danger, ban: true, fields: [{ name: 'user', value: user, inline: true }, { name: 'moderator', value: exec, inline: true }, { name: 'when', value: at, inline: true }, { name: 'reason', value: entry.reason }] };
        case AuditLogEvent.MemberBanRemove:
            return { ...base, title: 'member unbanned', color: COLORS.good, fields: [{ name: 'user', value: user, inline: true }, { name: 'moderator', value: exec, inline: true }, { name: 'when', value: at, inline: true }] };
        case AuditLogEvent.MemberKick:
            return { ...base, title: 'member kicked', color: COLORS.danger, fields: [{ name: 'user', value: user, inline: true }, { name: 'moderator', value: exec, inline: true }, { name: 'when', value: at, inline: true }, { name: 'reason', value: entry.reason }] };
        case AuditLogEvent.MemberUpdate: {
            const change = entry.changes?.find(c => c.key === 'communication_disabled_until');
            const nick = entry.changes?.find(c => c.key === 'nick');
            const mod = entry.executor && entry.executor.id !== entry.targetId ? [{ name: 'moderator', value: exec, inline: true }] : [];
            if (nick && !change) return { ...base, kind: 'members', title: 'member updated: display-name', color: COLORS.action, fields: [{ name: 'user', value: user, inline: true }, ...mod, { name: 'when', value: at, inline: true }, { name: 'display-name', value: `${nick.old ?? '*(none)*'} → ${nick.new ?? '*(none)*'}` }] };
            if (!change) return null;
            return { ...base, title: change.new ? 'member timed out' : 'timeout removed', color: change.new ? COLORS.danger : COLORS.good, fields: [{ name: 'user', value: user, inline: true }, { name: 'moderator', value: exec, inline: true }, { name: 'when', value: at, inline: true }, { name: 'until', value: change.new ? String(change.new) : '' }, { name: 'reason', value: entry.reason }] };
        }
        case AuditLogEvent.MemberRoleUpdate: {
            const names = (key) => [...new Set((entry.group || [entry]).flatMap(e => (e.changes?.find(c => c.key === key)?.new || []).map(r => r.name)))].join(', ');
            return { ...base, kind: 'members', title: 'member updated: roles', color: COLORS.action, fields: [{ name: 'user', value: user, inline: true }, { name: 'moderator', value: exec, inline: true }, { name: 'when', value: at, inline: true }, { name: 'role(s) added', value: names('$add') }, { name: 'role(s) removed', value: names('$remove') }] };
        }
        default:
            return null;
    }
}

const logOffline = (guild, payload) => sendLog(guild, { ...payload, title: `${payload.title} (while offline)` });

async function recordOfflineBan(guild, entry, banLog) {
    if (!database || !entry.target?.id) return false;
    const around = 5 * 60 * 1000;
    const { data } = await database.from('infractions').select('id, created_at').eq('guild_id', guild.id).eq('target_user_id', entry.target.id).eq('action_type', 'ban').limit(20);
    if ((data || []).some(r => Math.abs(new Date(r.created_at).getTime() - entry.createdTimestamp) < around)) return false;
    const moderatorId = entry.executor?.id || client.user.id;
    const infraction = await createInfraction({ guild_id: guild.id, target_user_id: entry.target.id, moderator_id: moderatorId, rule_id: null, rule_text_snapshot: entry.reason || 'banned (no reason given)', action_type: 'ban' });
    if (infraction) runBanSnapshot({ guild, target: entry.target, infraction, banLog, moderatorId, deleteAfter: false }).catch(err => console.error('offline ban snapshot error:', err));
    return !!infraction;
}

async function loadRecentCacheRows(guildId) {
    const cursor = new Date(Date.now() - CATCHUP_MESSAGE_WINDOW_MS).toISOString();
    const { data, error } = await database.from('message_cache').select('*').eq('guild_id', guildId)
        .gt('created_at', cursor).order('created_at', { ascending: false }).limit(30000);
    if (error) throw error;
    return data;
}

async function fetchChannelHistory(channel, oldestMs, budget, maxPages = 10) {
    const messages = [];
    let before;
    let reachedOldest = false;
    for (let page = 0; page < maxPages && budget.left > 0; page++) {
        if (page) await new Promise(resolve => setTimeout(resolve, CATCHUP_HISTORY_PAGE_DELAY_MS));
        budget.left--;
        let batch;
        try { batch = await channel.messages.fetch({ limit: 100, before }); }
        catch { return { messages: [], reachedOldest: false, failed: true }; }
        if (!batch.size) { reachedOldest = true; break; }
        messages.push(...batch.values());
        if (batch.size < 100) { reachedOldest = true; break; }
        const last = batch.last();
        before = last.id;
        if (last.createdTimestamp <= oldestMs - 1000) { reachedOldest = true; break; }
    }
    return { messages, reachedOldest };
}

function diffMessages(rows, scan, since) {
    const cached = new Map(rows.map(r => [r.message_id, r]));
    const fetched = new Set(scan.messages.map(m => m.id));
    const times = rows.map(r => Date.parse(r.created_at));
    const cutoff = scan.failed ? Infinity : scan.reachedOldest ? Math.min(...times) : (scan.messages.at(-1)?.createdTimestamp ?? Infinity);
    const verifiable = rows.filter(r => Date.parse(r.created_at) >= cutoff);
    return {
        deleted: verifiable.filter(r => !fetched.has(r.message_id)),
        edited: scan.messages.filter(m => cached.has(m.id) && m.editedTimestamp > since && m.content !== cached.get(m.id).content).map(m => ({ message: m, before: cached.get(m.id).content })),
        fresh: scan.messages.filter(m => !cached.has(m.id) && !m.author?.bot),
        unverifiable: rows.length - verifiable.length
    };
}

async function catchUpMessages(guild, since, budget) {
    const result = { deleted: [], edited: [], backfilled: 0, unverifiable: 0, channels: 0 };
    if (!(await messageLogsOn(guild.id))) return result;
    const rows = await loadRecentCacheRows(guild.id);
    const byChannel = new Map();
    rows.forEach(r => byChannel.set(r.channel_id, [...(byChannel.get(r.channel_id) || []), r]));

    for (const [channelId, channelRows] of byChannel) {
        const channel = guild.channels.cache.get(channelId);
        if (!channel?.isTextBased?.() || channel.viewable === false) {
            if (channel) result.unverifiable += channelRows.length;
            continue;
        }
        if (budget.left <= 0) { result.unverifiable += channelRows.length; continue; }
        const scan = await fetchChannelHistory(channel, Math.min(...channelRows.map(r => Date.parse(r.created_at))), budget);
        result.channels++;
        const diff = diffMessages(channelRows, scan, since);
        result.deleted.push(...diff.deleted);
        result.edited.push(...diff.edited);
        result.unverifiable += diff.unverifiable;
        diff.fresh.forEach(m => { cacheMessage(m); indexMessage(m); });
        result.backfilled += diff.fresh.length;
    }
    return result;
}

async function logOfflineMessages(guild, result) {
    const byChannel = new Map();
    result.deleted.forEach(r => byChannel.set(r.channel_id, [...(byChannel.get(r.channel_id) || []), r]));
    const files = (r) => (r.attachments || []).map(a => describeFile(a.name, a.type, a.size)).join('\n');
    for (const [channelId, rows] of byChannel) {
        if (rows.length > 5) {
            const lines = rows.sort((a, b) => a.created_at.localeCompare(b.created_at)).map(r => `[${r.created_at}] ${r.author_name ?? 'unknown'} (${r.author_id}): ${r.content}`);
            await logOffline(guild, { title: 'messages deleted', kind: 'messages', color: COLORS.danger, fields: [{ name: 'channel', value: `<#${channelId}>`, inline: true }, { name: 'count', value: String(rows.length), inline: true }], file: { name: `deleted-offline-${channelId}-${Date.now()}.txt`, content: lines.join('\n') } });
        } else {
            for (const r of rows) {
                await logOffline(guild, { title: 'message deleted', kind: 'messages', color: COLORS.danger, fields: [
                    { name: 'author', value: who({ id: r.author_id, username: r.author_name }), inline: true },
                    { name: 'channel', value: `<#${channelId}>`, inline: true },
                    { name: 'deleted by', value: 'unknown / while offline', inline: true },
                    { name: 'content', value: clip(r.content, 2800) || '*(no text)*', code: !!r.content, paint: paintRed },
                    linksField(r.content),
                    { name: 'attachments', value: files(r) },
                    { name: 'message id', value: r.message_id, inline: true },
                    { name: 'sent at', value: r.created_at, inline: true },
                    { name: 'jump', value: `https://discord.com/channels/${guild.id}/${channelId}/${r.message_id}` }
                ] });
            }
        }
    }
    forgetCachedMessages(guild.id, result.deleted.map(r => r.message_id));

    for (const { message, before } of result.edited.slice(0, 10)) {
        await logOffline(guild, { title: 'message edited', kind: 'messages', color: COLORS.action, fields: [
            { name: 'author', value: who(message.author), inline: true },
            { name: 'channel', value: `<#${message.channelId}>`, inline: true },
            { name: 'before', value: clip(before) || '*(no text)*', code: !!before, paint: (t) => paintRemoved(t, message.content || '') },
            { name: 'after', value: clip(message.content) || '*(no text)*', code: !!message.content, paint: (t) => paintAdded(t, before || '') },
            diffField(before, message.content),
            linksField(message.content),
            { name: 'jump', value: message.url }
        ] });
    }
    result.edited.forEach(({ message }) => cacheMessage(message));
}

async function catchUpGuild(guild, since, now) {
    const budget = { left: CATCHUP_MAX_REQUESTS };
    const summary = { auditLogged: 0, offlineBans: 0, structure: 0 };
    const notes = [];

    const audit = await fetchAuditSince(guild, since, budget);
    if (audit.error) notes.push(`audit log unavailable (${audit.error}); bans, kicks and timeouts during the downtime could not be checked`);
    const entries = audit.entries.sort((a, b) => a.createdTimestamp - b.createdTimestamp);
    const merged = [];
    for (const entry of entries) {
        const last = merged.at(-1);
        if (last && entry.action === AuditLogEvent.MemberRoleUpdate && last.action === AuditLogEvent.MemberRoleUpdate
            && last.targetId === entry.targetId && last.executor?.id === entry.executor?.id && entry.createdTimestamp - last.createdTimestamp <= 10000) {
            (last.group ||= [last]).push(entry);
        } else merged.push(entry);
    }
    for (const entry of merged) {
        if (entry.executor?.id === client.user.id) continue;
        const desc = describeAuditEntry(entry);
        if (!desc) continue;
        const logged = await logOffline(guild, desc);
        summary.auditLogged++;
        if (desc.ban && await recordOfflineBan(guild, entry, logged)) summary.offlineBans++;
    }

    const prev = await loadSnapshot(guild.id).catch(() => null);
    if (prev) {
        const diff = diffSnapshots(prev, takeSnapshot(guild));
        const who2 = (type, id) => { const e = entries.find(x => x.action === type && x.targetId === id); return e?.executor ? who(e.executor) : 'unknown'; };
        const post = (title, kind, color, fields) => { summary.structure++; return logOffline(guild, { title, kind, color, fields }); };
        for (const c of diff.channelsCreated) await post('channel created', 'server', COLORS.good, [{ name: 'channel', value: `<#${c.id}> (\`${c.name}\`)`, inline: true }, { name: 'moderator', value: who2(AuditLogEvent.ChannelCreate, c.id), inline: true }]);
        for (const c of diff.channelsDeleted) await post('channel deleted', 'server', COLORS.danger, [{ name: 'channel', value: `\`${c.name}\` (${c.id})`, inline: true }, { name: 'moderator', value: who2(AuditLogEvent.ChannelDelete, c.id), inline: true }]);
        for (const c of diff.channelsRenamed) await post('channel renamed', 'server', COLORS.info, [{ name: 'channel', value: `<#${c.id}>`, inline: true }, { name: 'before', value: c.from, inline: true }, { name: 'after', value: c.to, inline: true }]);
        for (const r of diff.rolesCreated) await post('role created', 'server', COLORS.good, [{ name: 'role', value: `<@&${r.id}> (\`${r.name}\`)`, inline: true }, { name: 'moderator', value: who2(AuditLogEvent.RoleCreate, r.id), inline: true }]);
        for (const r of diff.rolesDeleted) await post('role deleted', 'server', COLORS.danger, [{ name: 'role', value: `\`${r.name}\` (${r.id})`, inline: true }, { name: 'moderator', value: who2(AuditLogEvent.RoleDelete, r.id), inline: true }]);
        for (const r of diff.rolesRenamed) await post('role renamed', 'server', COLORS.info, [{ name: 'role', value: `<@&${r.id}>`, inline: true }, { name: 'before', value: r.from, inline: true }, { name: 'after', value: r.to, inline: true }]);
        if (diff.memberCount) await post('member count changed', 'members', COLORS.muted, [{ name: 'before', value: String(diff.memberCount.from), inline: true }, { name: 'now', value: String(diff.memberCount.to), inline: true }]);
    } else {
        notes.push('no earlier snapshot, so channel and role changes could not be compared this time');
    }

    let messages = { deleted: [], edited: [], backfilled: 0, unverifiable: 0, channels: 0 };
    if (database) {
        messages = await catchUpMessages(guild, since, budget);
        await logOfflineMessages(guild, messages);
        if (budget.left <= 0) notes.push(`stopped after ${CATCHUP_MAX_REQUESTS} requests; some channels were not checked (raise CATCHUP_MAX_REQUESTS to scan more)`);
    } else {
        notes.push('no database, so no stored messages to compare');
    }
    if (messages.unverifiable) notes.push(`${messages.unverifiable} stored message(s) could not be checked (channel not readable, or older than the pages scanned)`);

    await sendLog(guild, {
        title: 'back online: catch-up finished',
        kind: 'general',
        color: COLORS.info,
        description: `okite was offline from <t:${Math.floor(since / 1000)}:f> to <t:${Math.floor(now / 1000)}:f> (${formatDuration(now - since)}).`,
        fields: [
            { name: 'moderation events logged', value: String(summary.auditLogged), inline: true },
            { name: 'bans recorded as infractions', value: String(summary.offlineBans), inline: true },
            { name: 'channel / role changes', value: String(summary.structure), inline: true },
            { name: 'messages deleted', value: String(messages.deleted.length), inline: true },
            { name: 'messages edited', value: String(messages.edited.length), inline: true },
            { name: 'messages remembered from the gap', value: String(messages.backfilled), inline: true },
            { name: 'not recoverable', value: 'joins and leaves (Discord keeps no record), and messages sent and deleted entirely while offline. anything in the last 15 seconds before the stop may appear twice.' },
            { name: 'notes', value: notes.join('\n') }
        ]
    });
}

async function runCatchUp() {
    const now = Date.now();
    const migration = database.needsBaseline();
    try {
        if (migration) {
            console.log('SQLite migration: skipping historical replay; establishing live baseline');
        } else if (CATCHUP_ENABLED) {
            const since = await loadLastSeen().catch(() => lastSeenLocal);
            if (since && now - since >= CATCHUP_MIN_GAP_MS) {
                for (const guild of client.guilds.cache.values()) {
                    await catchUpGuild(guild, since, now).catch(err => console.error(`catch-up error in ${guild.id}:`, err));
                }
            }
        }
    } finally {
        heartbeatEnabled = true;
        await saveLastSeen(Date.now());
        await saveSnapshots();
        if (migration) database.finishBaseline();
    }
}

const safe = (fn) => async (...args) => {
    try { await fn(...args); } catch (err) { console.error('event log error:', err); }
};

function extractBlackboxText(message) {
    const parts = [];
    if (message?.content) parts.push(message.content);
    for (const e of message?.embeds ?? []) {
        const line = [e.title, e.description].filter(Boolean).join(': ');
        if (line) parts.push(line);
    }
    const walk = (nodes) => {
        for (const n of nodes ?? []) {
            if (!n) continue;
            if (typeof n.content === 'string' && n.content.trim()) parts.push(n.content.trim());
            if (Array.isArray(n.components)) walk(n.components);
        }
    };
    walk(message?.components);
    return parts.join('\n').trim();
}

async function isNonBlackboxLogChannel(guildId, channelId) {
    if (!guildId || !channelId) return false;
    const cfg = process.env.MONGODB_URI ? await getCachedGuildConfig(guildId) : config;
    const bbId = cfg?.blackboxChannelId || config.blackboxChannelId || null;
    if (bbId && channelId === bbId) return false;
    const otherKeys = Object.values(LOG_KINDS).filter(k => k !== 'blackboxChannelId');
    return isProtectedChannel(channelId, cfg, otherKeys);
}

client.on(Events.MessageDelete, safe(async (message) => {
    if (!message.guild) return;
    const forget = () => forgetCachedMessages(message.guildId, [message.id]);
    if (suppressedDeletes.delete(message.id)) return forget();
    const inLogChannel = await isNonBlackboxLogChannel(message.guildId, message.channelId);
    if (inLogChannel) {
        const bbChannel = await getLogChannel(message.guild, 'blackbox').catch(() => null);
        if (bbChannel) {
            const stored = (!message.author || message.partial || message.content == null) ? (await lookupLogHistory(message.guildId, [message.id])).get(message.id) : null;
            const author = message.author ?? logAuthor(stored);
            const deleter = author ? await findMessageDeleter(message.guild, author.id, message.channelId) : { kind: 'no-author' };
            const deletedBy = deleter.kind === 'mod' ? who(deleter.executor)
                : deleter.kind === 'unmatched' ? 'likely author / no audit entry'
                : deleter.kind === 'no-author' ? 'unknown / not cached'
                : 'unknown / audit log unreadable';
            const text = extractBlackboxText(message) || stored?.content || '';
            const live = messageFiles(message);
            const files = live?.size ? Array.from(live.values()).map(describeAttachmentLink).join('\n') : (stored?.attachments || []).map(a => describeFile(a.name, a.type, a.size)).join('\n');
            await sendLog(message.guild, {
                title: 'log message deleted',
                kind: 'blackbox',
                color: COLORS.deepred,
                fields: [
                    { name: 'author', value: author ? cardUser(author.username === 'name unavailable' ? null : author, author.id) : 'Unknown', inline: true },
                    { name: 'channel', value: `<#${message.channelId}>`, inline: true },
                    { name: 'deleted by', value: author ? deletedBy : null, inline: true },
                    { name: 'sent at', value: message.createdAt ? message.createdAt.toISOString() : (stored?.created_at ?? ''), inline: true },
                    { name: 'content', value: text ? clip(text, 2800) : '-# No saved copy of the deleted log message.', section: true, code: !!text },
                    { name: 'attachments', value: files, section: true },
                    { name: 'message id', value: message.id, inline: true }
                ]
            }).catch(() => null);
        }
        return forget();
    }
    if (isAdminOnlyChannel(message.channel ?? message.guild.channels.cache.get(message.channelId))) return forget();
    if (message.author?.bot) return forget();
    if (message.author && urgentActive(message.guildId, message.author.id)) return forget();
    if (!(await messageLogsOn(message.guildId))) return;

    const stored = (!message.author || message.partial || message.content == null) ? (await lookupLogHistory(message.guildId, [message.id])).get(message.id) : null;
    const author = message.author ?? logAuthor(stored);
    if (author && urgentActive(message.guildId, author.id)) return forget();
    const forward = forwardOf(message);
    const content = (message.content == null && !forward) ? stored?.content : messageText(message);
    const live = messageFiles(message);
    const files = live?.size ? Array.from(live.values()).map(describeAttachmentLink).join('\n') : (stored?.attachments || []).map(a => describeFile(a.name, a.type, a.size)).join('\n');
    const source = forward && message.reference?.messageId ? `https://discord.com/channels/${message.reference.guildId ?? '@me'}/${message.reference.channelId}/${message.reference.messageId}` : '';

    const pictures = await downloadAttachments(live);
    pictures.uploads.push(...await keepLinkedFiles(content, MAX_UPLOAD_BYTES - pictures.uploads.reduce((n, u) => n + u.buffer.length, 0)));

    const deleter = author ? await findMessageDeleter(message.guild, author.id, message.channelId) : { kind: 'no-author' };
    const deletedBy = deleter.kind === 'mod' ? who(deleter.executor)
        : deleter.kind === 'unmatched' ? 'likely author / no audit entry'
        : deleter.kind === 'no-author' ? 'unknown / not cached'
        : 'unknown / audit log unreadable';
    const authorLabel = author ? cardUser(author.username === 'name unavailable' ? null : author, author.id) : 'Unknown';
    await sendLog(message.guild, {
        title: 'message deleted',
        deletion: true,
        kind: 'messages',
        uploads: pictures.uploads,
        media: pictures.remote,
        color: COLORS.danger,
        fields: [
            { name: 'author', value: authorLabel, inline: true },
            { name: 'channel', value: `<#${message.channelId}>`, inline: true },
            { name: 'sent at', value: message.createdAt ? message.createdAt.toISOString() : (stored?.created_at ?? ''), inline: true },
            { name: 'deleted by', value: author ? deletedBy : null, inline: true },
            { name: 'content', value: content == null ? '-# No saved copy of the message text.' : clip(content, 2800) || '*(no text)*', section: true, code: !!content, paint: paintRed },
            linksField(content),
            { name: 'attachments', value: files, section: true },
            { name: 'forwarded from', value: source, section: true },
            { name: 'message id', value: message.id, inline: true },
            { name: 'jump', value: `https://discord.com/channels/${message.guildId}/${message.channelId}/${message.id}` }
        ]
    });
    pictures.uploads.length = 0;
    forget();
}));
client.on(Events.MessageBulkDelete, safe(async (messages, channel) => {
    const allIds = [...messages.values()].map(m => m.id);
    const unsuppressed = messages.filter(m => !suppressedDeletes.delete(m.id) && !(m.author && urgentActive(channel.guild.id, m.author.id)));
    if (unsuppressed.size === 0) return forgetCachedMessages(channel.guild.id, allIds);
    const inLogChannel = await isNonBlackboxLogChannel(channel.guild.id, channel.id);
    if (inLogChannel) {
        const bbChannel = await getLogChannel(channel.guild, 'blackbox').catch(() => null);
        if (bbChannel) {
            const uncached = [...unsuppressed.values()].filter(m => !m.author || m.content == null).map(m => m.id);
            const stored = uncached.length ? await lookupLogHistory(channel.guild.id, uncached) : new Map();
            const lines = [...unsuppressed.values()]
                .sort((a, b) => (a.createdTimestamp ?? Number.MAX_SAFE_INTEGER) - (b.createdTimestamp ?? Number.MAX_SAFE_INTEGER))
                .map(m => {
                    const r = stored.get(m.id);
                    const time = m.createdAt?.toISOString() ?? r?.created_at ?? '?';
                    const text = extractBlackboxText(m) || r?.content || '(not cached)';
                    return `[${time}] ${m.author?.username ?? r?.author_name ?? 'unknown'} (${m.author?.id ?? r?.author_id ?? '?'}): ${text}`;
                });
            await sendLog(channel.guild, {
                title: 'log bulk delete',
                kind: 'blackbox',
                color: COLORS.deepred,
                fields: [
                    { name: 'channel', value: `<#${channel.id}>`, inline: true },
                    { name: 'count', value: String(unsuppressed.size), inline: true }
                ],
                file: { name: `blackbox-bulk-${channel.id}-${Date.now()}.txt`, content: lines.join('\n') }
            }).catch(() => null);
        }
        return forgetCachedMessages(channel.guild.id, allIds);
    }
    if (isAdminOnlyChannel(channel)) return forgetCachedMessages(channel.guild.id, allIds);
    if (!(await messageLogsOn(channel.guild.id))) return;

    const uncached = [...unsuppressed.values()].filter(m => !m.author || m.content == null).map(m => m.id);
    const stored = uncached.length ? await lookupLogHistory(channel.guild.id, uncached) : new Map();
    const lines = [...unsuppressed.values()]
        .sort((a, b) => (a.createdTimestamp ?? Number.MAX_SAFE_INTEGER) - (b.createdTimestamp ?? Number.MAX_SAFE_INTEGER))
        .map(m => {
            const r = stored.get(m.id);
            const time = m.createdAt?.toISOString() ?? r?.created_at ?? '?';
            return `[${time}] ${m.author?.username ?? r?.author_name ?? 'unknown'} (${m.author?.id ?? r?.author_id ?? '?'}): ${messageText(m) ?? r?.content ?? '(not cached)'}`;
        });
    await sendLog(channel.guild, {
        title: 'bulk delete',
        kind: 'messages',
        color: COLORS.danger,
        fields: [
            { name: 'channel', value: `<#${channel.id}>`, inline: true },
            { name: 'count', value: String(unsuppressed.size), inline: true }
        ],
        file: { name: `bulk-delete-${channel.id}-${Date.now()}.txt`, content: lines.join('\n') }
    });
    forgetCachedMessages(channel.guild.id, allIds);
}));

client.on(Events.MessageUpdate, safe(async (oldMessage, newMessage) => {
    if (!newMessage.guild || newMessage.author?.bot) return;
    if (await isNonBlackboxLogChannel(newMessage.guildId, newMessage.channelId)) return;
    if (isAdminOnlyChannel(newMessage.channel ?? newMessage.guild.channels.cache.get(newMessage.channelId))) return;
    const contentChanged = oldMessage.content !== newMessage.content;
    const filesChanged = (oldMessage.attachments?.size ?? 0) !== (newMessage.attachments?.size ?? 0);
    if (!contentChanged && !filesChanged) return;
    if (!newMessage.editedTimestamp) return;
    if (newMessage.author?.id && Date.now() - newMessage.editedTimestamp <= 60_000) {
        const editMember = newMessage.member ?? newMessage.guild.members.cache.get(newMessage.author.id) ?? await newMessage.guild.members.fetch(newMessage.author.id).catch(() => null);
        if (!isStaff(editMember)) {
            await checkCompromised(newMessage).catch(err => console.error('watchdog error:', err.message));
        }
    }
    if (!contentChanged) return;
    if (!(await messageLogsOn(newMessage.guildId))) return;

    const stored = (oldMessage.content == null || !newMessage.author) ? (await lookupLogHistory(newMessage.guildId, [newMessage.id])).get(newMessage.id) : null;
    const author = newMessage.author ?? logAuthor(stored);
    const before = oldMessage.content ?? stored?.content;
    if (before != null && before === newMessage.content) return;
    if (before == null && Date.now() - newMessage.editedTimestamp > 60_000) return;
    if (!newMessage.partial) cacheMessage(newMessage);

    await sendLog(newMessage.guild, {
        title: 'message edited',
        kind: 'messages',
        color: COLORS.action,
        fields: [
            { name: 'author', value: who(author), inline: true },
            { name: 'channel', value: `<#${newMessage.channelId}>`, inline: true },
            { name: 'before', value: clip(before) || '*(not cached)*', code: !!before, paint: (t) => paintRemoved(t, newMessage.content || '') },
            { name: 'after', value: clip(newMessage.content) || '*(no text)*', code: !!newMessage.content, paint: (t) => paintAdded(t, before || '') },
            diffField(before, newMessage.content),
            linksField(newMessage.content),
            { name: 'jump', value: newMessage.url }
        ]
    });
}));

client.on(Events.GuildDelete, safe(async (guild) => {
    if (database && guild.available !== false) await markGuildRemoved(guild.id);
}));

client.on(Events.GuildCreate, safe(async (guild) => {
    client.rest.put(Routes.applicationGuildCommands(client.user.id, guild.id), { body: [guildModmail()] }).catch(err => console.error('guild command registration error:', err.message));
    if (database) await clearGuildRemoved(guild.id);
    inviteTracker.warmGuild(guild).catch(() => null);
}));

function inviteButtons(code, { revocable = true } = {}) {
    if (!code) return [];
    const list = [new ButtonBuilder().setCustomId(`invget:${code}`).setLabel('Get Invite').setStyle(ButtonStyle.Secondary)];
    if (revocable) list.push(new ButtonBuilder().setCustomId(`invrev:${code}`).setLabel('Revoke Invite Link').setStyle(ButtonStyle.Danger));
    return list;
}

client.on(Events.InviteCreate, safe(async (invite) => {
    if (!invite.guild) return;
    const info = inviteTracker.onCreate(invite);
    const expires = info.expiresAt ? `<t:${Math.floor(Date.parse(info.expiresAt) / 1000)}:R>` : 'never';
    await sendLog(invite.guild, {
        title: 'invite created',
        kind: 'invites',
        color: COLORS.good,
        icon: invite.inviter?.displayAvatarURL?.({ size: 256 }),
        buttons: inviteButtons(info.code),
        fields: [
            { name: 'code', value: `\`${info.code}\``, inline: true },
            { name: 'creator', value: invite.inviter ? who(invite.inviter) : (info.inviterId ? `<@${info.inviterId}> (\`${info.inviterId}\`)` : 'unknown'), inline: true },
            { name: 'channel', value: info.channelId ? `<#${info.channelId}>` : '', inline: true },
            { name: 'max uses', value: info.maxUses ? String(info.maxUses) : 'unlimited', inline: true },
            { name: 'expires', value: expires, inline: true }
        ]
    });
}));

async function findInviteRevoker(guild, code) {
    try {
        const logs = await guild.fetchAuditLogs({ type: AuditLogEvent.InviteDelete, limit: 10 });
        const entry = logs.entries.find(e => e.changes?.some(c => c.key === 'code' && (c.old === code || c.new === code)) && Date.now() - e.createdTimestamp < 15000);
        return entry?.executor ?? null;
    } catch {
        return null;
    }
}

client.on(Events.InviteDelete, safe(async (invite) => {
    if (!invite.guild) return;
    const info = inviteTracker.onDelete(invite);
    const timeExpired = Boolean(info.expiresAt && Date.now() >= Date.parse(info.expiresAt) - 5000);
    const maxExpired = Boolean(info.maxUses > 0 && info.uses >= info.maxUses - 1);
    const revoker = await findInviteRevoker(invite.guild, info.code);
    const expired = !revoker && (timeExpired || maxExpired);
    await sendLog(invite.guild, {
        title: expired ? 'invite expired' : 'invite revoked',
        kind: 'invites',
        color: COLORS.muted,
        buttons: inviteButtons(info.code, { revocable: false }),
        fields: [
            { name: 'code', value: `\`${info.code}\``, inline: true },
            { name: 'creator', value: info.inviterId ? inviteTracker.formatInviter({ source: 'invite', inviter_id: info.inviterId, inviter_name: info.inviterName }) : 'unknown', inline: true },
            { name: 'channel', value: info.channelId ? `<#${info.channelId}>` : '', inline: true },
            { name: 'uses', value: String(info.uses ?? 0), inline: true },
            ...(revoker ? [{ name: 'revoked by', value: who(revoker), inline: true }] : [])
        ]
    });
}));

async function sendInviteLine(guild, channelId, content) {
    const channel = channelId ? guild.channels.cache.get(channelId) : null;
    if (!channel?.isTextBased?.() || typeof channel.send !== 'function') return;
    const container = new ContainerBuilder().addTextDisplayComponents(textBlock(content));
    await channel.send({ components: [container], flags: V2_FLAG, allowedMentions: { parse: [] } }).catch(err => console.error('invite log error:', err.message));
}

function shortInviter(guild, row) {
    const id = row?.inviter_id ?? row?.inviterId;
    const rawName = row?.inviter_name ?? row?.inviterName;
    if (id && guild.members.cache.has(id)) return `<@${id}>`;
    if (id && rawName) return `${plainText(rawName)} / \`${id}\``;
    if (id) return `\`${id}\``;
    return 'unknown';
}

client.on(Events.GuildMemberAdd, safe(async (member) => {
    warmAvatars(member.user, member);
    reapplyMutes(member).catch(err => console.error('mute reapply error:', err.message));
    const inviteInfo = await inviteTracker.resolveJoin(member.guild, member).catch(() => null);
    const inviterLabel = inviteInfo ? inviteTracker.formatInviter(inviteInfo) : 'unknown';
    const inviteField = inviteInfo?.code
        ? (inviteInfo.source === 'vanity' ? `discord.gg/${inviteInfo.code}` : `\`${inviteInfo.code}\`${inviteInfo.stats ? ` (${inviteInfo.stats.net} net)` : ''}`)
        : '';
    const invBtns = inviteButtons(inviteInfo?.code, { revocable: inviteInfo?.source !== 'vanity' });
    await sendLog(member.guild, {
        title: 'member joined',
        kind: 'members',
        color: COLORS.good,
        buttons: invBtns,
        fields: [
            { name: 'user', value: who(member.user), inline: true },
            { name: 'account created', value: member.user.createdAt.toISOString(), inline: true },
            { name: 'member count', value: String(member.guild.memberCount), inline: true },
            { name: 'invited by', value: inviterLabel, inline: true },
            { name: 'invite', value: inviteField, inline: true }
        ]
    });
    const guildCfg = process.env.MONGODB_URI ? await getCachedGuildConfig(member.guild.id).catch(() => null) : null;
    if (guildCfg?.inviteLogChannelId && guildCfg.inviteLogChannelId !== logDestination('members', guildCfg).id) {
        const line = inviteInfo?.source === 'invite'
            ? `<@${member.id}> (\`${member.id}\`) joined via \`${inviteInfo.code}\` (by ${shortInviter(member.guild, inviteInfo)}${inviteInfo.stats ? `, ${inviteInfo.stats.net} net` : ''})`
            : inviteInfo?.source === 'vanity'
                ? `<@${member.id}> (\`${member.id}\`) joined via vanity (\`${inviteInfo.code}\`)`
                : `<@${member.id}> (\`${member.id}\`) joined (unknown invite)`;
        await sendInviteLine(member.guild, guildCfg.inviteLogChannelId, eventTitle('member_join', line));
    }
    const isBlocked = Boolean(guildCfg?.joinGateBlocked?.includes(member.id));
    checkJoinGate(member).catch(err => console.error('join gate error:', err.message));
    if (!isBlocked && guildCfg?.autoRoleEnabled && !member.pending) {
        applyAutoRoles(member, guildCfg).catch(err => console.error('autorole error:', err.message));
    }
    if (!isBlocked && guildCfg?.welcomeEnabled && !member.user.bot) {
        sendWelcomeCard(member, guildCfg, inviteInfo).catch(err => console.error('welcome error:', err.message));
    }
    if (!isBlocked && guildCfg?.antiRaidEnabled) {
        triggerAntiRaid(member.guild, guildCfg).catch(err => console.error('anti-raid error:', err.message));
    }
    if (member.user.bot && guildCfg?.vanguardIntegrityEnabled && guildCfg.vanguardWatchBots !== false) {
        handleBotAdded(member, guildCfg).catch(err => console.error('vanguard bot guard error:', err.message));
    } else if (!isBlocked && !member.user.bot && guildCfg?.wardenVelocityEnabled) {
        const hit = velocityTracker.recordJoin(member.guild.id, member.id, {
            enabled: true,
            joins: guildCfg.wardenVelocityJoins ?? DEFAULT_VELOCITY.joins,
            windowSeconds: guildCfg.wardenVelocityWindow ?? DEFAULT_VELOCITY.windowSeconds,
            churnCount: guildCfg.wardenVelocityChurn ?? DEFAULT_VELOCITY.churnCount
        });
        if (hit) alertWardenVelocity(member.guild, hit, guildCfg).catch(err => console.error('warden velocity alert error:', err.message));
    }
}));

client.on(Events.GuildMemberRemove, safe(async (member) => {
    if (member.user && !member.user.bot) {
        departureStore.create({ guildId: member.guild.id, userId: member.id, username: member.user.username ?? null, globalName: member.user.globalName ?? null, nickname: member.nickname ?? null, leftAt: new Date() }).catch(err => console.error('departure save error:', err.message));
    }
    const leaveInvite = inviteTracker.recordLeave(member.guild.id, member.id);
    const inviterLabel = leaveInvite ? inviteTracker.formatInviter(leaveInvite.row) : '';
    const inviteField = leaveInvite ? (inviteTracker.formatInviteCode(leaveInvite.row) ?? '') : '';
    const invBtns = inviteButtons(leaveInvite?.row?.invite_code, { revocable: leaveInvite?.row?.source !== 'vanity' });
    const wasBotKick = botKicks.delete(`${member.guild.id}:${member.id}`);
    const guildCfg = process.env.MONGODB_URI ? await getCachedGuildConfig(member.guild.id).catch(() => null) : null;
    const writeInviteLeave = async (skipChannelId = null) => {
        if (!leaveInvite || !guildCfg?.inviteLogChannelId || guildCfg.inviteLogChannelId === skipChannelId) return;
        const whoLeft = member.user?.username ? `${plainText(member.user.username)} (\`${member.id}\`)` : `\`${member.id}\``;
        const row = leaveInvite.row;
        const suffix = wasBotKick ? ' (kicked)' : '';
        const line = row.source === 'invite'
            ? `${whoLeft} left (${row.invite_code ? `\`${row.invite_code}\`, ` : ''}by ${shortInviter(member.guild, row)})${suffix}`
            : row.source === 'vanity'
                ? `${whoLeft} left (vanity \`${row.invite_code}\`)${suffix}`
                : `${whoLeft} left (unknown invite)${suffix}`;
        await sendInviteLine(member.guild, guildCfg.inviteLogChannelId, eventTitle('member_leave', line));
    };
    if (wasBotKick) {
        await writeInviteLeave();
        return;
    }
    const kick = await findExecutor(member.guild, AuditLogEvent.MemberKick, member.id);
    if (kick?.executor) recordAuditNuke(member.guild, kick.executor, 'kick').catch(() => null);
    let kickInfraction = null;
    if (kick && guildCfg?.nativeKickInfractions !== false) {
        kickInfraction = await createInfraction({
            guild_id: member.guild.id,
            target_user_id: member.id,
            moderator_id: kick.executor?.id || client.user.id,
            rule_id: null,
            rule_text_snapshot: kick.reason || 'kicked (no reason given)',
            action_type: 'kick'
        }).catch(() => null);
    }
    const mainKind = kick ? 'moderation' : 'members';
    await sendLog(member.guild, {
        title: kick ? `member kicked${kickInfraction ? `: infraction #${kickInfraction.case_number}` : ''}` : 'member left',
        kind: mainKind,
        color: kick ? COLORS.danger : COLORS.muted,
        buttons: invBtns,
        fields: [
            { name: 'user', value: who(member.user), inline: true },
            { name: 'joined', value: member.joinedAt ? member.joinedAt.toISOString() : '' , inline: true },
            { name: 'roles', value: member.roles?.cache.filter(r => r.id !== member.guild.id).map(r => `<@&${r.id}>`).join(', ') },
            { name: 'moderator', value: kick ? who(kick.executor) : '' },
            { name: 'reason', value: kick?.reason },
            { name: 'invited by', value: inviterLabel, inline: true },
            { name: 'invite', value: inviteField, inline: true }
        ]
    });
    await writeInviteLeave(logDestination(mainKind, guildCfg).id);
}));

const MAX_APPEAL_QUESTIONS = 7;
const APPEAL_COOLDOWN_MS = 7 * 86400e3;
const APPEAL_KINDS = {
    ban: { name: 'Ban', did: 'banned', undo: 'unban you', types: ['ban'], lifted: 'You have been unbanned and can rejoin the server.' },
    mute: { name: 'Mute', did: 'muted', undo: 'lift the mute', types: ['mute'], lifted: 'Your timeout has been lifted.' },
    kick: { name: 'Kick', did: 'kicked', undo: 'remove the kick', types: ['kick', 'softban'], lifted: 'The kick has been removed from your record.' },
    warn: { name: 'Warning', did: 'warned', undo: 'remove the warning', types: ['manual', 'lookup'], lifted: 'The warning has been removed from your record.' }
};
const APPEAL_KIND_OF = { ban: 'ban', softban: 'kick', kick: 'kick', mute: 'mute', warn: 'warn', cite: 'warn' };
const defaultQuestions = (kind) => [{ label: `Why were you ${APPEAL_KINDS[kind].did}?`, hint: '' }, { label: `Why should we ${APPEAL_KINDS[kind].undo}?`, hint: '' }];
const questionsFor = (appeals, kind) => (appeals.custom ? appeals.questions : defaultQuestions(kind)).map(q => ({ label: q.label.replace(/\{action\}/gi, APPEAL_KINDS[kind].did), hint: q.hint }));
const extrasCache = new Map();

async function getExtras(guildId) {
    if (extrasCache.has(guildId)) return extrasCache.get(guildId);
    const doc = process.env.MONGODB_URI ? await Guild.findOne({ guildId }).lean().catch(() => null) : null;
    const src = doc ?? config;
    const custom = Array.isArray(src.appealQuestions) && src.appealQuestions.length > 0;
    const extras = {
        watchdog: { enabled: src.watchdogEnabled !== false, channels: src.watchdogChannels || 3, seconds: src.watchdogSeconds || 30, minChars: src.watchdogMinChars ?? 5, mute: src.watchdogMute || '1d', action: WATCHDOG_ACTIONS.includes(src.watchdogAction) ? src.watchdogAction : 'mute', pingModRole: !!src.watchdogPingModRole },
        honeypot: { enabled: src.honeypotEnabled === undefined ? Boolean(src.honeypotChannelId) : Boolean(src.honeypotEnabled), channelId: src.honeypotChannelId || null, messageId: src.honeypotMessageId || null, count: src.honeypotCount || 0, title: src.honeypotTitle || null, body: src.honeypotBody || null, action: src.honeypotAction || 'softban', invite: !!src.honeypotInvite },
        appeals: { enabled: !!src.appealsEnabled, channelId: src.appealsChannelId || null, questions: custom ? src.appealQuestions.map(q => ({ label: q.label, hint: q.hint || '' })) : [], custom, blocked: Array.isArray(src.appealBlocked) ? src.appealBlocked : [] },
        modRoleId: src.modRoleId || null,
        modmail: { enabled: !!src.modmailEnabled, channelId: src.modmailChannelId || null, panelChannelId: src.modmailPanelChannelId || null, panelMessageId: src.modmailPanelMessageId || null, panelTitle: src.modmailPanelTitle || null, panelBody: src.modmailPanelBody || null, asServer: src.modmailAsServer !== false, ping: src.modmailPing !== false, greeting: src.modmailGreeting || null, closeMessage: src.modmailCloseMessage || null, blocked: Array.isArray(src.modmailBlocked) ? src.modmailBlocked : [] },
        joinGate: { enabled: !!src.joinGateEnabled, days: src.joinGateDays || 7, action: src.joinGateAction || 'kick', mute: src.joinGateMute || '1d', noAvatar: !!src.joinGateNoAvatar, quips: !!src.joinGateQuips, allowed: Array.isArray(src.joinGateAllowed) ? src.joinGateAllowed : [], blocked: Array.isArray(src.joinGateBlocked) ? src.joinGateBlocked : [], reasons: (src.joinGateReasons && typeof src.joinGateReasons === 'object' && !Array.isArray(src.joinGateReasons)) ? { ...src.joinGateReasons } : {} },
        lockdown: src.lockdown || null
    };
    extrasCache.set(guildId, extras);
    return extras;
}

async function setExtras(guildId, update) {
    if (process.env.MONGODB_URI) await Guild.findOneAndUpdate({ guildId }, update, { upsert: true, new: true });
    else {
        Object.assign(config, update);
        fs.writeFileSync('./config.json', JSON.stringify(config, null, 4));
    }
    extrasCache.clear();
    guildConfigCache.delete(guildId);
}

const isStaff = (member) => Boolean(member?.permissions?.has(PermissionFlagsBits.ManageMessages) || member?.permissions?.has(PermissionFlagsBits.Administrator));

const recentPosts = new Map();
const caughtUntil = new Map();

function postSignature(message, minChars = 5) {
    const text = String(message.content || '').toLowerCase().replace(/\s+/g, ' ').trim();
    const files = [...message.attachments.values()].map(a => `${a.size}:${a.contentType}`).sort().join(',');
    return files || /https?:\/\//.test(text) || text.length >= minChars ? `${text}|${files}` : null;
}

async function checkCompromised(message) {
    const settings = (await getExtras(message.guildId)).watchdog;
    if (!settings.enabled) return false;
    const signature = postSignature(message, settings.minChars);
    if (!signature) return false;
    const key = `${message.guildId}:${message.author.id}`;
    const now = Date.now();
    if ((caughtUntil.get(key) ?? 0) > now) {
        suppressedDeletes.add(message.id);
        message.delete().catch(() => null);
        return true;
    }
    const kept = (recentPosts.get(key) || []).filter(p => now - p.at < settings.seconds * 1000 && p.messageId !== message.id);
    kept.push({ signature, channelId: message.channelId, messageId: message.id, at: now, content: message.content, files: [...message.attachments.values()].map(describeAttachment) });
    recentPosts.delete(key);
    recentPosts.set(key, kept.slice(-30));
    if (recentPosts.size > 5000) recentPosts.delete(recentPosts.keys().next().value);
    const same = kept.filter(p => p.signature === signature);
    if (new Set(same.map(p => p.channelId)).size < settings.channels) return false;
    caughtUntil.set(key, now + 60_000);
    recentPosts.delete(key);
    await punishCompromised(message, same, settings);
    return true;
}

const WATCHDOG_ACTIONS = ['mute', 'softban', 'kick', 'ban'];

const WATCHDOG_DM = {
    mute: 'redundant payload across multiple channels. account assumed compromised. change password + enable 2FA, then contact staff.',
    out: 'redundant payload across multiple channels. account assumed compromised. change password + enable 2FA, then rejoin.',
    ban: 'redundant payload across multiple channels. account assumed compromised. change password + enable 2FA.'
};
const WATCHDOG_DONE = (action, duration) => (action === 'mute' ? `timed out for ${duration.label}` : action === 'kick' ? 'kicked' : action === 'ban' ? `banned${duration.permanent ? '' : ` for ${duration.label}`}` : 'softbanned; 1d purged');
const WATCHDOG_NEXT = { mute: ['softban', 'kick', 'ban'], kick: ['ban'], softban: ['ban'], ban: [] };

async function watchdogAct({ guild, user, member, action, duration, reason, channelId, by }) {
    const able = action === 'mute' ? member?.moderatable : action === 'kick' ? member?.kickable : action === 'ban' ? (member ? member.bannable : true) : member?.bannable;
    if (!able) return { done: false, dm: 'off', infraction: null };
    let dm = 'off';
    let done;
    if (action === 'mute') {
        done = await member.timeout(Math.min(duration.ms ?? MAX_TIMEOUT_MS, MAX_TIMEOUT_MS), reason).then(() => true).catch(() => false);
    } else {
        const invite = action === 'ban' ? null : await rejoinInvite(guild, channelId);
        dm = await dmUser({ guild, user, action, title: 'Triggered Watchdog', icon: 'watchdog', reason: action === 'ban' ? WATCHDOG_DM.ban : WATCHDOG_DM.out, duration: action === 'ban' ? duration : undefined, note: invite ? `rejoin once secured:\n${invite}` : undefined });
        const key = `${guild.id}:${user.id}`;
        if (action === 'kick') {
            botKicks.add(key);
            done = await member.kick(reason).then(() => true).catch(() => false);
        } else {
            botBans.add(key);
            if (action === 'softban') botUnbans.add(key);
            done = await guild.members.ban(user, { deleteMessageSeconds: 86400, reason }).then(() => true).catch(() => false);
            if (done && action === 'softban') await guild.members.unban(user, 'watchdog softban lift').catch(() => null);
        }
        setTimeout(() => { botKicks.delete(key); botBans.delete(key); botUnbans.delete(key); }, 30000).unref();
    }
    const infraction = done ? await createInfraction({ guild_id: guild.id, target_user_id: user.id, moderator_id: by, rule_id: null, rule_text_snapshot: reason, action_type: action, ...(action === 'mute' || action === 'ban' ? durationColumns(duration) : {}) }) : null;
    if (done && action === 'mute') dm = await dmUser({ guild, user, action: 'mute', title: 'Triggered Watchdog', icon: 'watchdog', reason: WATCHDOG_DM.mute, duration, infraction });
    return { done, dm, infraction };
}

const watchdogButtons = (userId, actions, purge = true) => [
    ...actions.map(a => new ButtonBuilder().setCustomId(`wdx:${a}:${userId}`).setLabel(a === 'softban' ? 'Softban' : a === 'kick' ? 'Kick' : 'Ban').setStyle(a === 'ban' ? ButtonStyle.Danger : ButtonStyle.Secondary)),
    ...(purge ? [new ButtonBuilder().setCustomId(`wdx:purge:${userId}`).setLabel('Purge 7d').setStyle(ButtonStyle.Secondary)] : [])
];

async function punishCompromised(message, posts, settings) {
    const { guild, author } = message;
    const duration = parseDuration(settings.mute) || parseDuration('1d');
    const channels = [...new Set(posts.map(p => p.channelId))];
    const reason = `compromised account: the same message in ${channels.length} channels within ${settings.seconds}s`;
    const member = message.member ?? await guild.members.fetch(author.id).catch(() => null);
    const action = settings.action || 'mute';
    const { done, dm, infraction } = await watchdogAct({ guild, user: author, member, action, duration, reason, channelId: message.channelId, by: client.user.id });
    await Promise.all(posts.map(p => {
        suppressedDeletes.add(p.messageId);
        return guild.channels.cache.get(p.channelId)?.messages.delete(p.messageId).catch(() => null);
    }));
    const result = done ? WATCHDOG_DONE(action, duration) : `not ${action === 'mute' ? 'timed out' : action === 'kick' ? 'kicked' : action === 'ban' ? 'banned' : 'softbanned'} (their role is too high, or okite lacks the permission)`;
    const wExtras = await getExtras(guild.id);
    logInBackground(guild, {
        title: `Triggered Watchdog${infraction ? `: infraction #${infraction.case_number}` : ''}`,
        kind: 'security',
        bannerLayer: 'watchdog',
        color: COLORS.coffee,
        pingRole: wExtras.watchdog.pingModRole ? wExtras.modRoleId : null,
        buttons: watchdogButtons(author.id, done ? WATCHDOG_NEXT[action] : WATCHDOG_NEXT.mute),
        fields: [
            { name: 'user', value: who(author), inline: true },
            { name: 'action', value: result, inline: true },
            { name: 'channels', value: channels.map(id => `<#${id}>`).join(' '), inline: true },
            { name: 'deleted', value: `${posts.length} message${posts.length === 1 ? '' : 's'}`, inline: true },
            { name: 'DM', value: dm === 'sent' ? 'sent' : dm === 'failed' ? 'their DMs are closed' : '', inline: true },
            { name: 'message', value: clip(posts[0].content, 1000), code: Boolean(posts[0].content) },
            { name: 'files', value: posts[0].files.join('\n') }
        ]
    });
}

async function handleWatchdogButton(interaction) {
    const [, action, userId] = interaction.customId.split(':');
    const perms = interaction.memberPermissions;
    const need = action === 'purge' ? PermissionFlagsBits.ManageMessages : action === 'kick' ? PermissionFlagsBits.KickMembers : PermissionFlagsBits.BanMembers;
    if (!perms?.has(need) && !perms?.has(PermissionFlagsBits.Administrator)) {
        return interaction.reply({ content: `missing permission: **${action === 'purge' ? 'Manage Messages' : action === 'kick' ? 'Kick Members' : 'Ban Members'}**`, ephemeral: true });
    }
    if (userId === client.user.id) return interaction.reply({ content: selfReply(), ephemeral: true });
    const rank = await outranked(interaction, userId);
    if (rank) return interaction.reply({ content: rank, ephemeral: true });
    await interaction.deferReply({ ephemeral: true }).catch(() => null);
    const guild = interaction.guild;
    const user = await client.users.fetch(userId).catch(() => null);
    if (!user) return interaction.editReply('account not found.').catch(() => null);
    let said;
    if (action === 'purge') {
        const removed = await urgentPurge(guild, userId, 7, Promise.resolve(true));
        said = `deleted ${removed} message${removed === 1 ? '' : 's'} from the last 7 days.`;
        logInBackground(guild, { title: 'compromised account purged', kind: 'purge', color: COLORS.danger, fields: [{ name: 'user', value: who(user), inline: true }, { name: 'moderator', value: who(interaction.user), inline: true }, { name: 'deleted', value: `${removed} message${removed === 1 ? '' : 's'} from the last 7 days`, inline: true }] });
    } else {
        const member = await guild.members.fetch(userId).catch(() => null);
        if (action === 'kick' && !member) return interaction.editReply('they are not in the server anymore.').catch(() => null);
        const duration = { permanent: true, ms: null, label: 'Permanent' };
        const reason = `compromised account, ${action} by ${interaction.user.username}`;
        const { done, infraction } = await watchdogAct({ guild, user, member, action, duration, reason, channelId: interaction.channelId, by: interaction.user.id });
        if (!done) return interaction.editReply(pick(QUIPS.aboveOkite)).catch(() => null);
        said = `${WATCHDOG_DONE(action, duration)}${infraction ? ` (infraction #${infraction.case_number})` : ''}.`;
        logInBackground(guild, { title: `compromised account ${action === 'ban' ? 'banned' : action === 'kick' ? 'kicked' : 'softbanned'}${infraction ? `: infraction #${infraction.case_number}` : ''}`, kind: 'moderation', color: COLORS.danger, fields: [{ name: 'user', value: who(user), inline: true }, { name: 'moderator', value: who(interaction.user), inline: true }] });
    }
    const message = interaction.message;
    if (message) {
        const card = message.components.find(c => c.type === ComponentType.Container);
        const controls = [...message.components, ...(card?.components ?? [])].find(c => c.components?.some(b => b.customId?.startsWith('wdx:')));
        const left = (controls?.components ?? []).map(b => b.customId).filter(id => id?.startsWith('wdx:')).map(id => id.split(':')[1]);
        const actions = action === 'purge' ? left.filter(a => a !== 'purge') : left.filter(a => a !== 'purge' && (WATCHDOG_NEXT[action] ?? []).includes(a));
        const keepPurge = action !== 'purge' && left.includes('purge');
        const row = new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`logid:${userId}`).setLabel('Get User-ID').setStyle(ButtonStyle.Secondary), ...watchdogButtons(userId, actions, keepPurge));
        const components = message.components.map(c => {
            if (c === controls) return row;
            if (c !== card || !card.components.includes(controls)) return c;
            const updated = new ContainerBuilder(c.toJSON());
            updated.spliceComponents(card.components.indexOf(controls), 1, row);
            return updated;
        });
        await message.edit({ components }).catch(err => console.error('watchdog card edit error:', err.message));
    }
    return interaction.editReply(said).catch(() => null);
}

async function rejoinInvite(guild, preferredId) {
    const me = guild.members.me;
    const everyone = guild.roles.everyone;
    const candidates = [guild.rulesChannel, guild.systemChannel, guild.channels.cache.get(preferredId), ...guild.channels.cache.filter(c => c.isTextBased?.() && !c.isThread?.()).values()].filter(Boolean);
    for (const channel of candidates) {
        if (!channel.permissionsFor(me)?.has(PermissionFlagsBits.CreateInstantInvite)) continue;
        if (!channel.permissionsFor(everyone)?.has(PermissionFlagsBits.ViewChannel)) continue;
        const invite = await channel.createInvite({ maxAge: 7 * 86400, maxUses: 1, unique: true, reason: 'honeypot softban: rejoin link' }).catch(() => null);
        if (invite) return invite.url;
    }
    return null;
}

const HONEYPOT_RESULT = {
    softban: 'softbanned; 1d purged',
    ban: 'banned; 1d purged',
    mute: 'timed out for 1 day'
};

const HONEYPOT_TEXT = { softban: 'a **softban**', ban: 'an immediate **ban**', mute: 'a **1d mute**' };

const DEFAULT_HONEYPOT_TITLE = "Don't text here";
const DEFAULT_HONEYPOT_BODY = 'decoy for compromised accounts. texting here results in {action}.';

function honeypotCustomizeModal(hp) {
    const titleInput = new TextInputBuilder()
        .setCustomId('hp_title')
        .setLabel('Header (markdown ok; blank resets default)')
        .setStyle(TextInputStyle.Short)
        .setRequired(false)
        .setMaxLength(256)
        .setPlaceholder(DEFAULT_HONEYPOT_TITLE);
    if (hp?.title) titleInput.setValue(String(hp.title).slice(0, 256));
    const bodyInput = new TextInputBuilder()
        .setCustomId('hp_body')
        .setLabel('Body (markdown ok; {action} = action text)')
        .setStyle(TextInputStyle.Paragraph)
        .setRequired(false)
        .setMaxLength(1000)
        .setPlaceholder(DEFAULT_HONEYPOT_BODY);
    if (hp?.body) bodyInput.setValue(String(hp.body).slice(0, 1000));
    return new ModalBuilder()
        .setCustomId('hp:modal')
        .setTitle('Customize Honeypot')
        .addComponents(
            new ActionRowBuilder().addComponents(titleInput),
            new ActionRowBuilder().addComponents(bodyInput)
        );
}

async function handleHoneypotCustomize(interaction) {
    if (!interaction.guild) return interaction.reply({ content: 'server only.', ephemeral: true });
    const perms = interaction.memberPermissions;
    if (!perms?.has(PermissionFlagsBits.ManageChannels) && !perms?.has(PermissionFlagsBits.Administrator) && interaction.user.id !== interaction.guild.ownerId) {
        return interaction.reply({ content: 'missing permission: **Manage Channels**', ephemeral: true });
    }
    const current = (await getExtras(interaction.guild.id)).honeypot;
    if (interaction.isButton()) return interaction.showModal(honeypotCustomizeModal(current));
    const rawTitle = interaction.fields.getTextInputValue('hp_title')?.trim() || '';
    const rawBody = interaction.fields.getTextInputValue('hp_body')?.trim() || '';
    await setExtras(interaction.guild.id, {
        honeypotTitle: rawTitle || null,
        honeypotBody: rawBody || null
    });
    const now = (await getExtras(interaction.guild.id)).honeypot;
    if (now.enabled && now.channelId) await syncHoneypotCard(interaction.guild, now, { repost: true }).catch(() => null);
    const note = (!rawTitle && !rawBody) ? 'honeypot card reset to defaults.' : 'honeypot card updated.';
    return interaction.reply({ content: now.enabled && now.channelId ? note : `${note} (enable honeypot to post it)`, ephemeral: true });
}

function honeypotCard(action, count = 0, custom = {}) {
    const emoji = client.application?.emojis.cache.find(e => e.name === 'honeypot');
    const thumb = emoji ? `https://cdn.discordapp.com/emojis/${emoji.id}.png?size=128` : null;
    const btn = new ButtonBuilder().setCustomId('hp:count').setLabel(`\u2002Caught: ${count}`).setStyle(ButtonStyle.Secondary).setDisabled(true);
    if (emoji) btn.setEmoji({ id: emoji.id, name: emoji.name });
    const actionText = HONEYPOT_TEXT[action] || HONEYPOT_TEXT.softban;
    const header = custom?.title || DEFAULT_HONEYPOT_TITLE;
    const body = (custom?.body || DEFAULT_HONEYPOT_BODY).replaceAll('{action}', actionText);
    const container = new ContainerBuilder()
        .addTextDisplayComponents(textBlock(header))
        .addSeparatorComponents(divider());
    return containerHeader(
        container,
        body,
        thumb
    ).addActionRowComponents(new ActionRowBuilder().addComponents(btn));
}

async function syncHoneypotCard(guild, hp, { repost = false } = {}) {
    if (!hp?.channelId) return;
    const channel = guild.channels.cache.get(hp.channelId) ?? await guild.channels.fetch(hp.channelId).catch(() => null);
    if (!channel?.isTextBased?.() || typeof channel.send !== 'function') return;
    await loadPictureEmojis();
    const payload = { components: [honeypotCard(hp.action, hp.count || 0, hp)], flags: V2_FLAG, allowedMentions: { parse: [] } };
    if (hp.messageId) {
        const msg = await channel.messages.fetch(hp.messageId).catch(() => null);
        if (msg) {
            if (!repost) {
                await msg.edit(payload).catch(() => null);
                return;
            }
            suppressedDeletes.add(msg.id);
            await msg.delete().catch(() => null);
        }
    }
    const sent = await channel.send(payload).catch(() => null);
    if (sent) await setExtras(guild.id, { honeypotMessageId: sent.id });
}

async function bumpHoneypotCount(guild, hp) {
    let count = (hp.count || 0) + 1;
    if (process.env.MONGODB_URI) {
        const doc = await Guild.findOneAndUpdate({ guildId: guild.id }, { $inc: { honeypotCount: 1 } }, { upsert: true, new: true }).lean().catch(() => null);
        if (doc) count = doc.honeypotCount;
        extrasCache.clear();
    } else {
        config.honeypotCount = count;
        fs.writeFileSync('./config.json', JSON.stringify(config, null, 4));
        extrasCache.clear();
    }
    await syncHoneypotCard(guild, { ...hp, count }, { repost: true }).catch(() => null);
}

async function checkHoneypot(message) {
    const honeypot = (await getExtras(message.guildId)).honeypot;
    if (!honeypot.enabled || !honeypot.channelId || message.channelId !== honeypot.channelId) return false;
    const { guild, author } = message;
    suppressedDeletes.add(message.id);
    message.delete().catch(() => null);
    const action = ['ban', 'mute'].includes(honeypot.action) ? honeypot.action : 'softban';
    const reason = 'posted in the honeypot channel';
    const key = `${guild.id}:${author.id}`;
    if ((caughtUntil.get(key) ?? 0) > Date.now()) return true;
    caughtUntil.set(key, Date.now() + 60_000);
    const member = message.member ?? await guild.members.fetch(author.id).catch(() => null);
    const mute = parseDuration('1d');
    const able = action === 'mute' ? member?.moderatable : (member ? member.bannable : true);
    const invite = able && action === 'softban' && honeypot.invite ? await rejoinInvite(guild, message.channelId) : null;
    const dm = able ? await dmUser({ guild, user: author, action, title: 'Triggered Honeypot', icon: 'honeypot', reason: 'triggered honeypot / decoy. account assumed compromised.', note: invite ? `rejoin once secured:\n${invite}` : undefined, duration: action === 'mute' ? mute : action === 'ban' ? { permanent: true, label: 'Permanent' } : undefined }) : 'off';
    let done = false;
    if (able && action === 'mute') done = await member.timeout(mute.ms, reason).then(() => true).catch(() => false);
    else if (able) {
        botBans.add(key);
        if (action === 'softban') botUnbans.add(key);
        done = await guild.members.ban(author, { deleteMessageSeconds: 86400, reason }).then(() => true).catch(() => false);
        if (done && action === 'softban') await guild.members.unban(author, 'honeypot softban lift').catch(() => null);
        setTimeout(() => { botBans.delete(key); botUnbans.delete(key); }, 30000).unref();
    }
    const infraction = done ? await createInfraction({ guild_id: guild.id, target_user_id: author.id, moderator_id: client.user.id, rule_id: null, rule_text_snapshot: 'triggered the honeypot', action_type: action, ...(action === 'mute' ? durationColumns(mute) : {}) }) : null;
    logInBackground(guild, {
        title: `honeypot triggered${infraction ? `: infraction #${infraction.case_number}` : ''}`,
        kind: 'honeypot',
        color: COLORS.danger,
        fields: [
            { name: 'user', value: who(author), inline: true },
            { name: 'action', value: done ? HONEYPOT_RESULT[action] : `failed to ${action}; role hierarchy or missing permission`, inline: true },
            { name: 'channel', value: `<#${message.channelId}>`, inline: true },
            { name: 'DM', value: dm === 'sent' ? (invite ? 'sent, with a one-use rejoin invite' : 'sent') : dm === 'failed' ? 'failed (closed or blocked)' : '', inline: true },
            { name: 'message', value: clip(message.content, 1000), code: Boolean(message.content) },
            { name: 'files', value: [...message.attachments.values()].map(describeAttachment).join('\n') }
        ]
    });
    if (done) bumpHoneypotCount(guild, honeypot).catch(() => null);
    return true;
}

const appealMemory = new Map();
const appealDrafts = new Map();
const useAppealDb = () => Boolean(process.env.MONGODB_URI);
const appealStore = {
    async create(data) {
        if (useAppealDb()) return (await Appeal.create(data)).toObject();
        const record = { ...data, _id: require('node:crypto').randomUUID(), status: 'pending', createdAt: new Date() };
        appealMemory.set(String(record._id), record);
        return record;
    },
    async get(id) {
        if (useAppealDb()) return Appeal.findById(id).lean().catch(() => null);
        return appealMemory.get(String(id)) ?? null;
    },
    async update(id, patch) {
        if (useAppealDb()) return Appeal.updateOne({ _id: id }, patch).catch(err => console.error('appeal update error:', err.message));
        const record = appealMemory.get(String(id));
        if (record) Object.assign(record, patch);
    },
    async open(guildId, userId, kind) {
        if (useAppealDb()) return Appeal.findOne({ guildId, userId, kind, status: 'pending' }).lean().catch(() => null);
        return [...appealMemory.values()].find(a => a.guildId === guildId && a.userId === userId && a.kind === kind && a.status === 'pending') ?? null;
    },
    async pendingTimed() {
        if (useAppealDb()) return Appeal.find({ status: 'pending', kind: { $in: ['mute', 'ban'] } }).limit(200).lean().catch(() => []);
        return [...appealMemory.values()].filter(a => a.status === 'pending' && ['mute', 'ban'].includes(a.kind));
    },
    async lastDenied(guildId, userId, kind) {
        if (useAppealDb()) return Appeal.findOne({ guildId, userId, kind, status: 'denied' }).sort({ decidedAt: -1 }).lean().catch(() => null);
        return [...appealMemory.values()].filter(a => a.guildId === guildId && a.userId === userId && a.kind === kind && a.status === 'denied').sort((x, y) => y.decidedAt - x.decidedAt)[0] ?? null;
    }
};

async function appealTarget(guildId, userId, kind, caseNumber) {
    if (!database) return null;
    if (caseNumber) {
        const row = await getInfraction(guildId, caseNumber);
        return row && row.target_user_id === userId ? row : null;
    }
    const { data } = await database.from('infractions').select('*').eq('guild_id', guildId).eq('target_user_id', userId).in('action_type', APPEAL_KINDS[kind].types).order('created_at', { ascending: false }).limit(1);
    return data?.[0] ?? null;
}

function appealModal(guild, questions, kind, caseNumber, part) {
    const split = questions.length > 5;
    const modal = new ModalBuilder()
        .setCustomId(`appealmodal:${guild.id}:${kind}:${caseNumber || 0}:${part}`)
        .setTitle(clip(`${guild.name} - Appeal ${APPEAL_KINDS[kind].name}${split ? ` (${part}/2)` : ''}`, 45));
    questions.slice((part - 1) * 5, part * 5).forEach((q, i) => {
        const input = new TextInputBuilder()
            .setCustomId(`q${(part - 1) * 5 + i}`)
            .setLabel(clip(q.label, 45))
            .setStyle(TextInputStyle.Paragraph)
            .setRequired(true)
            .setMaxLength(1000);
        if (q.hint) input.setPlaceholder(clip(q.hint, 100));
        modal.addComponents(new ActionRowBuilder().addComponents(input));
    });
    return modal;
}

async function handleAppealStart(interaction) {
    const [step, guildId, kindTag, caseTag, part] = interaction.customId.split(':');
    const kind = APPEAL_KINDS[kindTag] ? kindTag : 'ban';
    const caseNumber = Number(caseTag) || 0;
    const say = (content, extra = {}) => (interaction.replied || interaction.deferred ? interaction.followUp({ content, ...extra }) : interaction.reply({ content, ...extra })).catch(() => null);
    const guild = client.guilds.cache.get(guildId);
    if (!guild) return say('no longer in that server; appeal not sent');
    const { appeals } = await getExtras(guildId);
    if (!appeals.enabled || !appeals.channelId) return say(`${plainText(guild.name)}: appeals closed`);
    const userId = interaction.user.id;
    if (appeals.blocked.includes(userId)) return say(`you can no longer appeal in ${plainText(guild.name)}.`);
    const questions = questionsFor(appeals, kind);
    const draftKey = `${guildId}:${userId}:${kind}`;

    if (step === 'appeal' || step === 'appealnext') {
        if (step === 'appeal') {
            if (kind === 'ban' && !(await guild.bans.fetch({ user: userId, force: true }).catch(() => null))) return say(`you are not banned from ${plainText(guild.name)}.`);
            if (kind === 'mute') {
                const member = await guild.members.fetch(userId).catch(() => null);
                if (!(member?.communicationDisabledUntilTimestamp > Date.now())) return say(`you are not muted in ${plainText(guild.name)} any more.`);
            }
            const target = await appealTarget(guildId, userId, kind, caseNumber);
            if (target?.status === 'voided') return say(`that ${APPEAL_KINDS[kind].name.toLowerCase()} was already voided.`);
            if (await appealStore.open(guildId, userId, kind)) return say('appeal already pending.');
            const denied = await appealStore.lastDenied(guildId, userId, kind);
            if (denied?.decidedAt && Date.now() - new Date(denied.decidedAt).getTime() < APPEAL_COOLDOWN_MS) {
                return say(`your last appeal was denied. you can appeal again <t:${Math.floor((new Date(denied.decidedAt).getTime() + APPEAL_COOLDOWN_MS) / 1000)}:R>.`);
            }
            appealDrafts.delete(draftKey);
        } else if (!appealDrafts.has(draftKey)) {
            return say('appeal timed out. reopen the form.');
        }
        return interaction.showModal(appealModal(guild, questions, kind, caseNumber, step === 'appeal' ? 1 : 2));
    }

    const draft = appealDrafts.get(draftKey) ?? { answers: {}, at: Date.now() };
    for (let i = 0; i < questions.length; i++) {
        let value = null;
        try { value = interaction.fields.getTextInputValue(`q${i}`); } catch { value = null; }
        if (value != null) draft.answers[i] = value;
    }
    draft.at = Date.now();
    appealDrafts.set(draftKey, draft);
    for (const [k, d] of appealDrafts) if (Date.now() - d.at > 30 * 60e3) appealDrafts.delete(k);

    if (part === '1' && questions.length > 5) {
        const next = new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`appealnext:${guildId}:${kind}:${caseNumber}`).setLabel('Continue').setStyle(ButtonStyle.Primary));
        return say('part 1 is saved. press continue for the last questions.', { components: [next] });
    }
    appealDrafts.delete(draftKey);
    return submitAppeal(interaction, guild, appeals, kind, caseNumber, questions, draft.answers, say);
}

async function submitAppeal(interaction, guild, appeals, kind, caseNumber, questions, answers, say) {
    const user = interaction.user;
    const channel = guild.channels.cache.get(appeals.channelId) ?? await guild.channels.fetch(appeals.channelId).catch(() => null);
    if (!channel?.isTextBased?.()) return say('appeal channel unavailable. try again later.');
    const target = await appealTarget(guild.id, user.id, kind, caseNumber);
    const record = await appealStore.create({
        guildId: guild.id,
        userId: user.id,
        kind,
        caseNumber: target?.case_number ?? null,
        answers: questions.map((q, i) => ({ question: q.label, answer: String(answers[i] ?? '') }))
    });
    const sent = await channel.send(renderAppeal({ record, user, target, decision: null })).catch(err => { console.error('appeal post error:', err.message); return null; });
    if (!sent) {
        await appealStore.update(record._id, { status: 'failed' });
        return say('failed to post appeal in appeal channel.');
    }
    await appealStore.update(record._id, { channelId: sent.channelId, messageId: sent.id });
    return say(`your appeal was routed to ${plainText(guild.name)} moderators. you will get a DM when they decide.`);
}

function renderAppeal({ record, user, target, decision }) {
    const lapsed = !decision && record.status === 'lapsed';
    const kind = APPEAL_KINDS[record.kind] ? record.kind : 'ban';
    const reason = target ? (target.rule_id && target.rule_id !== 'custom' && target.reason && target.reason !== 'not specified' ? target.reason : target.rule_text_snapshot) : null;
    const facts = [
        `> user: <@${record.userId}> / ${user?.username ?? record.userId} / \`${record.userId}\``,
        target ? `> infraction: \`#${target.case_number}\` / ${APPEAL_KINDS[kind].did} <t:${Math.floor(new Date(target.created_at).getTime() / 1000)}:R>${target.status === 'voided' ? ' / voided' : ''}` : '> infraction: none on record',
        ...(reason ? [`> reason: ${clip(String(reason).replace(/\s+/g, ' '), 300)}`] : [])
    ].join('\n');
    const header = `${kind === 'warn' ? 'warning' : kind} appeal\n${facts}`;
    const container = containerHeader(new ContainerBuilder(), header, user?.displayAvatarURL?.() || okiteIcon());
    const body = record.answers.map(a => `\`-\` ${a.question}\n${quoteBlock(clip(a.answer || '(no answer)', 900))}`).join('\n');
    const when = Math.floor(new Date(record.createdAt ?? Date.now()).getTime() / 1000);
    const footnote = decision ? ` / ${decision}` : lapsed ? ` / ${record.lapseNote || 'the punishment ended'} <t:${unix(record.lapsedAt ?? Date.now())}:R>` : '';
    const footer = `-# sent <t:${when}:R>${footnote}`;
    const reply = decision ? record.decisionNote?.trim() || '' : '';
    const budget = MESSAGE_TEXT_BUDGET - header.length - footer.length - reply.length;
    if (body) container.addSeparatorComponents(divider()).addTextDisplayComponents(textBlock(clip(body, Math.min(3000, budget))));
    container.addSeparatorComponents(divider()).addTextDisplayComponents(textBlock(footer));
    if (reply) container.addTextDisplayComponents(textBlock(reply));
    const components = [container];
    if (lapsed) {
        components.push(new ActionRowBuilder().addComponents(
            ...(record.caseNumber && target?.status !== 'voided' ? [new ButtonBuilder().setCustomId(`appealdecide:void:${record._id}`).setLabel('Void infraction').setStyle(ButtonStyle.Primary)] : []),
            ...(record.caseNumber ? [new ButtonBuilder().setCustomId(`appealreview:${record._id}`).setLabel('Review').setStyle(ButtonStyle.Secondary)] : []),
            new ButtonBuilder().setCustomId(`appealdecide:ok:${record._id}`).setLabel('Ok').setStyle(ButtonStyle.Secondary)
        ));
    } else if (!decision) {
        components.push(new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`appealdecide:accept:${record._id}`).setLabel('Accept').setStyle(ButtonStyle.Success),
            new ButtonBuilder().setCustomId(`appealdecide:deny:${record._id}`).setLabel('Deny').setStyle(ButtonStyle.Danger),
            new ButtonBuilder().setCustomId(`appealdecide:block:${record._id}`).setLabel('Deny + Block').setStyle(ButtonStyle.Secondary)
        ));
    }
    return { flags: V2_FLAG, components, allowedMentions: { parse: [] } };
}

async function handleAppealDecision(interaction) {
    const [step, verdict, id] = interaction.customId.split(':');
    const perms = interaction.memberPermissions;
    if (!(perms?.has(PermissionFlagsBits.BanMembers) || perms?.has(PermissionFlagsBits.Administrator))) {
        return interaction.reply({ content: 'missing permission: **Ban Members**', ephemeral: true });
    }
    const record = await appealStore.get(id);
    if (!record || record.guildId !== interaction.guildId) return interaction.reply({ content: 'appeal not found.', ephemeral: true });
    const lapseVerdict = ['void', 'ok'].includes(verdict);
    const open = lapseVerdict ? record.status === 'lapsed' : record.status === 'pending';
    if (!open || appealsDeciding.has(id)) {
        const settled = !open && interaction.message ? await interaction.update(await settledAppeal(interaction.guild, record)).then(() => true).catch(() => false) : false;
        const said = record.status === 'lapsed' ? 'the punishment already ended, so the card was updated. pick again.' : `that appeal was already ${record.status}.`;
        if (settled) return interaction.followUp({ content: said, ephemeral: true }).catch(() => null);
        return interaction.reply({ content: !open ? said : 'appeal already being handled', ephemeral: true });
    }
    if (step === 'appealdecide' && !lapseVerdict) {
        const accepting = verdict === 'accept';
        const input = new TextInputBuilder().setCustomId('note').setLabel(accepting ? 'reason to share (optional)' : 'Note to the user (optional)').setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(500);
        const action = accepting ? 'appealaccept' : 'appealdeny';
        const title = accepting ? 'accept appeal' : verdict === 'block' ? 'Deny + Block' : 'Deny appeal';
        return interaction.showModal(new ModalBuilder().setCustomId(`${action}:${verdict}:${id}`).setTitle(title).addComponents(new ActionRowBuilder().addComponents(input)));
    }
    appealsDeciding.add(id);
    try {
        await interaction.deferUpdate();
        return await decideAppeal(interaction, record, step, verdict);
    } finally {
        appealsDeciding.delete(id);
    }
}

const appealsDeciding = new Set();

async function closeLapsedAppeal(interaction, record, verdict) {
    const guild = interaction.guild;
    const kind = APPEAL_KINDS[record.kind] ? record.kind : 'ban';
    const voiding = verdict === 'void';
    if (voiding && database && record.caseNumber) {
        await database.from('infractions').update({ status: 'voided', voided_by: interaction.user.id, voided_at: new Date().toISOString(), void_reason: 'appeal accepted after the punishment ended' }).eq('guild_id', guild.id).eq('case_number', record.caseNumber);
    }
    const status = voiding ? 'cleared' : 'closed';
    await appealStore.update(record._id, { status, decidedBy: interaction.user.id, decidedAt: new Date() });
    const [user, target] = await Promise.all([
        client.users.fetch(record.userId).catch(() => null),
        database && record.caseNumber ? getInfraction(guild.id, record.caseNumber) : null
    ]);
    let dmSent = false;
    if (voiding && user) {
        const text = `Your appeal to **${plainText(guild.name)}**: the ${kind === 'ban' ? 'ban' : 'mute'} had already ended, and the mods have cleared it from your record.`;
        dmSent = await user.send({ flags: V2_FLAG, components: [containerHeader(new ContainerBuilder(), text, guild.iconURL?.({ extension: 'png', size: 256 }) ?? okiteIcon())], allowedMentions: { parse: [] } }).then(() => true).catch(() => false);
    }
    const decision = voiding ? `infraction voided by ${interaction.user.username}${dmSent ? '' : ' / DM failed'}` : `closed by ${interaction.user.username} / infraction kept`;
    await interaction.editReply(renderAppeal({ record: { ...record, status }, user, target, decision })).catch(() => interaction.message?.edit(renderAppeal({ record: { ...record, status }, user, target, decision })).catch(err => console.error('appeal update error:', err.message)));
    logInBackground(guild, {
        title: `${kind} appeal ${voiding ? 'cleared after the punishment ended' : 'closed after the punishment ended'}${record.caseNumber ? `: infraction #${record.caseNumber}` : ''}`,
        kind: 'moderation',
        color: voiding ? COLORS.good : COLORS.muted,
        fields: [
            { name: 'user', value: user ? who(user) : `<@${record.userId}>`, inline: true },
            { name: 'moderator', value: who(interaction.user), inline: true },
            { name: 'infraction', value: voiding ? 'voided' : 'kept', inline: true }
        ]
    });
}

async function reviewAppealCase(interaction) {
    const perms = interaction.memberPermissions;
    if (!(perms?.has(PermissionFlagsBits.BanMembers) || perms?.has(PermissionFlagsBits.Administrator))) return interaction.reply({ content: 'missing permission: **Ban Members**', ephemeral: true });
    const record = await appealStore.get(interaction.customId.split(':')[1]);
    if (!record?.caseNumber || record.guildId !== interaction.guildId || !database) return interaction.reply({ content: 'there is no infraction to show for that appeal.', ephemeral: true });
    await interaction.deferReply({ ephemeral: true });
    const row = await getInfraction(interaction.guildId, record.caseNumber);
    return interaction.editReply(row ? await renderInfractionCard({ guild: interaction.guild, row }) : `infraction #${record.caseNumber} not found.`);
}

async function punishmentEnded(guild, record) {
    if (record.kind === 'ban') {
        const ban = await guild.bans.fetch({ user: record.userId, force: true }).catch(err => (err.code === 10026 ? null : undefined));
        return ban === null ? 'they were unbanned before anyone answered' : null;
    }
    const member = await guild.members.fetch(record.userId).catch(err => (err.code === 10007 ? null : undefined));
    if (member === undefined) return null;
    if (member && member.communicationDisabledUntilTimestamp > Date.now()) return null;
    if (!member && database && record.caseNumber) {
        const row = await getInfraction(guild.id, record.caseNumber);
        if (!row?.expires_at || new Date(row.expires_at).getTime() > Date.now()) return null;
    }
    return 'the mute ended before anyone answered';
}

async function sweepLapsedAppeals() {
    for (const record of await appealStore.pendingTimed()) {
        const guild = client.guilds.cache.get(record.guildId);
        if (!guild || !record.messageId) continue;
        const note = await punishmentEnded(guild, record).catch(() => null);
        if (!note) continue;
        const [user, target, channel] = await Promise.all([
            client.users.fetch(record.userId).catch(() => null),
            database && record.caseNumber ? getInfraction(guild.id, record.caseNumber) : null,
            guild.channels.fetch(record.channelId).catch(() => null)
        ]);
        const ended = target?.expires_at && new Date(target.expires_at).getTime() <= Date.now() ? new Date(target.expires_at) : new Date();
        const lapsed = { ...record, status: 'lapsed', lapsedAt: ended, lapseNote: note };
        await appealStore.update(record._id, { status: 'lapsed', lapsedAt: ended, lapseNote: note });
        await channel?.messages.edit(record.messageId, renderAppeal({ record: lapsed, user, target })).catch(err => console.error('lapsed appeal edit error:', err.message));
    }
}
setInterval(() => sweepLapsedAppeals().catch(err => console.error('lapsed appeal sweep error:', err.message)), 5 * 60 * 1000).unref();

async function settledAppeal(guild, record) {
    const [user, target] = await Promise.all([
        client.users.fetch(record.userId).catch(() => null),
        database && record.caseNumber ? getInfraction(guild.id, record.caseNumber) : null
    ]);
    if (record.status === 'lapsed') return renderAppeal({ record, user, target, decision: null });
    const by = record.decidedBy ? (await client.users.fetch(record.decidedBy).catch(() => null))?.username ?? record.decidedBy : null;
    const decision = `${record.status}${by ? ` by ${by}` : ''}`;
    return renderAppeal({ record, user, target, decision });
}

async function decideAppeal(interaction, record, step, verdict) {
    if (verdict === 'void' || verdict === 'ok') return closeLapsedAppeal(interaction, record, verdict);
    const kind = APPEAL_KINDS[record.kind] ? record.kind : 'ban';
    const accepting = verdict === 'accept';
    const blocking = verdict === 'block';
    const note = step === 'appealaccept' || step === 'appealdeny' ? (interaction.fields.getTextInputValue('note') || '').trim() : '';
    const guild = interaction.guild;
    const user = await client.users.fetch(record.userId).catch(() => null);
    if (accepting) {
        if (kind === 'ban') {
            const key = `${guild.id}:${record.userId}`;
            botUnbans.add(key);
            setTimeout(() => botUnbans.delete(key), 30000).unref();
            await guild.members.unban(record.userId, `appeal accepted by ${interaction.user.username}`).catch(err => { if (err.code !== 10026) throw err; });
            await endPunishments(guild.id, record.userId, 'ban');
        }
        if (kind === 'mute') {
            const member = await guild.members.fetch(record.userId).catch(() => null);
            if (member?.communicationDisabledUntilTimestamp > Date.now()) await member.timeout(null, `appeal accepted by ${interaction.user.username}`).catch(() => null);
            await endPunishments(guild.id, record.userId, 'mute');
        }
        if (database && record.caseNumber) {
            await database.from('infractions').update({ status: 'voided', voided_by: interaction.user.id, voided_at: new Date().toISOString(), void_reason: note || 'appeal accepted' }).eq('guild_id', guild.id).eq('case_number', record.caseNumber);
        }
    }
    if (blocking) {
        const { appeals } = await getExtras(guild.id);
        await setExtras(guild.id, { appealBlocked: [...new Set([...appeals.blocked, record.userId])] });
    }
    const status = accepting ? 'accepted' : 'denied';
    await appealStore.update(record._id, { status, decidedBy: interaction.user.id, decidedAt: new Date(), decisionNote: note || null });
    const target = database && record.caseNumber ? await getInfraction(guild.id, record.caseNumber) : null;
    const server = `**${plainText(guild.name)}**`;
    const dmText = [
        `Your appeal to ${server} was ${status}.`,
        ...(note ? ['Note from the mods:', quoteBlock(note), ''] : []),
        accepting ? APPEAL_KINDS[kind].lifted : blocking ? 'You can no longer appeal in this server.' : 'You can appeal again in 7 days.'
    ].join('\n');
    const container = containerHeader(new ContainerBuilder(), dmText, guild.iconURL?.({ extension: 'png', size: 256 }) ?? okiteIcon());
    const dmSent = user ? await user.send({ flags: V2_FLAG, components: [container], allowedMentions: { parse: [] } }).then(() => true).catch(() => false) : false;
    const decision = `${blocking ? 'denied and blocked' : status} by ${interaction.user.username}${dmSent ? '' : ' / DM failed'}`;
    await interaction.editReply(renderAppeal({ record: { ...record, status, decisionNote: note }, user, target, decision })).catch(err => console.error('appeal update error:', err.message));
    logInBackground(guild, {
        title: `${kind === 'warn' ? 'warning' : kind} appeal ${blocking ? 'denied and blocked' : status}${record.caseNumber ? `: infraction #${record.caseNumber}` : ''}`,
        kind: 'moderation',
        color: accepting ? COLORS.good : COLORS.danger,
        fields: [
            { name: 'user', value: user ? who(user) : `<@${record.userId}>`, inline: true },
            { name: 'moderator', value: who(interaction.user), inline: true },
            { name: 'DM', value: dmSent ? 'sent' : 'failed', inline: true },
            { name: 'note', value: note }
        ]
    });
}

const sameSetting = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function alreadySet(interaction, content) {
    interaction.keep = true;
    return interaction.reply({ content, ephemeral: true, allowedMentions: { parse: [] } });
}

const describeExtras = {
    watchdog: (c) => c.enabled
        ? `watchdog: **on** (${c.channels}ch / ${c.seconds}s / min ${c.minChars}ch → ${c.action === 'kick' ? 'kick' : c.action === 'softban' ? 'softban' : c.action === 'ban' ? `ban ${parseDuration(c.mute)?.permanent ? 'perm' : c.mute}` : `mute ${c.mute}`}; delete copies / pingmodrole: ${c.pingModRole ? 'on' : 'off'})`
        : 'watchdog: **off**',
    honeypot: (h) => h.enabled && h.channelId
        ? `honeypot: <#${h.channelId}> (${h.action === 'mute' ? 'mute 1d' : h.action === 'ban' ? 'ban' : 'softban 1d purge'}${h.action === 'softban' ? ` / rejoin invite: ${h.invite ? 'on' : 'off'}` : ''})`
        : (h.channelId ? `honeypot: **off** (<#${h.channelId}>)` : 'honeypot: **off**'),
    appeals: (a) => [
        a.enabled && a.channelId ? `appeals: **on** → <#${a.channelId}>` : 'appeals: **off**',
        a.custom ? 'questions (`{action}` becomes banned, muted, kicked or warned):' : 'questions (the defaults, worded for each action, until you add your own):',
        ...(a.custom ? a.questions : defaultQuestions('ban')).map((q, i) => `\`${i + 1}\` ${q.label}${q.hint ? ` / hint: ${q.hint}` : ''}`),
        ...(a.blocked.length ? [`blocked from appealing: ${a.blocked.length} user${a.blocked.length === 1 ? '' : 's'}`] : [])
    ].join('\n'),
    modRole: (id) => (id ? `mod role: <@&${id}>.` : 'mod role: **none**.')
};

const memoryStores = new Map();
const matchesFilter = (doc, filter) => Object.entries(filter).every(([key, want]) => {
    const have = doc[key];
    if (want && typeof want === 'object' && !Array.isArray(want) && !(want instanceof Date)) {
        return Object.entries(want).every(([op, value]) => {
            if (op === '$lte') return have <= value;
            if (op === '$gte') return have >= value;
            if (op === '$in') return value.includes(have);
            if (op === '$ne') return have !== value;
            return false;
        });
    }
    return have === want;
});

function docStore(Model, name) {
    const useDb = () => Boolean(process.env.MONGODB_URI);
    const mem = () => {
        if (!memoryStores.has(name)) memoryStores.set(name, new Map());
        return memoryStores.get(name);
    };
    const sortRows = (rows, sort) => {
        if (!sort) return rows;
        const [[key, dir]] = Object.entries(sort);
        return rows.sort((a, b) => (a[key] > b[key] ? 1 : a[key] < b[key] ? -1 : 0) * dir);
    };
    const store = {
        async create(data) {
            if (useDb()) return (await Model.create(data)).toObject();
            const now = new Date();
            const record = { ...data, _id: require('node:crypto').randomUUID(), createdAt: now, updatedAt: now };
            mem().set(String(record._id), record);
            return record;
        },
        async get(id) {
            if (useDb()) return Model.findById(id).lean().catch(() => null);
            return mem().get(String(id)) ?? null;
        },
        async find(filter, { sort, limit } = {}) {
            if (useDb()) {
                let query = Model.find(filter);
                if (sort) query = query.sort(sort);
                if (limit) query = query.limit(limit);
                return query.lean();
            }
            const rows = sortRows([...mem().values()].filter(d => matchesFilter(d, filter)), sort);
            return limit ? rows.slice(0, limit) : rows;
        },
        async findOne(filter, sort) {
            return (await store.find(filter, { sort, limit: 1 }))[0] ?? null;
        },
        async count(filter) {
            if (useDb()) return Model.countDocuments(filter);
            return [...mem().values()].filter(d => matchesFilter(d, filter)).length;
        },
        async update(id, patch) {
            if (useDb()) return Model.updateOne({ _id: id }, patch);
            const record = mem().get(String(id));
            if (record) Object.assign(record, patch, { updatedAt: new Date() });
        },
        async remove(id) {
            if (useDb()) return Model.deleteOne({ _id: id });
            mem().delete(String(id));
        }
    };
    return store;
}

const ticketStore = docStore(Ticket, 'tickets');
const noteStore = docStore(Note, 'notes');
const tempRoleStore = docStore(TempRole, 'temproles');
const departureStore = docStore(Departure, 'departures');

const MODMAIL_UPLOAD_BYTES = 10 * 1024 * 1024;
const modmailPrompted = new Map();
const modmailQuiet = new Map();
const plainCard = (content) => new ContainerBuilder().addTextDisplayComponents(textBlock(content));
const cardPayload = (content, rows = [], footer = null) => {
    const card = plainCard(content);
    if (footer) card.addSeparatorComponents(divider()).addTextDisplayComponents(textBlock(`-# ${footer}`));
    return { flags: V2_FLAG, components: [card, ...rows], allowedMentions: { parse: [] } };
};

const pictureEmojis = new Map();
let pictureEmojisLoaded = null;
const MAX_PICTURE_EMOJIS = 1500;
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
});
const crc32 = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
};
function roundPng(buf) {
    const image = decodePng(buf);
    if (!image) return buf;
    const { width, height, rgba } = image;
    const cx = width / 2, cy = height / 2, r = Math.min(cx, cy);
    for (let i = 0; i < width * height; i++) {
        const d = Math.hypot((i % width) + 0.5 - cx, Math.floor(i / width) + 0.5 - cy);
        rgba[i * 4 + 3] = Math.round(rgba[i * 4 + 3] * Math.min(1, Math.max(0, r - d + 0.5)));
    }
    return encodePng(width, height, rgba);
}

function avatarStrip(before, after) {
    const images = [decodePng(before), decodePng(after)];
    if (images.some(image => !image)) return null;
    const W = 800, H = 132, S = 128;
    const pixels = Buffer.alloc(W * H * 4);
    for (const [i, { width, height, rgba }] of images.entries()) {
        const ox = 228 + i * 216, oy = 2, r = S / 2;
        for (let y = 0; y < S; y++) {
            const y0 = y * height / S, y1 = (y + 1) * height / S;
            const sy0 = Math.floor(y0), sy1 = Math.min(height - 1, Math.floor(y1 - 1e-6));
            for (let x = 0; x < S; x++) {
                const mask = Math.min(1, Math.max(0, r - Math.hypot(x + 0.5 - r, y + 0.5 - r) + 0.5));
                if (mask <= 0) continue;
                const x0 = x * width / S, x1 = (x + 1) * width / S;
                const sx0 = Math.floor(x0), sx1 = Math.min(width - 1, Math.floor(x1 - 1e-6));
                let R = 0, G = 0, B = 0, A = 0, wSum = 0;
                for (let sy = sy0; sy <= sy1; sy++) {
                    const wy = Math.min(y1, sy + 1) - Math.max(y0, sy);
                    for (let sx = sx0; sx <= sx1; sx++) {
                        const w = wy * (Math.min(x1, sx + 1) - Math.max(x0, sx));
                        const p = 4 * (sy * width + sx);
                        const wa = w * rgba[p + 3];
                        R += rgba[p] * wa; G += rgba[p + 1] * wa; B += rgba[p + 2] * wa; A += wa;
                        wSum += w;
                    }
                }
                const dst = 4 * ((oy + y) * W + ox + x);
                if (A > 0) {
                    pixels[dst] = Math.round(R / A);
                    pixels[dst + 1] = Math.round(G / A);
                    pixels[dst + 2] = Math.round(B / A);
                    pixels[dst + 3] = Math.round((A / wSum) * mask);
                }
            }
        }
    }
    const seg = (px, py, ax, ay, bx, by) => {
        const dx = bx - ax, dy = by - ay;
        const t = Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
        return Math.hypot(px - ax - t * dx, py - ay - t * dy);
    };
    for (let y = 42; y <= 90; y++) for (let x = 372; x <= 428; x++) {
        const d = Math.min(seg(x, y, 376, 66, 421, 66), seg(x, y, 407, 51, 422, 66), seg(x, y, 407, 81, 422, 66));
        const alpha = Math.min(1, Math.max(0, 3.2 - d + 0.5));
        if (alpha > 0) {
            const p = 4 * (y * W + x);
            pixels[p] = 0xb5; pixels[p + 1] = 0xba; pixels[p + 2] = 0xc1;
            pixels[p + 3] = Math.round(255 * alpha);
        }
    }
    return encodePng(W, H, pixels);
}

function decodePng(buf) {
    if (buf.length < 33 || buf.readUInt32BE(0) !== 0x89504e47) return null;
    let at = 8, width = 0, height = 0, depth = 0, type = 0, interlace = 0, palette = null, alphas = null;
    const data = [];
    while (at + 8 <= buf.length) {
        const len = buf.readUInt32BE(at);
        const name = buf.toString('ascii', at + 4, at + 8);
        const body = buf.subarray(at + 8, at + 8 + len);
        if (name === 'IHDR') [width, height, depth, type, interlace] = [body.readUInt32BE(0), body.readUInt32BE(4), body[8], body[9], body[12]];
        else if (name === 'PLTE') palette = body;
        else if (name === 'tRNS') alphas = body;
        else if (name === 'IDAT') data.push(body);
        else if (name === 'IEND') break;
        at += 12 + len;
    }
    const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type];
    if (depth !== 8 || interlace || !channels || !width || !height || width > 1024 || height > 1024 || (type === 3 && !palette)) return null;
    const raw = zlib.inflateSync(Buffer.concat(data), { maxOutputLength: (width * channels + 1) * height });
    const stride = width * channels;
    const px = Buffer.alloc(stride * height);
    for (let y = 0; y < height; y++) {
        const filter = raw[y * (stride + 1)];
        const row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
        const out = y * stride;
        for (let x = 0; x < stride; x++) {
            const a = x >= channels ? px[out + x - channels] : 0;
            const b = y ? px[out - stride + x] : 0;
            const c = x >= channels && y ? px[out - stride + x - channels] : 0;
            let v = row[x];
            if (filter === 1) v += a;
            else if (filter === 2) v += b;
            else if (filter === 3) v += (a + b) >> 1;
            else if (filter === 4) {
                const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
                v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
            }
            px[out + x] = v & 0xff;
        }
    }
    const rgba = Buffer.alloc(width * height * 4);
    for (let i = 0; i < width * height; i++) {
        const s = i * channels, o = i * 4;
        let R, G, B, A = 255;
        if (type === 6) [R, G, B, A] = [px[s], px[s + 1], px[s + 2], px[s + 3]];
        else if (type === 2) [R, G, B] = [px[s], px[s + 1], px[s + 2]];
        else if (type === 4) [R, G, B, A] = [px[s], px[s], px[s], px[s + 1]];
        else if (type === 0) R = G = B = px[s];
        else [R, G, B, A] = [palette[px[s] * 3], palette[px[s] * 3 + 1], palette[px[s] * 3 + 2], alphas && px[s] < alphas.length ? alphas[px[s]] : 255];
        rgba[o] = R; rgba[o + 1] = G; rgba[o + 2] = B;
        rgba[o + 3] = A;
    }
    return { width, height, rgba };
}

function encodePng(width, height, rgba) {
    const lines = Buffer.alloc((width * 4 + 1) * height);
    for (let y = 0; y < height; y++) rgba.copy(lines, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
    const chunk = (name, body) => {
        const head = Buffer.alloc(8);
        head.writeUInt32BE(body.length, 0);
        head.write(name, 4, 'ascii');
        const tail = Buffer.alloc(4);
        tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])), 0);
        return Buffer.concat([head, body, tail]);
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8;
    ihdr[9] = 6;
    return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(lines)), chunk('IEND', Buffer.alloc(0))]);
}
function loadPictureEmojis() {
    pictureEmojisLoaded ??= client.application.emojis.fetch()
        .then(list => { for (const e of list.values()) if (/^(av|sv)_\d+_/.test(e.name)) pictureEmojis.set(e.name.split('_').slice(0, 2).join('_'), e); })
        .catch(err => { console.error('app emoji fetch error:', err.message); pictureEmojisLoaded = null; });
    return pictureEmojisLoaded;
}
async function pictureEmoji(kind, id, hash, url) {
    if (!client.application || !url) return '';
    await loadPictureEmojis();
    const key = `${kind}_${id}`;
    const name = `${key}_${String(hash || 'none').replace(/[^a-z0-9]/gi, '').slice(0, 7)}c`.slice(0, 32);
    const current = pictureEmojis.get(key);
    if (current?.name === name) {
        pictureEmojis.delete(key);
        pictureEmojis.set(key, current);
        return `<${current.animated ? 'a' : ''}:${current.name}:${current.id}>`;
    }
    try {
        const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
        if (!res.ok) throw new Error(`status ${res.status}`);
        const emoji = await client.application.emojis.create({ attachment: roundPng(Buffer.from(await res.arrayBuffer())), name });
        if (current) current.delete().catch(() => null);
        pictureEmojis.delete(key);
        pictureEmojis.set(key, emoji);
        while (pictureEmojis.size > MAX_PICTURE_EMOJIS) {
            const [oldKey, old] = pictureEmojis.entries().next().value;
            pictureEmojis.delete(oldKey);
            old.delete().catch(() => null);
        }
        return `<${emoji.animated ? 'a' : ''}:${emoji.name}:${emoji.id}>`;
    } catch (err) {
        console.error('picture emoji error:', err.message);
        return '';
    }
}
const userEmoji = (user) => (user ? pictureEmoji('av', user.id, user.avatar ?? 'default', user.displayAvatarURL?.({ extension: 'png', size: 128, forceStatic: true })) : '');
const guildEmoji = (guild) => pictureEmoji('sv', guild.id, guild.icon, guild.iconURL?.({ extension: 'png', size: 128 }));
const withPicture = async (picture, label) => `${(await picture) || ''}  ${label}`.trim();
const unix = (value) => Math.floor(new Date(value).getTime() / 1000);
const userName = (user, fallback) => plainText(user?.username ?? fallback ?? 'unknown');

function componentText(components = []) {
    const out = [];
    for (const c of components) {
        if (typeof c.content === 'string') out.push(c.content);
        if (Array.isArray(c.components)) out.push(componentText(c.components));
    }
    return out.filter(Boolean).join('\n');
}

async function userRecord(guild, userId) {
    const rows = database
        ? (await database.from('infractions').select('*').eq('guild_id', guild.id).eq('target_user_id', userId).order('created_at', { ascending: false }).limit(200)).data || []
        : [];
    const counted = rows.filter(r => r.status !== 'voided');
    const counts = {};
    for (const r of counted) {
        const type = INFRACTION_TYPES[r.action_type] || 'warn';
        counts[type] = (counts[type] || 0) + 1;
    }
    const [notes, tickets] = await Promise.all([
        noteStore.count({ guildId: guild.id, userId }).catch(() => 0),
        ticketStore.count({ guildId: guild.id, userId }).catch(() => 0)
    ]);
    return { rows, counts, total: counted.length, notes, tickets };
}

const countsText = (record) => (record.total ? `${record.total} (${Object.entries(record.counts).map(([type, n]) => `${type} ${n}`).join(' / ')})` : 'none');

function renderTicketHeader({ ticket, user, member, record }) {
    const facts = [
        `> user: <@${ticket.userId}> / ${userName(user, ticket.userId)} / \`${ticket.userId}\``,
        `> account: created <t:${Math.floor(snowflakeTime(ticket.userId) / 1000)}:R>`,
        `> member: ${member?.joinedTimestamp ? `joined <t:${Math.floor(member.joinedTimestamp / 1000)}:R>` : 'not in the server'}`,
        ...(record ? [`> infractions: ${countsText(record)}`, `> notes: ${record.notes} / earlier tickets: ${Math.max(0, record.tickets - 1)}`] : [])
    ].join('\n');
    const container = containerHeader(new ContainerBuilder(), `modmail \`#${ticket.number}\`\n${facts}`, user?.displayAvatarURL?.() || okiteIcon());
    const status = ticket.status === 'closed'
        ? `closed by <@${ticket.closedBy}> <t:${unix(ticket.closedAt ?? Date.now())}:R>`
        : ticket.claimedBy ? `claimed by <@${ticket.claimedBy}>` : 'open';
    const openedBy = ticket.openedBy && ticket.openedBy !== ticket.userId ? ` by <@${ticket.openedBy}>` : '';
    const reason = ticket.status === 'closed' && ticket.closeReason ? `\n> ${clip(ticket.closeReason.replace(/\s+/g, ' '), 300)}` : '';
    container.addSeparatorComponents(divider()).addTextDisplayComponents(textBlock(`-# opened <t:${unix(ticket.createdAt ?? Date.now())}:R>${openedBy} / ${status}${reason}`));
    const components = [container];
    if (ticket.status !== 'closed') {
        const row = new ActionRowBuilder();
        if (ticket.mode !== 'thread') {
            row.addComponents(
                new ButtonBuilder().setCustomId(`mmreply:${ticket._id}:1`).setLabel('Reply').setStyle(ButtonStyle.Primary),
                new ButtonBuilder().setCustomId(`mmreply:${ticket._id}:0`).setLabel('Reply as mod').setStyle(ButtonStyle.Secondary)
            );
        }
        row.addComponents(
            new ButtonBuilder().setCustomId(`mmclaim:${ticket._id}`).setLabel(ticket.claimedBy ? 'Unclaim' : 'Claim').setStyle(ButtonStyle.Secondary),
            new ButtonBuilder().setCustomId(`mmclose:${ticket._id}`).setLabel('Close').setStyle(ButtonStyle.Danger)
        );
        components.push(row);
    }
    return { flags: V2_FLAG, components, allowedMentions: { parse: [] } };
}

async function ticketThread(ticket) {
    if (!ticket?.threadId) return null;
    return client.channels.cache.get(ticket.threadId) ?? await client.channels.fetch(ticket.threadId).catch(() => null);
}

async function refreshTicketHeader(ticket) {
    const guild = client.guilds.cache.get(ticket.guildId);
    if (!guild || !ticket.headerId || !ticket.channelId) return;
    const channel = guild.channels.cache.get(ticket.channelId) ?? client.channels.cache.get(ticket.channelId) ?? await client.channels.fetch(ticket.channelId).catch(() => null);
    const message = channel && await channel.messages.fetch(ticket.headerId).catch(() => null);
    if (!message) return;
    const [user, member, record] = await Promise.all([
        client.users.fetch(ticket.userId).catch(() => null),
        guild.members.fetch(ticket.userId).catch(() => null),
        userRecord(guild, ticket.userId).catch(() => null)
    ]);
    await message.edit(renderTicketHeader({ ticket, user, member, record })).catch(err => console.error('ticket header edit error:', err.message));
}

async function modmailGuildsFor(user) {
    const out = [];
    for (const guild of client.guilds.cache.values()) {
        const settings = (await getExtras(guild.id)).modmail;
        if (!settings.enabled || !settings.channelId || settings.blocked.includes(user.id)) continue;
        const member = await guild.members.fetch(user.id).catch(() => null);
        if (member) out.push(guild);
    }
    return out;
}

const DEFAULT_PANEL_TITLE = 'Support Tickets';
const DEFAULT_PANEL_BODY = 'click below to open a private ticket with staff.';

function modmailPanelCard(settings = {}) {
    const title = settings.panelTitle || DEFAULT_PANEL_TITLE;
    const body = settings.panelBody || DEFAULT_PANEL_BODY;
    const container = new ContainerBuilder()
        .addTextDisplayComponents(textBlock(title))
        .addSeparatorComponents(divider())
        .addTextDisplayComponents(textBlock(body));
    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('mmpanel:open').setLabel('Create ticket').setStyle(ButtonStyle.Primary)
    );
    return { flags: V2_FLAG, components: [container, row], allowedMentions: { parse: [] } };
}

function modmailPanelCustomizeModal(settings = {}) {
    const titleInput = new TextInputBuilder()
        .setCustomId('mm_panel_title')
        .setLabel('Header (markdown ok; blank resets default)')
        .setStyle(TextInputStyle.Short)
        .setRequired(false)
        .setMaxLength(256)
        .setPlaceholder(DEFAULT_PANEL_TITLE);
    if (settings.panelTitle) titleInput.setValue(String(settings.panelTitle).slice(0, 256));
    const bodyInput = new TextInputBuilder()
        .setCustomId('mm_panel_body')
        .setLabel('Body (markdown ok; blank resets default)')
        .setStyle(TextInputStyle.Paragraph)
        .setRequired(false)
        .setMaxLength(1000)
        .setPlaceholder(DEFAULT_PANEL_BODY);
    if (settings.panelBody) bodyInput.setValue(String(settings.panelBody).slice(0, 1000));
    return new ModalBuilder()
        .setCustomId('mmpanel:custommodal')
        .setTitle('Customize Ticket Panel')
        .addComponents(
            new ActionRowBuilder().addComponents(titleInput),
            new ActionRowBuilder().addComponents(bodyInput)
        );
}

async function syncModmailPanel(guild, settings, { repost = false } = {}) {
    if (!settings?.panelChannelId) return null;
    const channel = guild.channels.cache.get(settings.panelChannelId) ?? await guild.channels.fetch(settings.panelChannelId).catch(() => null);
    if (!channel?.isTextBased?.() || typeof channel.send !== 'function') return null;
    const payload = modmailPanelCard(settings);
    if (settings.panelMessageId) {
        const msg = await channel.messages.fetch(settings.panelMessageId).catch(() => null);
        if (msg) {
            if (!repost) {
                await msg.edit(payload).catch(() => null);
                return msg;
            }
            suppressedDeletes.add(msg.id);
            await msg.delete().catch(() => null);
        }
    }
    const sent = await channel.send(payload).catch(() => null);
    if (sent) await setExtras(guild.id, { modmailPanelMessageId: sent.id });
    return sent;
}

async function openThreadTicket(guild, user, topic) {
    const extras = await getExtras(guild.id);
    const settings = extras.modmail;
    if (!settings.panelChannelId) return { error: 'ticket panel not configured' };
    if (settings.blocked.includes(user.id)) return { error: 'you are blocked from opening tickets' };
    const existing = await ticketStore.findOne({ guildId: guild.id, userId: user.id, status: 'open', mode: 'thread' });
    if (existing) {
        const thread = await ticketThread(existing);
        if (thread) return { ticket: existing, thread, existing: true };
        await ticketStore.update(existing._id, { status: 'closed', closedBy: client.user.id, closedAt: new Date(), closeReason: 'the ticket thread was deleted' });
    }
    const channel = guild.channels.cache.get(settings.panelChannelId) ?? await guild.channels.fetch(settings.panelChannelId).catch(() => null);
    if (!channel) return { error: 'the ticket panel channel is missing' };
    const number = (await ticketStore.count({ guildId: guild.id })) + 1;
    const ticket = await ticketStore.create({ guildId: guild.id, userId: user.id, mode: 'thread', number, openedBy: user.id, status: 'open', lastActivity: new Date() });
    const [member, record] = await Promise.all([guild.members.fetch(user.id).catch(() => null), userRecord(guild, user.id).catch(() => null)]);
    const header = renderTicketHeader({ ticket, user, member, record });
    const name = clip(`ticket-${number}-${user.username}`, 100);
    let thread = null;
    let headerMessage = null;
    try {
        thread = await channel.threads.create({ name, autoArchiveDuration: 10080, type: ChannelType.PrivateThread, invitable: false });
        await thread.members.add(user.id).catch(() => null);
        headerMessage = await thread.send(header);
    } catch (err) {
        console.error('thread ticket open error:', err.message);
        await ticketStore.remove(ticket._id);
        if (thread) await thread.delete().catch(() => null);
        return { error: 'failed to create private thread; requires `Create Private Threads`, `Send Messages in Threads`, `Manage Threads`' };
    }
    const patch = { channelId: thread.id, headerId: headerMessage?.id ?? null, threadId: thread.id };
    await ticketStore.update(ticket._id, patch);
    Object.assign(ticket, patch);
    const ping = settings.ping ? extras.modRoleId : null;
    if (ping) await thread.send({ content: `<@&${ping}>`, allowedMentions: { parse: [], roles: [ping] } }).catch(() => null);
    const openNote = topic?.trim() ? `${await withPicture(userEmoji(user), userName(user))}\n${clip(topic.trim(), 1900)}` : null;
    if (openNote) await thread.send(cardPayload(`-# ${openNote}`)).catch(() => null);
    if (settings.greeting) await thread.send(cardPayload(clip(settings.greeting, 1500))).catch(() => null);
    logInBackground(guild, {
        title: `modmail ticket opened: #${number}`,
        kind: 'general',
        color: COLORS.info,
        fields: [
            { name: 'user', value: who(user), inline: true },
            { name: 'mode', value: 'private thread', inline: true },
            { name: 'thread', value: `<#${thread.id}>`, inline: true }
        ]
    });
    return { ticket, thread };
}

async function openTicket(guild, user, openedBy) {
    const extras = await getExtras(guild.id);
    const settings = extras.modmail;
    const existing = await ticketStore.findOne({ guildId: guild.id, userId: user.id, status: 'open', mode: { $ne: 'thread' } });
    if (existing) {
        const thread = await ticketThread(existing);
        if (thread) return { ticket: existing, thread, existing: true };
        await ticketStore.update(existing._id, { status: 'closed', closedBy: client.user.id, closedAt: new Date(), closeReason: 'the ticket thread was deleted' });
    }
    const channel = settings.channelId && (guild.channels.cache.get(settings.channelId) ?? await guild.channels.fetch(settings.channelId).catch(() => null));
    if (!channel) return { error: 'the server\'s modmail channel is missing' };
    const number = (await ticketStore.count({ guildId: guild.id })) + 1;
    const ticket = await ticketStore.create({ guildId: guild.id, userId: user.id, number, openedBy, status: 'open', lastActivity: new Date() });
    const [member, record] = await Promise.all([guild.members.fetch(user.id).catch(() => null), userRecord(guild, user.id).catch(() => null)]);
    const header = renderTicketHeader({ ticket, user, member, record });
    const name = clip(`${user.username} #${number}`, 100);
    let thread = null;
    let headerMessage = null;
    try {
        if (channel.type === ChannelType.GuildForum) {
            thread = await channel.threads.create({ name, message: header });
            headerMessage = await thread.fetchStarterMessage().catch(() => null);
        } else {
            thread = await channel.threads.create({ name, autoArchiveDuration: 10080, type: ChannelType.PublicThread });
            headerMessage = await thread.send(header);
        }
    } catch (err) {
        console.error('modmail open error:', err.message);
        await ticketStore.remove(ticket._id);
        if (thread) await thread.delete().catch(() => null);
        else if (headerMessage) await headerMessage.delete().catch(() => null);
        return { error: 'failed to create ticket thread; requires `View Channel`, `Send Messages`, `Create Public Threads`' };
    }
    const patch = { channelId: headerMessage?.channelId ?? thread.id, headerId: headerMessage?.id ?? null, threadId: thread.id };
    await ticketStore.update(ticket._id, patch);
    Object.assign(ticket, patch);
    const ping = settings.ping ? extras.modRoleId : null;
    if (ping) await thread.send({ content: `<@&${ping}>`, allowedMentions: { parse: [], roles: [ping] } }).catch(() => null);
    logInBackground(guild, {
        title: `modmail ticket opened: #${number}`,
        kind: 'general',
        color: COLORS.info,
        fields: [
            { name: 'user', value: who(user), inline: true },
            { name: 'opened by', value: openedBy === user.id ? 'the user' : `<@${openedBy}>`, inline: true },
            { name: 'thread', value: `<#${thread.id}>`, inline: true }
        ]
    });
    return { ticket, thread };
}

const CARD_TEXT_LIMIT = 3600;
const CARD_SECTION_LIMIT = 8;
const ticketLocks = new Map();
function withTicketLock(id, fn) {
    const key = String(id);
    const run = (ticketLocks.get(key) ?? Promise.resolve()).then(fn, fn);
    ticketLocks.set(key, run.catch(() => null));
    return run;
}

const emptyRound = () => ({ user: [], mod: [], dmId: null, footer: null });
const fileList = (attachments) => [...(attachments?.values?.() ?? attachments ?? [])].filter(Boolean).slice(0, 10)
    .map(a => ({ url: a.url, name: a.name, size: a.size || 0, image: !!a.contentType?.startsWith('image/') }));

function cardSections(parts) {
    const sections = [];
    for (const part of parts) {
        const last = sections.at(-1);
        if (last && last.head === part.head && !(last.items.at(-1).files?.length)) last.items.push(part);
        else sections.push({ head: part.head, items: [part] });
    }
    return sections;
}

const cardFits = (parts) => {
    const sections = cardSections(parts);
    const length = sections.reduce((n, s) => n + s.head.length + s.items.reduce((m, p) => m + (p.text || '').length + 1, 0) + 8, 0);
    return length <= CARD_TEXT_LIMIT && sections.length <= CARD_SECTION_LIMIT;
};

async function renderCard(parts, footer = null) {
    const container = new ContainerBuilder();
    const uploads = [];
    for (const [i, section] of cardSections(parts).entries()) {
        if (i) container.addSeparatorComponents(divider());
        const text = section.items.map(p => p.text).filter(Boolean).join('\n');
        container.addTextDisplayComponents(textBlock(`-# ${section.head}`));
        if (text) container.addTextDisplayComponents(textBlock(clip(text, 3900)));
        const files = section.items.flatMap(p => p.files || []);
        if (!files.length) continue;
        const got = await downloadAttachments(new Map(files.map((f, k) => [String(k), { url: f.url, name: f.name, size: f.size, contentType: f.image ? 'image/png' : 'application/octet-stream' }])), MODMAIL_UPLOAD_BYTES);
        for (const u of got.uploads) u.name = `s${i}-${u.name}`;
        const images = [...got.uploads.filter(u => u.image).map(u => ({ url: `attachment://${u.name}`, alt: u.alt })), ...got.remote.filter(r => r.image).map(r => ({ url: r.url, alt: r.alt }))];
        if (images.length) container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(images.slice(0, 10).map(img => new MediaGalleryItemBuilder().setURL(img.url).setDescription(clip(img.alt || 'image', 1000)))));
        for (const u of got.uploads.filter(u => !u.image)) container.addFileComponents(new FileBuilder().setURL(`attachment://${u.name}`));
        const links = got.remote.filter(r => !r.image).map(r => r.url);
        if (links.length) container.addTextDisplayComponents(textBlock(links.map(l => `\`-\` ${l}`).join('\n')));
        uploads.push(...got.uploads);
    }
    if (footer) container.addSeparatorComponents(divider()).addTextDisplayComponents(textBlock(`-# ${footer}`));
    return { flags: V2_FLAG, components: [container], files: uploads.map(u => new AttachmentBuilder(u.buffer, { name: u.name })), allowedMentions: { parse: [] } };
}

async function addToThread(ticket, thread, part, { fresh = false } = {}) {
    const state = ticket.thread?.id ? ticket.thread : { id: null, parts: [] };
    const hasFiles = Boolean(part.files?.length);
    const canAppend = !fresh && !hasFiles && state.id && thread.lastMessageId === state.id && cardFits([...state.parts, part]);
    if (canAppend) {
        const parts = [...state.parts, part];
        const message = await thread.messages.fetch(state.id).catch(() => null);
        const edited = message && await message.edit(await renderCard(parts)).catch(() => null);
        if (edited) return { state: { id: state.id, parts }, message: edited };
    }
    const sent = await thread.send(await renderCard([part]));
    return { state: hasFiles ? { id: null, parts: [] } : { id: sent.id, parts: [part] }, message: sent };
}

async function dropDeadTicket(ticket) {
    await ticketStore.update(ticket._id, { status: 'closed', closedBy: client.user.id, closedAt: new Date(), closeReason: 'the ticket thread was deleted', round: null, thread: null });
}

async function userWrites(ticket, message) {
    return withTicketLock(ticket._id, async () => {
        const current = await ticketStore.get(ticket._id);
        if (!current || current.status !== 'open') return false;
        const thread = await ticketThread(current);
        const guildName = plainText(client.guilds.cache.get(current.guildId)?.name ?? 'the server');
        if (!thread) {
            await dropDeadTicket(current);
            await message.reply(`ticket with ${guildName} removed; send a message to reopen`).catch(() => null);
            return false;
        }
        const files = fileList(message.attachments);
        if (!message.content && !files.length) {
            await message.reply('only text and files can be passed on to the mods.').catch(() => null);
            return false;
        }
        const head = await withPicture(userEmoji(message.author), userName(message.author));
        const text = clip(message.content || '', 1900);
        const frozen = Boolean(current.round?.mod?.length);
        const round = frozen || !current.round ? emptyRound() : current.round;
        round.user.push({ head, text: [text, ...files.map(f => `\`[file: ${plainText(f.name)}]\``)].filter(Boolean).join('\n') });
        let placed;
        try {
            placed = await addToThread(current, thread, { head, text, files }, { fresh: frozen });
        } catch (err) {
            console.error('modmail relay error:', err.message);
            await message.reply('failed to forward to staff. retry shortly.').catch(() => null);
            return false;
        }
        await ticketStore.update(current._id, { round, thread: placed.state, lastActivity: new Date(), userMessages: (current.userMessages || 0) + 1 });
        return true;
    });
}

async function modWrites({ ticket, guild, mod, text, attachments, asServer, footer = null }) {
    return withTicketLock(ticket._id, async () => {
        const current = await ticketStore.get(ticket._id);
        if (!current || current.status !== 'open') return { error: 'that ticket is closed.' };
        const user = await client.users.fetch(current.userId).catch(() => null);
        if (!user) return { error: 'user not found.' };
        const files = fileList(attachments);
        const body = clip((text || '').trim(), 1900);
        if (!body && !files.length) return { error: 'write a message or attach a file.' };
        const serverHead = await withPicture(guildEmoji(guild), plainText(guild.name));
        const modHead = await withPicture(userEmoji(mod), userName(mod));
        const dmPart = { head: asServer ? serverHead : `${modHead} / ${plainText(guild.name)}`, text: body, files };

        let round = current.round ?? emptyRound();
        let replacing = round.dmId;
        if (!cardFits([...round.user, ...round.mod, dmPart])) {
            round = emptyRound();
            replacing = null;
        }
        round.mod.push(dmPart);
        if (footer) round.footer = footer;
        let sent = null;
        let promptId = current.promptId ?? null;
        if (current.pending) {
            if (!promptId) {
                const notice = await user.send(modmailNotice(current, guild)).catch(() => null);
                if (!notice) return { error: 'couldn\'t DM user. DMs closed or bot blocked.' };
                promptId = notice.id;
            }
        } else {
            sent = await user.send(await renderCard([...round.user, ...round.mod], round.footer)).catch(() => null);
            if (!sent) return { error: 'couldn\'t DM user. DMs closed or bot blocked.' };
            if (replacing) await sent.channel.messages.delete(replacing).catch(() => null);
            round.dmId = sent.id;
        }

        const thread = await ticketThread(current);
        let threadState = current.thread;
        if (thread) {
            const placed = await addToThread(current, thread, { head: asServer ? `${serverHead} / ${userName(mod)}` : modHead, text: body, files }).catch(err => { console.error('modmail thread error:', err.message); return null; });
            if (placed) {
                threadState = placed.state;
                const kept = [...(placed.message?.attachments?.values?.() ?? [])];
                if (files.length && kept.length) dmPart.files = kept.map(a => ({ url: a.url, name: a.name.replace(/^s\d+-\d+-/, ''), size: a.size, image: !!a.contentType?.startsWith('image/') }));
            }
        }
        const dmIds = sent ? [...(current.dmIds || []).filter(id => id !== replacing), sent.id].slice(-100) : current.dmIds || [];
        await ticketStore.update(current._id, { round, thread: threadState, dmIds, promptId, lastActivity: new Date(), modMessages: (current.modMessages || 0) + 1 });
        return { ok: true, user, pending: !!current.pending };
    });
}

function modmailNotice(ticket, guild) {
    return cardPayload(`you received a modmail from ${plainText(guild.name)}.`, [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`mmview:${ticket._id}`).setLabel('View').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId(`mmignore:${ticket._id}`).setLabel('Ignore').setStyle(ButtonStyle.Secondary)
    )], 'ignoring it closes the ticket.');
}

async function viewModmail(interaction, ticketId) {
    await interaction.deferUpdate();
    const result = await withTicketLock(ticketId, async () => {
        const current = await ticketStore.get(ticketId);
        if (!current || current.userId !== interaction.user.id || current.status !== 'open') return 'closed';
        if (!current.pending) return 'seen';
        const round = current.round ?? emptyRound();
        const sent = await interaction.user.send(await renderCard([...round.user, ...round.mod], round.footer)).catch(() => null);
        if (!sent) return 'failed';
        round.dmId = sent.id;
        await ticketStore.update(current._id, { pending: false, promptId: null, round, activeAt: new Date(), dmIds: [...(current.dmIds || []), sent.id].slice(-100) });
        const thread = await ticketThread(current);
        if (thread) await thread.send(cardPayload(`-# ${await withPicture(userEmoji(interaction.user), userName(interaction.user))} opened the modmail`)).catch(() => null);
        return 'shown';
    });
    if (result === 'shown' || result === 'seen') return interaction.message?.delete?.().catch(() => null);
    return interaction.editReply(cardPayload(result === 'closed' ? 'that ticket is already closed.' : 'failed to load ticket.', result === 'closed' ? [] : interaction.message.components));
}

async function ticketTranscript(thread, ticket, user, guild) {
    const messages = [];
    let before;
    for (let i = 0; i < 5; i++) {
        const batch = await thread.messages.fetch({ limit: 100, ...(before ? { before } : {}) }).catch(() => null);
        if (!batch?.size) break;
        messages.push(...batch.values());
        before = batch.last().id;
        if (batch.size < 100) break;
    }
    const zone = await getTimezone(guild.id).catch(() => undefined);
    const lines = [];
    for (const m of messages.reverse()) {
        const at = `[${fmtDate(m.createdAt.toISOString(), zone)} ${clockText(m.createdAt, zone)}]`;
        const files = [...m.attachments.values()].map(a => `[file: ${a.name.replace(/^s\d+-\d+-/, '')}]`).join(' ');
        const text = [m.content, componentText(m.components)].filter(Boolean).join('\n').replace(/<a?:\w+:\d+>\s*/g, '');
        if (m.author?.id !== client.user.id) {
            lines.push(`${at} ${m.author?.username ?? 'unknown'}: ${[text, files].filter(Boolean).join(' ')}`);
            continue;
        }
        let entry = null;
        for (const line of text.split('\n')) {
            if (line.startsWith('-# ')) {
                if (entry) lines.push(entry.body.length ? `${at} ${entry.head}: ${entry.body.join('\n')}` : `${at} ${entry.head}`);
                entry = { head: line.slice(3).trim(), body: [] };
            } else if (entry) entry.body.push(line);
            else entry = { head: 'okite', body: [line] };
        }
        if (entry) lines.push(entry.body.length ? `${at} ${entry.head}: ${entry.body.join('\n')}` : `${at} ${entry.head}`);
        if (files) lines.push(`${at} ${files}`);
    }
    return { name: `modmail-${ticket.number}-${user?.username ?? ticket.userId}.txt`, content: lines.join('\n') || '(no messages)' };
}

async function closeTicket({ ticket, guild, by, reason, silent, byMember = false }) {
    return withTicketLock(ticket._id, async () => {
        const current = await ticketStore.get(ticket._id) ?? ticket;
        if (current.status !== 'open') return 'closed';
        const patch = { status: 'closed', closedBy: by.id, closedAt: new Date(), closeReason: reason || null, round: null, thread: null };
        await ticketStore.update(current._id, patch);
        Object.assign(current, patch);
        const settings = (await getExtras(guild.id)).modmail;
        const user = await client.users.fetch(current.userId).catch(() => null);
        let dm = 'skipped';
        if (!silent && !byMember && current.mode !== 'thread' && user) {
            const note = [
                `your ticket with ${plainText(guild.name)} was closed.`,
                ...(reason ? [quoteBlock(clip(reason, 900))] : []),
                ...(settings.closeMessage ? ['', clip(settings.closeMessage, 1500)] : [])
            ].join('\n');
            dm = await user.send(cardPayload(note, [], 'text okite again anytime to open a new one.')).then(() => 'sent').catch(() => 'failed');
        }
        await refreshTicketHeader(current);
        const thread = await ticketThread(current);
        const file = thread ? await ticketTranscript(thread, current, user, guild).catch(() => null) : null;
        if (thread) {
            const closeExtra = current.mode === 'thread' && settings.closeMessage ? `\n\n${clip(settings.closeMessage, 1500)}` : null;
            const dmLine = current.mode === 'thread' ? null : byMember ? null : dm === 'failed' ? 'DM failed (close note not sent).' : dm === 'skipped' ? 'closed silently; no DM.' : null;
            await thread.send(cardPayload(`-# ${await withPicture(userEmoji(by), userName(by))} closed the ticket${reason ? `\n${quoteBlock(clip(reason, 900))}` : ''}${closeExtra || ''}`, [], dmLine)).catch(() => null);
            await thread.setLocked(true).catch(() => null);
            await thread.setArchived(true).catch(() => null);
        }
        logInBackground(guild, {
            title: `modmail ticket closed: #${current.number}`,
            kind: 'general',
            color: COLORS.muted,
            fields: [
                { name: 'user', value: user ? who(user) : `<@${current.userId}>`, inline: true },
                { name: 'closed by', value: byMember ? `${who(by)} (the user)` : who(by), inline: true },
                { name: 'messages', value: `${current.userMessages || 0} from them / ${current.modMessages || 0} from mods`, inline: true },
                { name: 'reason', value: reason || '' },
                { name: 'DM', value: byMember ? '' : dm === 'sent' ? 'sent' : dm === 'failed' ? 'failed' : 'silent' }
            ],
            ...(file ? { file } : {})
        });
        return dm;
    });
}

async function ticketFromThread(channelId) {
    return ticketStore.findOne({ threadId: channelId, status: 'open' });
}

async function openTickets(userId) {
    const open = (await ticketStore.find({ userId, status: 'open', mode: { $ne: 'thread' } })).filter(t => client.guilds.cache.has(t.guildId));
    const at = (t) => new Date(t.activeAt ?? t.createdAt ?? 0).getTime();
    return open.sort((x, y) => at(y) - at(x));
}

const guildLabel = (id) => clip(client.guilds.cache.get(id)?.name ?? 'unknown server', 100);
const cancelButton = () => new ButtonBuilder().setCustomId('mmcancel').setLabel('Cancel').setStyle(ButtonStyle.Secondary);

async function openPrompt(user) {
    const open = await openTickets(user.id);
    const guilds = (await modmailGuildsFor(user)).filter(g => !open.some(t => t.guildId === g.id));
    if (!guilds.length) return null;
    const explain = '> once it\'s open, everything you send here is routed to the mods, and their replies show up here. type **close** to close the ticket.';
    if (guilds.length === 1) {
        return cardPayload(`open a remote-ticket with ${plainText(guilds[0].name)}?\n${explain}`, [new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`mmopen:${guilds[0].id}`).setLabel('Open ticket').setStyle(ButtonStyle.Primary),
            cancelButton()
        )]);
    }
    const menu = new StringSelectMenuBuilder().setCustomId('mmopenpick').setPlaceholder('pick the server')
        .addOptions(guilds.slice(0, 25).map(g => ({ label: clip(g.name, 100), value: g.id })));
    return cardPayload(`open a remote-ticket?\n${explain}`, [new ActionRowBuilder().addComponents(menu), new ActionRowBuilder().addComponents(cancelButton())]);
}

function closePrompt(open) {
    if (open.length === 1) {
        return cardPayload(`close your ticket with ${plainText(guildLabel(open[0].guildId))}?`, [new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`mmcloseyes:${open[0]._id}`).setLabel('Close').setStyle(ButtonStyle.Danger),
            new ButtonBuilder().setCustomId('mmcancel').setLabel('Keep open').setStyle(ButtonStyle.Secondary)
        )]);
    }
    const menu = new StringSelectMenuBuilder().setCustomId('mmcloseask').setPlaceholder('pick the ticket to close')
        .addOptions(open.slice(0, 25).map(t => ({ label: guildLabel(t.guildId), value: String(t._id), description: `ticket #${t.number}` })));
    return cardPayload('which ticket do you want to close?', [new ActionRowBuilder().addComponents(menu), new ActionRowBuilder().addComponents(cancelButton())]);
}

function switchPrompt(open) {
    const menu = new StringSelectMenuBuilder().setCustomId('mmswitch').setPlaceholder('pick the server')
        .addOptions(open.slice(0, 25).map((t, i) => ({ label: guildLabel(t.guildId), value: String(t._id), description: i === 0 ? 'talking to them now' : `ticket #${t.number}` })));
    return cardPayload(`you're talking to ${plainText(guildLabel(open[0].guildId))}. switch to:`, [new ActionRowBuilder().addComponents(menu), new ActionRowBuilder().addComponents(cancelButton())]);
}

async function handleModmailDm(message) {
    const userId = message.author.id;
    const open = await openTickets(userId);
    const typed = message.content.trim().toLowerCase();
    if (open.length && /^\/?close$/.test(typed)) return message.reply(closePrompt(open)).catch(() => null);
    if (open.length) {
        const ref = message.reference?.messageId;
        const target = (ref && open.find(t => !t.pending && (t.dmIds || []).includes(ref))) || open.find(t => !t.pending);
        if (target) return userWrites(target, message);
        const waiting = open[0];
        const guild = client.guilds.cache.get(waiting.guildId);
        const notice = guild && await message.reply(modmailNotice(waiting, guild)).catch(() => null);
        if (!notice) return null;
        if (waiting.promptId) await message.channel.messages.delete(waiting.promptId).catch(() => null);
        return ticketStore.update(waiting._id, { promptId: notice.id });
    }
    if (Date.now() - (modmailPrompted.get(userId) ?? 0) < 2 * 60e3) return null;
    const prompt = await openPrompt(message.author);
    if (!prompt) {
        if (Date.now() - (modmailQuiet.get(userId) ?? 0) < 10 * 60e3) return null;
        modmailQuiet.set(userId, Date.now());
        return message.reply('none of the servers you share with okite take modmail, so this message went nowhere.').catch(() => null);
    }
    modmailPrompted.set(userId, Date.now());
    return message.reply(prompt).catch(() => null);
}

async function startMemberTicket(interaction, guildId) {
    const guild = client.guilds.cache.get(guildId);
    if (!guild) return interaction.update(cardPayload('okite is no longer in that server.'));
    const settings = (await getExtras(guild.id)).modmail;
    const member = await guild.members.fetch(interaction.user.id).catch(() => null);
    if (!settings.enabled || !settings.channelId || settings.blocked.includes(interaction.user.id) || !member) {
        return interaction.update(cardPayload(`${plainText(guild.name)}: tickets unavailable`));
    }
    await interaction.update(cardPayload('opening…'));
    const opened = await openTicket(guild, interaction.user, interaction.user.id);
    if (opened.error) return interaction.editReply(cardPayload(`failed to open ticket: ${opened.error}.`));
    await ticketStore.update(opened.ticket._id, { activeAt: new Date() });
    modmailPrompted.delete(interaction.user.id);
    const greeting = settings.greeting ? `\n${quoteBlock(clip(settings.greeting, 1500))}` : '';
    const others = (await openTickets(interaction.user.id)).length > 1 ? ' use /modmail switch to talk to another server.' : '';
    return interaction.editReply(cardPayload(`remote-ticket open with ${plainText(guild.name)}. type your message here, and the mods' replies will show up in this DM.${greeting}`, [], `type **close** to end it.${others}`));
}

async function runDmModmail(interaction) {
    const sub = interaction.options.getSubcommand();
    const open = await openTickets(interaction.user.id);
    if (sub === 'open') {
        const prompt = await openPrompt(interaction.user);
        if (!prompt) return interaction.reply({ ...cardPayload(open.length ? 'you already have a ticket open with every server you share with okite that takes modmail.' : 'none of the servers you share with okite take modmail.'), flags: V2_FLAG | MessageFlags.Ephemeral });
        return interaction.reply({ ...prompt, flags: V2_FLAG | MessageFlags.Ephemeral });
    }
    if (!open.length) return interaction.reply({ ...cardPayload('no open tickets. use `/modmail open` to start one.'), flags: V2_FLAG | MessageFlags.Ephemeral });
    if (sub === 'close') return interaction.reply({ ...closePrompt(open), flags: V2_FLAG | MessageFlags.Ephemeral });
    if (open.length < 2) return interaction.reply({ ...cardPayload(`you only have one open ticket, with ${plainText(guildLabel(open[0].guildId))}.`), flags: V2_FLAG | MessageFlags.Ephemeral });
    return interaction.reply({ ...switchPrompt(open), flags: V2_FLAG | MessageFlags.Ephemeral });
}

function modmailReplyModal(ticketId, asServer) {
    return new ModalBuilder().setCustomId(`mmreplymodal:${ticketId}:${asServer ? 1 : 0}`).setTitle(asServer ? 'Reply' : 'Reply as mod')
        .addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('text').setLabel('Message').setStyle(TextInputStyle.Paragraph).setMaxLength(1900).setRequired(true)));
}

async function handleModmailComponent(interaction) {
    const [step, a, b] = interaction.customId.split(':');

    if (step === 'mmpanel') {
        if (!interaction.guild) return interaction.reply({ content: 'this only works in a server.', ephemeral: true });
        const settings = (await getExtras(interaction.guild.id)).modmail;
        if (a === 'edit' || a === 'custommodal') {
            const perms = interaction.memberPermissions;
            if (!perms?.has(PermissionFlagsBits.ManageChannels) && !perms?.has(PermissionFlagsBits.Administrator) && interaction.user.id !== interaction.guild.ownerId) {
                return interaction.reply({ content: 'missing permission: **Manage Channels**', ephemeral: true });
            }
            if (a === 'edit') return interaction.showModal(modmailPanelCustomizeModal(settings));
            const rawTitle = interaction.fields.getTextInputValue('mm_panel_title')?.trim() || '';
            const rawBody = interaction.fields.getTextInputValue('mm_panel_body')?.trim() || '';
            await setExtras(interaction.guild.id, {
                modmailPanelTitle: rawTitle || null,
                modmailPanelBody: rawBody || null
            });
            const now = (await getExtras(interaction.guild.id)).modmail;
            if (now.panelChannelId) await syncModmailPanel(interaction.guild, now, { repost: true }).catch(() => null);
            return interaction.reply({ content: (!rawTitle && !rawBody) ? 'ticket panel reset to defaults.' : 'ticket panel updated.', ephemeral: true });
        }
        if (settings.blocked.includes(interaction.user.id)) return interaction.reply({ content: 'you are blocked from opening tickets here.', ephemeral: true });
        if (a === 'open') {
            const existing = await ticketStore.findOne({ guildId: interaction.guild.id, userId: interaction.user.id, status: 'open', mode: 'thread' });
            if (existing) {
                const thread = await ticketThread(existing);
                if (thread) return interaction.reply({ content: `you already have an open ticket: <#${thread.id}>`, ephemeral: true });
                await ticketStore.update(existing._id, { status: 'closed', closedBy: client.user.id, closedAt: new Date(), closeReason: 'the ticket thread was deleted' });
            }
            return interaction.showModal(new ModalBuilder().setCustomId('mmpanel:modal').setTitle('Open Ticket').addComponents(
                new ActionRowBuilder().addComponents(
                    new TextInputBuilder().setCustomId('topic').setLabel('How can staff help?').setStyle(TextInputStyle.Paragraph).setMaxLength(1000).setRequired(true)
                )
            ));
        }
        if (a === 'modal') {
            await interaction.deferReply({ ephemeral: true });
            const topic = interaction.fields.getTextInputValue('topic')?.trim() || '';
            const opened = await openThreadTicket(interaction.guild, interaction.user, topic);
            if (opened.error) return interaction.editReply(`failed to open ticket: ${opened.error}.`);
            if (opened.existing) return interaction.editReply(`you already have an open ticket: <#${opened.thread.id}>`);
            return interaction.editReply(`ticket opened: <#${opened.thread.id}>`);
        }
        return null;
    }

    if (['mmopen', 'mmopenpick', 'mmcancel', 'mmcloseask', 'mmcloseyes', 'mmswitch', 'mmview', 'mmignore'].includes(step)) {
        if (step === 'mmcancel') return interaction.update(cardPayload('okay, nothing changed.'));
        if (step === 'mmview') return viewModmail(interaction, a);
        if (step === 'mmopen' || step === 'mmopenpick') return startMemberTicket(interaction, step === 'mmopen' ? a : interaction.values[0]);
        const ticket = await ticketStore.get(['mmcloseyes', 'mmignore'].includes(step) ? a : interaction.values[0]);
        if (!ticket || ticket.userId !== interaction.user.id || ticket.status !== 'open') return interaction.update(cardPayload('that ticket is already closed.'));
        const name = plainText(guildLabel(ticket.guildId));
        if (step === 'mmcloseask') return interaction.update(closePrompt([ticket]));
        if (step === 'mmswitch') {
            await ticketStore.update(ticket._id, { activeAt: new Date() });
            return interaction.update(cardPayload(`routed to ${name} until switched`));
        }
        const guild = client.guilds.cache.get(ticket.guildId);
        await interaction.update(cardPayload('closing…'));
        if (guild) await closeTicket({ ticket, guild, by: interaction.user, reason: step === 'mmignore' ? 'ignored the modmail' : null, silent: true, byMember: true });
        if (step === 'mmignore') return interaction.editReply(cardPayload(`ignored. the modmail from ${name} is closed.`));
        const left = await openTickets(interaction.user.id);
        return interaction.editReply(cardPayload(`you closed your ticket with ${name}.`, [], left.length ? `you're now talking to ${plainText(guildLabel(left[0].guildId))}.` : 'text okite again anytime to open a new one.'));
    }

    if (!interaction.guild) return interaction.reply({ content: 'this only works in a server.', ephemeral: true });
    const perms = interaction.memberPermissions;
    const isModCaller = Boolean(perms?.has(PermissionFlagsBits.ManageMessages) || perms?.has(PermissionFlagsBits.Administrator));
    const ticket = await ticketStore.get(a);
    if (!ticket || ticket.guildId !== interaction.guildId) return interaction.reply({ content: 'that ticket no longer exists.', ephemeral: true });
    if (ticket.status !== 'open') return interaction.reply({ content: 'that ticket is already closed.', ephemeral: true });
    const ownerClosingThread = ticket.mode === 'thread' && ticket.userId === interaction.user.id && (step === 'mmclose' || step === 'mmclosemodal');
    if (!isModCaller && !ownerClosingThread) {
        return interaction.reply({ content: 'missing permission: **Manage Messages**', ephemeral: true });
    }

    if (step === 'mmreply' || step === 'mmreplymodal') {
        if (ticket.mode === 'thread') return interaction.reply({ content: 'reply directly inside this thread.', ephemeral: true });
    }
    if (step === 'mmreply') return interaction.showModal(modmailReplyModal(ticket._id, b === '1'));
    if (step === 'mmreplymodal') {
        await interaction.deferReply({ ephemeral: true });
        const result = await modWrites({ ticket, guild: interaction.guild, mod: interaction.user, text: interaction.fields.getTextInputValue('text'), attachments: [], asServer: b === '1' });
        return interaction.editReply(result.error || 'sent.');
    }
    if (step === 'mmclaim') {
        const claimedBy = ticket.claimedBy ? null : interaction.user.id;
        await ticketStore.update(ticket._id, { claimedBy, thread: { id: null, parts: [] } });
        ticket.claimedBy = claimedBy;
        await interaction.deferUpdate();
        await refreshTicketHeader(ticket);
        const thread = await ticketThread(ticket);
        if (thread) await thread.send(cardPayload(`-# ${await withPicture(userEmoji(interaction.user), userName(interaction.user))} ${claimedBy ? 'claimed' : 'unclaimed'} the ticket`)).catch(() => null);
        return null;
    }
    if (step === 'mmclose') {
        const rows = [
            new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('reason').setLabel('Reason (optional)').setStyle(TextInputStyle.Paragraph).setMaxLength(900).setRequired(false))
        ];
        if (ticket.mode !== 'thread') {
            rows.push(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('silent').setLabel('Close silently? type yes to skip the DM').setStyle(TextInputStyle.Short).setMaxLength(3).setRequired(false)));
        }
        return interaction.showModal(new ModalBuilder().setCustomId(`mmclosemodal:${ticket._id}`).setTitle('Close ticket').addComponents(...rows));
    }
    if (step === 'mmclosemodal') {
        await interaction.deferReply({ ephemeral: true });
        const reason = interaction.fields.getTextInputValue('reason')?.trim() || null;
        const silent = ticket.mode === 'thread' ? true : /^y/i.test(interaction.fields.getTextInputValue('silent') || '');
        const dm = await closeTicket({ ticket, guild: interaction.guild, by: interaction.user, reason, silent, byMember: ticket.mode === 'thread' && !isModCaller });
        return interaction.editReply(`closed.${dm === 'failed' ? ' DM failed (close note not sent).' : ''}`);
    }
    return null;
}

const describeModmail = (m) => [
    m.enabled && m.channelId ? `modmail: **on** → <#${m.channelId}>` : 'modmail: **off**',
    ...(m.panelChannelId ? [`\`-\` ticket panel: <#${m.panelChannelId}>`] : []),
    ...(m.enabled && m.channelId ? [
        `\`-\` replies go out ${m.asServer ? 'as the server' : 'with the mod\'s name'} by default`,
        `\`-\` new tickets ${m.ping ? 'ping the mod role (see `modrole`)' : 'do not ping anyone'}`,
        `\`-\` greeting: ${m.greeting ? `\n${quoteBlock(clip(m.greeting, 500))}` : 'none'}`,
        `\`-\` close message: ${m.closeMessage ? `\n${quoteBlock(clip(m.closeMessage, 500))}` : 'none'}`,
        `\`-\` blocked: ${m.blocked.length ? m.blocked.slice(0, 20).map(id => `<@${id}>`).join(', ') : 'nobody'}`
    ] : [])
].join('\n');

async function runModmailCommand(interaction, { isMod, isManager }) {
    const { options, guild } = interaction;
    const sub = options.getSubcommand();
    const settings = (await getExtras(guild.id)).modmail;
    const managerOnly = ['setup', 'off', 'panel', 'greeting', 'closing', 'block', 'unblock'];
    if (managerOnly.includes(sub) && !isManager) return interaction.reply({ content: 'missing permission: **Manage Channels**', ephemeral: true });
    if (!isMod) return interaction.reply({ content: 'missing permission: **Manage Messages**', ephemeral: true });

    if (sub === 'settings') return interaction.reply({ content: describeModmail(settings), ephemeral: true, allowedMentions: { parse: [] } });

    if (sub === 'panel') {
        const channel = options.getChannel('channel');
        const customize = options.getBoolean('customize') ?? false;
        const off = options.getBoolean('off') ?? false;
        if (customize) {
            if (typeof interaction.showModal === 'function') return interaction.showModal(modmailPanelCustomizeModal(settings));
            const row = new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('mmpanel:edit').setLabel('Customize Ticket Panel').setStyle(ButtonStyle.Primary));
            return interaction.reply({ content: 'click below to edit the ticket panel header and text:', components: [row], ephemeral: true });
        }
        if (off) {
            if (settings.panelChannelId && settings.panelMessageId) {
                const oldCh = guild.channels.cache.get(settings.panelChannelId) ?? await guild.channels.fetch(settings.panelChannelId).catch(() => null);
                if (oldCh?.messages) {
                    suppressedDeletes.add(settings.panelMessageId);
                    await oldCh.messages.delete(settings.panelMessageId).catch(() => null);
                }
            }
            await setExtras(guild.id, { modmailPanelChannelId: null, modmailPanelMessageId: null });
            return interaction.reply({ content: 'ticket panel removed.', ephemeral: true });
        }
        const targetChannel = channel ?? (settings.panelChannelId ? (guild.channels.cache.get(settings.panelChannelId) ?? await guild.channels.fetch(settings.panelChannelId).catch(() => null)) : null);
        if (!targetChannel || targetChannel.type !== ChannelType.GuildText) {
            return interaction.reply({ content: 'pick a text channel for the ticket panel (`/modmail panel channel:#ticket`).', ephemeral: true });
        }
        const need = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.CreatePrivateThreads, PermissionFlagsBits.SendMessagesInThreads, PermissionFlagsBits.ManageThreads];
        const missing = targetChannel.permissionsFor(guild.members.me)?.missing(need) ?? need;
        if (missing.length) return interaction.reply({ content: `okite is missing ${missing.map(p => String(p).replace(/([a-z])([A-Z])/g, '$1 $2')).join(', ')} in <#${targetChannel.id}>.`, ephemeral: true });
        if (settings.panelChannelId && settings.panelMessageId && settings.panelChannelId !== targetChannel.id) {
            const oldCh = guild.channels.cache.get(settings.panelChannelId) ?? await guild.channels.fetch(settings.panelChannelId).catch(() => null);
            if (oldCh?.messages) {
                suppressedDeletes.add(settings.panelMessageId);
                await oldCh.messages.delete(settings.panelMessageId).catch(() => null);
            }
        }
        await setExtras(guild.id, {
            modmailPanelChannelId: targetChannel.id,
            ...(settings.panelChannelId !== targetChannel.id ? { modmailPanelMessageId: null } : {})
        });
        const now = (await getExtras(guild.id)).modmail;
        const sent = await syncModmailPanel(guild, now, { repost: true });
        if (!sent) return interaction.reply({ content: `failed to post ticket panel in <#${targetChannel.id}>.`, ephemeral: true });
        return interaction.reply({ content: `ticket panel posted in <#${targetChannel.id}>.`, ephemeral: true });
    }

    if (managerOnly.includes(sub)) {
        const update = {};
        if (sub === 'setup') {
            const channel = options.getChannel('channel');
            const okType = channel && (channel.type === ChannelType.GuildText || channel.type === ChannelType.GuildForum);
            if (!okType) return interaction.reply({ content: 'modmail needs a text or forum channel. a private mod-only one works best.', ephemeral: true });
            const need = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.SendMessagesInThreads, PermissionFlagsBits.CreatePublicThreads, PermissionFlagsBits.ManageThreads];
            const missing = channel.permissionsFor(guild.members.me)?.missing(need) ?? need;
            if (missing.length) return interaction.reply({ content: `okite is missing ${missing.map(p => String(p).replace(/([a-z])([A-Z])/g, '$1 $2')).join(', ')} in <#${channel.id}>.`, ephemeral: true });
            update.modmailEnabled = true;
            update.modmailChannelId = channel.id;
            const asServer = options.getBoolean('as_server');
            const ping = options.getBoolean('ping');
            if (asServer !== null && asServer !== undefined) update.modmailAsServer = asServer;
            if (ping !== null && ping !== undefined) update.modmailPing = ping;
        } else if (sub === 'off') {
            update.modmailEnabled = false;
        } else if (sub === 'greeting' || sub === 'closing') {
            const text = (options.getString('text') || '').trim();
            const value = !text || /^(reset|none|off)$/i.test(text) ? null : clip(text, 1500);
            update[sub === 'greeting' ? 'modmailGreeting' : 'modmailCloseMessage'] = value;
        } else {
            const user = options.getUser('user');
            if (!user) return interaction.reply({ content: 'pick a user.', ephemeral: true });
            const list = new Set(settings.blocked);
            if (sub === 'block') list.add(user.id);
            else list.delete(user.id);
            update.modmailBlocked = [...list];
            if (sub === 'block') {
                const opens = await ticketStore.find({ guildId: guild.id, userId: user.id, status: 'open' });
                for (const open of opens) await closeTicket({ ticket: open, guild, by: interaction.user, reason: 'blocked from modmail', silent: true });
            }
        }
        await setExtras(guild.id, update);
        const now = (await getExtras(guild.id)).modmail;
        if (sameSetting(settings, now)) return alreadySet(interaction, `already set. ${describeModmail(now)}`);
        logInBackground(guild, {
            title: 'modmail changed',
            kind: 'server',
            fields: [
                { name: 'moderator', value: who(interaction.user), inline: true },
                { name: 'change', value: sub, inline: true },
                { name: 'now', value: now.enabled && now.channelId ? `on / <#${now.channelId}>` : 'off', inline: true }
            ]
        });
        return interaction.reply({ content: describeModmail(now), ephemeral: true, allowedMentions: { parse: [] } });
    }

    const files = RELAY_FILE_SLOTS.map(n => options.getAttachment?.(n)).filter(Boolean);
    const asServerOption = options.getBoolean('as_server');
    const asServer = asServerOption === null || asServerOption === undefined ? settings.asServer : asServerOption;
    const done = async (content) => {
        if (interaction.sourceMessage) {
            if (content === 'sent.') return interaction.sourceMessage.delete().catch(() => null);
            return interaction.reply(content);
        }
        return interaction.editReply(content);
    };

    if (sub === 'open') {
        if (!settings.enabled || !settings.channelId) return interaction.reply({ content: 'modmail is off.', ephemeral: true });
        const user = options.getUser('user');
        const text = (options.getString('message') || '').trim();
        if (!user || user.bot) return interaction.reply({ content: 'bots not allowed', ephemeral: true });
        if (!interaction.sourceMessage) await interaction.deferReply({ ephemeral: true });
        const current = await ticketStore.findOne({ guildId: guild.id, userId: user.id, status: 'open' });
        const opened = current ? { ticket: current, thread: await ticketThread(current) } : await openTicket(guild, user, interaction.user.id);
        if (opened.error) return done(`failed to open ticket: ${opened.error}.`);
        if (!current) await ticketStore.update(opened.ticket._id, { pending: true });
        const result = await modWrites({ ticket: opened.ticket, guild, mod: interaction.user, text, attachments: files, asServer, footer: current ? null : 'reply here to answer. okite routes it to the mods.' });
        if (result.error && !current) {
            await ticketStore.remove(opened.ticket._id);
            await opened.thread?.delete?.().catch(() => null);
            if (opened.ticket.headerId && opened.ticket.channelId !== opened.ticket.threadId) {
                const channel = guild.channels.cache.get(opened.ticket.channelId);
                await channel?.messages?.delete?.(opened.ticket.headerId).catch(() => null);
            }
        }
        if (result.error) return done(result.error);
        if (!current) await ticketStore.update(opened.ticket._id, { activeAt: new Date() });
        return done(`sent${result.pending ? '. they got a prompt to view it' : ''}. the ticket is <#${opened.thread?.id ?? opened.ticket.threadId}>.`);
    }

    const ticket = await ticketFromThread(interaction.channelId);
    if (!ticket) return interaction.reply({ content: 'requires an open modmail ticket.', ephemeral: true });

    if (sub === 'reply') {
        if (ticket.mode === 'thread') return interaction.reply({ content: 'reply directly inside this thread.', ephemeral: true });
        const text = (options.getString('message') || '').trim();
        if (!interaction.sourceMessage) await interaction.deferReply({ ephemeral: true });
        const result = await modWrites({ ticket, guild, mod: interaction.user, text, attachments: files, asServer });
        return done(result.error || 'sent.');
    }

    if (sub === 'close') {
        if (!interaction.sourceMessage) await interaction.deferReply({ ephemeral: true });
        const reason = (options.getString('reason') || '').trim() || null;
        const dm = await closeTicket({ ticket, guild, by: interaction.user, reason, silent: options.getBoolean('silent') ?? false });
        if (interaction.sourceMessage) return interaction.sourceMessage.delete().catch(() => null);
        return interaction.editReply(`closed.${dm === 'failed' ? ' DM failed (close note not sent).' : ''}`).catch(() => null);
    }
    return null;
}

async function renderWhois(guild, user) {
    const [member, record, notes, openTicket] = await Promise.all([
        guild.members.fetch(user.id).catch(() => null),
        userRecord(guild, user.id),
        noteStore.find({ guildId: guild.id, userId: user.id }, { sort: { createdAt: -1 }, limit: 3 }).catch(() => []),
        ticketStore.findOne({ guildId: guild.id, userId: user.id, status: 'open' }).catch(() => null)
    ]);
    const ban = member ? null : await guild.bans.fetch({ user: user.id, force: true }).catch(() => null);
    const created = Math.floor(user.createdTimestamp / 1000);
    const head = `${plainText(user.globalName ?? user.username)}\n-# ${plainText(user.username)} / \`${user.id}\`${user.bot ? ' / bot' : ''}`;
    const container = containerHeader(new ContainerBuilder(), head, user.displayAvatarURL?.({ size: 256 }) || okiteIcon());

    const about = [`\`-\` account created <t:${created}:D> (<t:${created}:R>)`];
    if (member) {
        const joined = Math.floor(member.joinedTimestamp / 1000);
        about.push(`\`-\` joined <t:${joined}:D> (<t:${joined}:R>)`);
        if (member.nickname) about.push(`\`-\` nickname: ${plainText(member.nickname)}`);
        const roles = member.roles.cache.filter(r => r.id !== guild.id).sort((x, y) => y.position - x.position);
        if (roles.size) about.push(`\`-\` roles (${roles.size}): ${roles.first(15).map(r => `<@&${r.id}>`).join(' ')}${roles.size > 15 ? ' …' : ''}`);
        if (member.communicationDisabledUntilTimestamp > Date.now()) about.push(`\`-\` timed out until <t:${Math.floor(member.communicationDisabledUntilTimestamp / 1000)}:f>`);
        if (member.premiumSinceTimestamp) about.push(`\`-\` boosting since <t:${Math.floor(member.premiumSinceTimestamp / 1000)}:D>`);
    } else {
        about.push(`\`-\` not in the server${ban ? ' / banned' : ''}`);
        if (ban?.reason) about.push(quoteBlock(clip(ban.reason.replace(/\s+/g, ' '), 300)));
    }
    const joinInvite = inviteTracker.getJoinSource(guild.id, user.id);
    if (joinInvite) {
        const codeText = inviteTracker.formatInviteCode(joinInvite);
        about.push(`\`-\` invited by: ${inviteTracker.formatInviter(joinInvite)}${codeText ? ` via ${codeText}` : ''}`);
    }
    container.addSeparatorComponents(divider()).addTextDisplayComponents(textBlock(about.join('\n')));

    const labels = Object.fromEntries((await getServerRules(guild.id).catch(() => [])).map(r => [r.id, r.label]));
    const history = [`\`-\` infractions: ${countsText(record)}`];
    for (const row of record.rows.slice(0, 3)) {
        const text = (!row.rule_id || row.rule_id === 'custom') ? row.rule_text_snapshot : (row.reason && row.reason !== 'not specified' ? row.reason : stripRulePrefix(labels[row.rule_id]) || row.rule_text_snapshot);
        history.push(`> \`#${row.case_number}\` ${INFRACTION_TYPES[row.action_type] || 'warn'} <t:${unix(row.created_at)}:d>${row.status === 'voided' ? ' / voided' : ''} / ${clip(plainText(String(text || 'not specified').replace(/\s+/g, ' ')), 120)}`);
    }
    history.push(`\`-\` notes: ${record.notes}`);
    for (const note of notes) history.push(`> ${clip(plainText(note.text.replace(/\s+/g, ' ')), 160)} / <@${note.authorId}> <t:${unix(note.createdAt)}:R>`);
    history.push(`\`-\` modmail: ${record.tickets} ticket${record.tickets === 1 ? '' : 's'}${openTicket?.threadId ? ` / open: <#${openTicket.threadId}>` : ''}`);
    container.addSeparatorComponents(divider()).addTextDisplayComponents(textBlock(clip(history.join('\n'), 3500)));
    return { flags: V2_FLAG | MessageFlags.Ephemeral, components: [container], allowedMentions: { parse: [] } };
}

function renderNotes(user, notes) {
    const head = `notes on ${userName(user)}\n-# \`${user.id}\``;
    const container = containerHeader(new ContainerBuilder(), head, user.displayAvatarURL?.() || okiteIcon());
    const body = notes.length
        ? notes.map((n, i) => `\`${i + 1}\` <@${n.authorId}> <t:${unix(n.createdAt)}:R>\n${quoteBlock(clip(plainText(n.text), 600))}`).join('\n')
        : 'no notes.';
    container.addSeparatorComponents(divider()).addTextDisplayComponents(textBlock(clip(body, 3800)));
    return { flags: V2_FLAG | MessageFlags.Ephemeral, components: [container], allowedMentions: { parse: [] } };
}

async function runNoteCommand(interaction) {
    const { options, guild } = interaction;
    const sub = options.getSubcommand();
    const user = options.getUser('user');
    if (!user) return interaction.reply({ content: 'pick a user.', ephemeral: true });
    const all = () => noteStore.find({ guildId: guild.id, userId: user.id }, { sort: { createdAt: 1 } });
    if (sub === 'list') return interaction.reply(renderNotes(user, await all()));
    if (sub === 'add') {
        const text = (options.getString('text') || '').trim();
        if (!text) return interaction.reply({ content: 'write the note.', ephemeral: true });
        await noteStore.create({ guildId: guild.id, userId: user.id, authorId: interaction.user.id, text: clip(text, 1500) });
        logInBackground(guild, {
            title: 'mod note added',
            kind: 'moderation',
            color: COLORS.muted,
            fields: [{ name: 'user', value: who(user), inline: true }, { name: 'moderator', value: who(interaction.user), inline: true }, { name: 'note', value: clip(text, 1000) }]
        });
        return interaction.reply(renderNotes(user, await all()));
    }
    const list = await all();
    const n = options.getInteger('number');
    if (!Number.isInteger(n) || n < 1 || n > list.length) return interaction.reply({ content: list.length ? `pick a number from 1 to ${list.length}.` : 'they have no notes.', ephemeral: true });
    const note = list[n - 1];
    await noteStore.remove(note._id);
    logInBackground(guild, {
        title: 'mod note removed',
        kind: 'moderation',
        color: COLORS.muted,
        fields: [{ name: 'user', value: who(user), inline: true }, { name: 'moderator', value: who(interaction.user), inline: true }, { name: 'note', value: clip(note.text, 1000) }]
    });
    return interaction.reply(renderNotes(user, await all()));
}

async function renderModStats(guild, days, moderator) {
    const since = new Date(Date.now() - days * 86400e3);
    const stats = new Map();
    const bump = (id, key) => {
        if (!id) return;
        if (!stats.has(id)) stats.set(id, { total: 0, kinds: {} });
        const s = stats.get(id);
        s.total += 1;
        s.kinds[key] = (s.kinds[key] || 0) + 1;
    };
    if (database) {
        let from = 0;
        for (let page = 0; page < 10; page++) {
            const { data, error } = await database.from('infractions').select('moderator_id,action_type').eq('guild_id', guild.id).gte('created_at', since.toISOString()).range(from, from + 999);
            if (error || !data?.length) break;
            for (const row of data) bump(row.moderator_id, INFRACTION_TYPES[row.action_type] || 'warn');
            if (data.length < 1000) break;
            from += 1000;
        }
    }
    const tickets = await ticketStore.find({ guildId: guild.id, status: 'closed', closedAt: { $gte: since } }).catch(() => []);
    for (const t of tickets) if (t.closedBy !== client.user.id) bump(t.closedBy, 'modmail');
    if (useAppealDb()) {
        const appeals = await Appeal.find({ guildId: guild.id, decidedAt: { $gte: since } }).select('decidedBy').lean().catch(() => []);
        for (const a of appeals) bump(a.decidedBy, 'appeals');
    }
    let rows = [...stats.entries()].sort((x, y) => y[1].total - x[1].total);
    if (moderator) rows = rows.filter(([id]) => id === moderator.id);
    const total = rows.reduce((sum, [, s]) => sum + s.total, 0);
    const people = rows.filter(([id]) => id !== client.user.id).length;
    const head = `mod stats / last ${days} day${days === 1 ? '' : 's'}\n> ${total} action${total === 1 ? '' : 's'}${moderator ? ` by <@${moderator.id}>` : ` by ${people} mod${people === 1 ? '' : 's'}`}`;
    const container = containerHeader(new ContainerBuilder(), head, guild.iconURL?.() || okiteIcon());
    const order = ['ban', 'softban', 'kick', 'mute', 'warn', 'modmail', 'appeals'];
    const body = rows.slice(0, 20).map(([id, s]) => {
        const kinds = order.filter(k => s.kinds[k]).map(k => `${k} ${s.kinds[k]}`).join(' / ');
        return `\`-\` <@${id}>${id === client.user.id ? ' (automatic)' : ''}: ${s.total}\n> ${kinds}`;
    }).join('\n');
    container.addSeparatorComponents(divider()).addTextDisplayComponents(textBlock(body || 'nothing recorded in that window.'));
    container.addSeparatorComponents(divider()).addTextDisplayComponents(textBlock('-# infractions + modmails + appeals'));
    return { flags: V2_FLAG | MessageFlags.Ephemeral, components: [container], allowedMentions: { parse: [] } };
}

const ROLES_PER_PAGE = 30;
async function renderRoles(guild, page = 0) {
    const counts = await client.rest.get(`/guilds/${guild.id}/roles/member-counts`).catch(() => null);
    const roles = [...guild.roles.cache.values()].filter(r => r.id !== guild.id).sort((x, y) => y.position - x.position);
    const pages = Math.max(1, Math.ceil(roles.length / ROLES_PER_PAGE));
    const at = Math.min(Math.max(0, page), pages - 1);
    const lines = roles.slice(at * ROLES_PER_PAGE, (at + 1) * ROLES_PER_PAGE).map(r => {
        const count = counts ? (counts[r.id] ?? 0) : r.members.size;
        const tags = [
            r.hexColor && r.color ? r.hexColor : null,
            r.managed ? (r.tags?.botId ? 'bot' : 'integration') : null,
            r.tags?.premiumSubscriberRole ? 'boosters' : null,
            r.hoist ? 'hoisted' : null,
            r.permissions.has(PermissionFlagsBits.Administrator) ? 'admin' : null
        ].filter(Boolean);
        return `\`-\` <@&${r.id}> \`${count}\`${tags.length ? ` / ${tags.join(' / ')}` : ''}`;
    });
    const container = containerHeader(new ContainerBuilder(), `roles / ${roles.length}\n-# highest first. the number is how many members have it${counts ? '' : ' (from okite\'s cache, may be low)'}.`, guild.iconURL?.() || okiteIcon());
    container.addSeparatorComponents(divider()).addTextDisplayComponents(textBlock(lines.join('\n') || 'no roles yet.'));
    const components = [container];
    if (pages > 1) {
        components.push(new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`rolespage:${at - 1}`).setLabel('Previous').setStyle(ButtonStyle.Secondary).setDisabled(at === 0),
            new ButtonBuilder().setCustomId('rolespage:count').setLabel(`${at + 1} / ${pages}`).setStyle(ButtonStyle.Secondary).setDisabled(true),
            new ButtonBuilder().setCustomId(`rolespage:${at + 1}`).setLabel('Next').setStyle(ButtonStyle.Secondary).setDisabled(at >= pages - 1)
        ));
    }
    return { flags: V2_FLAG, components, allowedMentions: { parse: [] } };
}

async function runVoiceCommand(interaction) {
    const { options, guild } = interaction;
    const perms = interaction.memberPermissions;
    if (!perms?.has(PermissionFlagsBits.MoveMembers) && !perms?.has(PermissionFlagsBits.Administrator)) return interaction.reply({ content: 'missing permission: **Move Members**', ephemeral: true });
    const to = options.getChannel('to');
    if (!to || !to.isVoiceBased?.()) return interaction.reply({ content: 'the destination has to be a voice or stage channel.', ephemeral: true });
    if (!to.permissionsFor(guild.members.me)?.has([PermissionFlagsBits.MoveMembers, PermissionFlagsBits.Connect, PermissionFlagsBits.ViewChannel])) {
        return interaction.reply({ content: `okite needs View Channel, Connect and Move Members in <#${to.id}>.`, ephemeral: true });
    }
    const canMove = (channel, extra = []) => channel.permissionsFor(interaction.member)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.MoveMembers, ...extra]);
    if (!canMove(to, [PermissionFlagsBits.Connect])) return interaction.reply({ content: `you need View Channel, Connect and Move Members in <#${to.id}>.`, ephemeral: true });
    const user = options.getUser('user');
    const from = options.getChannel('from') ?? (user ? null : interaction.member?.voice?.channel ?? null);
    let members;
    if (user) {
        const member = await guild.members.fetch(user.id).catch(() => null);
        if (!member?.voice?.channelId) return interaction.reply({ content: 'they are not in a voice channel.', ephemeral: true });
        if (member.voice.channelId === to.id) return interaction.reply({ content: `they are already in <#${to.id}>.`, ephemeral: true });
        if (!member.voice.channel || !canMove(member.voice.channel)) return interaction.reply({ content: 'you need View Channel and Move Members in the channel they are in.', ephemeral: true });
        members = [member];
    } else {
        if (!from?.isVoiceBased?.()) return interaction.reply({ content: 'pick a user or a channel to move from, or join a voice channel first.', ephemeral: true });
        if (from.id === to.id) return interaction.reply({ content: 'that is the same channel.', ephemeral: true });
        if (!canMove(from)) return interaction.reply({ content: `you need View Channel and Move Members in <#${from.id}>.`, ephemeral: true });
        members = [...from.members.values()];
        if (!members.length) return interaction.reply({ content: `nobody is in <#${from.id}>.`, ephemeral: true });
    }
    await interaction.deferReply({ ephemeral: true });
    let moved = 0;
    let already = 0;
    for (const member of members) {
        if (member.voice.channelId === to.id) { already += 1; continue; }
        const ok = await member.voice.setChannel(to, `moved by ${interaction.user.tag ?? interaction.user.username} (${interaction.user.id})`).then(() => true).catch(() => false);
        if (ok) moved += 1;
    }
    if (moved) logInBackground(guild, {
        title: 'voice members moved',
        kind: 'voice',
        color: COLORS.action,
        fields: [
            { name: 'moderator', value: who(interaction.user), inline: true },
            { name: 'moved', value: user ? who(user) : `${moved} from <#${from.id}>`, inline: true },
            { name: 'to', value: `<#${to.id}>`, inline: true }
        ]
    });
    const failed = members.length - moved - already;
    return interaction.editReply(`moved ${moved} member${moved === 1 ? '' : 's'} to <#${to.id}>.${failed > 0 ? ` ${failed} failed.` : ''}`);
}

const describeJoinGate = (g) => [
    `\`-\` enabled: **${g.enabled ? 'true' : 'false'}**`,
    `\`-\` min age: **${g.days}d**`,
    `\`-\` no-avatar: **${g.noAvatar ? 'on' : 'off'}**`,
    `\`-\` quips: **${g.quips ? 'on' : 'off'}**`,
    `\`-\` action: **${g.action}**${g.action === 'mute' ? ` (${g.mute})` : ''}`,
    `\`-\` whitelisted: ${g.allowed.length ? g.allowed.slice(0, 20).map(id => `<@${id}>`).join(', ') : 'none'}`,
    `\`-\` blacklisted: ${g.blocked.length ? g.blocked.slice(0, 20).map(id => g.reasons?.[id] ? `<@${id}> (${plainText(g.reasons[id])})` : `<@${id}>`).join(', ') : 'none'}`
].join('\n');

async function runJoinGateCommand(interaction) {
    const { options, guild } = interaction;
    const current = (await getExtras(guild.id)).joinGate;
    const enabled = options.getBoolean('enabled');
    const days = options.getInteger('days');
    const action = options.getString('action');
    const mute = options.getString('mute');
    const noAvatar = options.getBoolean('noavatar');
    const quips = options.getBoolean('quips');
    const whitelist = options.getUser('whitelist');
    const blacklist = options.getUser('blacklist');
    const rawReason = options.getString('reason');
    const reason = rawReason ? rawReason.trim().slice(0, 200) : null;
    const unblacklist = options.getUser('unblacklist');
    const unallow = options.getUser('unallow');
    const given = [enabled, days, action, mute, noAvatar, quips, whitelist, blacklist, reason, unblacklist, unallow].some(v => v !== null && v !== undefined);
    if (!given) return interaction.reply({ content: describeJoinGate(current), ephemeral: true, allowedMentions: { parse: [] } });
    if (reason && !blacklist) return interaction.reply({ content: 'reason only applies with `blacklist`.', ephemeral: true });
    if (action && !['kick', 'mute', 'log'].includes(action)) return interaction.reply({ content: 'the action is `kick`, `mute` or `log`.', ephemeral: true });
    if (mute && (action ?? current.action) !== 'mute') return interaction.reply({ content: 'mute duration only applies when action is `mute`.', ephemeral: true });
    const muteLength = mute ? parseDuration(mute) : null;
    if (mute && (!muteLength || muteLength.permanent || muteLength.ms < 60_000 || muteLength.ms > MAX_TIMEOUT_MS)) return interaction.reply({ content: 'invalid mute duration (1m–27d)', ephemeral: true });
    const me = guild.members.me;
    const wantAction = action || current.action;
    const perms = interaction.memberPermissions;
    if (blacklist) {
        if (blacklist.id === client.user.id) return interaction.reply({ content: selfReply(), ephemeral: true });
        if (blacklist.id === guild.ownerId) return interaction.reply({ content: pick(QUIPS.owner), ephemeral: true });
        if (blacklist.id === interaction.user.id && guild.ownerId !== interaction.user.id) return interaction.reply({ content: pick(QUIPS.self), ephemeral: true });
        if (!perms?.has(PermissionFlagsBits.KickMembers) && !perms?.has(PermissionFlagsBits.Administrator)) return interaction.reply({ content: 'missing permission: **Kick Members** to blacklist users.', ephemeral: true });
        if (!me.permissions.has(PermissionFlagsBits.KickMembers)) return interaction.reply({ content: 'okite needs **Kick Members** to auto-kick blacklisted users.', ephemeral: true });
    }
    const needs = wantAction === 'kick' ? [PermissionFlagsBits.KickMembers, 'Kick Members'] : wantAction === 'mute' ? [PermissionFlagsBits.ModerateMembers, 'Timeout Members'] : null;
    if (needs && (enabled ?? current.enabled) && !perms?.has(needs[0]) && !perms?.has(PermissionFlagsBits.Administrator)) return interaction.reply({ content: `missing permission: **${needs[1]}** to have the join gate ${wantAction} people.`, ephemeral: true });
    if ((enabled ?? current.enabled) && wantAction === 'kick' && !me.permissions.has(PermissionFlagsBits.KickMembers)) return interaction.reply({ content: 'okite needs **Kick Members** to kick new accounts.', ephemeral: true });
    if ((enabled ?? current.enabled) && wantAction === 'mute' && !me.permissions.has(PermissionFlagsBits.ModerateMembers)) return interaction.reply({ content: 'okite needs **Timeout Members** to mute new accounts.', ephemeral: true });
    const update = {};
    if (enabled !== null && enabled !== undefined) update.joinGateEnabled = enabled;
    if (days !== null && days !== undefined) update.joinGateDays = Math.min(365, Math.max(1, days));
    if (action) update.joinGateAction = action;
    if (muteLength) update.joinGateMute = mute.trim().toLowerCase();
    if (noAvatar !== null && noAvatar !== undefined) update.joinGateNoAvatar = noAvatar;
    if (quips !== null && quips !== undefined) update.joinGateQuips = quips;
    if (whitelist || blacklist || unblacklist || unallow) {
        const allowed = new Set(current.allowed);
        const blocked = new Set(current.blocked);
        const reasons = { ...current.reasons };
        if (whitelist) { allowed.add(whitelist.id); blocked.delete(whitelist.id); delete reasons[whitelist.id]; }
        if (unallow) allowed.delete(unallow.id);
        if (blacklist) {
            blocked.add(blacklist.id);
            allowed.delete(blacklist.id);
            if (reason) reasons[blacklist.id] = reason;
            else delete reasons[blacklist.id];
        }
        if (unblacklist) { blocked.delete(unblacklist.id); delete reasons[unblacklist.id]; }
        update.joinGateAllowed = [...allowed];
        update.joinGateBlocked = [...blocked];
        update.joinGateReasons = reasons;
    }
    await setExtras(guild.id, update);
    const now = (await getExtras(guild.id)).joinGate;
    if (sameSetting(current, now)) return alreadySet(interaction, [days, action, mute, noAvatar, quips, whitelist, blacklist, reason, unblacklist, unallow].every(v => v === null || v === undefined) ? `the join gate is already **${now.enabled ? 'on' : 'off'}**.` : `already set. ${describeJoinGate(now)}`);
    const summary = (g) => (g.enabled ? `on / ${g.days}d / ${g.action}${g.noAvatar ? ' / no avatar' : ''}` : 'off') + (g.quips ? ' / quips' : '') + (g.blocked.length ? ` / ${g.blocked.length} blacklisted` : '');
    logInBackground(guild, {
        title: 'join gate changed',
        kind: 'server',
        fields: [
            { name: 'moderator', value: who(interaction.user), inline: true },
            { name: 'before', value: summary(current), inline: true },
            { name: 'now', value: summary(now), inline: true }
        ]
    });
    return interaction.reply({ content: describeJoinGate(now), ephemeral: true, allowedMentions: { parse: [] } });
}

async function checkJoinGate(member) {
    if (member.user.bot) return false;
    const gate = (await getExtras(member.guild.id)).joinGate;
    if (gate.blocked.includes(member.id) && member.id !== member.guild.ownerId) {
        const guild = member.guild;
        const customReason = typeof gate.reasons?.[member.id] === 'string' ? gate.reasons[member.id].trim() : '';
        const reason = customReason || (gate.quips ? pick(QUIPS.blacklist) : 'blacklisted');
        await loadPictureEmojis();
        const gateBanner = await resolveBanner(guild.id, 'warden');
        const dmCard = new ContainerBuilder();
        addBannerBlock(dmCard, gateBanner);
        dmCard.addTextDisplayComponents(textBlock(eventTitle('warden', 'Triggered Warden')))
            .addSeparatorComponents(divider())
            .addTextDisplayComponents(textBlock(quoteBlock(`removed from ${plainText(guild.name)}.`)))
            .addSeparatorComponents(divider())
            .addTextDisplayComponents(textBlock(`Reason:\n${quoteBlock(reason)}`))
            .addSeparatorComponents(divider())
            .addTextDisplayComponents(textBlock(`-# <t:${Math.floor(Date.now() / 1000)}:f>`));
        await member.send({ flags: V2_FLAG, components: [dmCard], ...(gateBanner ? { files: [gateBanner.file()] } : {}), allowedMentions: { parse: [] } }).catch(() => null);
        botKicks.add(`${guild.id}:${member.id}`);
        setTimeout(() => botKicks.delete(`${guild.id}:${member.id}`), 30000).unref();
        const result = await member.kick(`warden blacklist: ${reason}`).then(() => 'kicked').catch(() => 'flagged (kick failed)');
        logInBackground(guild, {
            title: `Triggered Warden: blacklist (${result.split(' ')[0]})`,
            kind: 'security',
            bannerLayer: 'warden',
            color: result.startsWith('kicked') ? COLORS.danger : COLORS.action,
            fields: [
                { name: 'user', value: who(member.user), inline: true },
                { name: 'account created', value: `<t:${Math.floor(member.user.createdTimestamp / 1000)}:R>`, inline: true },
                { name: 'result', value: result, inline: true },
                { name: 'reason', value: reason }
            ]
        });
        return result.startsWith('kicked');
    }
    if (!gate.enabled || gate.allowed.includes(member.id)) return false;
    const ageMs = Date.now() - member.user.createdTimestamp;
    const young = ageMs < gate.days * 86400e3;
    const bare = gate.noAvatar && !member.user.avatar;
    if (!young && !bare) return false;
    const guild = member.guild;
    const ageDays = Math.floor(ageMs / 86400e3);
    const why = young ? `account is ${ageDays} day${ageDays === 1 ? '' : 's'} old (the minimum is ${gate.days})` : 'account has no profile picture';
    const readyAt = Math.floor((member.user.createdTimestamp + gate.days * 86400e3) / 1000);
    let result = 'flagged';
    const shortReason = young ? `account age < ${gate.days}d` : 'default / no PFP';
    if (gate.action === 'kick') {
        const nextLine = young ? `may rejoin <t:${readyAt}:R>.` : 'set a PFP to rejoin.';
        await loadPictureEmojis();
        const gateBanner = await resolveBanner(guild.id, 'warden');
        const dmCard = new ContainerBuilder();
        addBannerBlock(dmCard, gateBanner);
        dmCard.addTextDisplayComponents(textBlock(eventTitle('warden', 'Triggered Warden')))
            .addSeparatorComponents(divider())
            .addTextDisplayComponents(textBlock(quoteBlock(`didn't meet ${plainText(guild.name)}'s entry checks.`)))
            .addSeparatorComponents(divider())
            .addTextDisplayComponents(textBlock(`Reason:\n${quoteBlock(shortReason)}`))
            .addSeparatorComponents(divider())
            .addTextDisplayComponents(textBlock(quoteBlock(nextLine)))
            .addSeparatorComponents(divider())
            .addTextDisplayComponents(textBlock(`-# <t:${Math.floor(Date.now() / 1000)}:f>`));
        await member.send({ flags: V2_FLAG, components: [dmCard], ...(gateBanner ? { files: [gateBanner.file()] } : {}), allowedMentions: { parse: [] } }).catch(() => null);
        botKicks.add(`${guild.id}:${member.id}`);
        setTimeout(() => botKicks.delete(`${guild.id}:${member.id}`), 30000).unref();
        result = await member.kick(`join gate: ${why}`).then(() => 'kicked').catch(() => 'flagged (kick failed)');
    } else if (gate.action === 'mute') {
        const length = parseDuration(gate.mute);
        const ok = length && await member.timeout(Math.min(length.ms, MAX_TIMEOUT_MS), `join gate: ${why}`).then(() => true).catch(() => false);
        if (ok) {
            await loadPictureEmojis();
            const gateBanner = await resolveBanner(guild.id, 'warden');
            const dmCard = new ContainerBuilder();
            addBannerBlock(dmCard, gateBanner);
            dmCard.addTextDisplayComponents(textBlock(eventTitle('warden', 'Triggered Warden')))
                .addSeparatorComponents(divider())
                .addTextDisplayComponents(textBlock(quoteBlock(`didn't meet ${plainText(guild.name)}'s entry checks.\nDuration: ${gate.mute}\nExpires: <t:${Math.floor((Date.now() + length.ms) / 1000)}:R>`)))
                .addSeparatorComponents(divider())
                .addTextDisplayComponents(textBlock(`Reason:\n${quoteBlock(shortReason)}`))
                .addSeparatorComponents(divider())
                .addTextDisplayComponents(textBlock(`-# <t:${Math.floor(Date.now() / 1000)}:f>`));
            await member.send({ flags: V2_FLAG, components: [dmCard], ...(gateBanner ? { files: [gateBanner.file()] } : {}), allowedMentions: { parse: [] } }).catch(() => null);
        }
        result = ok ? `muted for ${gate.mute}` : 'flagged (mute failed)';
    }
    logInBackground(guild, {
        title: `Triggered Warden: gate (${result.split(' ')[0]})`,
        kind: 'security',
        bannerLayer: 'warden',
        color: result.startsWith('kicked') ? COLORS.danger : COLORS.action,
        fields: [
            { name: 'user', value: who(member.user), inline: true },
            { name: 'account created', value: `<t:${Math.floor(member.user.createdTimestamp / 1000)}:R>`, inline: true },
            { name: 'result', value: result, inline: true },
            { name: 'reason', value: why }
        ]
    });
    return result.startsWith('kicked');
}

const LOCK_KEYS = ['SendMessages', 'SendMessagesInThreads', 'CreatePublicThreads', 'CreatePrivateThreads'];
const LOCKABLE_TYPES = [ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildForum, ChannelType.GuildVoice, ChannelType.GuildStageVoice];
const overwriteState = (overwrite) => Object.fromEntries(LOCK_KEYS.map(k => [k, overwrite?.allow.has(PermissionFlagsBits[k]) ? true : overwrite?.deny.has(PermissionFlagsBits[k]) ? false : null]));
const isStaffRole = (role) => role.permissions.has(PermissionFlagsBits.ManageMessages) || role.permissions.has(PermissionFlagsBits.Administrator);

const lockdownBusy = new Set();

async function runLockdownCommand(interaction) {
    const sub = interaction.options.getSubcommand();
    if (sub === 'status') return lockdownStep(interaction, sub);
    const guildId = interaction.guild.id;
    if (lockdownBusy.has(guildId)) return interaction.reply({ content: 'lockdown update in progress.', ephemeral: true });
    lockdownBusy.add(guildId);
    try {
        return await lockdownStep(interaction, sub);
    } finally {
        lockdownBusy.delete(guildId);
    }
}

async function lockdownStep(interaction, sub) {
    const { options, guild } = interaction;
    const current = (await getExtras(guild.id)).lockdown;
    if (sub === 'status') {
        return interaction.reply({
            content: current?.active ? `lockdown is on since <t:${unix(current.at)}:R>, started by <@${current.by}>. ${current.channels.length} channel${current.channels.length === 1 ? '' : 's'} locked.${current.reason ? `\n${quoteBlock(clip(current.reason, 500))}` : ''}` : 'no lockdown is running.',
            ephemeral: true,
            allowedMentions: { parse: [] }
        });
    }
    const me = guild.members.me;
    if (!me.permissions.has(PermissionFlagsBits.ManageRoles) || !me.permissions.has(PermissionFlagsBits.ManageChannels)) {
        return interaction.reply({ content: 'okite needs **Manage Channels** and **Manage Roles** for a lockdown.', ephemeral: true });
    }
    if (sub === 'on') {
        if (current?.active) return interaction.reply({ content: `a lockdown is already on since <t:${unix(current.at)}:R>. end it with \`/lockdown off\`.`, ephemeral: true });
        const reason = (options.getString('reason') || '').trim() || null;
        const notice = options.getBoolean('notice') ?? true;
        await interaction.deferReply({ ephemeral: true });
        const everyone = guild.roles.everyone;
        const record = { active: true, by: interaction.user.id, at: new Date().toISOString(), reason, notice, channels: [] };
        let skipped = 0;
        for (const channel of guild.channels.cache.values()) {
            if (!LOCKABLE_TYPES.includes(channel.type)) continue;
            if (!channel.permissionsFor(everyone)?.has(PermissionFlagsBits.ViewChannel)) continue;
            if (!channel.permissionsFor(me)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ManageRoles, PermissionFlagsBits.ManageChannels])) { skipped += 1; continue; }
            const targets = [everyone.id];
            for (const [id, ow] of channel.permissionOverwrites.cache) {
                if (ow.type !== 0 || id === everyone.id) continue;
                const role = guild.roles.cache.get(id);
                if (!role || isStaffRole(role) || me.roles.highest.comparePositionTo(role) <= 0) continue;
                if (ow.allow.has(PermissionFlagsBits.SendMessages)) targets.push(id);
            }
            const changed = [];
            for (const id of targets) {
                const before = channel.permissionOverwrites.cache.get(id);
                const prev = overwriteState(before);
                const ok = await channel.permissionOverwrites.edit(id, Object.fromEntries(LOCK_KEYS.map(k => [k, false])), { reason: `lockdown by ${interaction.user.tag ?? interaction.user.username} (${interaction.user.id})` }).then(() => true).catch(() => false);
                if (ok) changed.push({ id, prev, existed: Boolean(before) });
            }
            if (!changed.length) continue;
            if (!channel.permissionsFor(me)?.has(PermissionFlagsBits.SendMessages)) {
                const before = channel.permissionOverwrites.cache.get(me.id);
                const prev = overwriteState(before);
                const ok = await channel.permissionOverwrites.edit(me.id, { SendMessages: true, SendMessagesInThreads: true }, { reason: 'lockdown: okite keeps posting here' }).then(() => true).catch(() => false);
                if (ok) changed.push({ id: me.id, prev, existed: Boolean(before) });
            }
            const entry = { id: channel.id, overwrites: changed, noticeId: null };
            if (notice && channel.isTextBased?.()) {
                const posted = await channel.send(cardPayload(`channel locked.${reason ? `\n${quoteBlock(clip(reason, 500))}` : ''}`)).catch(() => null);
                entry.noticeId = posted?.id ?? null;
            }
            record.channels.push(entry);
            await setExtras(guild.id, { lockdown: record });
        }
        await setExtras(guild.id, { lockdown: record });
        logInBackground(guild, {
            title: 'lockdown on',
            kind: 'moderation',
            color: COLORS.danger,
            fields: [
                { name: 'moderator', value: who(interaction.user), inline: true },
                { name: 'channels locked', value: String(record.channels.length), inline: true },
                { name: 'skipped', value: skipped ? `${skipped} (okite lacks access)` : '', inline: true },
                { name: 'reason', value: reason || '' }
            ]
        });
        return interaction.editReply(`lockdown on. ${record.channels.length} channel${record.channels.length === 1 ? '' : 's'} locked${skipped ? `, ${skipped} skipped because okite lacks access there` : ''}. end it with \`/lockdown off\`.`);
    }
    if (!current?.active) return interaction.reply({ content: 'no lockdown is running.', ephemeral: true });
    await interaction.deferReply({ ephemeral: true });
    let restored = 0;
    for (const entry of current.channels) {
        const channel = guild.channels.cache.get(entry.id);
        if (!channel) continue;
        for (const ow of entry.overwrites) {
            await channel.permissionOverwrites.edit(ow.id, ow.prev, { reason: `lockdown ended by ${interaction.user.tag ?? interaction.user.username} (${interaction.user.id})` }).catch(() => null);
            const after = channel.permissionOverwrites.cache.get(ow.id);
            if (!ow.existed && after && after.allow.bitfield === 0n && after.deny.bitfield === 0n) await after.delete().catch(() => null);
        }
        if (entry.noticeId) await channel.messages.delete(entry.noticeId).catch(() => null);
        if (current.notice !== false && channel.isTextBased?.()) await channel.send(cardPayload('channel unlocked.')).catch(() => null);
        restored += 1;
    }
    await setExtras(guild.id, { lockdown: null });
    logInBackground(guild, {
        title: 'lockdown off',
        kind: 'moderation',
        color: COLORS.good,
        fields: [
            { name: 'moderator', value: who(interaction.user), inline: true },
            { name: 'channels reopened', value: String(restored), inline: true },
            { name: 'lasted', value: formatDuration(Date.now() - new Date(current.at).getTime()), inline: true }
        ]
    });
    return interaction.editReply(`lockdown off. ${restored} channel${restored === 1 ? '' : 's'} reopened with their old permissions.`);
}

async function sweepTempRoles() {
    const due = await tempRoleStore.find({ expiresAt: { $lte: new Date() } }, { limit: 50 }).catch(() => []);
    for (const row of due) {
        const guild = client.guilds.cache.get(row.guildId);
        if (!guild) {
            if (client.isReady?.()) await tempRoleStore.remove(row._id);
            continue;
        }
        const member = await guild.members.fetch(row.userId).catch(() => null);
        if (member?.roles.cache.has(row.roleId)) {
            const ok = await member.roles.remove(row.roleId, `temporary role expired (${row.duration || 'timed'})`).then(() => true).catch(err => { console.error('temp role removal error:', err.message); return false; });
            logInBackground(guild, {
                title: ok ? 'temporary role expired' : 'failed to remove temp role',
                kind: 'members',
                color: ok ? COLORS.muted : COLORS.danger,
                fields: [
                    { name: 'user', value: who(member.user), inline: true },
                    { name: 'role', value: `<@&${row.roleId}>`, inline: true },
                    { name: 'given by', value: row.addedBy ? `<@${row.addedBy}>` : '', inline: true },
                    { name: 'duration', value: row.duration || '' },
                    { name: 'note', value: ok ? '' : 'failed to remove; check role hierarchy.' }
                ]
            });
        }
        await tempRoleStore.remove(row._id);
    }
}
setInterval(() => sweepTempRoles().catch(err => console.error('temp role sweep error:', err.message)), 60 * 1000).unref();

const VERIFICATION_TEXT = ['none', 'low (verified email)', 'medium (registered over 5 minutes)', 'high (member over 10 minutes)', 'highest (verified phone)'];
const FILTER_TEXT = ['off', 'members without roles', 'everyone'];
const SHOWN_FEATURES = { COMMUNITY: 'community', DISCOVERABLE: 'discoverable', PARTNERED: 'partnered', VERIFIED: 'verified', VANITY_URL: 'vanity link', ANIMATED_ICON: 'animated icon', BANNER: 'banner', WELCOME_SCREEN_ENABLED: 'welcome screen', MEMBER_VERIFICATION_GATE_ENABLED: 'rules screening', ROLE_SUBSCRIPTIONS_ENABLED: 'role subscriptions', TICKETED_EVENTS_ENABLED: 'ticketed events', AUTO_MODERATION: 'automod' };

async function renderServerInfo(guild) {
    const fresh = await client.guilds.fetch({ guild: guild.id, withCounts: true, force: true }).catch(() => null);
    const members = fresh?.approximateMemberCount ?? guild.memberCount;
    const online = fresh?.approximatePresenceCount ?? null;
    const channels = [...guild.channels.cache.values()];
    const count = (...types) => channels.filter(c => types.includes(c.type)).length;
    const n = (value) => Number(value || 0).toLocaleString('en-US');
    const plural = (value, word) => `${n(value)} ${word}${value === 1 ? '' : 's'}`;
    const created = Math.floor(guild.createdTimestamp / 1000);
    const container = new ContainerBuilder();
    const banner = guild.bannerURL?.({ size: 1024 });
    if (banner) container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(banner).setDescription(`${guild.name} banner`)));
    const head = `${plainText(guild.name)}\n-# \`${guild.id}\`${guild.description ? `\n${quoteBlock(clip(plainText(guild.description), 300))}` : ''}`;
    containerHeader(container, head, guild.iconURL?.({ size: 256 }) || okiteIcon());

    const channelParts = [
        [count(ChannelType.GuildText, ChannelType.GuildAnnouncement), 'text'],
        [count(ChannelType.GuildVoice, ChannelType.GuildStageVoice), 'voice'],
        [count(ChannelType.GuildForum, ChannelType.GuildMedia), 'forum'],
        [count(ChannelType.GuildCategory), 'categories']
    ].filter(([value]) => value).map(([value, word]) => `${n(value)} ${word}`);
    const about = [
        `\`-\` owner: <@${guild.ownerId}>`,
        `\`-\` created <t:${created}:D> (<t:${created}:R>)`,
        `\`-\` members: ${n(members)}${online !== null ? ` (${n(online)} online)` : ''}`,
        `\`-\` channels: ${channelParts.join(' / ') || 'none'}`,
        `\`-\` roles: ${n(guild.roles.cache.size - 1)} / emojis: ${n(guild.emojis.cache.size)} / stickers: ${n(guild.stickers.cache.size)}`,
        `\`-\` boosts: ${guild.premiumTier ? `level ${guild.premiumTier}` : 'no level'} / ${plural(guild.premiumSubscriptionCount ?? 0, 'boost')}`
    ];
    container.addSeparatorComponents(divider()).addTextDisplayComponents(textBlock(about.join('\n')));

    const features = guild.features.map(f => SHOWN_FEATURES[f]).filter(Boolean);
    const safety = [
        `\`-\` verification: ${VERIFICATION_TEXT[guild.verificationLevel] ?? 'unknown'}`,
        `\`-\` media filter: ${FILTER_TEXT[guild.explicitContentFilter] ?? 'unknown'}`,
        `\`-\` 2FA for mod actions: ${guild.mfaLevel ? 'required' : 'off'}`,
        ...(guild.vanityURLCode ? [`\`-\` vanity: discord.gg/${guild.vanityURLCode}`] : []),
        ...(features.length ? [`\`-\` features: ${features.join(', ')}`] : [])
    ];
    container.addSeparatorComponents(divider()).addTextDisplayComponents(textBlock(safety.join('\n')));
    const joined = guild.members.me?.joinedTimestamp;
    if (joined) container.addSeparatorComponents(divider()).addTextDisplayComponents(textBlock(`-# okite joined <t:${Math.floor(joined / 1000)}:R>`));
    return { flags: V2_FLAG | MessageFlags.Ephemeral, components: [container], allowedMentions: { parse: [] } };
}

const { createPermissionTools, autocompletePermission } = require('./channel-perms');
const permissionTools = createPermissionTools(database, logInBackground);

const PERM_CHOICES = [
    ['ViewChannel', 'View Channel'], ['SendMessages', 'Send Messages'], ['SendMessagesInThreads', 'Send Messages in Threads'],
    ['CreatePublicThreads', 'Create Public Threads'], ['CreatePrivateThreads', 'Create Private Threads'], ['EmbedLinks', 'Embed Links'],
    ['AttachFiles', 'Attach Files'], ['AddReactions', 'Add Reactions'], ['UseExternalEmojis', 'Use External Emojis'],
    ['MentionEveryone', 'Mention @everyone'], ['ManageMessages', 'Manage Messages'], ['ManageThreads', 'Manage Threads'],
    ['ReadMessageHistory', 'Read Message History'], ['SendVoiceMessages', 'Send Voice Messages'], ['SendPolls', 'Create Polls'],
    ['UseApplicationCommands', 'Use Application Commands'], ['Connect', 'Connect'], ['Speak', 'Speak'], ['Stream', 'Video'],
    ['UseVAD', 'Use Voice Activity'], ['MuteMembers', 'Mute Members'], ['DeafenMembers', 'Deafen Members'], ['MoveMembers', 'Move Members'],
    ['ManageChannels', 'Manage Channel'], ['ManageRoles', 'Manage Permissions']
];
const PERM_LABELS = Object.fromEntries(PERM_CHOICES);
const categoryChildren = (category) => [...category.guild.channels.cache.filter(c => c.parentId === category.id).values()].sort((x, y) => x.rawPosition - y.rawPosition);

function permsSetCard(role, category, picks) {
    const children = categoryChildren(category);
    const where = new StringSelectMenuBuilder().setCustomId(`pmwhere:${role.id}:${category.id}`).setPlaceholder('where').setMinValues(1)
        .addOptions(
            { label: 'the category and every channel in it', value: 'all', default: picks.where.includes('all') },
            { label: 'the category only', value: 'cat', default: picks.where.includes('cat') },
            ...children.slice(0, 23).map(c => ({ label: clip(`#${c.name}`, 100), value: c.id, default: picks.where.includes(c.id) }))
        );
    where.setMaxValues(where.options.length);
    const perms = (kind) => new StringSelectMenuBuilder().setCustomId(`pm${kind}:${role.id}:${category.id}`).setPlaceholder(kind === 'allow' ? 'allow' : 'deny')
        .setMinValues(0).setMaxValues(PERM_CHOICES.length)
        .addOptions(PERM_CHOICES.map(([value, label]) => ({ label, value, default: picks[kind].includes(value) })));
    const text = [
        `set permissions for <@&${role.id}>`,
        `> category: <#${category.id}> (${children.length} channel${children.length === 1 ? '' : 's'})`,
        `\`-\` allow: ${picks.allow.map(p => PERM_LABELS[p]).join(', ') || 'nothing'}`,
        `\`-\` deny: ${picks.deny.map(p => PERM_LABELS[p]).join(', ') || 'nothing'}`
    ].join('\n');
    return cardPayload(text, [
        new ActionRowBuilder().addComponents(where),
        new ActionRowBuilder().addComponents(perms('allow')),
        new ActionRowBuilder().addComponents(perms('deny')),
        new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`pmapply:${role.id}:${category.id}`).setLabel('Apply').setStyle(ButtonStyle.Primary),
            new ButtonBuilder().setCustomId('pmcancel').setLabel('Cancel').setStyle(ButtonStyle.Secondary)
        )
    ], `permissions you leave in neither list stay as they are.${children.length > 23 ? ' only the first 23 channels can be picked one by one.' : ''}`);
}

const permsPicks = (message) => {
    const out = { where: [], allow: [], deny: [] };
    const walk = (list) => {
        for (const c of list ?? []) {
            const field = { pmwhere: 'where', pmallow: 'allow', pmdeny: 'deny' }[String(c.customId ?? c.data?.custom_id ?? '').split(':')[0]];
            if (field) out[field] = (c.options ?? []).filter(o => o.default).map(o => o.value);
            walk(c.components);
        }
    };
    walk(message?.components);
    return out;
};

async function permsTargets(guild, roleId, categoryId) {
    const role = guild.roles.cache.get(roleId) ?? await guild.roles.fetch(roleId).catch(() => null);
    const category = guild.channels.cache.get(categoryId);
    return { role, category: category?.type === ChannelType.GuildCategory ? category : null };
}

async function runPermsCommand(interaction) {
    const { guild, options } = interaction;
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) return interaction.reply({ content: 'requires **Administrator**.', ephemeral: true });
    if (interaction.sourceMessage) return interaction.reply('`/perms` needs menus, so it only works as a slash command.');
    if (['sync', 'diff', 'copy', 'why'].includes(options.getSubcommand())) return permissionTools.execute(interaction);
    const me = guild.members.me;
    if (!me.permissions.has(PermissionFlagsBits.ManageRoles) || !me.permissions.has(PermissionFlagsBits.ManageChannels)) return interaction.reply({ content: 'okite needs **Manage Roles** and **Manage Channels** for this.', ephemeral: true });
    const role = options.getRole?.('role');
    const category = options.getChannel('category');
    if (!role || category?.type !== ChannelType.GuildCategory) return interaction.reply({ content: 'pick a role and a category.', ephemeral: true });
    if (options.getSubcommand() === 'set') return interaction.reply({ ...permsSetCard(role, category, { where: ['all'], allow: [], deny: [] }), flags: V2_FLAG | MessageFlags.Ephemeral });
    const targets = [category, ...categoryChildren(category)];
    const holding = targets.filter(c => c.permissionOverwrites?.cache?.has(role.id)).length;
    if (!holding) return interaction.reply({ content: `<@&${role.id}> has no permissions set in <#${category.id}> or its channels.`, ephemeral: true, allowedMentions: { parse: [] } });
    return interaction.reply({
        ...cardPayload(`remove <@&${role.id}>'s permissions from <#${category.id}> and every channel in it?\n> ${holding} of ${targets.length} have permissions set for it.`, [new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`pmclear:${role.id}:${category.id}`).setLabel('Remove').setStyle(ButtonStyle.Danger),
            new ButtonBuilder().setCustomId('pmcancel').setLabel('Cancel').setStyle(ButtonStyle.Secondary)
        )], 'the channels fall back to the category and server settings for this role.'),
        flags: V2_FLAG | MessageFlags.Ephemeral
    });
}

async function handlePermsComponent(interaction) {
    const [step, roleId, categoryId] = interaction.customId.split(':');
    if (step === 'pmcancel') return interaction.update(cardPayload('okay, nothing changed.'));
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) return interaction.reply({ content: 'requires **Administrator**.', ephemeral: true });
    const { role, category } = await permsTargets(interaction.guild, roleId, categoryId);
    if (!role || !category) return interaction.update(cardPayload('that role or category no longer exists.'));
    const reason = clip(`/perms by ${interaction.user.username} (${interaction.user.id})`, 500);

    if (step === 'pmwhere' || step === 'pmallow' || step === 'pmdeny') {
        const picks = permsPicks(interaction.message);
        picks[{ pmwhere: 'where', pmallow: 'allow', pmdeny: 'deny' }[step]] = interaction.values;
        if (step === 'pmwhere' && interaction.values.includes('all')) picks.where = ['all'];
        return interaction.update(permsSetCard(role, category, picks));
    }

    if (step === 'pmapply') {
        const picks = permsPicks(interaction.message);
        const both = picks.allow.filter(p => picks.deny.includes(p));
        if (both.length) return interaction.reply({ content: `${both.map(p => PERM_LABELS[p]).join(', ')} can't be allowed and denied at once.`, ephemeral: true });
        if (!picks.allow.length && !picks.deny.length) return interaction.reply({ content: 'pick at least one permission to allow or deny.', ephemeral: true });
        if (!picks.where.length) return interaction.reply({ content: 'pick where to apply it.', ephemeral: true });
        const children = categoryChildren(category);
        const targets = picks.where.includes('all') ? [category, ...children]
            : picks.where.map(id => (id === 'cat' ? category : children.find(c => c.id === id))).filter(Boolean);
        await interaction.update(cardPayload(`applying to ${targets.length} channel${targets.length === 1 ? '' : 's'}…`));
        const change = Object.fromEntries([...picks.allow.map(p => [p, true]), ...picks.deny.map(p => [p, false])]);
        let done = 0;
        const failed = [];
        for (const channel of targets) {
            const ok = await channel.permissionOverwrites.edit(role.id, change, { reason }).then(() => true).catch(err => { console.error('perms set error:', err.message); return false; });
            if (ok) done += 1; else failed.push(channel);
        }
        const lines = [
            `updated <@&${role.id}> in ${done} channel${done === 1 ? '' : 's'}.`,
            `\`-\` allowed: ${picks.allow.map(p => PERM_LABELS[p]).join(', ') || 'nothing'}`,
            `\`-\` denied: ${picks.deny.map(p => PERM_LABELS[p]).join(', ') || 'nothing'}`,
            ...(failed.length ? [`\`-\` failed in ${failed.slice(0, 10).map(c => `<#${c.id}>`).join(' ')}${failed.length > 10 ? ' …' : ''}`] : [])
        ];
        logInBackground(interaction.guild, {
            title: 'role permissions set',
            kind: 'server',
            color: COLORS.action,
            fields: [
                { name: 'role', value: `<@&${role.id}> (\`${role.name}\`)`, inline: true },
                { name: 'category', value: `<#${category.id}>`, inline: true },
                { name: 'moderator', value: who(interaction.user), inline: true },
                { name: 'channels', value: `${done} updated${failed.length ? `, ${failed.length} failed` : ''}`, inline: true },
                { name: 'allowed', value: picks.allow.map(p => PERM_LABELS[p]).join(', ') },
                { name: 'denied', value: picks.deny.map(p => PERM_LABELS[p]).join(', ') }
            ]
        });
        return interaction.editReply(cardPayload(lines.join('\n'), [], failed.length ? 'can only toggle permissions okite holds itself' : null));
    }

    if (step === 'pmclear') {
        const targets = [category, ...categoryChildren(category)].filter(c => c.permissionOverwrites?.cache?.has(role.id));
        await interaction.update(cardPayload(`removing from ${targets.length} channel${targets.length === 1 ? '' : 's'}…`));
        let done = 0;
        const failed = [];
        for (const channel of targets) {
            const ok = await channel.permissionOverwrites.delete(role.id, reason).then(() => true).catch(err => { console.error('perms clear error:', err.message); return false; });
            if (ok) done += 1; else failed.push(channel);
        }
        logInBackground(interaction.guild, {
            title: 'role permissions removed',
            kind: 'server',
            color: COLORS.action,
            fields: [
                { name: 'role', value: `<@&${role.id}> (\`${role.name}\`)`, inline: true },
                { name: 'category', value: `<#${category.id}>`, inline: true },
                { name: 'moderator', value: who(interaction.user), inline: true },
                { name: 'channels', value: `${done} cleared${failed.length ? `, ${failed.length} failed` : ''}`, inline: true }
            ]
        });
        return interaction.editReply(cardPayload(`removed <@&${role.id}>'s permissions from ${done} channel${done === 1 ? '' : 's'}.${failed.length ? `\n\`-\` failed in ${failed.slice(0, 10).map(c => `<#${c.id}>`).join(' ')}` : ''}`));
    }
    return null;
}

async function renderAvatarCard(guild, user, requesterId) {
    const member = await guild.members.fetch(user.id).catch(() => null);
    const activeHash = member?.avatar ?? user.avatar ?? '';
    const isAnimated = activeHash.startsWith('a_');
    const ext = isAnimated ? 'gif' : 'png';
    const avatarUrl = member?.displayAvatarURL({ extension: ext, size: 1024, ...(isAnimated ? {} : { forceStatic: true }) })
        || user.displayAvatarURL({ extension: ext, size: 1024, ...(isAnimated ? {} : { forceStatic: true }) });
    const staticUrl = member?.displayAvatarURL({ extension: 'png', size: 512, forceStatic: true }) || user.displayAvatarURL({ extension: 'png', size: 512, forceStatic: true });
    let cardFile = null;
    try {
        const res = await fetchAttachment(staticUrl, { signal: AbortSignal.timeout(8000) });
        if (res.ok) {
            const raw = Buffer.from(await res.arrayBuffer());
            const composed = renderAvatarBackdrop(raw, { decodePng, encodePng });
            if (composed) cardFile = new AttachmentBuilder(composed, { name: 'avatar-card.png' });
        }
    } catch {}
    const icon = await userEmoji(client.user);
    const ts = Math.floor(Date.now() / 1000);
    const container = new ContainerBuilder()
        .addMediaGalleryComponents(
            new MediaGalleryBuilder().addItems(
                new MediaGalleryItemBuilder().setURL(cardFile ? 'attachment://avatar-card.png' : avatarUrl)
            )
        )
        .addSeparatorComponents(divider())
        .addTextDisplayComponents(textBlock(`-# ${icon ? `${icon} | ` : ''}\`${user.id}\` | <t:${ts}:t>`));
    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`avdel:${requesterId}:${user.id}`).setLabel('Purge').setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setLabel('Open in browser').setStyle(ButtonStyle.Link).setURL(avatarUrl)
    );
    return { flags: V2_FLAG, components: [container, row], ...(cardFile ? { files: [cardFile] } : {}), allowedMentions: { parse: [] } };
}

async function runExtraCommand(interaction, { isMod, isManager }) {
    if (interaction.commandName === 'perms') return runPermsCommand(interaction);
    const { commandName } = interaction;
    if (commandName === 'serverinfo') return interaction.reply(await renderServerInfo(interaction.guild));
    if (commandName === 'modmail') return runModmailCommand(interaction, { isMod, isManager });
    if (commandName === 'roles') return interaction.reply({ ...(await renderRoles(interaction.guild, 0)), flags: V2_FLAG | MessageFlags.Ephemeral });
    if (commandName === 'voice') return runVoiceCommand(interaction);
    if (commandName === 'banner') {
        if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild) && !interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
            return interaction.reply({ content: 'missing permission: **Manage Server**', ephemeral: true });
        }
        return runBannerCommand(interaction);
    }
    if (commandName === 'welcome' || commandName === 'autorole' || commandName === 'reactionroles') {
        if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild) && !interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
            return interaction.reply({ content: 'missing permission: **Manage Server**', ephemeral: true });
        }
        if (commandName === 'welcome') return runWelcomeCommand(interaction);
        if (commandName === 'autorole') return runAutoRoleCommand(interaction);
        return runReactionRolesCommand(interaction);
    }
    if (commandName === 'warden') {
        const group = interaction.options.getSubcommandGroup?.();
        if (group === 'overview') {
            if (!isManager) return interaction.reply({ content: 'missing permission: **Manage Channels**', ephemeral: true });
            const cfg = (process.env.MONGODB_URI ? await getCachedGuildConfig(interaction.guild.id) : config) ?? {};
            const lines = [
                `\`-\` gate: **${cfg.joinGateEnabled ? 'on' : 'off'}** (${cfg.joinGateDays ?? 7}d / ${cfg.joinGateAction ?? 'kick'})`,
                `\`-\` antiraid: **${cfg.antiRaidEnabled ? 'on' : 'off'}** (${cfg.antiRaidThreshold ?? 4} joins / ${cfg.antiRaidWindowSeconds ?? 60}s)`,
                `\`-\` velocity: **${cfg.wardenVelocityEnabled ? 'on' : 'off'}** (${cfg.wardenVelocityJoins ?? DEFAULT_VELOCITY.joins} joins / ${cfg.wardenVelocityWindow ?? DEFAULT_VELOCITY.windowSeconds}s / churn ${cfg.wardenVelocityChurn ?? DEFAULT_VELOCITY.churnCount})`
            ];
            return interaction.reply({ content: lines.join('\n'), ephemeral: true });
        }
        if (group === 'antiraid') {
            if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild) && !interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
                return interaction.reply({ content: 'missing permission: **Manage Server**', ephemeral: true });
            }
            return runAntiRaidCommand(interaction);
        }
        if (group === 'velocity') {
            if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild) && !interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
                return interaction.reply({ content: 'missing permission: **Manage Server**', ephemeral: true });
            }
            return runVelocityCommand(interaction);
        }
        if (!isManager) return interaction.reply({ content: 'missing permission: **Manage Channels**', ephemeral: true });
        return runJoinGateCommand(interaction);
    }
    if (commandName === 'sentinel') {
        if (!isManager) return interaction.reply({ content: 'missing permission: **Manage Channels**', ephemeral: true });
        return runSentinelCommand(interaction);
    }
    if (commandName === 'vanguard') {
        if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild) && !interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
            return interaction.reply({ content: 'missing permission: **Manage Server**', ephemeral: true });
        }
        const group = interaction.options.getSubcommandGroup?.();
        if (group === 'overview') {
            const cfg = (process.env.MONGODB_URI ? await getCachedGuildConfig(interaction.guild.id) : config) ?? {};
            const lines = [
                `\`-\` antinuke: **${cfg.antiNukeEnabled ? 'on' : 'off'}** (${cfg.antiNukeBanLimit ?? 5} bans / ${cfg.antiNukeKickLimit ?? 7} kicks / ${cfg.antiNukeWindowMinutes ?? 10}m | ${cfg.antiNukeMuteLimit ?? 10} mutes / ${cfg.antiNukeMuteWindowMinutes ?? 30}m | proxy: ${cfg.antiNukeProxyMod ? 'on' : 'off'})`,
                `\`-\` integrity: **${cfg.vanguardIntegrityEnabled ? 'on' : 'off'}** (bots: ${cfg.vanguardWatchBots === false ? 'off' : 'on'} / webhooks: ${cfg.vanguardWatchWebhooks === false ? 'off' : 'on'} / perms: ${cfg.vanguardWatchPerms === false ? 'off' : 'on'} / creates: ${cfg.vanguardCreateLimit ?? DEFAULT_INTEGRITY.createLimit})`
            ];
            return interaction.reply({ content: lines.join('\n'), ephemeral: true });
        }
        if (group === 'integrity') return runIntegrityCommand(interaction);
        return runAntiNukeCommand(interaction);
    }
    if (commandName === 'antiraid') {
        if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild) && !interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
            return interaction.reply({ content: 'missing permission: **Manage Server**', ephemeral: true });
        }
        return runAntiRaidCommand(interaction);
    }
    if (commandName === 'antinuke') {
        if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild) && !interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
            return interaction.reply({ content: 'missing permission: **Manage Server**', ephemeral: true });
        }
        return runAntiNukeCommand(interaction);
    }
    if (commandName === 'avatarconfig') {
        if (!isManager) return interaction.reply({ content: 'missing permission: **Manage Channels**', ephemeral: true });
        const wanted = interaction.options.getBoolean('enabled');
        const current = Boolean((process.env.MONGODB_URI ? await getCachedGuildConfig(interaction.guildId).catch(() => null) : config)?.avatarCommandEnabled);
        if (wanted === null || wanted === undefined) return interaction.reply({ content: `avatar command: **${current ? 'on' : 'off'}**`, ephemeral: true });
        await saveGuildPatch(interaction.guildId, { avatarCommandEnabled: wanted });
        return interaction.reply({ content: `avatar command: **${wanted ? 'on' : 'off'}**`, ephemeral: true });
    }
    if (commandName === 'responses') {
        if (!isManager) return interaction.reply({ content: 'missing permission: **Manage Channels**', ephemeral: true });
        const wanted = interaction.options.getBoolean('enabled');
        const current = (process.env.MONGODB_URI ? await getCachedGuildConfig(interaction.guildId).catch(() => null) : config)?.responsesEnabled !== false;
        if (wanted === null || wanted === undefined) return interaction.reply({ content: `responses: **${current ? 'on' : 'off'}**`, ephemeral: true });
        await saveGuildPatch(interaction.guildId, { responsesEnabled: wanted });
        return interaction.reply({ content: `responses: **${wanted ? 'on' : 'off'}**`, ephemeral: true });
    }
    if (commandName === 'nativeinfractions') {
        if (!isManager) return interaction.reply({ content: 'missing permission: **Manage Channels**', ephemeral: true });
        const bans = interaction.options.getBoolean('bans');
        const kicks = interaction.options.getBoolean('kicks');
        const mutes = interaction.options.getBoolean('mutes');
        const patch = {};
        if (bans !== null && bans !== undefined) patch.nativeBanInfractions = bans;
        if (kicks !== null && kicks !== undefined) patch.nativeKickInfractions = kicks;
        if (mutes !== null && mutes !== undefined) patch.nativeMuteInfractions = mutes;
        const current = (process.env.MONGODB_URI ? await getCachedGuildConfig(interaction.guildId).catch(() => null) : config) ?? {};
        if (Object.keys(patch).length) await saveGuildPatch(interaction.guildId, patch);
        const eff = { ...current, ...patch };
        return interaction.reply({
            content: [
                'native infractions:',
                `\`-\` bans: **${eff.nativeBanInfractions === false ? 'off' : 'on'}**`,
                `\`-\` kicks: **${eff.nativeKickInfractions === false ? 'off' : 'on'}**`,
                `\`-\` mutes: **${eff.nativeMuteInfractions ? 'on' : 'off'}**`
            ].join('\n'),
            ephemeral: true
        });
    }
    if (commandName === 'scheduled') return runScheduledCommand(interaction);
    if (commandName === 'avatar') {
        const avCfg = process.env.MONGODB_URI ? await getCachedGuildConfig(interaction.guildId).catch(() => null) : config;
        if (!avCfg?.avatarCommandEnabled) return interaction.reply({ content: 'avatar command is off in this server.', ephemeral: true });
        return interaction.reply(await renderAvatarCard(interaction.guild, interaction.options.getUser('user') ?? interaction.user, interaction.user.id));
    }
    if (['joingate', 'lockdown'].includes(commandName) && !isManager) return interaction.reply({ content: 'missing permission: **Manage Channels**', ephemeral: true });
    if (commandName === 'joingate') return runJoinGateCommand(interaction);
    if (commandName === 'lockdown') return runLockdownCommand(interaction);
    if (!isMod) return interaction.reply({ content: 'missing permission: **Manage Messages**', ephemeral: true });
    if (commandName === 'whois') return interaction.reply(await renderWhois(interaction.guild, interaction.options.getUser('user') ?? interaction.user));
    if (commandName === 'invites') return runInvitesCommand(interaction);
    if (commandName === 'note') return runNoteCommand(interaction);
    if (commandName === 'modstats') {
        const days = Math.min(365, Math.max(1, interaction.options.getInteger('days') ?? 30));
        await interaction.deferReply({ ephemeral: true });
        return interaction.editReply(await renderModStats(interaction.guild, days, interaction.options.getUser('moderator')));
    }
    return null;
}

const EXTRA_COMMANDS = ['serverinfo', 'modmail', 'roles', 'voice', 'joingate', 'warden', 'sentinel', 'vanguard', 'banner', 'lockdown', 'antiraid', 'antinuke', 'whois', 'avatar', 'avatarconfig', 'responses', 'nativeinfractions', 'scheduled', 'invites', 'note', 'modstats', 'perms', 'welcome', 'autorole', 'reactionroles'];

async function runScheduledCommand(interaction) {
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
        return interaction.reply({ content: 'requires **Administrator**.', ephemeral: true });
    }
    const sub = interaction.options.getSubcommand();
    const guildId = interaction.guildId;
    if (sub === 'list') {
        const rows = await scheduledStore.listPending(guildId).catch(() => null);
        if (!rows) return interaction.reply({ content: 'couldn\'t load scheduled messages.', ephemeral: true });
        if (!rows.length) return interaction.reply({ content: 'no pending scheduled messages.', ephemeral: true });
        const lines = rows.map(r => {
            const ts = Math.floor(new Date(r.send_at).getTime() / 1000);
            const snippet = r.content ? ` "${clip(r.content.replace(/\s+/g, ' '), 60)}"` : '';
            const fileTag = r.files?.length ? ` [+${r.files.length} file${r.files.length === 1 ? '' : 's'}]` : '';
            return `\`${r.id.slice(0, 8)}\` <#${r.channel_id}> <t:${ts}:f> (<t:${ts}:R>)${snippet}${fileTag}`;
        });
        return interaction.reply(cardPayload(`**scheduled messages (${rows.length}/${MAX_PENDING_PER_GUILD})**\n${lines.join('\n')}`, { color: COLORS.info }));
    }
    if (sub === 'cancel') {
        const needle = String(interaction.options.getString('id') || '').trim().toLowerCase();
        if (!needle) return interaction.reply({ content: 'give a scheduled message ID.', ephemeral: true });
        const rows = await scheduledStore.listPending(guildId).catch(() => []);
        const matches = rows.filter(r => r.id.toLowerCase() === needle || r.id.toLowerCase().startsWith(needle));
        if (!matches.length) return interaction.reply({ content: `no pending scheduled message matching \`${needle}\`.`, ephemeral: true });
        if (matches.length > 1) return interaction.reply({ content: `ambiguous ID \`${needle}\` (matched ${matches.length}). give more characters.`, ephemeral: true });
        const target = matches[0];
        const canceled = await scheduledStore.cancel(guildId, target.id).catch(() => null);
        if (!canceled) return interaction.reply({ content: 'that scheduled message is no longer pending.', ephemeral: true });
        deleteScheduledFiles(SCHEDULED_DIR, canceled.id);
        logInBackground(interaction.guild, {
            title: 'scheduled message canceled',
            kind: 'moderation',
            color: COLORS.info,
            fields: [
                { name: 'id', value: `\`${canceled.id.slice(0, 8)}\``, inline: true },
                { name: 'channel', value: `<#${canceled.channel_id}>`, inline: true },
                { name: 'moderator', value: who(interaction.user), inline: true },
                { name: 'message', value: canceled.content ? clip(canceled.content, 1000) : '' }
            ]
        });
        return interaction.reply({ content: `canceled \`${canceled.id.slice(0, 8)}\` for <#${canceled.channel_id}>.`, ephemeral: true });
    }
    return null;
}

let scheduledSweepRunning = false;
async function sweepScheduledMessages() {
    if (!database || !client.isReady() || scheduledSweepRunning) return;
    scheduledSweepRunning = true;
    try {
        const due = await scheduledStore.claimDue(new Date().toISOString(), 10);
        for (const row of due) {
            const cleanup = () => deleteScheduledFiles(SCHEDULED_DIR, row.id);
            const guild = client.guilds.cache.get(row.guild_id);
            if (!guild) {
                await scheduledStore.markFailed(row.id, 'failed', 'guild unavailable');
                cleanup();
                continue;
            }
            const overdueMs = Date.now() - new Date(row.send_at).getTime();
            if (overdueMs > OVERDUE_GRACE_MS) {
                await scheduledStore.markFailed(row.id, 'missed', 'bot offline past grace window');
                cleanup();
                logInBackground(guild, {
                    title: 'scheduled message missed',
                    kind: 'moderation',
                    color: COLORS.action,
                    fields: [
                        { name: 'id', value: `\`${row.id.slice(0, 8)}\``, inline: true },
                        { name: 'channel', value: `<#${row.channel_id}>`, inline: true },
                        { name: 'scheduled for', value: `<t:${Math.floor(new Date(row.send_at).getTime() / 1000)}:F>` },
                        { name: 'reason', value: 'overdue past 60m grace window' }
                    ]
                });
                continue;
            }
            const channel = guild.channels.cache.get(row.channel_id) || await guild.channels.fetch(row.channel_id).catch(() => null);
            if (!channel?.isTextBased?.()) {
                await scheduledStore.markFailed(row.id, 'failed', 'channel deleted or not text-based');
                cleanup();
                logInBackground(guild, {
                    title: 'scheduled message failed',
                    kind: 'moderation',
                    color: COLORS.danger,
                    fields: [
                        { name: 'id', value: `\`${row.id.slice(0, 8)}\``, inline: true },
                        { name: 'reason', value: 'channel missing or not text-based' }
                    ]
                });
                continue;
            }
            const authorMember = row.author_id === guild.ownerId ? { permissions: { has: () => true } } : await guild.members.fetch({ user: row.author_id, force: true }).catch(() => null);
            if (!authorMember?.permissions?.has(PermissionFlagsBits.Administrator)) {
                await scheduledStore.markFailed(row.id, 'failed', 'author no longer has Administrator');
                cleanup();
                logInBackground(guild, {
                    title: 'scheduled message failed',
                    kind: 'moderation',
                    color: COLORS.danger,
                    fields: [
                        { name: 'id', value: `\`${row.id.slice(0, 8)}\``, inline: true },
                        { name: 'channel', value: `<#${channel.id}>`, inline: true },
                        { name: 'author', value: `<@${row.author_id}>`, inline: true },
                        { name: 'reason', value: 'author no longer has Administrator' }
                    ]
                });
                continue;
            }
            const { attachments, missing } = loadScheduledFiles(SCHEDULED_DIR, row.id, row.files);
            if (!row.content && !attachments.length) {
                await scheduledStore.markFailed(row.id, 'failed', missing.length ? `missing files: ${missing.join(', ')}` : 'empty payload');
                cleanup();
                logInBackground(guild, {
                    title: 'scheduled message failed',
                    kind: 'moderation',
                    color: COLORS.danger,
                    fields: [
                        { name: 'id', value: `\`${row.id.slice(0, 8)}\``, inline: true },
                        { name: 'channel', value: `<#${channel.id}>`, inline: true },
                        { name: 'reason', value: missing.length ? `missing files: ${missing.join(', ')}` : 'empty payload' }
                    ]
                });
                continue;
            }
            const wantsPing = /@(everyone|here)\b/.test(row.content || '');
            const canPing = wantsPing && channel.permissionsFor(guild.members.me)?.has(PermissionFlagsBits.MentionEveryone);
            let sent;
            try {
                sent = await channel.send({
                    content: row.content || undefined,
                    files: attachments,
                    allowedMentions: { parse: canPing ? ['users', 'roles', 'everyone'] : ['users', 'roles'] }
                });
            } catch (err) {
                await scheduledStore.markFailed(row.id, 'failed', err.message);
                cleanup();
                logInBackground(guild, {
                    title: 'scheduled message failed',
                    kind: 'moderation',
                    color: COLORS.danger,
                    fields: [
                        { name: 'id', value: `\`${row.id.slice(0, 8)}\``, inline: true },
                        { name: 'channel', value: `<#${channel.id}>`, inline: true },
                        { name: 'reason', value: clip(err.message || 'send failed', 300) }
                    ]
                });
                continue;
            }
            await scheduledStore.markSent(row.id, { messageId: sent.id, url: sent.url });
            cleanup();
            logInBackground(guild, {
                title: overdueMs > 2 * 60 * 1000 ? 'scheduled message sent by okite (late)' : 'scheduled message sent by okite',
                kind: 'moderation',
                color: COLORS.info,
                fields: [
                    { name: 'id', value: `\`${row.id.slice(0, 8)}\``, inline: true },
                    { name: 'channel', value: `<#${channel.id}>`, inline: true },
                    { name: 'moderator', value: `<@${row.author_id}>`, inline: true },
                    { name: 'message', value: row.content ? clip(row.content, 1000) : '' },
                    { name: 'files', value: (row.files || []).map(describeAttachment).join('\n') },
                    { name: 'missing files', value: missing.length ? missing.join(', ') : '' },
                    { name: 'pinged', value: canPing ? (/@everyone\b/.test(row.content) ? '@everyone' : '@here') : '' },
                    { name: 'link', value: sent.url }
                ]
            });
        }
    } finally {
        scheduledSweepRunning = false;
    }
}

function antiRaidRow(waveId, { paused = true, slowmodeActive = false, slowmodeSeconds = 15, canUnban = false, resumed = false, reverted = false, unbanned = false } = {}) {
    const row = new ActionRowBuilder();
    if (paused || resumed) {
        row.addComponents(new ButtonBuilder().setCustomId(`ar:resume:${waveId}`).setLabel(resumed ? 'Invites Resumed' : 'Resume Invites').setStyle(ButtonStyle.Secondary).setDisabled(resumed));
    }
    if (slowmodeActive) {
        row.addComponents(new ButtonBuilder().setCustomId(`ar:unslow:${waveId}`).setLabel('Revert Slowmode').setStyle(ButtonStyle.Secondary));
    } else if (reverted) {
        row.addComponents(new ButtonBuilder().setCustomId(`ar:unslow:${waveId}`).setLabel('Slowmode Reverted').setStyle(ButtonStyle.Secondary).setDisabled(true));
    } else {
        row.addComponents(new ButtonBuilder().setCustomId(`ar:slow:${waveId}`).setLabel(`Slowmode (${slowmodeSeconds}s)`).setStyle(ButtonStyle.Primary));
    }
    if (canUnban || unbanned) {
        row.addComponents(new ButtonBuilder().setCustomId(`ar:unban:${waveId}`).setLabel(unbanned ? 'Wave Unbanned' : 'Unban Wave').setStyle(ButtonStyle.Danger).setDisabled(unbanned));
    }
    return row;
}

async function applyGuildSlowmode(guild, seconds, reason) {
    const me = guild.members.me;
    const backup = [];
    for (const channel of guild.channels.cache.values()) {
        if (channel.type !== ChannelType.GuildText) continue;
        if (!channel.permissionsFor(me)?.has(PermissionFlagsBits.ManageChannels)) continue;
        const prev = channel.rateLimitPerUser ?? 0;
        if (prev === seconds) continue;
        const ok = await channel.setRateLimitPerUser(seconds, reason).then(() => true).catch(() => false);
        if (ok) backup.push({ id: channel.id, prev });
    }
    return backup;
}

async function revertGuildSlowmode(guild, backup, reason) {
    let restored = 0;
    for (const entry of backup) {
        const channel = guild.channels.cache.get(entry.id) ?? await guild.channels.fetch(entry.id).catch(() => null);
        if (!channel || typeof channel.setRateLimitPerUser !== 'function') continue;
        const ok = await channel.setRateLimitPerUser(entry.prev, reason).then(() => true).catch(() => false);
        if (ok) restored++;
    }
    return restored;
}

async function triggerAntiRaid(guild, guildCfg) {
    if (antiRaidRunning.has(guild.id)) return;
    const threshold = guildCfg.antiRaidThreshold ?? 4;
    const windowMs = (guildCfg.antiRaidWindowSeconds ?? 60) * 1000;
    const chainEnabled = guildCfg.antiRaidChainEnabled !== false;
    const chainWindowMs = (guildCfg.antiRaidChainMinutes ?? 10) * 60_000;
    const events = antiRaid.recentJoins(guild.id, Math.max(windowMs, chainWindowMs));
    const wave = evaluateWave(events, { threshold, windowMs, chainEnabled, chainWindowMs });
    if (!wave) return;

    const freshIds = antiRaid.filterUnhandled(guild.id, wave.users);
    if (!freshIds.length) return;

    antiRaidRunning.add(guild.id);
    try {
        const allowed = new Set(guildCfg.joinGateAllowed || []);
        const me = guild.members.me;
        const eligible = [];
        for (const id of freshIds) {
            if (id === guild.ownerId || allowed.has(id) || id === client.user.id) continue;
            const m = await guild.members.fetch(id).catch(() => null);
            if (!m || m.user?.bot) continue;
            if (m.permissions.has(PermissionFlagsBits.ManageMessages) || m.permissions.has(PermissionFlagsBits.ModerateMembers) || m.permissions.has(PermissionFlagsBits.KickMembers) || m.permissions.has(PermissionFlagsBits.BanMembers) || m.permissions.has(PermissionFlagsBits.Administrator)) continue;
            if (me && m.roles.highest.position >= me.roles.highest.position) continue;
            eligible.push(m);
        }
        if (!eligible.length) return;

        antiRaid.markHandled(guild.id, eligible.map(m => m.id));
        const targetSet = new Set(eligible.map(m => m.id));
        const reason = `anti-raid: ${wave.summary.replace(/`/g, '')}`;
        const banned = [];
        const bannedRecords = [];
        const failed = [];
        for (const m of eligible) {
            const ok = await guild.members.ban(m.id, { deleteMessageSeconds: 3600, reason: clip(reason, 500) }).then(() => true).catch(() => false);
            if (ok) {
                banned.push(m.id);
                const inf = await createInfraction({
                    guild_id: guild.id,
                    target_user_id: m.id,
                    moderator_id: client.user.id,
                    action_type: 'ban',
                    reason: clip(reason, 500),
                    status: 'active'
                }).catch(() => null);
                bannedRecords.push({ member: m, infraction: inf });
            } else {
                failed.push(m.id);
            }
        }
        if (bannedRecords.length <= 10) {
            for (const { member: m, infraction: inf } of bannedRecords) {
                logInBackground(guild, {
                    title: inf ? `member banned: infraction #${inf.case_number}` : 'member banned',
                    kind: 'moderation',
                    color: COLORS.danger,
                    fields: [
                        { name: 'user', value: who(m.user ?? { id: m.id, username: m.id }), inline: true },
                        { name: 'moderator', value: who(client.user), inline: true },
                        { name: 'reason', value: clip(reason, 500) }
                    ]
                });
            }
        } else {
            const lines = bannedRecords.map(({ member: m, infraction: inf }) => `${m.id} (${m.user?.username ?? 'unknown'})${inf ? ` - infraction #${inf.case_number}` : ''}`);
            logInBackground(guild, {
                title: `member banned (batch: ${bannedRecords.length})`,
                kind: 'moderation',
                color: COLORS.danger,
                fields: [
                    { name: 'moderator', value: who(client.user), inline: true },
                    { name: 'banned', value: String(bannedRecords.length), inline: true },
                    { name: 'reason', value: clip(reason, 500) }
                ],
                file: { name: `warden-bans-${Date.now()}.txt`, content: lines.join('\n') }
            });
        }

        const pauseUntil = new Date(Date.now() + 86400e3);
        const paused = await guild.editIncidentActions({ invitesDisabledUntil: pauseUntil }).then(() => true).catch(() => false);

        const revoked = [];
        const liveInvites = await guild.invites.fetch().catch(() => null);
        if (liveInvites) {
            const codeSet = new Set(wave.codes);
            for (const inv of liveInvites.values()) {
                if (guild.vanityURLCode && inv.code === guild.vanityURLCode) continue;
                const byWave = inv.inviterId && targetSet.has(inv.inviterId);
                if (!codeSet.has(inv.code) && !byWave) continue;
                const ok = await inv.delete(clip(reason, 500)).then(() => true).catch(() => false);
                if (ok) {
                    revoked.push(inv.code);
                    inviteTracker.onDelete(inv);
                }
            }
        }

        const autoSlow = guildCfg.antiRaidSlowmode >= 5 && guildCfg.antiRaidSlowmode <= 60 ? guildCfg.antiRaidSlowmode : 0;
        const slowBackup = autoSlow ? await applyGuildSlowmode(guild, autoSlow, 'anti-raid slowmode') : [];
        const btnSlow = autoSlow || 15;

        const saved = antiRaid.saveWave({
            guildId: guild.id,
            kind: wave.kind,
            summary: wave.summary,
            userIds: eligible.map(m => m.id),
            inviteCodes: wave.codes,
            bannedIds: banned,
            revokedCodes: revoked,
            slowmodeBackup: slowBackup,
            slowmodeSeconds: btnSlow,
            invitesPausedUntil: paused ? pauseUntil.toISOString() : null
        });

        const waveId = saved?.id ?? 'unknown';
        await loadPictureEmojis();
        const facts = [
            `> Safeguard: anti-raid`,
            `> Trigger: ${wave.summary}`,
            `> Banned: ${banned.length}${failed.length ? ` (${failed.length} failed)` : ''}`,
            `> Invites: ${paused ? `paused until <t:${Math.floor(pauseUntil.getTime() / 1000)}:f>` : 'failed to pause (check Manage Server)'}`,
            `> Revoked: ${revoked.length ? revoked.map(c => `\`${c}\``).join(', ') : 'none'}`,
            `> Slowmode: ${slowBackup.length ? `${autoSlow}s across ${slowBackup.length} channels` : 'off'}`
        ].join('\n');
        const membersList = eligible.slice(0, 15).map(m => cardUser(m.user ?? { id: m.id, username: m.id }, m.id)).join('\n')
            + (eligible.length > 15 ? `\n+${eligible.length - 15} more` : '');
        const head = eventTitle('warden', 'Triggered Warden');
        const raidBanner = await resolveBanner(guild.id, 'warden');
        const container = new ContainerBuilder();
        addBannerBlock(container, raidBanner);
        container.addTextDisplayComponents(textBlock(head))
            .addSeparatorComponents(divider());
        containerHeader(container, facts, guild.iconURL?.({ size: 256 }) || okiteIcon());
        container
            .addSeparatorComponents(divider())
            .addTextDisplayComponents(textBlock(`Accounts (${eligible.length})\n${quoteBlock(clip(membersList, 1400))}`))
            .addSeparatorComponents(divider())
            .addTextDisplayComponents(textBlock(`-# <t:${Math.floor(Date.now() / 1000)}:f>`));
        const raidRow = antiRaidRow(waveId, {
            paused,
            slowmodeActive: slowBackup.length > 0,
            slowmodeSeconds: btnSlow,
            canUnban: banned.length > 0
        });

        const channel = await getLogChannel(guild, 'security');
        if (channel) {
            const pingRole = guildCfg.wardenAntiRaidPingModRole ? (guildCfg.modRoleId || null) : null;
            await channel.send({
                components: [container, raidRow],
                flags: V2_FLAG,
                ...(raidBanner ? { files: [raidBanner.file()] } : {}),
                allowedMentions: pingRole ? { parse: [], roles: [pingRole] } : { parse: [] }
            }).catch(err => console.error('anti-raid alert error:', err.message));
        }
    } finally {
        antiRaidRunning.delete(guild.id);
    }
}

async function handleAntiRaidButton(interaction) {
    const [, action, waveId] = interaction.customId.split(':');
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild) && !interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
        return interaction.reply({ content: 'requires **Manage Server**.', ephemeral: true });
    }
    if (action === 'unban' && !interaction.memberPermissions?.has(PermissionFlagsBits.BanMembers) && !interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
        return interaction.reply({ content: 'requires **Ban Members**.', ephemeral: true });
    }
    const wave = antiRaid.getWave(waveId);
    if (!wave || wave.guild_id !== interaction.guildId) return interaction.reply({ content: 'anti-raid wave not found.', ephemeral: true });
    await interaction.deferReply({ ephemeral: true });

    const guild = interaction.guild;
    const cfg = process.env.MONGODB_URI ? await getCachedGuildConfig(guild.id).catch(() => null) : null;
    const slowSecs = wave.slowmode_seconds || cfg?.antiRaidSlowmode || 15;
    let note = '';

    if (action === 'resume') {
        const ok = await guild.editIncidentActions({ invitesDisabledUntil: null }).then(() => true).catch(() => false);
        if (!ok) return interaction.editReply('failed to resume invites. check bot permissions.');
        antiRaid.updateWave(waveId, { invites_paused_until: null, status: 'lifted', lifted_at: new Date().toISOString() });
        note = 'invites resumed.';
        logInBackground(guild, { title: 'anti-raid lifted', kind: 'moderation', color: COLORS.good, fields: [{ name: 'moderator', value: who(interaction.user), inline: true }, { name: 'action', value: 'invites resumed', inline: true }] });
    } else if (action === 'slow') {
        const clamped = Math.min(60, Math.max(5, slowSecs));
        const backup = await applyGuildSlowmode(guild, clamped, `anti-raid slowmode by ${interaction.user.username}`);
        antiRaid.updateWave(waveId, { slowmode_backup: backup, slowmode_seconds: clamped });
        note = `set **${clamped}s** slowmode across **${backup.length}** channels.`;
        logInBackground(guild, { title: 'anti-raid lifted', kind: 'moderation', color: COLORS.info, fields: [{ name: 'moderator', value: who(interaction.user), inline: true }, { name: 'action', value: `slowmode ${clamped}s (${backup.length} channels)`, inline: true }] });
    } else if (action === 'unslow') {
        const restored = await revertGuildSlowmode(guild, wave.slowmode_backup, `anti-raid slowmode reverted by ${interaction.user.username}`);
        antiRaid.updateWave(waveId, { slowmode_backup: [] });
        note = `reverted slowmode on **${restored}** channels.`;
        logInBackground(guild, { title: 'anti-raid lifted', kind: 'moderation', color: COLORS.good, fields: [{ name: 'moderator', value: who(interaction.user), inline: true }, { name: 'action', value: `slowmode reverted (${restored} channels)`, inline: true }] });
    } else if (action === 'unban') {
        let count = 0;
        for (const id of wave.banned_ids) {
            const ok = await guild.members.unban(id, `anti-raid wave ${waveId} unbanned by ${interaction.user.username}`).then(() => true).catch(() => false);
            if (ok) count++;
        }
        antiRaid.updateWave(waveId, { banned_ids: [], status: 'unbanned' });
        note = `unbanned **${count}** of **${wave.banned_ids.length}** users.`;
        logInBackground(guild, { title: 'anti-raid wave unbanned', kind: 'moderation', color: COLORS.good, fields: [{ name: 'moderator', value: who(interaction.user), inline: true }, { name: 'unbanned', value: String(count), inline: true }] });
    }

    const updated = antiRaid.getWave(waveId);
    if (interaction.message && updated) {
        const prevIds = new Set();
        for (const c of interaction.message.components) {
            const walk = (n) => { if (n?.customId) prevIds.add(n.customId); n?.components?.forEach(walk); };
            walk(c);
        }
        const row = antiRaidRow(waveId, {
            paused: Boolean(updated.invites_paused_until),
            resumed: action === 'resume' || (!updated.invites_paused_until && prevIds.has(`ar:resume:${waveId}`)),
            slowmodeActive: updated.slowmode_backup.length > 0,
            reverted: action === 'unslow' || (updated.slowmode_backup.length === 0 && prevIds.has(`ar:unslow:${waveId}`)),
            slowmodeSeconds: updated.slowmode_seconds || slowSecs,
            canUnban: updated.banned_ids.length > 0,
            unbanned: action === 'unban' || (!updated.banned_ids.length && prevIds.has(`ar:unban:${waveId}`))
        });
        const nextComponents = interaction.message.components.map(c => {
            const j = c.toJSON();
            if (j.type === ComponentType.ActionRow && j.components?.some(b => b.custom_id?.startsWith('ar:'))) return row.toJSON();
            if (Array.isArray(j.components)) {
                j.components = j.components.map(child => child.type === ComponentType.ActionRow && child.components?.some(b => b.custom_id?.startsWith('ar:')) ? row.toJSON() : child);
            }
            return j;
        });
        await interaction.message.edit({ components: nextComponents }).catch(() => null);
    }
    return interaction.editReply(note);
}

async function canUseProxyMod(guild, member) {
    if (!guild || !member) return false;
    const cfg = process.env.MONGODB_URI ? await getCachedGuildConfig(guild.id) : config;
    if (!cfg?.antiNukeProxyMod || !cfg.modRoleId) return false;
    if (!hasModRole(member, cfg.modRoleId)) return false;
    return !antiNukeStore.getActiveForUser(guild.id, member.id);
}

async function isSealedLogChannel(guildId, channelId, perms) {
    if (!guildId || !channelId) return false;
    if (perms?.has?.(PermissionFlagsBits.Administrator)) return false;
    const cfg = process.env.MONGODB_URI ? await getCachedGuildConfig(guildId) : config;
    return isProtectedChannel(channelId, cfg, Object.values(LOG_KINDS));
}

function isAdminOnlyChannel(channel) {
    if (!channel?.guild) return false;
    const target = channel.isThread?.() ? channel.parent : channel;
    if (!target?.permissionsFor) return false;
    const guild = target.guild;
    const everyonePerms = target.permissionsFor(guild.roles.everyone);
    if (!everyonePerms || everyonePerms.has(PermissionFlagsBits.ViewChannel)) return false;
    const overwrites = target.permissionOverwrites?.cache;
    if (!overwrites) return false;
    for (const ow of overwrites.values()) {
        if (!ow?.allow?.has?.(PermissionFlagsBits.ViewChannel)) continue;
        if (ow.id === guild.id || ow.id === client.user?.id) continue;
        if (ow.type === OverwriteType.Role) {
            const role = guild.roles.cache.get(ow.id);
            if (!role || role.managed) continue;
            if (!role.permissions?.has?.(PermissionFlagsBits.Administrator)) return false;
        } else if (ow.type === OverwriteType.Member) {
            const member = guild.members.cache.get(ow.id);
            if (!member || !member.permissions?.has?.(PermissionFlagsBits.Administrator)) return false;
        }
    }
    return true;
}

const adminFetchAt = new Map();
async function vanguardAdminUsers(guild, excludeIds = []) {
    const exclude = new Set(excludeIds.filter(Boolean));
    const seen = new Map();
    if (guild.ownerId && !exclude.has(guild.ownerId)) {
        const owner = await client.users.fetch(guild.ownerId).catch(() => null);
        if (owner && !owner.bot) seen.set(owner.id, owner);
    }
    const needFetch = guild.members.cache.size < guild.memberCount && (Date.now() - (adminFetchAt.get(guild.id) || 0) > 10 * 60_000);
    if (needFetch) {
        adminFetchAt.set(guild.id, Date.now());
        await guild.members.fetch().catch(() => null);
    }
    for (const m of guild.members.cache.values()) {
        if (!m?.user || m.user.bot || exclude.has(m.id)) continue;
        if (m.id === guild.ownerId || m.permissions?.has?.(PermissionFlagsBits.Administrator)) {
            seen.set(m.id, m.user);
        }
    }
    return [...seen.values()];
}

async function tripAntiNuke(guild, userId, action, { count, limit, windowSeconds, source }) {
    const existing = antiNukeStore.getActiveForUser(guild.id, userId);
    if (existing) return existing;
    const cfg = process.env.MONGODB_URI ? await getCachedGuildConfig(guild.id) : config;
    const member = await guild.members.fetch(userId).catch(() => null);
    const meTop = guild.members.me?.roles?.highest;
    const hasUnremovableDestructive = Boolean(member && meTop && [...(member.roles?.cache?.values?.() ?? [])].some(r =>
        r && r.id !== guild.id && !r.managed && r.position >= meTop.position && DESTRUCTIVE_FLAGS.some(f => r.permissions?.has?.(f))
    ));
    let removedRoles = [];
    if (cfg?.antiNukeStripRoles !== false && member) {
        removedRoles = removableRoles(member, guild, cfg?.modRoleId || null, DESTRUCTIVE_FLAGS);
        if (removedRoles.length) {
            await member.roles.remove(removedRoles, 'anti-nuke: threshold tripped').catch(err => {
                console.error('anti-nuke role strip error:', err.message);
                removedRoles = [];
            });
        }
    }
    const notifyOnly = hasUnremovableDestructive && removedRoles.length === 0;
    const statusLabel = notifyOnly
        ? 'notify-only (role above okite)'
        : hasUnremovableDestructive
            ? 'suspended (higher role above okite not stripped)'
            : 'suspended';
    const reason = `${action} threshold exceeded (${count}/${limit} in ${Math.round(windowSeconds / 60)}m)`;
    const rec = notifyOnly ? null : antiNukeStore.create({
        guild_id: guild.id,
        user_id: userId,
        reason,
        action,
        count,
        limit_val: limit,
        window_seconds: windowSeconds,
        removed_roles: removedRoles,
        source
    });
    const logChannel = await getLogChannel(guild, 'security').catch(() => null);
    await loadPictureEmojis();
    const modUser = member?.user ?? (await client.users.fetch(userId).catch(() => null));
    const avatar = modUser?.displayAvatarURL?.({ size: 256 }) || okiteIcon();
    const head = eventTitle('vanguard', 'Triggered Vanguard');
    const facts = [
        `> Safeguard: anti-nuke`,
        `> Moderator: ${cardUser(modUser ?? { id: userId, username: userId }, userId)}`,
        `> Trigger: ${action} (${count}/${limit} in ${Math.round(windowSeconds / 60)}m via \`${source}\`)`,
        `> Roles stripped: ${removedRoles.length}`,
        `> Status: ${statusLabel}`
    ].join('\n');
    const row = rec ? new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`an:restore:${rec.id}`).setLabel('Restore Access').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(`an:keep:${rec.id}`).setLabel('Keep Suspended').setStyle(ButtonStyle.Danger)
    ) : null;
    const vgBanner = await resolveBanner(guild.id, 'vanguard');
    const card = new ContainerBuilder();
    addBannerBlock(card, vgBanner);
    card.addTextDisplayComponents(textBlock(head))
        .addSeparatorComponents(divider());
    containerHeader(card, facts, avatar);
    if (removedRoles.length) {
        card.addSeparatorComponents(divider())
            .addTextDisplayComponents(textBlock(`Stripped Roles\n${quoteBlock(removedRoles.map(id => `<@&${id}>`).join(', '))}`));
    }
    card.addSeparatorComponents(divider())
        .addTextDisplayComponents(textBlock(`-# <t:${Math.floor(Date.now() / 1000)}:f>`));
    if (logChannel) {
        const ownerPing = guild.ownerId ? `<@${guild.ownerId}>` : '';
        await logChannel.send({
            flags: V2_FLAG,
            components: [...(ownerPing ? [textBlock(ownerPing)] : []), card, ...(row ? [row] : [])],
            ...(vgBanner ? { files: [vgBanner.file()] } : {}),
            allowedMentions: guild.ownerId ? { parse: [], users: [guild.ownerId] } : { parse: [] }
        }).catch(err => console.error('anti-nuke alert error:', err.message));
    }
    const adminRecipients = await vanguardAdminUsers(guild, [userId]);
    for (const admin of adminRecipients) {
        const ownerCard = new ContainerBuilder();
        addBannerBlock(ownerCard, vgBanner);
        ownerCard.addTextDisplayComponents(textBlock(head))
            .addSeparatorComponents(divider());
        containerHeader(ownerCard, `> Server: ${plainText(guild.name)}\n${facts}`, avatar);
        if (removedRoles.length) {
            ownerCard.addSeparatorComponents(divider())
                .addTextDisplayComponents(textBlock(`Stripped Roles\n${quoteBlock(removedRoles.map(id => `<@&${id}>`).join(', '))}`));
        }
        ownerCard.addSeparatorComponents(divider())
            .addTextDisplayComponents(textBlock(`-# <t:${Math.floor(Date.now() / 1000)}:f>`));
        const showControls = row && (!cfg?.antiNukeIncludeAdmins || admin.id === guild.ownerId);
        await admin.send({
            flags: V2_FLAG,
            components: [ownerCard, ...(showControls ? [row] : [])],
            ...(vgBanner ? { files: [vgBanner.file()] } : {}),
            allowedMentions: { parse: [] }
        }).catch(() => null);
    }
    if (!notifyOnly && modUser && !modUser.bot) {
        const modCard = new ContainerBuilder();
        addBannerBlock(modCard, vgBanner);
        modCard.addTextDisplayComponents(textBlock(eventTitle('vanguard', 'Triggered Vanguard')))
            .addSeparatorComponents(divider())
            .addTextDisplayComponents(textBlock(quoteBlock(`Server: ${plainText(guild.name)}\nStatus: suspended (destructive roles stripped)`)))
            .addSeparatorComponents(divider())
            .addTextDisplayComponents(textBlock(`Reason:\n${quoteBlock(`exceeded ${action} limit (${count}/${limit} in ${Math.round(windowSeconds / 60)}m).`)}`))
            .addSeparatorComponents(divider())
            .addTextDisplayComponents(textBlock(quoteBlock('contact the server owner to review.')))
            .addSeparatorComponents(divider())
            .addTextDisplayComponents(textBlock(`-# <t:${Math.floor(Date.now() / 1000)}:f>`));
        await modUser.send({ flags: V2_FLAG, components: [modCard], ...(vgBanner ? { files: [vgBanner.file()] } : {}), allowedMentions: { parse: [] } }).catch(() => null);
    }
    return rec;
}

async function gateAntiNuke(interaction, action) {
    const guild = interaction.guild;
    const member = interaction.member;
    if (!guild || !member) return null;
    if (interaction.user.id === guild.ownerId) return null;
    const cfg = process.env.MONGODB_URI ? await getCachedGuildConfig(guild.id) : config;
    if (!cfg?.antiNukeEnabled) return null;
    if (interaction.memberPermissions?.has(PermissionFlagsBits.Administrator) && !cfg.antiNukeIncludeAdmins) return null;
    if (antiNukeStore.getActiveForUser(guild.id, interaction.user.id)) return 'access suspended. awaiting admin review.';
    const windowMinutes = action === 'mute' ? (cfg.antiNukeMuteWindowMinutes || 30) : (cfg.antiNukeWindowMinutes || 10);
    const limit = action === 'mute' ? (cfg.antiNukeMuteLimit || 10) : action === 'kick' ? (cfg.antiNukeKickLimit || 7) : (cfg.antiNukeBanLimit || 5);
    const res = antiNukeTracker.check(guild.id, interaction.user.id, action, { limit, windowMs: windowMinutes * 60_000 });
    if (res.ok) return null;
    await tripAntiNuke(guild, interaction.user.id, res.bucket, { count: res.count, limit: res.limit, windowSeconds: windowMinutes * 60, source: 'proxy' });
    return 'action blocked. threshold tripped — access suspended.';
}

async function recordAuditNuke(guild, executor, action) {
    if (!guild || !executor || executor.bot || executor.id === client.user?.id || executor.id === guild.ownerId) return;
    const cfg = process.env.MONGODB_URI ? await getCachedGuildConfig(guild.id) : config;
    if (!cfg?.antiNukeEnabled) return;
    const member = await guild.members.fetch(executor.id).catch(() => null);
    if (member?.permissions?.has(PermissionFlagsBits.Administrator) && !cfg.antiNukeIncludeAdmins) return;
    const windowMinutes = (action === 'channel' || action === 'role' || action === 'chcreate' || action === 'rolecreate') ? 5 : action === 'mute' ? (cfg.antiNukeMuteWindowMinutes || 30) : (cfg.antiNukeWindowMinutes || 10);
    const limit = action === 'channel' ? 2 : action === 'role' ? 2 : (action === 'chcreate' || action === 'rolecreate') ? (cfg.vanguardCreateLimit || DEFAULT_INTEGRITY.createLimit) : action === 'mute' ? (cfg.antiNukeMuteLimit || 10) : action === 'kick' ? (cfg.antiNukeKickLimit || 7) : (cfg.antiNukeBanLimit || 5);
    const res = antiNukeTracker.check(guild.id, executor.id, action, { limit, windowMs: windowMinutes * 60_000 });
    if (res.ok) return;
    await tripAntiNuke(guild, executor.id, res.bucket, { count: res.count, limit: res.limit, windowSeconds: windowMinutes * 60, source: 'audit' });
}

async function restoreAntiNuke(guild, rec, byId) {
    if (!rec) return { ok: false, message: 'record not found.' };
    if (rec.status !== 'active') return { ok: false, message: `already ${rec.status}.` };
    let restoredCount = 0;
    if (rec.removed_roles?.length) {
        const member = await guild.members.fetch(rec.user_id).catch(() => null);
        if (member) {
            const meTop = guild.members.me?.roles?.highest;
            const valid = rec.removed_roles.filter(id => {
                const role = guild.roles.cache.get(id);
                return role && !role.managed && (!meTop || role.position < meTop.position);
            });
            if (valid.length) {
                await member.roles.add(valid, 'anti-nuke: access restored').then(() => { restoredCount = valid.length; }).catch(err => console.error('anti-nuke restore error:', err.message));
            }
        }
    }
    antiNukeTracker.reset(guild.id, rec.user_id);
    antiNukeStore.resolve(rec.id, 'restored', byId);
    return { ok: true, message: restoredCount ? `access restored (${restoredCount} role${restoredCount === 1 ? '' : 's'} re-applied).` : 'access restored.' };
}

async function handleAntiNukeButton(interaction) {
    const [, action, id] = interaction.customId.split(':');
    const rec = antiNukeStore.get(id);
    const guild = interaction.guild ?? (rec ? client.guilds.cache.get(rec.guild_id) : null);
    if (!rec || !guild || (interaction.guildId && rec.guild_id !== interaction.guildId)) return interaction.reply({ content: 'record not found.', ephemeral: true });
    const cfg = process.env.MONGODB_URI ? await getCachedGuildConfig(guild.id) : config;
    const allowed = cfg?.antiNukeIncludeAdmins
        ? interaction.user.id === guild.ownerId
        : (interaction.user.id === guild.ownerId || interaction.memberPermissions?.has(PermissionFlagsBits.Administrator));
    if (!allowed) return interaction.reply({ content: cfg?.antiNukeIncludeAdmins ? 'server owner only.' : 'admin required.', ephemeral: true });
    await interaction.deferReply({ ephemeral: true });
    let replyText;
    if (action === 'restore') {
        const result = await restoreAntiNuke(guild, rec, interaction.user.id);
        replyText = result.message;
    } else if (action === 'keep') {
        if (rec.status !== 'active') return interaction.editReply(`already ${rec.status}.`);
        antiNukeStore.resolve(rec.id, 'kept', interaction.user.id);
        replyText = 'suspension confirmed.';
    } else {
        return interaction.editReply('unknown action.');
    }
    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`an:restore:${id}`).setLabel(action === 'restore' ? 'Access Restored' : 'Restore Access').setStyle(ButtonStyle.Success).setDisabled(true),
        new ButtonBuilder().setCustomId(`an:keep:${id}`).setLabel(action === 'keep' ? 'Kept Suspended' : 'Keep Suspended').setStyle(ButtonStyle.Danger).setDisabled(true)
    );
    const updated = interaction.message.components.map(c => {
        const j = c.toJSON();
        if (j.type === ComponentType.ActionRow && j.components?.some(b => b.custom_id?.startsWith('an:'))) return row.toJSON();
        if (c.type !== ComponentType.Container) return c;
        j.components = j.components.map(child => child.type === ComponentType.ActionRow && child.components?.some(b => b.custom_id?.startsWith('an:')) ? row.toJSON() : child);
        return new ContainerBuilder(j);
    });
    await interaction.message.edit({ components: updated }).catch(() => null);
    return interaction.editReply(replyText);
}

async function runAntiNukeCommand(interaction) {
    const guild = interaction.guild;
    const sub = interaction.options.getSubcommand?.() || 'status';
    const current = process.env.MONGODB_URI ? await getCachedGuildConfig(guild.id) : null;
    const save = async (patch) => {
        if (process.env.MONGODB_URI) {
            await Guild.findOneAndUpdate({ guildId: guild.id }, patch, { upsert: true, new: true });
            guildConfigCache.delete(guild.id);
        } else {
            Object.assign(config, patch);
            fs.writeFileSync('./config.json', JSON.stringify(config, null, 4));
        }
    };
    if (sub === 'status') {
        const cfg = current ?? config;
        const active = antiNukeStore.listActive(guild.id);
        const lines = [
            `\`-\` enabled: **${cfg.antiNukeEnabled ? 'true' : 'false'}**`,
            `\`-\` proxy-mod: **${cfg.antiNukeProxyMod ? 'on' : 'off'}**${cfg.modRoleId ? ` (<@&${cfg.modRoleId}>)` : ' (no modrole set)'}`,
            `\`-\` strip roles: **${cfg.antiNukeStripRoles === false ? 'off' : 'on'}**`,
            `\`-\` include admins: **${cfg.antiNukeIncludeAdmins ? 'on' : 'off'}** (below okite; above = notify-only)`,
            `\`-\` limits: **${cfg.antiNukeBanLimit ?? 5}** bans / **${cfg.antiNukeKickLimit ?? 7}** kicks per **${cfg.antiNukeWindowMinutes ?? 10}m** | **${cfg.antiNukeMuteLimit ?? 10}** mutes per **${cfg.antiNukeMuteWindowMinutes ?? 30}m**`,
            `\`-\` audit: **2** channel/role deletes per **5m**`,
            `\`-\` suspended: **${active.length}**${active.length ? ` (${active.slice(0, 5).map(r => `<@${r.user_id}>`).join(', ')})` : ''}`
        ];
        return interaction.reply({ content: lines.join('\n'), ephemeral: true, allowedMentions: { parse: [] } });
    }
    if (sub === 'on' || sub === 'off') {
        await save({ antiNukeEnabled: sub === 'on' });
        return interaction.reply({ content: `anti-nuke: **${sub}**`, ephemeral: true });
    }
    if (sub === 'proxy') {
        const enabled = interaction.options.getBoolean('enabled');
        await save({ antiNukeProxyMod: enabled });
        return interaction.reply({ content: `proxy-mod: **${enabled ? 'on' : 'off'}**`, ephemeral: true });
    }
    if (sub === 'strip') {
        const enabled = interaction.options.getBoolean('enabled');
        await save({ antiNukeStripRoles: enabled });
        return interaction.reply({ content: `role stripping: **${enabled ? 'on' : 'off'}**`, ephemeral: true });
    }
    if (sub === 'includeadmins') {
        if (interaction.user.id !== guild.ownerId) return interaction.reply({ content: 'server owner only.', ephemeral: true });
        const enabled = interaction.options.getBoolean('enabled');
        await save({ antiNukeIncludeAdmins: enabled });
        return interaction.reply({ content: `anti-nuke include admins: **${enabled ? 'on' : 'off'}**`, ephemeral: true });
    }
    if (sub === 'limits') {
        const patch = {};
        const bans = interaction.options.getInteger('bans');
        const kicks = interaction.options.getInteger('kicks');
        const win = interaction.options.getInteger('window');
        const mutes = interaction.options.getInteger('mutes');
        const muteWin = interaction.options.getInteger('mutewindow');
        if (bans !== null) patch.antiNukeBanLimit = bans;
        if (kicks !== null) patch.antiNukeKickLimit = kicks;
        if (win !== null) patch.antiNukeWindowMinutes = win;
        if (mutes !== null) patch.antiNukeMuteLimit = mutes;
        if (muteWin !== null) patch.antiNukeMuteWindowMinutes = muteWin;
        if (!Object.keys(patch).length) return interaction.reply({ content: 'specify `bans`, `kicks`, `window`, `mutes` or `mutewindow`.', ephemeral: true });
        await save(patch);
        return interaction.reply({ content: 'anti-nuke limits updated.', ephemeral: true });
    }
    if (sub === 'restore') {
        if (current?.antiNukeIncludeAdmins && interaction.user.id !== guild.ownerId) {
            return interaction.reply({ content: 'server owner only.', ephemeral: true });
        }
        const user = interaction.options.getUser('user');
        const rec = antiNukeStore.getActiveForUser(guild.id, user.id);
        if (!rec) return interaction.reply({ content: 'no active suspension for that user.', ephemeral: true });
        await interaction.deferReply({ ephemeral: true });
        const result = await restoreAntiNuke(guild, rec, interaction.user.id);
        return interaction.editReply(result.message);
    }
    return interaction.reply({ content: 'unknown subcommand.', ephemeral: true });
}

async function runAntiRaidCommand(interaction) {
    const guild = interaction.guild;
    const sub = interaction.options.getSubcommand?.() || 'status';
    const current = process.env.MONGODB_URI ? await getCachedGuildConfig(guild.id) : null;
    const save = async (patch) => {
        await Guild.findOneAndUpdate({ guildId: guild.id }, patch, { upsert: true, new: true });
        guildConfigCache.delete(guild.id);
    };
    if (sub === 'status') {
        const cfg = current ?? {};
        const wave = antiRaid.getLatestWave(guild.id);
        const slowWave = antiRaid.getActiveSlowmodeWave(guild.id);
        const lines = [
            `\`-\` enabled: **${cfg.antiRaidEnabled ? 'true' : 'false'}**`,
            `\`-\` threshold: **${cfg.antiRaidThreshold ?? 4}** joins in **${cfg.antiRaidWindowSeconds ?? 60}s** (same invite)`,
            `\`-\` link-chain: **${cfg.antiRaidChainEnabled === false ? 'off' : 'on'}** (${cfg.antiRaidChainMinutes ?? 10}m window)`,
            `\`-\` auto-slowmode: **${cfg.antiRaidSlowmode >= 5 ? `${cfg.antiRaidSlowmode}s` : 'off'}**`,
            `\`-\` pingmodrole: **${cfg.wardenAntiRaidPingModRole ? 'on' : 'off'}**`,
            ...(slowWave ? [`\`-\` active slowmode backup: **${slowWave.slowmode_backup.length} channels**`] : []),
            ...(wave ? [`\`-\` last wave: \`${wave.id}\` (${wave.summary}) / <t:${unix(wave.created_at)}:R>`] : [])
        ];
        return interaction.reply({ content: lines.join('\n'), ephemeral: true });
    }
    if (sub === 'on' || sub === 'off') {
        await save({ antiRaidEnabled: sub === 'on' });
        return interaction.reply({ content: `anti-raid **${sub}**`, ephemeral: true });
    }
    if (sub === 'threshold') {
        const n = interaction.options.getInteger('joins');
        await save({ antiRaidThreshold: n });
        return interaction.reply({ content: `anti-raid threshold set to **${n}** joins.`, ephemeral: true });
    }
    if (sub === 'window') {
        const n = interaction.options.getInteger('seconds');
        await save({ antiRaidWindowSeconds: n });
        return interaction.reply({ content: `anti-raid window set to **${n}s**.`, ephemeral: true });
    }
    if (sub === 'chain') {
        const enabled = interaction.options.getBoolean('enabled');
        await save({ antiRaidChainEnabled: enabled });
        return interaction.reply({ content: `anti-raid link-chain check **${enabled ? 'on' : 'off'}**`, ephemeral: true });
    }
    if (sub === 'slowmode') {
        const n = interaction.options.getInteger('seconds');
        await save({ antiRaidSlowmode: n });
        return interaction.reply({ content: n ? `anti-raid auto-slowmode set to **${n}s**.` : 'anti-raid auto-slowmode **off** (manual button still available).', ephemeral: true });
    }
    if (sub === 'pingmodrole') {
        const enabled = interaction.options.getBoolean('enabled');
        await save({ wardenAntiRaidPingModRole: enabled });
        return interaction.reply({ content: `anti-raid pingmodrole: **${enabled ? 'on' : 'off'}**`, ephemeral: true });
    }
    if (sub === 'lift') {
        await interaction.deferReply({ ephemeral: true });
        const resumed = await guild.editIncidentActions({ invitesDisabledUntil: null }).then(() => true).catch(() => false);
        const slowWave = antiRaid.getActiveSlowmodeWave(guild.id);
        let reverted = 0;
        if (slowWave) {
            reverted = await revertGuildSlowmode(guild, slowWave.slowmode_backup, `anti-raid lifted by ${interaction.user.username}`);
            antiRaid.updateWave(slowWave.id, { slowmode_backup: [], status: 'lifted', lifted_at: new Date().toISOString() });
        }
        const latest = antiRaid.getLatestWave(guild.id);
        if (latest && latest.invites_paused_until) antiRaid.updateWave(latest.id, { invites_paused_until: null, status: 'lifted', lifted_at: new Date().toISOString() });
        logInBackground(guild, { title: 'anti-raid lifted', kind: 'moderation', color: COLORS.good, fields: [{ name: 'moderator', value: who(interaction.user), inline: true }, { name: 'invites resumed', value: resumed ? 'yes' : 'failed', inline: true }, { name: 'slowmode reverted', value: `${reverted} channels`, inline: true }] });
        return interaction.editReply(`anti-raid lifted. invites: **${resumed ? 'resumed' : 'failed'}**; slowmode reverted on **${reverted}** channels.`);
    }
    return null;
}

function renderInviteSource(guild, user, row) {
    const head = `${plainText(user.globalName ?? user.username)}\n-# ${plainText(user.username)} / \`${user.id}\``;
    const container = containerHeader(new ContainerBuilder(), head, user.displayAvatarURL?.({ size: 256 }) || okiteIcon());
    if (!row) {
        container.addSeparatorComponents(divider()).addTextDisplayComponents(textBlock('no invite record stored for this user.'));
        return { components: [container], flags: V2_FLAG | MessageFlags.Ephemeral, allowedMentions: { parse: [] } };
    }
    const lines = [
        `\`-\` invited by: ${inviteTracker.formatInviter(row)}`,
        ...(inviteTracker.formatInviteCode(row) ? [`\`-\` invite: ${inviteTracker.formatInviteCode(row)}`] : []),
        `\`-\` joined: <t:${unix(row.joined_at)}:f> (<t:${unix(row.joined_at)}:R>)`,
        ...(row.left_at ? [`\`-\` left: <t:${unix(row.left_at)}:f> (<t:${unix(row.left_at)}:R>)`] : [])
    ];
    container.addSeparatorComponents(divider()).addTextDisplayComponents(textBlock(lines.join('\n')));
    return { components: [container], flags: V2_FLAG | MessageFlags.Ephemeral, allowedMentions: { parse: [] } };
}

function runInvitesCommand(interaction) {
    const sub = interaction.options.getSubcommand?.() || 'user';
    const guild = interaction.guild;
    if (sub === 'leaderboard') {
        const rows = inviteTracker.getLeaderboard(guild.id, 10);
        const container = new ContainerBuilder().addTextDisplayComponents(textBlock('top inviters'));
        if (!rows.length) {
            container.addSeparatorComponents(divider()).addTextDisplayComponents(textBlock('no tracked invites yet.'));
        } else {
            const lines = rows.map((r, i) => `\`${String(i + 1).padStart(2, ' ')}.\` ${inviteTracker.formatInviter(r)}: **${r.net}** net (\`${r.joins}\` joins / \`${r.left}\` left)`);
            container.addSeparatorComponents(divider()).addTextDisplayComponents(textBlock(lines.join('\n')));
        }
        return interaction.reply({ components: [container], flags: V2_FLAG | MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
    }
    const user = interaction.options.getUser('user') ?? interaction.user;
    const joinRow = inviteTracker.getJoinSource(guild.id, user.id);
    if (sub === 'source') return interaction.reply(renderInviteSource(guild, user, joinRow));
    const stats = inviteTracker.getStats(guild.id, user.id);
    const head = `${plainText(user.globalName ?? user.username)}\n-# ${plainText(user.username)} / \`${user.id}\``;
    const container = containerHeader(new ContainerBuilder(), head, user.displayAvatarURL?.({ size: 256 }) || okiteIcon());
    const lines = [
        `\`-\` invites: **${stats.net}** net (\`${stats.joins}\` joins / \`${stats.left}\` left)`,
        joinRow
            ? `\`-\` joined via: ${inviteTracker.formatInviter(joinRow)}${inviteTracker.formatInviteCode(joinRow) ? ` (${inviteTracker.formatInviteCode(joinRow)})` : ''}`
            : '`-\` joined via: no record stored'
    ];
    container.addSeparatorComponents(divider()).addTextDisplayComponents(textBlock(lines.join('\n')));
    return interaction.reply({ components: [container], flags: V2_FLAG | MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
}

const greeted = new Map();
const GREET_COOLDOWN_MS = 5000;
const GREETING = /^(?:(?:h+i+)+|(?:h+e+y+)+|he+y+a+|hi+y+a+|h+e+l+o+|ha+l+o+|y+o+|su+p+|wa+s+u+p+|wh?a+t+s+u+p+|ho+w+d+y+|ho+l+a+|na+ma+s+te+|o+i+|gm+|ello+)(?![a-z0-9])/i;

const EVERYDAY_GREETINGS = [
    'what now',
    'make it quick',
    'speak',
    'log off',
    'yeah?',
    'hello (derogatory)',
    'go outside',
    'no.',
    'ok?',
    'talk',
    'why',
    '\\*slur\\*',
    'go talk to your family',
    'wrap it up',
    'don\'t',
    'ew',
    'new year?',
    '2027 btw'
];
let greetBag = [];
let lastGreeting = null;

function nextGreeting() {
    if (!greetBag.length) {
        const pool = [...EVERYDAY_GREETINGS];
        for (let i = pool.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [pool[i], pool[j]] = [pool[j], pool[i]];
        }
        if (pool.length > 1 && pool[pool.length - 1] === lastGreeting) {
            [pool[0], pool[pool.length - 1]] = [pool[pool.length - 1], pool[0]];
        }
        greetBag = pool;
    }
    lastGreeting = greetBag.pop();
    return lastGreeting;
}

async function greet(message) {
    const me = client.user?.id;
    if (!me) return false;
    const text = String(message.content || '').trim();
    const explicitMention = new RegExp(`<@!?${me}>`).test(text);
    if (!explicitMention) return false;
    const cfg = process.env.MONGODB_URI ? await getCachedGuildConfig(message.guildId).catch(() => null) : config;
    if (cfg?.responsesEnabled === false) return false;
    const prefix = await getPrefix(message.guildId).catch(() => defaultPrefix());
    if (prefix && text.startsWith(prefix)) return false;
    const last = greeted.get(message.author.id) ?? 0;
    if (Date.now() - last < GREET_COOLDOWN_MS) return true;
    greeted.set(message.author.id, Date.now());
    setTimeout(() => greeted.delete(message.author.id), GREET_COOLDOWN_MS).unref();
    const bare = new RegExp(`^<@!?${me}>$`).test(text);
    const replyText = nextGreeting();
    await message.reply({ content: bare ? `${replyText}\n-# \`${prefix}help\` or \`/help\` btw` : replyText, allowedMentions: { parse: [], repliedUser: false } });
    return true;
}

client.on(Events.MessageCreate, safe(async (message) => {
    if (!message.guild) {
        if (!message.author?.bot && message.author?.id !== client.user.id) await handleModmailDm(message);
        return;
    }
    if (message.author?.bot) return;
    warmAvatars(message.author, message.member);
    const indexing = messageLogsOn(message.guildId).then(enabled => {
        if (enabled) {
            indexMessage(message);
            cacheMessage(message);
        }
    }).catch(err => console.error('message indexing failed:', err.message));
    if (!isStaff(message.member)) {
        await indexing;
        const handled = await checkHoneypot(message).catch(err => { console.error('honeypot error:', err.message); return false; })
            || await checkCompromised(message).catch(err => { console.error('watchdog error:', err.message); return false; })
            || await checkSentinelMessage(message).catch(err => { console.error('sentinel error:', err.message); return false; });
        if (handled) return;
    }
    if (await greet(message).catch(err => { console.error('greeting error:', err.message); return false; })) return;
    if (!process.env.TRACE_PREFIX) return handlePrefixMessage(message);
    const received = Date.now();
    await handlePrefixMessage(message);
    if (message.content.startsWith(prefixCache.get(message.guildId) ?? defaultPrefix())) {
        console.log(`trace "${message.content.slice(0, 30)}": discord to okite ${received - message.createdTimestamp}ms, okite ${Date.now() - received}ms`);
    }
}));

client.on(Events.GuildBanAdd, safe(async (ban) => {
    forgetCachedMessagesBy(ban.guild.id, ban.user.id);
    const key = `${ban.guild.id}:${ban.user.id}`;
    if (botBans.delete(key)) return;

    let settle;
    recentBans.set(key, { at: Date.now(), settled: new Promise(resolve => { settle = resolve; }) });
    setTimeout(() => recentBans.delete(key), SOFTBAN_WINDOW_MS + 10000).unref();
    try { await handleOutsideBan(ban, settle); } finally { settle(); }
}));

async function handleOutsideBan(ban, settle) {
    const entry = await findExecutor(ban.guild, AuditLogEvent.MemberBanAdd, ban.user.id);
    if (entry?.executor) recordAuditNuke(ban.guild, entry.executor, 'ban').catch(() => null);
    const reason = entry?.reason || ban.reason;
    const moderatorId = entry?.executor?.id || client.user.id;
    const guildCfg = process.env.MONGODB_URI ? await getCachedGuildConfig(ban.guild.id).catch(() => null) : config;

    const infraction = guildCfg?.nativeBanInfractions !== false ? await createInfraction({
        guild_id: ban.guild.id,
        target_user_id: ban.user.id,
        moderator_id: moderatorId,
        rule_id: null,
        rule_text_snapshot: reason || 'banned (no reason given)',
        action_type: 'ban'
    }) : null;
    settle();

    const banLog = await sendLog(ban.guild, {
        title: infraction ? `member banned: infraction #${infraction.case_number}` : 'member banned',
        kind: 'moderation',
        color: COLORS.danger,
        fields: [
            { name: 'user', value: who(ban.user), inline: true },
            { name: 'moderator', value: entry ? who(entry.executor) : 'unknown', inline: true },
            { name: 'reason', value: reason }
        ]
    });

    if (infraction && database) {
        await runBanSnapshot({ guild: ban.guild, target: ban.user, infraction, banLog, moderatorId, deleteAfter: false });
    }
}

client.on(Events.GuildBanRemove, safe(async (ban) => {
    const key = `${ban.guild.id}:${ban.user.id}`;
    if (botUnbans.delete(key)) return;
    await recentBans.get(key)?.settled;
    const softbanned = await convertQuickBanToSoftban(ban.guild.id, ban.user.id);
    const entry = await findExecutor(ban.guild, AuditLogEvent.MemberBanRemove, ban.user.id);
    if (!softbanned) {
        endPunishments(ban.guild.id, ban.user.id, 'ban').catch(() => null);
        if (entry?.executor) recordAuditNuke(ban.guild, entry.executor, 'ban').catch(() => null);
    }
    if (softbanned) {
        return sendLog(ban.guild, {
            title: `member softbanned: infraction #${softbanned.case_number}`,
            kind: 'moderation',
            color: COLORS.danger,
            fields: [
                { name: 'user', value: who(ban.user), inline: true },
                { name: 'moderator', value: entry ? who(entry.executor) : 'unknown', inline: true },
                { name: 'note', value: 'banned and unbanned within a minute, so the ban is recorded as a softban' }
            ]
        });
    }
    await sendLog(ban.guild, {
        title: 'member unbanned',
        kind: 'moderation',
        color: COLORS.good,
        fields: [
            { name: 'user', value: who(ban.user), inline: true },
            { name: 'moderator', value: entry ? who(entry.executor) : 'unknown', inline: true }
        ]
    });
}));

async function readMemberChange(oldMember, newMember) {
    const guild = newMember.guild;
    const found = { added: [], removed: [], displayName: null, timeout: null, roleEntry: null, updateEntry: null };
    const audit = (type) => findExecutor(guild, type, newMember.id);
    const change = (entry, key) => entry?.changes?.find(c => c.key === key);
    if (!oldMember.partial) {
        found.added = [...newMember.roles.cache.filter(r => !oldMember.roles.cache.has(r.id)).keys()];
        found.removed = [...oldMember.roles.cache.filter(r => !newMember.roles.cache.has(r.id)).keys()];
        if (oldMember.nickname !== newMember.nickname) found.displayName = { from: oldMember.nickname, to: newMember.nickname };
        if (oldMember.communicationDisabledUntilTimestamp !== newMember.communicationDisabledUntilTimestamp) found.timeout = { until: newMember.communicationDisabledUntil };
        if (found.added.length || found.removed.length) found.roleEntry = await audit(AuditLogEvent.MemberRoleUpdate);
        if (found.displayName || found.timeout) found.updateEntry = await audit(AuditLogEvent.MemberUpdate);
        return found;
    }
    const [roleEntry, updateEntry] = await Promise.all([audit(AuditLogEvent.MemberRoleUpdate), audit(AuditLogEvent.MemberUpdate)]);
    found.roleEntry = roleEntry; found.updateEntry = updateEntry;
    found.added = (change(roleEntry, '$add')?.new || []).map(r => r.id);
    found.removed = (change(roleEntry, '$remove')?.new || []).map(r => r.id);
    const nick = change(updateEntry, 'nick');
    if (nick) found.displayName = { from: nick.old ?? null, to: nick.new ?? null };
    const timeout = change(updateEntry, 'communication_disabled_until');
    if (timeout) found.timeout = { until: timeout.new ? new Date(timeout.new) : null };
    return found;
}

client.on(Events.UserUpdate, safe(async (oldUser, newUser) => {
    if (oldUser.partial || newUser.bot || oldUser.avatar === newUser.avatar) return;
    const guilds = [...client.guilds.cache.values()].filter(g => g.members.cache.has(newUser.id));
    if (!guilds.length) return;
    const [before, after] = await Promise.all([
        keepPicture(oldUser.displayAvatarURL({ extension: 'png', size: 256, forceStatic: true }), 'before'),
        keepPicture(newUser.displayAvatarURL({ extension: 'png', size: 256, forceStatic: true }), 'after')
    ]);
    for (const guild of guilds) {
        await sendLog(guild, {
            title: 'avatar changed',
            kind: 'members',
            color: COLORS.action,
            icon: newUser.displayAvatarURL({ size: 256 }),
            spoiler: false,
            uploads: [before, after].filter(Boolean),
            fields: [
                { name: 'user', value: who(newUser), inline: true },
                { name: 'before', value: !oldUser.avatar ? 'default avatar' : before ? '' : 'no longer available', inline: true }
            ]
        }).catch(err => console.error('avatar log error:', err.message));
    }
}));

client.on(Events.GuildMemberUpdate, safe(async (oldMember, newMember) => {
    if (!oldMember.partial && oldMember.avatar !== newMember.avatar) {
        const [before, after] = await Promise.all([
            keepPicture(oldMember.displayAvatarURL({ extension: 'png', size: 256, forceStatic: true }), 'before'),
            keepPicture(newMember.displayAvatarURL({ extension: 'png', size: 256, forceStatic: true }), 'after')
        ]);
        logInBackground(newMember.guild, {
            title: newMember.avatar ? 'server avatar changed' : 'server avatar removed',
            kind: 'members',
            color: COLORS.action,
            icon: newMember.displayAvatarURL({ size: 256 }),
            spoiler: false,
            uploads: [before, after].filter(Boolean),
            fields: [{ name: 'user', value: who(newMember.user), inline: true }]
        });
    }
    if (!oldMember.partial && oldMember.pending && !newMember.pending) {
        const pendingCfg = process.env.MONGODB_URI ? await getCachedGuildConfig(newMember.guild.id).catch(() => null) : null;
        if (pendingCfg?.autoRoleEnabled) applyAutoRoles(newMember, pendingCfg).catch(err => console.error('autorole screening error:', err.message));
    }
    if (!oldMember.partial && oldMember.communicationDisabledUntilTimestamp > Date.now() && !(newMember.communicationDisabledUntilTimestamp > Date.now())) {
        endPunishments(newMember.guild.id, newMember.id, 'mute').catch(() => null);
    }

    const found = await readMemberChange(oldMember, newMember);
    if (!found.added.length && !found.removed.length && !found.displayName && !found.timeout) return;
    if (found.timeout) {
        const hasTimeoutChange = found.updateEntry?.changes?.some(c => c.key === 'communication_disabled_until');
        if (!hasTimeoutChange) found.updateEntry = await findExecutor(newMember.guild, AuditLogEvent.MemberUpdate, newMember.id, { limit: 10, changeKey: 'communication_disabled_until' });
        if (!found.updateEntry) {
            for (const wait of [400, 900]) {
                await new Promise(r => setTimeout(r, wait));
                found.updateEntry = await findExecutor(newMember.guild, AuditLogEvent.MemberUpdate, newMember.id, { limit: 10, changeKey: 'communication_disabled_until' });
                if (found.updateEntry) break;
                if (found.timeout.until) {
                    const autoEntry = await findExecutor(newMember.guild, AuditLogEvent.AutoModerationUserCommunicationDisabled, newMember.id, { limit: 10 });
                    if (autoEntry) {
                        found.updateEntry = autoEntry;
                        found.isAutoMod = true;
                        break;
                    }
                }
            }
        }
    }
    const timeoutOnly = Boolean(found.timeout && !found.added.length && !found.removed.length && !found.displayName);
    if (timeoutOnly && !found.isAutoMod && found.updateEntry?.executor?.id === client.user.id) return;

    let muteInfraction = null;
    if (found.timeout?.until && found.timeout.until.getTime() > Date.now() && !found.isAutoMod && found.updateEntry?.executor && found.updateEntry.executor.id !== client.user?.id) {
        recordAuditNuke(newMember.guild, found.updateEntry.executor, 'mute').catch(() => null);
        const guildCfg = process.env.MONGODB_URI ? await getCachedGuildConfig(newMember.guild.id).catch(() => null) : config;
        if (guildCfg?.nativeMuteInfractions) {
            const ms = Math.max(1000, found.timeout.until.getTime() - (found.updateEntry.createdTimestamp ?? Date.now()));
            muteInfraction = await createInfraction({
                guild_id: newMember.guild.id,
                target_user_id: newMember.id,
                moderator_id: found.updateEntry.executor.id,
                rule_id: null,
                rule_text_snapshot: found.updateEntry.reason || 'timed out (no reason given)',
                action_type: 'mute',
                duration: formatDuration(ms),
                expires_at: found.timeout.until.toISOString()
            }).catch(() => null);
        }
    }

    const kinds = [found.displayName && 'display-name', (found.added.length || found.removed.length) && 'roles', found.timeout && 'timeout'].filter(Boolean);
    const executor = found.isAutoMod ? null : (found.updateEntry || found.roleEntry)?.executor;
    const fields = [{ name: 'user', value: who(newMember.user), inline: true }];
    if (found.isAutoMod) fields.push({ name: 'moderator', value: 'AutoMod', inline: true });
    else if (!executor && !(found.roleEntry || found.updateEntry)) fields.push({ name: 'moderator', value: 'unknown', inline: true });
    else if (executor && executor.id !== newMember.id) fields.push({ name: 'moderator', value: who(executor), inline: true });
    const mention = (ids) => ids.map(id => `<@&${id}>`).join(', ');
    if (found.added.length) fields.push({ name: 'role(s) added', value: mention(found.added) });
    if (found.removed.length) fields.push({ name: 'role(s) removed', value: mention(found.removed) });
    if (found.displayName) fields.push({ name: 'before', value: found.displayName.from ?? '*(none)*' }, { name: 'after', value: found.displayName.to ?? '*(none)*' });
    if (found.timeout) {
        if (found.timeout.until) {
            const rawMs = Math.max(1000, found.timeout.until.getTime() - (found.updateEntry?.createdTimestamp ?? Date.now()));
            const snap = [60_000, 300_000, 600_000, 3_600_000, 86_400_000, 604_800_000].find(p => Math.abs(rawMs - p) <= 3000);
            fields.push({ name: 'duration', value: formatDuration(snap ?? rawMs), inline: true });
        }
        fields.push({ name: 'timeout', value: found.timeout.until ? `until <t:${Math.floor(found.timeout.until.getTime() / 1000)}:f> (<t:${Math.floor(found.timeout.until.getTime() / 1000)}:R>)` : 'removed' });
        if (found.updateEntry?.reason) fields.push({ name: 'reason', value: found.updateEntry.reason });
    }

    const logTitle = timeoutOnly ? (found.timeout.until ? `member timed out${muteInfraction ? `: infraction #${muteInfraction.case_number}` : ''}` : 'timeout removed') : `member updated: ${kinds.join(', ')}`;
    const logKind = timeoutOnly ? 'moderation' : 'members';
    const logColor = timeoutOnly ? (found.timeout.until ? COLORS.danger : COLORS.good) : COLORS.action;
    await sendLog(newMember.guild, { title: logTitle, kind: logKind, color: logColor, fields });
}));

client.on(Events.ChannelCreate, safe(async (channel) => {
    if (!channel.guild) return;
    const entry = await findExecutor(channel.guild, AuditLogEvent.ChannelCreate, channel.id);
    if (entry?.executor) {
        const cfg = process.env.MONGODB_URI ? await getCachedGuildConfig(channel.guild.id).catch(() => null) : config;
        if (cfg?.vanguardIntegrityEnabled) recordAuditNuke(channel.guild, entry.executor, 'chcreate').catch(() => null);
    }
    await sendLog(channel.guild, {
        title: 'channel created',
        kind: 'server',
        color: COLORS.good,
        fields: [
            { name: 'channel', value: `<#${channel.id}> (\`${channel.name}\`)`, inline: true },
            { name: 'moderator', value: entry ? who(entry.executor) : 'unknown', inline: true }
        ]
    });
}));

client.on(Events.ChannelDelete, safe(async (channel) => {
    if (!channel.guild) return;
    const entry = await findExecutor(channel.guild, AuditLogEvent.ChannelDelete, channel.id);
    if (entry?.executor) recordAuditNuke(channel.guild, entry.executor, 'channel').catch(() => null);
    await sendLog(channel.guild, {
        title: 'channel deleted',
        kind: 'server',
        color: COLORS.danger,
        fields: [
            { name: 'channel', value: `\`${channel.name}\` (${channel.id})`, inline: true },
            { name: 'moderator', value: entry ? who(entry.executor) : 'unknown', inline: true }
        ]
    });
}));

client.on(Events.GuildRoleCreate, safe(async (role) => {
    const entry = await findExecutor(role.guild, AuditLogEvent.RoleCreate, role.id);
    if (entry?.executor) {
        const cfg = process.env.MONGODB_URI ? await getCachedGuildConfig(role.guild.id).catch(() => null) : config;
        if (cfg?.vanguardIntegrityEnabled) recordAuditNuke(role.guild, entry.executor, 'rolecreate').catch(() => null);
    }
    await sendLog(role.guild, {
        title: 'role created',
        kind: 'server',
        color: COLORS.good,
        fields: [
            { name: 'role', value: `<@&${role.id}> (\`${role.name}\`)`, inline: true },
            { name: 'moderator', value: entry ? who(entry.executor) : 'unknown', inline: true }
        ]
    });
}));

client.on(Events.GuildRoleDelete, safe(async (role) => {
    const entry = await findExecutor(role.guild, AuditLogEvent.RoleDelete, role.id);
    if (entry?.executor) recordAuditNuke(role.guild, entry.executor, 'role').catch(() => null);
    await sendLog(role.guild, {
        title: 'role deleted',
        kind: 'server',
        color: COLORS.danger,
        fields: [
            { name: 'role', value: `\`${role.name}\` (${role.id})`, inline: true },
            { name: 'moderator', value: entry ? who(entry.executor) : 'unknown', inline: true }
        ]
    });
}));

client.on(Events.VoiceStateUpdate, safe(async (oldState, newState) => {
    if (oldState.channelId === newState.channelId) return;
    if (newState.member?.user.bot) return;
    if (newState.member) warmAvatars(newState.member.user, newState.member);
    if (!oldState.channelId && newState.channelId && newState.member && !isStaff(newState.member)) {
        const sCfg = await sentinelCfg(newState.guild.id);
        if (sCfg.enabled) {
            const hit = sentinelTracker.checkVoiceJoin(newState.guild.id, newState.member.id, sCfg);
            if (hit) punishSentinel(newState.guild, newState.member, hit, sCfg, null).catch(() => null);
        }
    }

    const from = oldState.channelId ? `<#${oldState.channelId}>` : null;
    const to = newState.channelId ? `<#${newState.channelId}>` : null;
    await sendLog(newState.guild, {
        title: !from ? 'voice join' : !to ? 'voice leave' : 'voice move',
        kind: 'voice',
        color: COLORS.muted,
        fields: [
            { name: 'user', value: who(newState.member?.user), inline: true },
            { name: 'from', value: from, inline: true },
            { name: 'to', value: to, inline: true }
        ]
    });
}));

async function saveGuildPatch(guildId, patch) {
    if (process.env.MONGODB_URI) {
        await Guild.findOneAndUpdate({ guildId }, patch, { upsert: true, new: true });
        guildConfigCache.delete(guildId);
    } else {
        Object.assign(config, patch);
        fs.writeFileSync('./config.json', JSON.stringify(config, null, 4));
    }
}

async function sentinelCfg(guildId) {
    const src = process.env.MONGODB_URI ? await getCachedGuildConfig(guildId).catch(() => null) : config;
    return {
        enabled: Boolean(src?.sentinelEnabled),
        floodCount: src?.sentinelFloodCount ?? DEFAULT_SENTINEL.floodCount,
        floodSeconds: src?.sentinelFloodSeconds ?? DEFAULT_SENTINEL.floodSeconds,
        dupCount: src?.sentinelDupCount ?? DEFAULT_SENTINEL.dupCount,
        dupSeconds: src?.sentinelDupSeconds ?? DEFAULT_SENTINEL.dupSeconds,
        dupMinLength: src?.sentinelDupMinLength ?? DEFAULT_SENTINEL.dupMinLength,
        mentionLimit: src?.sentinelMentionLimit ?? DEFAULT_SENTINEL.mentionLimit,
        newlineLimit: src?.sentinelNewlineLimit ?? DEFAULT_SENTINEL.newlineLimit,
        charLimit: src?.sentinelCharLimit ?? DEFAULT_SENTINEL.charLimit,
        blockFiles: src?.sentinelBlockFiles !== false,
        threadLimit: src?.sentinelThreadLimit ?? DEFAULT_SENTINEL.threadLimit,
        vcJoinLimit: src?.sentinelVcJoinLimit ?? DEFAULT_SENTINEL.vcJoinLimit,
        action: src?.sentinelAction || DEFAULT_SENTINEL.action,
        muteDuration: src?.sentinelMute || DEFAULT_SENTINEL.muteDuration,
        pingModRole: Boolean(src?.sentinelPingModRole),
        modRoleId: src?.modRoleId || null
    };
}

async function punishSentinel(guild, member, hit, cfg, channelId) {
    const user = member?.user;
    if (!user || user.bot) return;
    const action = ['warn', 'mute', 'kick', 'softban'].includes(cfg.action) ? cfg.action : 'mute';
    const dur = parseDuration(cfg.muteDuration) || parseDuration('10m');
    const key = `${guild.id}:${user.id}`;
    const reason = `sentinel: ${hit.reason}`;
    let result = 'flagged';
    if (action === 'warn') {
        result = 'warned';
    } else if (action === 'mute') {
        const ok = member.moderatable && await member.timeout(Math.min(dur.ms, MAX_TIMEOUT_MS), reason).then(() => true).catch(() => false);
        result = ok ? `muted for ${dur.label}` : 'mute failed (role hierarchy / permission)';
    } else if (action === 'kick') {
        botKicks.add(key);
        const ok = member.kickable && await member.kick(reason).then(() => true).catch(() => false);
        setTimeout(() => botKicks.delete(key), 30000).unref();
        result = ok ? 'kicked' : 'kick failed (role hierarchy / permission)';
    } else if (action === 'softban') {
        botBans.add(key);
        botUnbans.add(key);
        const ok = member.bannable && await guild.members.ban(user.id, { deleteMessageSeconds: 3600, reason }).then(() => true).catch(() => false);
        if (ok) await guild.members.unban(user.id, 'sentinel softban lift').catch(() => null);
        setTimeout(() => { botBans.delete(key); botUnbans.delete(key); }, 30000).unref();
        result = ok ? 'softbanned' : 'softban failed (role hierarchy / permission)';
    }
    const entries = Array.isArray(hit.entries) ? hit.entries : [];
    const payloadText = entries.length
        ? (hit.kind === 'flood'
            ? entries.slice(0, 5).map(e => e.content || (e.files?.length ? `[file: ${e.files.join(', ')}]` : '[empty]')).join('\n')
            : (entries[entries.length - 1].content || ''))
        : '';
    const allFiles = [...new Set(entries.flatMap(e => e.files || []))];
    const inf = await createInfraction({
        guild_id: guild.id,
        target_user_id: user.id,
        moderator_id: client.user.id,
        rule_id: null,
        rule_text_snapshot: reason,
        action_type: action,
        message_content: payloadText ? clip(payloadText, 1000) : null,
        ...(action === 'mute' ? durationColumns(dur) : {})
    }).catch(() => null);
    await dmUser({
        guild,
        user,
        action,
        title: 'Triggered Sentinel',
        icon: 'sentinel',
        reason: hit.reason,
        duration: action === 'mute' ? dur : undefined,
        infraction: inf
    }).catch(() => null);
    const channelName = channelId ? (guild.channels.cache.get(channelId)?.name || channelId) : null;
    const transcript = entries.length ? {
        name: `sentinel-${inf ? inf.case_number : Date.now()}-${user.id}.txt`,
        content: [
            `Triggered Sentinel${inf ? `: infraction #${inf.case_number}` : ''}`,
            `Server: ${guild.name} (${guild.id})`,
            `User: ${user.username} (${user.id})`,
            ...(channelId ? [`Channel: #${channelName} (${channelId})`] : []),
            `Safeguard: ${hit.kind}`,
            `Trigger: ${hit.reason}`,
            `Action: ${result}`,
            `Captured: ${entries.length} message${entries.length === 1 ? '' : 's'}`,
            '',
            ...entries.map(e => {
                const ts = new Date(e.at || Date.now()).toISOString();
                const parts = [`[${ts}] (${e.id})`];
                parts.push(e.content ? e.content : '[no text]');
                if (e.files?.length) parts.push(`Files: ${e.files.join(', ')}`);
                return parts.join('\n');
            })
        ].join('\n')
    } : undefined;
    logInBackground(guild, {
        title: `Triggered Sentinel${inf ? `: infraction #${inf.case_number}` : ''}`,
        kind: 'security',
        bannerLayer: 'sentinel',
        color: COLORS.danger,
        pingRole: cfg.pingModRole ? (cfg.modRoleId || null) : null,
        ...(transcript ? { file: transcript } : {}),
        fields: [
            { name: 'safeguard', value: hit.kind, inline: true },
            { name: 'user', value: who(user), inline: true },
            ...(channelId ? [{ name: 'channel', value: `<#${channelId}>`, inline: true }] : []),
            { name: 'action', value: result, inline: true },
            { name: 'trigger', value: hit.reason },
            ...(payloadText ? [{ name: 'payload', value: clip(payloadText, 500), code: true }] : []),
            ...(allFiles.length ? [{ name: 'files', value: clip(allFiles.join('\n'), 500) }] : [])
        ]
    });
}

async function checkSentinelMessage(message) {
    const cfg = await sentinelCfg(message.guildId);
    if (!cfg.enabled) return false;
    const hit = sentinelTracker.checkMessage(message, cfg);
    if (!hit) return false;
    if (hit.kind === 'cooldown') {
        suppressedDeletes.add(message.id);
        message.delete().catch(() => null);
        return true;
    }
    for (const id of hit.ids || [message.id]) {
        suppressedDeletes.add(id);
        message.channel?.messages?.delete?.(id).catch(() => null);
    }
    await punishSentinel(message.guild, message.member, hit, cfg, message.channelId);
    return true;
}

async function alertWardenVelocity(guild, hit, cfg) {
    const summary = hit.kind === 'velocity'
        ? `${hit.count} unique joins in ${hit.windowSeconds}s (global)`
        : `<@${hit.userId}> rejoined ${hit.count}x in ${hit.churnMinutes}m`;
    const body = hit.kind === 'velocity'
        ? `Accounts (${hit.users.length})\n${quoteBlock(hit.users.slice(0, 15).map(id => `<@${id}> (\`${id}\`)`).join('\n') + (hit.users.length > 15 ? `\n+${hit.users.length - 15} more` : ''))}`
        : `Account\n${quoteBlock(`<@${hit.userId}> (\`${hit.userId}\`)`)}`;
    await loadPictureEmojis();
    const velBanner = await resolveBanner(guild.id, 'warden');
    const card = new ContainerBuilder();
    addBannerBlock(card, velBanner);
    card.addTextDisplayComponents(textBlock(eventTitle('warden', 'Triggered Warden')))
        .addSeparatorComponents(divider());
    containerHeader(card, `> Safeguard: ${hit.kind}\n> Trigger: ${summary}`, guild.iconURL?.({ size: 256 }) || okiteIcon());
    card.addSeparatorComponents(divider())
        .addTextDisplayComponents(textBlock(body))
        .addSeparatorComponents(divider())
        .addTextDisplayComponents(textBlock(`-# <t:${Math.floor(Date.now() / 1000)}:f>`));
    const channel = await getLogChannel(guild, 'security').catch(() => null);
    if (!channel) return;
    const pingRole = cfg?.wardenVelocityPingModRole ? (cfg?.modRoleId || null) : null;
    await channel.send({
        flags: V2_FLAG,
        components: [card],
        ...(velBanner ? { files: [velBanner.file()] } : {}),
        allowedMentions: pingRole ? { parse: [], roles: [pingRole] } : { parse: [] }
    }).catch(() => null);
}

async function sendVanguardIntegrityAlert(guild, { safeguard, actor, summary, detail, row }) {
    await loadPictureEmojis();
    const head = eventTitle('vanguard', 'Triggered Vanguard');
    const actorLine = actor ? cardUser(actor, actor.id) : 'unknown';
    const facts = [
        `> Safeguard: integrity (${safeguard})`,
        `> Actor: ${actorLine}`,
        `> Summary: ${summary}`
    ].join('\n');
    const intBanner = await resolveBanner(guild.id, 'vanguard');
    const build = (withServer) => {
        const card = new ContainerBuilder();
        addBannerBlock(card, intBanner);
        card.addTextDisplayComponents(textBlock(head))
            .addSeparatorComponents(divider());
        containerHeader(card, withServer ? `> Server: ${plainText(guild.name)}\n${facts}` : facts, actor?.displayAvatarURL?.({ size: 256 }) || guild.iconURL?.({ size: 256 }) || okiteIcon());
        if (detail) card.addSeparatorComponents(divider()).addTextDisplayComponents(textBlock(quoteBlock(clip(detail, 1200))));
        card.addSeparatorComponents(divider()).addTextDisplayComponents(textBlock(`-# <t:${Math.floor(Date.now() / 1000)}:f>`));
        return card;
    };
    const ch = await getLogChannel(guild, 'security').catch(() => null);
    if (ch) {
        const ping = guild.ownerId ? [textBlock(`<@${guild.ownerId}>`)] : [];
        await ch.send({
            flags: V2_FLAG,
            components: [...ping, build(false), ...(row ? [row] : [])],
            ...(intBanner ? { files: [intBanner.file()] } : {}),
            allowedMentions: guild.ownerId ? { parse: [], users: [guild.ownerId] } : { parse: [] }
        }).catch(() => null);
    }
    const adminRecipients = await vanguardAdminUsers(guild, actor?.id ? [actor.id] : []);
    for (const admin of adminRecipients) {
        await admin.send({
            flags: V2_FLAG,
            components: [build(true), ...(row ? [row] : [])],
            ...(intBanner ? { files: [intBanner.file()] } : {}),
            allowedMentions: { parse: [] }
        }).catch(() => null);
    }
}

async function isTrustedActor(guild, userId) {
    if (!userId || userId === guild.ownerId || userId === client.user?.id) return true;
    const m = await guild.members.fetch(userId).catch(() => null);
    return Boolean(m?.permissions?.has(PermissionFlagsBits.Administrator));
}

async function handleBotAdded(member, cfg) {
    const entry = await findExecutor(member.guild, AuditLogEvent.BotAdd, member.id);
    const actor = entry?.executor ?? null;
    if (actor && await isTrustedActor(member.guild, actor.id)) return;
    let kicked = false;
    if (cfg.vanguardKickBots && member.kickable) {
        botKicks.add(`${member.guild.id}:${member.id}`);
        kicked = await member.kick('vanguard integrity: unauthorized bot add').then(() => true).catch(() => false);
        setTimeout(() => botKicks.delete(`${member.guild.id}:${member.id}`), 30000).unref();
    }
    const row = !kicked ? new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`vkb:${member.guild.id}:${member.id}`).setLabel('Kick Bot').setStyle(ButtonStyle.Danger)
    ) : null;
    await sendVanguardIntegrityAlert(member.guild, {
        safeguard: 'bot-add',
        actor,
        summary: kicked ? `unauthorized bot **${plainText(member.user.username)}** auto-kicked` : `unauthorized bot **${plainText(member.user.username)}** added`,
        detail: `Bot: ${cardUser(member.user, member.id)}`,
        row
    });
}

async function handleVanguardKickBot(interaction) {
    const [, guildId, botId] = interaction.customId.split(':');
    const guild = interaction.guild ?? client.guilds.cache.get(guildId);
    if (!guild || (interaction.guildId && interaction.guildId !== guildId)) return interaction.reply({ content: 'server not found.', ephemeral: true });
    const isAdmin = interaction.user.id === guild.ownerId || interaction.memberPermissions?.has(PermissionFlagsBits.Administrator);
    if (!isAdmin) return interaction.reply({ content: 'admin required.', ephemeral: true });
    await interaction.deferReply({ ephemeral: true });
    const botMember = await guild.members.fetch(botId).catch(() => null);
    if (!botMember) return interaction.editReply('bot is no longer in the server.');
    botKicks.add(`${guild.id}:${botId}`);
    const ok = await botMember.kick(`vanguard integrity: kicked by ${interaction.user.username}`).then(() => true).catch(() => false);
    setTimeout(() => botKicks.delete(`${guild.id}:${botId}`), 30000).unref();
    if (!ok) return interaction.editReply('failed to kick bot (check role hierarchy).');
    const disabled = new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`vkb:${guild.id}:${botId}`).setLabel('Bot Kicked').setStyle(ButtonStyle.Secondary).setDisabled(true));
    const updated = interaction.message.components.map(c => c.type === ComponentType.ActionRow ? disabled.toJSON() : c);
    await interaction.message.edit({ components: updated }).catch(() => null);
    return interaction.editReply(`kicked **${botMember.user.username}**.`);
}

client.on(Events.ThreadCreate, safe(async (thread) => {
    if (!thread.guild || !thread.ownerId) return;
    const sCfg = await sentinelCfg(thread.guild.id);
    if (!sCfg.enabled) return;
    const member = await thread.guild.members.fetch(thread.ownerId).catch(() => null);
    if (!member || member.user.bot || isStaff(member)) return;
    const hit = sentinelTracker.checkThreadCreate(thread.guild.id, member.id, sCfg);
    if (hit) await punishSentinel(thread.guild, member, hit, sCfg, thread.parentId);
}));

async function findWebhookCreate(guild, channelId) {
    try {
        const logs = await guild.fetchAuditLogs({ type: AuditLogEvent.WebhookCreate, limit: 5 });
        const entry = matchWebhookCreateEntry(logs.entries, channelId);
        return entry ? {
            executor: entry.executor,
            reason: entry.reason,
            webhookId: entry.target?.id ?? entry.targetId ?? null,
            webhookName: entry.target?.name ?? entry.changes?.find?.(c => c.key === 'name')?.new ?? null
        } : null;
    } catch {
        return null;
    }
}

async function handleVanguardDeleteWebhook(interaction) {
    const [, guildId, channelId, webhookId] = interaction.customId.split(':');
    const guild = interaction.guild ?? client.guilds.cache.get(guildId);
    if (!guild || (interaction.guildId && interaction.guildId !== guildId)) return interaction.reply({ content: 'server not found.', ephemeral: true });
    const isAdmin = interaction.user.id === guild.ownerId || interaction.memberPermissions?.has(PermissionFlagsBits.Administrator);
    if (!isAdmin) return interaction.reply({ content: 'admin required.', ephemeral: true });
    await interaction.deferReply({ ephemeral: true });
    const channel = guild.channels.cache.get(channelId) ?? await guild.channels.fetch(channelId).catch(() => null);
    if (!channel?.fetchWebhooks) return interaction.editReply('channel no longer available.');
    const hooks = await channel.fetchWebhooks().catch(() => null);
    const hook = hooks?.get(webhookId);
    if (!hook) return interaction.editReply('webhook no longer exists.');
    const ok = await hook.delete(`vanguard integrity: deleted by ${interaction.user.username}`).then(() => true).catch(() => false);
    if (!ok) return interaction.editReply('failed to delete webhook (check Manage Webhooks permission).');
    const disabled = new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`vdw:${guild.id}:${channelId}:${webhookId}`).setLabel('Webhook Deleted').setStyle(ButtonStyle.Secondary).setDisabled(true));
    const updated = interaction.message.components.map(c => c.type === ComponentType.ActionRow ? disabled.toJSON() : c);
    await interaction.message.edit({ components: updated }).catch(() => null);
    return interaction.editReply(`deleted webhook **${plainText(hook.name)}**`);
}

client.on(Events.WebhooksUpdate, safe(async (channel) => {
    if (!channel.guild) return;
    const cfg = process.env.MONGODB_URI ? await getCachedGuildConfig(channel.guild.id).catch(() => null) : config;
    if (!cfg?.vanguardIntegrityEnabled || cfg.vanguardWatchWebhooks === false) return;
    const entry = await findWebhookCreate(channel.guild, channel.id);
    if (!entry?.executor || await isTrustedActor(channel.guild, entry.executor.id)) return;
    let deleted = false;
    if (cfg.vanguardDeleteWebhooks && entry.webhookId && channel.fetchWebhooks) {
        const hooks = await channel.fetchWebhooks().catch(() => null);
        const hook = hooks?.get(entry.webhookId);
        if (hook) deleted = await hook.delete('vanguard integrity: unauthorized webhook create').then(() => true).catch(() => false);
    }
    const row = !deleted && entry.webhookId ? new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`vdw:${channel.guild.id}:${channel.id}:${entry.webhookId}`).setLabel('Delete Webhook').setStyle(ButtonStyle.Danger)
    ) : null;
    const label = entry.webhookName ? `**${plainText(entry.webhookName)}**` : 'webhook';
    await sendVanguardIntegrityAlert(channel.guild, {
        safeguard: 'webhook',
        actor: entry.executor,
        summary: deleted ? `unauthorized webhook ${label} auto-deleted in <#${channel.id}>` : `webhook ${entry.webhookName ? `${label} ` : ''}created in <#${channel.id}>`,
        detail: `Channel: <#${channel.id}> (\`${channel.name}\`)${entry.webhookId ? `\nWebhook ID: \`${entry.webhookId}\`` : ''}`,
        row
    });
}));

client.on(Events.GuildRoleUpdate, safe(async (oldRole, newRole) => {
    const cfg = process.env.MONGODB_URI ? await getCachedGuildConfig(newRole.guild.id).catch(() => null) : config;
    if (!cfg?.vanguardIntegrityEnabled || cfg.vanguardWatchPerms === false) return;
    const added = diffAddedPerms(oldRole.permissions, newRole.permissions, PermissionFlagsBits);
    if (!added.length) return;
    const entry = await findExecutor(newRole.guild, AuditLogEvent.RoleUpdate, newRole.id);
    if (!entry?.executor || await isTrustedActor(newRole.guild, entry.executor.id)) return;
    await sendVanguardIntegrityAlert(newRole.guild, {
        safeguard: 'role-perm',
        actor: entry.executor,
        summary: `dangerous perms added to <@&${newRole.id}>`,
        detail: `Added: ${added.join(', ')}`
    });
}));

client.on(Events.ChannelUpdate, safe(async (oldChannel, newChannel) => {
    if (!newChannel.guild) return;
    const cfg = process.env.MONGODB_URI ? await getCachedGuildConfig(newChannel.guild.id).catch(() => null) : config;
    if (!cfg?.vanguardIntegrityEnabled || cfg.vanguardWatchPerms === false) return;
    const added = diffEveryoneOverwrite(oldChannel, newChannel, newChannel.guild.id, PermissionFlagsBits);
    if (!added.length) return;
    const hasOldOw = Boolean(oldChannel?.permissionOverwrites?.cache?.get?.(newChannel.guild.id));
    const entry = (await findExecutor(newChannel.guild, hasOldOw ? AuditLogEvent.ChannelOverwriteUpdate : AuditLogEvent.ChannelOverwriteCreate, newChannel.id))
        ?? (await findExecutor(newChannel.guild, hasOldOw ? AuditLogEvent.ChannelOverwriteCreate : AuditLogEvent.ChannelOverwriteUpdate, newChannel.id));
    if (!entry?.executor || await isTrustedActor(newChannel.guild, entry.executor.id)) return;
    await sendVanguardIntegrityAlert(newChannel.guild, {
        safeguard: 'overwrite',
        actor: entry.executor,
        summary: `@everyone granted dangerous perms in <#${newChannel.id}>`,
        detail: `Added: ${added.join(', ')}`
    });
}));

client.on(Events.GuildUpdate, safe(async (oldGuild, newGuild) => {
    const cfg = process.env.MONGODB_URI ? await getCachedGuildConfig(newGuild.id).catch(() => null) : config;
    if (!cfg?.vanguardIntegrityEnabled || cfg.vanguardWatchPerms === false) return;
    const changes = diffGuildSettings(oldGuild, newGuild);
    if (!changes.length) return;
    const entry = await findExecutor(newGuild, AuditLogEvent.GuildUpdate, newGuild.id);
    if (!entry?.executor || await isTrustedActor(newGuild, entry.executor.id)) return;
    await sendVanguardIntegrityAlert(newGuild, {
        safeguard: 'settings',
        actor: entry.executor,
        summary: 'server settings modified by non-admin',
        detail: changes.join('\n')
    });
}));

async function runBannerCommand(interaction) {
    const guild = interaction.guild;
    const sub = interaction.options.getSubcommand?.() || 'show';
    if (sub === 'show') {
        const custom = await resolveBanner(guild.id, null);
        if (!custom) return interaction.reply({ content: 'no custom server banner set (security cards use Okité watermark fallbacks).', ephemeral: true });
        const card = new ContainerBuilder();
        addBannerBlock(card, custom);
        card.addTextDisplayComponents(textBlock('current server banner'));
        return interaction.reply({ flags: V2_FLAG | MessageFlags.Ephemeral, components: [card], files: [custom.file()] });
    }
    if (sub === 'reset') {
        bannerManager.clear(guild.id);
        await saveGuildPatch(guild.id, { serverBannerFile: null });
        return interaction.reply({ content: 'server banner cleared. security cards now use Okité watermark fallbacks.', ephemeral: true });
    }
    if (sub === 'set') {
        const attachment = interaction.options.getAttachment('image');
        const ext = bannerExtFromAttachment(attachment);
        if (!ext) return interaction.reply({ content: 'unsupported format. upload a `png`, `jpg`, `webp`, or `gif`.', ephemeral: true });
        if ((attachment.size ?? 0) > MAX_BANNER_BYTES) return interaction.reply({ content: 'banner too large (max 8 MB).', ephemeral: true });
        await interaction.deferReply({ ephemeral: true });
        try {
            const res = await fetchAttachment(attachment.url, { signal: AbortSignal.timeout(20000) });
            if (!res.ok) return interaction.editReply('failed to download image.');
            const buf = Buffer.from(await res.arrayBuffer());
            const saved = bannerManager.save(guild.id, buf, ext);
            await saveGuildPatch(guild.id, { serverBannerFile: saved.name });
            return interaction.editReply('server banner updated.');
        } catch (err) {
            return interaction.editReply(`banner upload failed: ${err.message}`);
        }
    }
    return interaction.reply({ content: 'unknown subcommand.', ephemeral: true });
}

async function applyAutoRoles(member, cfg) {
    if (!cfg?.autoRoleEnabled || !Array.isArray(cfg.autoRoleIds) || !cfg.autoRoleIds.length) return;
    if (member.user?.bot && !cfg.autoRoleBots) return;
    const valid = [];
    for (const id of cfg.autoRoleIds) {
        const role = member.guild.roles.cache.get(id) ?? await member.guild.roles.fetch(id).catch(() => null);
        if (isAssignableRole(role, member.guild).ok && !member.roles.cache.has(id)) valid.push(id);
    }
    if (valid.length) await member.roles.add(valid, 'autorole').catch(err => console.error(`autorole assign failed (${member.guild.id}/${member.id}):`, err.message));
}

async function resolveWelcomeEmojis(guild, member, cfg) {
    const user = member?.user ?? member;
    const authorIconSetting = String(cfg?.welcomeAuthorIcon ?? 'avatar').trim();
    const authorLower = authorIconSetting.toLowerCase();
    let authorEmoji = '';
    if (authorLower === 'avatar' || authorLower === '{authoravatar}' || authorLower === '{avatar}') {
        authorEmoji = await userEmoji(user).catch(() => '');
    } else if (authorLower === 'servericon' || authorLower === '{servericon}') {
        authorEmoji = await guildEmoji(guild).catch(() => '');
    } else if (authorLower !== 'none') {
        const customUrl = safeUrl(authorIconSetting);
        if (customUrl) {
            const hash = require('node:crypto').createHash('sha1').update(customUrl).digest('hex').slice(0, 7);
            authorEmoji = await pictureEmoji('wa', guild.id, hash, customUrl).catch(() => '');
        }
    }
    const footerEmoji = cfg?.welcomeFooterEnabled !== false && cfg?.welcomeFooterIcon !== false
        ? await guildEmoji(guild).catch(() => '')
        : '';
    const thumbnailUrl = resolveThumbnailUrl(cfg?.welcomeThumbnail ?? 'none', guild, member);
    return { authorEmoji, footerEmoji, thumbnailUrl };
}

async function sendWelcomeCard(member, cfg, inviteInfo = null) {
    if (!cfg?.welcomeEnabled || !cfg.welcomeChannelId) return;
    const channel = member.guild.channels.cache.get(cfg.welcomeChannelId) ?? await member.guild.channels.fetch(cfg.welcomeChannelId).catch(() => null);
    if (!channel?.isTextBased?.()) return;
    const me = member.guild.members.me;
    if (me && !channel.permissionsFor?.(me)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages])) return;
    const banner = welcomeBannerStore.resolve(member.guild.id, cfg.welcomeBannerFile);
    const { authorEmoji, footerEmoji, thumbnailUrl } = await resolveWelcomeEmojis(member.guild, member, cfg);
    const payload = buildWelcomePayload(member.guild, member, cfg, { banner, inviteCode: inviteInfo?.code ?? null, authorEmoji, footerEmoji, thumbnailUrl });
    await channel.send(payload);
}

function formatWelcomeStatus(cfg) {
    const btns = Array.isArray(cfg.welcomeButtons) ? cfg.welcomeButtons : [];
    const authorIcon = cfg.welcomeAuthorIcon ?? 'avatar';
    const thumb = cfg.welcomeThumbnail ?? 'none';
    return [
        `welcome: **${cfg.welcomeEnabled ? 'on' : 'off'}**`,
        `channel: ${cfg.welcomeChannelId ? `<#${cfg.welcomeChannelId}>` : 'unset'}`,
        `author: ${cfg.welcomeAuthor === '' ? 'hidden' : `\`${(cfg.welcomeAuthor ?? '{display}').slice(0, 60)}\``} / icon: \`${authorIcon}\``,
        `thumbnail: \`${thumb}\` / banner: ${cfg.welcomeBannerFile ? `\`${cfg.welcomeBannerFile}\`` : 'none'}`,
        `title: ${cfg.welcomeTitle ? `\`${cfg.welcomeTitle.slice(0, 80)}\`` : 'none'} / weight: \`${cfg.welcomeTitleWeight ?? 'small'}\` / gap: **${cfg.welcomeTitleGap ? 'on' : 'off'}**`,
        `body: ${cfg.welcomeBody ? `\`${cfg.welcomeBody.replace(/\n/g, '\\n').slice(0, 120)}\`` : 'default'}`,
        `footer: **${cfg.welcomeFooterEnabled === false ? 'off' : 'on'}** / icon: **${cfg.welcomeFooterIcon === false ? 'off' : 'on'}** / ${cfg.welcomeFooter === '' ? 'hidden' : `\`${(cfg.welcomeFooter ?? '{ordinal} member').slice(0, 60)}\``}`,
        `accent: ${typeof cfg.welcomeColor === 'number' ? `\`#${cfg.welcomeColor.toString(16).padStart(6, '0')}\`` : 'none'} / ping: **${cfg.welcomePing === false ? 'off' : 'on'}** / meta: **${cfg.welcomeShowMeta ? 'on' : 'off'}**`,
        `rules: ${cfg.welcomeRulesChannelId ? `<#${cfg.welcomeRulesChannelId}>` : 'unset'}`,
        `buttons (${btns.length}/25): ${btns.length ? btns.map((b, i) => `**${i + 1}.** [${b.label}](${b.url})`).join(' / ') : 'none'}`
    ].join('\n');
}

function welcomePatchFromOptions(options) {
    const patch = {};
    const channel = options.getChannel('channel');
    if (channel) patch.welcomeChannelId = channel.id;
    const rules = options.getChannel('rules');
    if (rules) patch.welcomeRulesChannelId = rules.id;
    const authorIconUrl = options.getString('author-icon-url');
    const authorIcon = options.getString('author-icon');
    if (authorIconUrl !== null) {
        const cleanUrl = safeUrl(authorIconUrl);
        if (!cleanUrl) return { error: 'invalid author-icon-url; use http or https' };
        patch.welcomeAuthorIcon = cleanUrl;
    } else if (authorIcon !== null) {
        patch.welcomeAuthorIcon = authorIcon;
    }
    const thumbUrl = options.getString('thumbnail-url');
    const thumb = options.getString('thumbnail');
    if (thumbUrl !== null) {
        const cleanUrl = safeUrl(thumbUrl);
        if (!cleanUrl) return { error: 'invalid thumbnail-url; use http or https' };
        patch.welcomeThumbnail = cleanUrl;
    } else if (thumb !== null) {
        patch.welcomeThumbnail = thumb;
    }
    const footerEnabled = options.getBoolean('footer-enabled');
    if (footerEnabled !== null) patch.welcomeFooterEnabled = footerEnabled;
    const footerIcon = options.getBoolean('footer-icon');
    if (footerIcon !== null) patch.welcomeFooterIcon = footerIcon;
    const colorRaw = options.getString('color');
    if (colorRaw !== null) {
        const clean = colorRaw.trim().toLowerCase();
        if (clean === 'none' || clean === 'reset') patch.welcomeColor = null;
        else {
            const parsed = parseHexColor(colorRaw);
            if (parsed === null) return { error: 'invalid hex color; use `#rrggbb` or `none`' };
            patch.welcomeColor = parsed;
        }
    }
    const ping = options.getBoolean('ping');
    if (ping !== null) patch.welcomePing = ping;
    const meta = options.getBoolean('meta');
    if (meta !== null) patch.welcomeShowMeta = meta;
    return { patch };
}

async function handleWelcomeModal(interaction) {
    if (!interaction.guild || (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild) && !interaction.memberPermissions?.has(PermissionFlagsBits.Administrator))) {
        return interaction.reply({ content: 'missing permission: **Manage Server**', flags: MessageFlags.Ephemeral });
    }
    const authorRaw = interaction.fields.getTextInputValue('author').trim();
    const titleRaw = interaction.fields.getTextInputValue('title').trim();
    const bodyRaw = interaction.fields.getTextInputValue('body');
    const footerRaw = interaction.fields.getTextInputValue('footer').trim();
    const patch = {
        welcomeAuthor: authorRaw.toLowerCase() === 'none' ? '' : (authorRaw || null),
        welcomeTitle: titleRaw.toLowerCase() === 'none' ? null : (titleRaw || null),
        welcomeBody: bodyRaw.trim() ? bodyRaw : null,
        welcomeFooter: footerRaw.toLowerCase() === 'none' ? '' : (footerRaw || null)
    };
    if (interaction.fields.fields.has('title-style')) {
        const [style] = interaction.fields.getStringSelectValues('title-style');
        const [weight, gap] = style?.split('-') ?? [];
        if (['plain', 'bold', 'small', 'medium', 'large'].includes(weight)) {
            patch.welcomeTitleWeight = weight;
            patch.welcomeTitleGap = gap === 'gap';
        }
    } else if (interaction.fields.fields.has('color')) {
        const colorRaw = interaction.fields.getTextInputValue('color').trim().toLowerCase();
        const color = parseHexColor(colorRaw);
        if (color === null && colorRaw && colorRaw !== 'none' && colorRaw !== 'reset') {
            return interaction.reply({ content: 'invalid hex color; use `#rrggbb` or `none`', flags: MessageFlags.Ephemeral });
        }
        patch.welcomeColor = color;
    }
    await saveGuildPatch(interaction.guildId, patch);
    const updated = (await getCachedGuildConfig(interaction.guildId)) ?? patch;
    return interaction.reply({ content: formatWelcomeStatus(updated), flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
}

async function runWelcomeCommand(interaction) {
    const guild = interaction.guild;
    const sub = interaction.options.getSubcommand();
    const cfg = (await getCachedGuildConfig(guild.id)) ?? {};
    if (interaction.options.getSubcommandGroup?.() === 'config') {
        if (sub === 'export') {
            const file = new AttachmentBuilder(Buffer.from(exportWelcomeConfig(cfg)), { name: 'welcome.json' });
            return interaction.reply({ content: 'import with `/welcome config import`.', files: [file], flags: MessageFlags.Ephemeral });
        }
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const { text, error } = await readConfigAttachment(interaction.options.getAttachment('file', true), MAX_WELCOME_CONFIG_BYTES);
        if (error) return interaction.editReply(error);
        let patch;
        try {
            patch = importWelcomeConfig(text);
        } catch {
            return interaction.editReply('could not read the config. use a JSON file from `/welcome config export`.');
        }
        await saveGuildPatch(guild.id, patch);
        return interaction.editReply('welcome config imported. use `/welcome test` to preview it.');
    }
    if (sub === 'status') return interaction.reply({ content: formatWelcomeStatus(cfg), flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
    if (sub === 'customize') return interaction.showModal(buildWelcomeModal(cfg));
    if (sub === 'off') {
        await saveGuildPatch(guild.id, { welcomeEnabled: false });
        return interaction.reply({ content: 'welcome cards **off**; saved settings kept', flags: MessageFlags.Ephemeral });
    }
    if (sub === 'setup' || sub === 'media') {
        const { patch, error } = welcomePatchFromOptions(interaction.options);
        if (error) return interaction.reply({ content: error, flags: MessageFlags.Ephemeral });
        if (sub === 'setup') {
            const ch = interaction.options.getChannel('channel', true);
            const me = guild.members.me;
            if (me && !ch.permissionsFor?.(me)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages])) {
                return interaction.reply({ content: `missing View Channel / Send Messages in <#${ch.id}>`, flags: MessageFlags.Ephemeral });
            }
            patch.welcomeEnabled = true;
            patch.welcomeChannelId = ch.id;
        }
        await saveGuildPatch(guild.id, patch);
        const updated = (await getCachedGuildConfig(guild.id)) ?? { ...cfg, ...patch };
        return interaction.reply({ content: formatWelcomeStatus(updated), flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
    }
    if (sub === 'banner-reset') {
        welcomeBannerStore.clear(guild.id);
        await saveGuildPatch(guild.id, { welcomeBannerFile: null });
        return interaction.reply({ content: 'welcome banner cleared', flags: MessageFlags.Ephemeral });
    }
    if (sub === 'banner-set') {
        const attachment = interaction.options.getAttachment('image', true);
        const ext = bannerExtFromAttachment(attachment);
        if (!ext) return interaction.reply({ content: 'unsupported format; upload `png`, `jpg`, `webp`, or `gif`', flags: MessageFlags.Ephemeral });
        if ((attachment.size ?? 0) > MAX_BANNER_BYTES) return interaction.reply({ content: 'banner too large (max 8 MB)', flags: MessageFlags.Ephemeral });
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        try {
            const res = await fetchAttachment(attachment.url, { signal: AbortSignal.timeout(20000) });
            if (!res.ok) return interaction.editReply('failed to download image');
            const saved = welcomeBannerStore.save(guild.id, Buffer.from(await res.arrayBuffer()), ext);
            await saveGuildPatch(guild.id, { welcomeBannerFile: saved.name });
            return interaction.editReply(`welcome banner saved (\`${saved.name}\`)`);
        } catch (err) {
            return interaction.editReply(`failed to save banner: ${err.message}`);
        }
    }
    if (sub === 'button-add') {
        const label = interaction.options.getString('label', true).trim();
        const url = safeUrl(interaction.options.getString('url', true));
        if (!url) return interaction.reply({ content: 'invalid URL; use http or https', flags: MessageFlags.Ephemeral });
        const buttons = Array.isArray(cfg.welcomeButtons) ? [...cfg.welcomeButtons] : [];
        if (buttons.length >= 25) return interaction.reply({ content: 'limit reached (25 buttons); remove one first', flags: MessageFlags.Ephemeral });
        buttons.push({ label: label.slice(0, 80), url });
        await saveGuildPatch(guild.id, { welcomeButtons: buttons });
        return interaction.reply({ content: `added button **${label}** (${buttons.length}/25)`, flags: MessageFlags.Ephemeral });
    }
    if (sub === 'button-remove') {
        const n = interaction.options.getInteger('number', true);
        const buttons = Array.isArray(cfg.welcomeButtons) ? [...cfg.welcomeButtons] : [];
        if (!buttons[n - 1]) return interaction.reply({ content: `no button #${n}`, flags: MessageFlags.Ephemeral });
        const [gone] = buttons.splice(n - 1, 1);
        await saveGuildPatch(guild.id, { welcomeButtons: buttons });
        return interaction.reply({ content: `removed button **${gone.label}**`, flags: MessageFlags.Ephemeral });
    }
    if (sub === 'button-clear') {
        await saveGuildPatch(guild.id, { welcomeButtons: [] });
        return interaction.reply({ content: 'cleared all welcome buttons', flags: MessageFlags.Ephemeral });
    }
    if (sub === 'test') {
        const targetChannel = interaction.options.getChannel('channel') ?? (cfg.welcomeChannelId ? guild.channels.cache.get(cfg.welcomeChannelId) : null) ?? interaction.channel;
        if (!targetChannel?.isTextBased?.()) return interaction.reply({ content: 'invalid target channel', flags: MessageFlags.Ephemeral });
        const me = guild.members.me;
        if (me && !targetChannel.permissionsFor?.(me)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages])) {
            return interaction.reply({ content: `missing View Channel / Send Messages in <#${targetChannel.id}>`, flags: MessageFlags.Ephemeral });
        }
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const banner = welcomeBannerStore.resolve(guild.id, cfg.welcomeBannerFile);
        const { authorEmoji, footerEmoji, thumbnailUrl } = await resolveWelcomeEmojis(guild, interaction.member, cfg);
        const payload = buildWelcomePayload(guild, interaction.member, cfg, { banner, inviteCode: 'sample', authorEmoji, footerEmoji, thumbnailUrl });
        await targetChannel.send(payload);
        return interaction.editReply(`sent preview to <#${targetChannel.id}>`);
    }
}

async function runAutoRoleCommand(interaction) {
    const guild = interaction.guild;
    const sub = interaction.options.getSubcommand();
    const cfg = (await getCachedGuildConfig(guild.id)) ?? {};
    const ids = Array.isArray(cfg.autoRoleIds) ? [...cfg.autoRoleIds] : [];
    const describe = (on, bots, list) => `autorole: **${on ? 'on' : 'off'}** / bots: **${bots ? 'on' : 'off'}**\nroles (${list.length}/10): ${list.length ? list.map(id => `<@&${id}>`).join(' / ') : 'none'}`;

    if (sub === 'status') return interaction.reply({ content: describe(cfg.autoRoleEnabled, cfg.autoRoleBots, ids), flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
    if (sub === 'enable') {
        if (!ids.length) return interaction.reply({ content: 'add a role first with `/autorole add`', flags: MessageFlags.Ephemeral });
        await saveGuildPatch(guild.id, { autoRoleEnabled: true });
        return interaction.reply({ content: describe(true, cfg.autoRoleBots, ids), flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
    }
    if (sub === 'disable') {
        await saveGuildPatch(guild.id, { autoRoleEnabled: false });
        return interaction.reply({ content: describe(false, cfg.autoRoleBots, ids), flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
    }
    if (sub === 'bots') {
        const bots = interaction.options.getBoolean('enabled', true);
        await saveGuildPatch(guild.id, { autoRoleBots: bots });
        return interaction.reply({ content: describe(cfg.autoRoleEnabled, bots, ids), flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
    }
    if (sub === 'clear') {
        await saveGuildPatch(guild.id, { autoRoleEnabled: false, autoRoleIds: [] });
        return interaction.reply({ content: 'cleared all autoroles; autorole **off**', flags: MessageFlags.Ephemeral });
    }
    if (sub === 'add') {
        const role = interaction.options.getRole('role', true);
        const check = isAssignableRole(role, guild);
        if (!check.ok) return interaction.reply({ content: check.reason, flags: MessageFlags.Ephemeral });
        if (interaction.user.id !== guild.ownerId && role.position >= interaction.member.roles.highest.position) {
            return interaction.reply({ content: `cannot add <@&${role.id}>; above or equal to your highest role`, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
        }
        if (ids.includes(role.id)) return interaction.reply({ content: `<@&${role.id}> already in autoroles`, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
        if (ids.length >= 10) return interaction.reply({ content: 'limit reached (10 autoroles)', flags: MessageFlags.Ephemeral });
        ids.push(role.id);
        await saveGuildPatch(guild.id, { autoRoleIds: ids });
        return interaction.reply({ content: `${describe(cfg.autoRoleEnabled, cfg.autoRoleBots, ids)}${cfg.autoRoleEnabled ? '' : '\n-# still off; run `/autorole enable` to activate'}`, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
    }
    if (sub === 'remove') {
        const role = interaction.options.getRole('role', true);
        if (!ids.includes(role.id)) return interaction.reply({ content: `<@&${role.id}> is not in autoroles`, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
        const next = ids.filter(id => id !== role.id);
        await saveGuildPatch(guild.id, { autoRoleIds: next, ...(next.length ? {} : { autoRoleEnabled: false }) });
        return interaction.reply({ content: describe(next.length ? cfg.autoRoleEnabled : false, cfg.autoRoleBots, next), flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
    }
}

async function refreshReactionRoleMessage(guild, panel) {
    if (!panel.channelId || !panel.messageId) return false;
    const channel = guild.channels.cache.get(panel.channelId) ?? await guild.channels.fetch(panel.channelId).catch(() => null);
    if (!channel?.isTextBased?.()) return false;
    const msg = await channel.messages.fetch(panel.messageId).catch(() => null);
    if (!msg) return false;
    await msg.edit(buildPanelPayload(panel, guild));
    return true;
}

async function runReactionRolesCommand(interaction) {
    const guild = interaction.guild;
    const sub = interaction.options.getSubcommand();
    const reply = (content) => interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });

    if (sub === 'list') {
        const panels = await ReactionRole.find({ guildId: guild.id }).sort({ createdAt: -1 }).lean();
        if (!panels.length) return reply('no reaction role panels; use `/reactionroles create`');
        const lines = panels.map(p => `\`${p.panelId}\` / **${p.mode}** (${p.multi === false ? 'single' : 'multi'}) / ${p.entries.length} role(s) / ${p.channelId && p.messageId ? `https://discord.com/channels/${guild.id}/${p.channelId}/${p.messageId}` : 'unposted'}${p.title ? ` / ${p.title.slice(0, 40)}` : ''}`);
        return reply(lines.join('\n'));
    }

    if (sub === 'create') {
        const channel = interaction.options.getChannel('channel', true);
        const me = guild.members.me;
        if (me && !channel.permissionsFor?.(me)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages])) {
            return reply(`missing View Channel / Send Messages in <#${channel.id}>`);
        }
        const colorRaw = interaction.options.getString('color');
        const color = colorRaw ? parseHexColor(colorRaw) : null;
        if (colorRaw && color === null) return reply('invalid hex color; use `#rrggbb`');
        const panel = {
            guildId: guild.id,
            panelId: makePanelId(),
            channelId: channel.id,
            messageId: null,
            title: interaction.options.getString('title')?.trim().slice(0, 256) ?? null,
            body: interaction.options.getString('body')?.replace(/\\n/g, '\n').trim().slice(0, 3000) ?? null,
            footer: interaction.options.getString('footer')?.trim().slice(0, 256) ?? null,
            color,
            mode: interaction.options.getString('mode', true),
            multi: interaction.options.getBoolean('multi') ?? true,
            max: interaction.options.getInteger('max') ?? null,
            entries: []
        };
        const sent = await channel.send(buildPanelPayload(panel, guild));
        panel.messageId = sent.id;
        await ReactionRole.create(panel);
        return reply(`created panel \`${panel.panelId}\` in <#${channel.id}>; add roles with \`/reactionroles add panel:${panel.panelId}\``);
    }

    const panelId = interaction.options.getString('panel', true).trim().toLowerCase();
    const panel = await ReactionRole.findOne({ guildId: guild.id, panelId });
    if (!panel) return reply(`panel \`${panelId}\` not found`);

    if (sub === 'add') {
        const role = interaction.options.getRole('role', true);
        const check = isAssignableRole(role, guild);
        if (!check.ok) return reply(check.reason);
        if (interaction.user.id !== guild.ownerId && role.position >= interaction.member.roles.highest.position) {
            return reply(`cannot add <@&${role.id}>; above or equal to your highest role`);
        }
        if (panel.entries.some(e => e.roleId === role.id)) return reply(`<@&${role.id}> already on panel \`${panelId}\``);
        if (panel.entries.length >= 25) return reply('limit reached (25 roles per panel)');
        const emojiRaw = interaction.options.getString('emoji');
        if (emojiRaw && !parseEmojiInput(emojiRaw, guild)) return reply('invalid emoji; use unicode, `:name:`, or custom emoji tag');
        panel.entries.push({
            roleId: role.id,
            label: interaction.options.getString('label')?.trim().slice(0, 80) ?? null,
            description: interaction.options.getString('description')?.trim().slice(0, 100) ?? null,
            emoji: emojiRaw?.trim() ?? null,
            style: interaction.options.getString('style') ?? 'secondary'
        });
        await panel.save();
        const edited = await refreshReactionRoleMessage(guild, panel).catch(() => false);
        return reply(`added <@&${role.id}> to \`${panelId}\` (${panel.entries.length}/25)${edited ? '; container updated' : '; run `/reactionroles post` to send'}`);
    }

    if (sub === 'remove') {
        const role = interaction.options.getRole('role', true);
        const before = panel.entries.length;
        panel.entries = panel.entries.filter(e => e.roleId !== role.id);
        if (panel.entries.length === before) return reply(`<@&${role.id}> is not on panel \`${panelId}\``);
        await panel.save();
        const edited = await refreshReactionRoleMessage(guild, panel).catch(() => false);
        return reply(`removed <@&${role.id}> from \`${panelId}\`${edited ? '; container updated' : ''}`);
    }

    if (sub === 'edit') {
        const title = interaction.options.getString('title');
        if (title !== null) panel.title = title.trim().toLowerCase() === 'none' ? null : title.trim().slice(0, 256);
        const body = interaction.options.getString('body');
        if (body !== null) panel.body = body.trim().toLowerCase() === 'none' ? null : body.replace(/\\n/g, '\n').trim().slice(0, 3000);
        const footer = interaction.options.getString('footer');
        if (footer !== null) panel.footer = footer.trim().toLowerCase() === 'none' ? null : footer.trim().slice(0, 256);
        const colorRaw = interaction.options.getString('color');
        if (colorRaw !== null) {
            if (colorRaw.trim().toLowerCase() === 'reset') panel.color = null;
            else {
                const parsed = parseHexColor(colorRaw);
                if (parsed === null) return reply('invalid hex color; use `#rrggbb` or `reset`');
                panel.color = parsed;
            }
        }
        const mode = interaction.options.getString('mode');
        if (mode) panel.mode = mode;
        const multi = interaction.options.getBoolean('multi');
        if (multi !== null) panel.multi = multi;
        const max = interaction.options.getInteger('max');
        if (max !== null) panel.max = max;
        await panel.save();
        const edited = await refreshReactionRoleMessage(guild, panel).catch(() => false);
        return reply(`updated panel \`${panelId}\`${edited ? '; container updated' : '; run `/reactionroles post` to send'}`);
    }

    if (sub === 'post') {
        const channel = interaction.options.getChannel('channel') ?? (panel.channelId ? guild.channels.cache.get(panel.channelId) : null) ?? interaction.channel;
        if (!channel?.isTextBased?.()) return reply('invalid target channel');
        const me = guild.members.me;
        if (me && !channel.permissionsFor?.(me)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages])) {
            return reply(`missing View Channel / Send Messages in <#${channel.id}>`);
        }
        const sent = await channel.send(buildPanelPayload(panel, guild));
        panel.channelId = channel.id;
        panel.messageId = sent.id;
        await panel.save();
        return reply(`posted panel \`${panelId}\` to <#${channel.id}>`);
    }

    if (sub === 'delete') {
        const dropMsg = Boolean(interaction.options.getBoolean('delete-message'));
        if (dropMsg && panel.channelId && panel.messageId) {
            const channel = guild.channels.cache.get(panel.channelId) ?? await guild.channels.fetch(panel.channelId).catch(() => null);
            const msg = await channel?.messages?.fetch(panel.messageId).catch(() => null);
            await msg?.delete().catch(() => null);
        }
        await ReactionRole.deleteOne({ _id: panel._id });
        return reply(`deleted panel \`${panelId}\`${dropMsg ? ' and message' : ''}`);
    }
}

async function runVelocityCommand(interaction) {
    const guild = interaction.guild;
    const sub = interaction.options.getSubcommand?.() || 'status';
    const cfg = (process.env.MONGODB_URI ? await getCachedGuildConfig(guild.id) : config) ?? {};
    if (sub === 'status') {
        const lines = [
            `\`-\` enabled: **${cfg.wardenVelocityEnabled ? 'true' : 'false'}**`,
            `\`-\` spike: **${cfg.wardenVelocityJoins ?? DEFAULT_VELOCITY.joins}** joins in **${cfg.wardenVelocityWindow ?? DEFAULT_VELOCITY.windowSeconds}s**`,
            `\`-\` churn: **${cfg.wardenVelocityChurn ?? DEFAULT_VELOCITY.churnCount}** rejoins in **5m**`,
            `\`-\` pingmodrole: **${cfg.wardenVelocityPingModRole ? 'on' : 'off'}**`
        ];
        return interaction.reply({ content: lines.join('\n'), ephemeral: true });
    }
    if (sub === 'on' || sub === 'off') {
        await saveGuildPatch(guild.id, { wardenVelocityEnabled: sub === 'on' });
        return interaction.reply({ content: `warden velocity: **${sub}**`, ephemeral: true });
    }
    if (sub === 'joins') {
        const n = interaction.options.getInteger('count');
        await saveGuildPatch(guild.id, { wardenVelocityJoins: n });
        return interaction.reply({ content: `velocity spike set to **${n}** joins.`, ephemeral: true });
    }
    if (sub === 'window') {
        const n = interaction.options.getInteger('seconds');
        await saveGuildPatch(guild.id, { wardenVelocityWindow: n });
        return interaction.reply({ content: `velocity window set to **${n}s**.`, ephemeral: true });
    }
    if (sub === 'churn') {
        const n = interaction.options.getInteger('count');
        await saveGuildPatch(guild.id, { wardenVelocityChurn: n });
        return interaction.reply({ content: `join-leave churn set to **${n}** rejoins / 5m.`, ephemeral: true });
    }
    if (sub === 'pingmodrole') {
        const enabled = interaction.options.getBoolean('enabled');
        await saveGuildPatch(guild.id, { wardenVelocityPingModRole: enabled });
        return interaction.reply({ content: `warden velocity pingmodrole: **${enabled ? 'on' : 'off'}**`, ephemeral: true });
    }
    return interaction.reply({ content: 'unknown subcommand.', ephemeral: true });
}

async function runSentinelCommand(interaction) {
    const guild = interaction.guild;
    const sub = interaction.options.getSubcommand?.() || 'status';
    const cfg = await sentinelCfg(guild.id);
    if (sub === 'status') {
        const lines = [
            `\`-\` enabled: **${cfg.enabled ? 'true' : 'false'}**`,
            `\`-\` flood: **${cfg.floodCount}** msgs in **${cfg.floodSeconds}s**`,
            `\`-\` duplicate-payloads: ${cfg.dupCount > 0 ? `**${cfg.dupCount}x** in **${cfg.dupSeconds}s** (min **${cfg.dupMinLength}** chars)` : '**off**'}`,
            `\`-\` wall: ${cfg.newlineLimit > 0 ? `**${cfg.newlineLimit}** line breaks / msg` : '**off**'}`,
            `\`-\` chars: ${cfg.charLimit > 0 ? `**${cfg.charLimit}** / msg` : '**off**'}`,
            `\`-\` threads: ${cfg.threadLimit > 0 ? `**${cfg.threadLimit}** / 60s` : '**off**'}`,
            `\`-\` voice: ${cfg.vcJoinLimit > 0 ? `**${cfg.vcJoinLimit}** joins / 20s` : '**off**'}`,
            `\`-\` mentions: **${cfg.mentionLimit}** max per msg`,
            `\`-\` files: **${cfg.blockFiles ? 'blocked' : 'allowed'}**`,
            `\`-\` action: **${cfg.action}**${cfg.action === 'mute' ? ` (${cfg.muteDuration})` : ''}`,
            `\`-\` pingmodrole: **${cfg.pingModRole ? 'on' : 'off'}**`
        ];
        return interaction.reply({ content: lines.join('\n'), ephemeral: true });
    }
    if (sub === 'on' || sub === 'off') {
        await saveGuildPatch(guild.id, { sentinelEnabled: sub === 'on' });
        return interaction.reply({ content: `sentinel: **${sub}**`, ephemeral: true });
    }
    if (sub === 'flood') {
        const count = interaction.options.getInteger('count');
        const seconds = interaction.options.getInteger('seconds');
        await saveGuildPatch(guild.id, { sentinelFloodCount: count, ...(seconds !== null ? { sentinelFloodSeconds: seconds } : {}) });
        return interaction.reply({ content: `sentinel flood set to **${count}** msgs in **${seconds ?? cfg.floodSeconds}s**.`, ephemeral: true });
    }
    if (sub === 'duplicate-payloads') {
        const count = interaction.options.getInteger('count');
        const seconds = interaction.options.getInteger('seconds');
        const minlength = interaction.options.getInteger('minlength');
        if (count === 1) return interaction.reply({ content: 'duplicate-payloads count must be `0` (off) or `2-20`.', ephemeral: true });
        await saveGuildPatch(guild.id, {
            sentinelDupCount: count,
            ...(seconds !== null ? { sentinelDupSeconds: seconds } : {}),
            ...(minlength !== null ? { sentinelDupMinLength: minlength } : {})
        });
        return interaction.reply({
            content: count === 0
                ? 'sentinel duplicate-payloads: **off**'
                : `sentinel duplicate-payloads set to **${count}x** in **${seconds ?? cfg.dupSeconds}s** (min **${minlength ?? cfg.dupMinLength}** chars).`,
            ephemeral: true
        });
    }
    if (sub === 'wall') {
        const linesCount = interaction.options.getInteger('lines');
        if (linesCount > 0 && linesCount < 5) return interaction.reply({ content: 'line breaks must be `0` (off) or `5-200`.', ephemeral: true });
        await saveGuildPatch(guild.id, { sentinelNewlineLimit: linesCount });
        return interaction.reply({ content: linesCount === 0 ? 'sentinel wall: **off**' : `sentinel wall: **${linesCount}** line breaks / msg`, ephemeral: true });
    }
    if (sub === 'chars') {
        const count = interaction.options.getInteger('count');
        if (!Number.isInteger(count) || count < 0 || count > 4000) {
            return interaction.reply({ content: 'chars must be `0` (off) or `1-4000`.', ephemeral: true });
        }
        await saveGuildPatch(guild.id, { sentinelCharLimit: count });
        return interaction.reply({ content: count === 0 ? 'sentinel chars: **off**' : `sentinel chars: **${count}** / msg`, ephemeral: true });
    }
    if (sub === 'threads') {
        const count = interaction.options.getInteger('count');
        if (count === 1) return interaction.reply({ content: 'thread-flood count must be `0` (off) or `2-20`.', ephemeral: true });
        await saveGuildPatch(guild.id, { sentinelThreadLimit: count });
        return interaction.reply({ content: count === 0 ? 'sentinel thread-flood: **off**' : `sentinel thread-flood set to **${count}** / 60s.`, ephemeral: true });
    }
    if (sub === 'voice') {
        const joins = interaction.options.getInteger('joins');
        if (joins === 1) return interaction.reply({ content: 'VC cycling joins must be `0` (off) or `2-30`.', ephemeral: true });
        await saveGuildPatch(guild.id, { sentinelVcJoinLimit: joins });
        return interaction.reply({ content: joins === 0 ? 'sentinel VC join-leave cycling: **off**' : `sentinel VC join-leave cycling set to **${joins}** joins / 20s.`, ephemeral: true });
    }
    if (sub === 'mentions') {
        const count = interaction.options.getInteger('count');
        await saveGuildPatch(guild.id, { sentinelMentionLimit: count });
        return interaction.reply({ content: `sentinel mention cap set to **${count}**.`, ephemeral: true });
    }
    if (sub === 'files') {
        const enabled = interaction.options.getBoolean('enabled');
        await saveGuildPatch(guild.id, { sentinelBlockFiles: enabled });
        return interaction.reply({ content: `sentinel dangerous files: **${enabled ? 'blocked' : 'allowed'}**.`, ephemeral: true });
    }
    if (sub === 'pingmodrole') {
        const enabled = interaction.options.getBoolean('enabled');
        await saveGuildPatch(guild.id, { sentinelPingModRole: enabled });
        return interaction.reply({ content: `sentinel pingmodrole: **${enabled ? 'on' : 'off'}**`, ephemeral: true });
    }
    if (sub === 'action') {
        const type = interaction.options.getString('type');
        const rawDur = interaction.options.getString('duration');
        if (rawDur) {
            const parsed = parseDuration(rawDur);
            if (!parsed || parsed.permanent || parsed.ms < 60_000 || parsed.ms > MAX_TIMEOUT_MS) {
                return interaction.reply({ content: 'invalid mute duration (1m-27d).', ephemeral: true });
            }
        }
        await saveGuildPatch(guild.id, { sentinelAction: type, ...(rawDur ? { sentinelMute: rawDur.trim().toLowerCase() } : {}) });
        return interaction.reply({ content: `sentinel action: **${type}**${type === 'mute' ? ` (${rawDur ? rawDur.trim().toLowerCase() : cfg.muteDuration})` : ''}.`, ephemeral: true });
    }
    return interaction.reply({ content: 'unknown subcommand.', ephemeral: true });
}

async function runIntegrityCommand(interaction) {
    const guild = interaction.guild;
    const sub = interaction.options.getSubcommand?.() || 'status';
    const cfg = (process.env.MONGODB_URI ? await getCachedGuildConfig(guild.id) : config) ?? {};
    if (sub === 'status') {
        const lines = [
            `\`-\` enabled: **${cfg.vanguardIntegrityEnabled ? 'true' : 'false'}**`,
            `\`-\` bots: **${cfg.vanguardWatchBots === false ? 'off' : 'on'}** (auto-kick: **${cfg.vanguardKickBots ? 'on' : 'off'}**)`,
            `\`-\` webhooks: **${cfg.vanguardWatchWebhooks === false ? 'off' : 'on'}** (auto-delete: **${cfg.vanguardDeleteWebhooks ? 'on' : 'off'}**)`,
            `\`-\` perms/settings: **${cfg.vanguardWatchPerms === false ? 'off' : 'on'}**`,
            `\`-\` creates: **${cfg.vanguardCreateLimit ?? DEFAULT_INTEGRITY.createLimit}** per **5m**`
        ];
        return interaction.reply({ content: lines.join('\n'), ephemeral: true });
    }
    if (sub === 'on' || sub === 'off') {
        await saveGuildPatch(guild.id, { vanguardIntegrityEnabled: sub === 'on' });
        return interaction.reply({ content: `vanguard integrity: **${sub}**`, ephemeral: true });
    }
    if (sub === 'bots') {
        const enabled = interaction.options.getBoolean('enabled');
        await saveGuildPatch(guild.id, { vanguardWatchBots: enabled });
        return interaction.reply({ content: `bot-add alerts: **${enabled ? 'on' : 'off'}**`, ephemeral: true });
    }
    if (sub === 'kickbots') {
        const enabled = interaction.options.getBoolean('enabled');
        await saveGuildPatch(guild.id, { vanguardKickBots: enabled });
        return interaction.reply({ content: `auto-kick unauthorized bots: **${enabled ? 'on' : 'off'}**`, ephemeral: true });
    }
    if (sub === 'webhooks') {
        const enabled = interaction.options.getBoolean('enabled');
        await saveGuildPatch(guild.id, { vanguardWatchWebhooks: enabled });
        return interaction.reply({ content: `webhook alerts: **${enabled ? 'on' : 'off'}**`, ephemeral: true });
    }
    if (sub === 'deletewebhooks') {
        const enabled = interaction.options.getBoolean('enabled');
        await saveGuildPatch(guild.id, { vanguardDeleteWebhooks: enabled });
        return interaction.reply({ content: `auto-delete unauthorized webhooks: **${enabled ? 'on' : 'off'}**`, ephemeral: true });
    }
    if (sub === 'perms') {
        const enabled = interaction.options.getBoolean('enabled');
        await saveGuildPatch(guild.id, { vanguardWatchPerms: enabled });
        return interaction.reply({ content: `perm/settings alerts: **${enabled ? 'on' : 'off'}**`, ephemeral: true });
    }
    if (sub === 'creates') {
        const limit = interaction.options.getInteger('limit');
        await saveGuildPatch(guild.id, { vanguardCreateLimit: limit });
        return interaction.reply({ content: `create spike limit set to **${limit}** per **5m**.`, ephemeral: true });
    }
    return interaction.reply({ content: 'unknown subcommand.', ephemeral: true });
}

async function login() {
    try {
        await client.login(process.env.DISCORD_TOKEN);
    } catch (err) {
        if (!/disallowed intents/i.test(err.message)) throw err;
        const limited = authInteractionRequests(new Client({ ...clientOptions, intents: LIMITED_INTENTS }));
        for (const event of client.eventNames()) for (const listener of client.listeners(event)) limited.on(event, listener);
        client = limited;
        console.warn('reduced mode: discord has not approved the Server Members and Message Content intents for this app, so prefix commands, message text in logs and join / leave logs are off. slash commands and context menus still work.');
        await client.login(process.env.DISCORD_TOKEN);
    }
}
const server = interactionPublicKey
    ? createInteractionServer(interactionPublicKey, { onInteraction: receiveHttpInteraction, onRequest: healthCheck })
    : http.createServer(healthCheck);
server.listen(PORT, () => console.log(`http server listening on port ${PORT}`));
const gatewayLoginStarted = Date.now();
console.log('gateway login started');
const gatewayLoginWatch = setInterval(() => {
    const elapsed = Math.round((Date.now() - gatewayLoginStarted) / 1000);
    const status = Status[client.ws.status] ?? client.ws.status;
    const shards = [...client.ws.shards.values()].map(shard => `${shard.id}=${Status[shard.status] ?? shard.status}`).join(', ');
    console.warn(`gateway pending ${elapsed}s / ${status} / shards ${shards || 'none'}`);
}, 15_000).unref();
client.once(Events.ClientReady, () => clearInterval(gatewayLoginWatch));
login().catch(err => {
    clearInterval(gatewayLoginWatch);
    console.error('login failed:', err.message);
    if (!interactionPublicKey) process.exit(1);
});

CREATE TABLE IF NOT EXISTS migration_state (
    name TEXT PRIMARY KEY, completed_at TEXT
) STRICT;
CREATE TABLE IF NOT EXISTS infractions (
    id TEXT PRIMARY KEY, guild_id TEXT NOT NULL, case_number INTEGER NOT NULL,
    target_user_id TEXT NOT NULL, moderator_id TEXT NOT NULL, rule_id TEXT,
    rule_text_snapshot TEXT, reason TEXT, duration TEXT, expires_at TEXT, ended_at TEXT,
    action_type TEXT NOT NULL, message_link TEXT, message_content TEXT,
    evidence_urls TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL DEFAULT 'active',
    voided_by TEXT, voided_at TEXT, void_reason TEXT, created_at TEXT NOT NULL,
    UNIQUE(guild_id, case_number)
) STRICT;
CREATE INDEX IF NOT EXISTS cases_target ON infractions(guild_id, target_user_id, case_number);
CREATE INDEX IF NOT EXISTS cases_mod ON infractions(guild_id, moderator_id, case_number);
CREATE INDEX IF NOT EXISTS punishments ON infractions(action_type, ended_at, expires_at);
CREATE TABLE IF NOT EXISTS pending_bans (
    id TEXT PRIMARY KEY, guild_id TEXT NOT NULL, case_number INTEGER NOT NULL,
    target_user_id TEXT NOT NULL, moderator_id TEXT, refs TEXT NOT NULL DEFAULT '[]',
    delete_after INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'awaiting',
    prompt_channel_id TEXT, prompt_message_id TEXT, deadline TEXT NOT NULL, created_at TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS ban_deadlines ON pending_bans(status, deadline);
CREATE TABLE IF NOT EXISTS bot_state (
    key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS guild_snapshots (
    guild_id TEXT PRIMARY KEY, data TEXT NOT NULL, updated_at TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS message_index (
    guild_id TEXT NOT NULL, message_id TEXT NOT NULL, channel_id TEXT NOT NULL,
    user_id TEXT NOT NULL, has_attachments INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL,
    PRIMARY KEY(guild_id, message_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS index_user ON message_index(guild_id, user_id, created_at);
CREATE INDEX IF NOT EXISTS index_age ON message_index(created_at);
CREATE TABLE IF NOT EXISTS message_cache (
    guild_id TEXT NOT NULL, message_id TEXT NOT NULL, channel_id TEXT NOT NULL,
    author_id TEXT NOT NULL, author_name TEXT, content TEXT, attachments TEXT NOT NULL DEFAULT '[]',
    embeds INTEGER NOT NULL DEFAULT 0, stickers TEXT NOT NULL DEFAULT '[]',
    reply_to TEXT, created_at TEXT NOT NULL, PRIMARY KEY(guild_id, message_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS cache_age ON message_cache(created_at);
CREATE INDEX IF NOT EXISTS cache_author ON message_cache(guild_id, author_id);
CREATE INDEX IF NOT EXISTS cache_recent ON message_cache(guild_id, created_at);
CREATE TABLE IF NOT EXISTS member_invites (
    guild_id TEXT NOT NULL, user_id TEXT NOT NULL, invite_code TEXT,
    inviter_id TEXT, inviter_name TEXT, source TEXT NOT NULL,
    joined_at TEXT NOT NULL, left_at TEXT,
    PRIMARY KEY(guild_id, user_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS invites_inviter ON member_invites(guild_id, inviter_id);
CREATE TABLE IF NOT EXISTS anti_raid_waves (
    id TEXT PRIMARY KEY, guild_id TEXT NOT NULL, kind TEXT NOT NULL,
    summary TEXT NOT NULL, user_ids TEXT NOT NULL DEFAULT '[]',
    invite_codes TEXT NOT NULL DEFAULT '[]', banned_ids TEXT NOT NULL DEFAULT '[]',
    revoked_codes TEXT NOT NULL DEFAULT '[]', slowmode_backup TEXT NOT NULL DEFAULT '[]',
    slowmode_seconds INTEGER NOT NULL DEFAULT 0, invites_paused_until TEXT,
    status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL, lifted_at TEXT
) STRICT;
CREATE INDEX IF NOT EXISTS raid_guild ON anti_raid_waves(guild_id, status, created_at);
CREATE TABLE IF NOT EXISTS anti_nuke_suspensions (
    id TEXT PRIMARY KEY, guild_id TEXT NOT NULL, user_id TEXT NOT NULL,
    reason TEXT NOT NULL, action TEXT NOT NULL, count INTEGER NOT NULL,
    limit_val INTEGER NOT NULL, window_seconds INTEGER NOT NULL,
    removed_roles TEXT NOT NULL DEFAULT '[]', source TEXT NOT NULL DEFAULT 'proxy',
    status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL,
    resolved_at TEXT, resolved_by TEXT
) STRICT;
CREATE INDEX IF NOT EXISTS nuke_guild ON anti_nuke_suspensions(guild_id, user_id, status);
CREATE TABLE IF NOT EXISTS scheduled_messages (
    id TEXT PRIMARY KEY, guild_id TEXT NOT NULL, channel_id TEXT NOT NULL,
    author_id TEXT NOT NULL, content TEXT, files TEXT NOT NULL DEFAULT '[]',
    send_at TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
    sent_message_id TEXT, sent_url TEXT, error TEXT,
    created_at TEXT NOT NULL, sent_at TEXT
) STRICT;
CREATE INDEX IF NOT EXISTS sched_due ON scheduled_messages(status, send_at);
CREATE INDEX IF NOT EXISTS sched_guild ON scheduled_messages(guild_id, status, send_at);

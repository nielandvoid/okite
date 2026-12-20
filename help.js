module.exports = {
    ban: {
        summary: 'ban a user',
        syntax: 'ban <user> [duration] [--urgent] [--silent] [--rule <id> | --r <id>] [reason] [--mn <note>]',
        desc: 'native discord ban (IP-enforced). supports temporary and indefinite bans.\n`--urgent` / `-u` — immediate purge; bypasses archival\n`--silent` / `-s` — suppress DM\n`--modnote` / `--mn` — append DM note\n`--rule` / `--r` — associate rule ID\ndefault duration: `permanent`\ncleanup policy: `bancleanup`\nreply-targeting supported.',
        perm: 'Ban Members'
    },
    massban: {
        summary: 'ban several users at once',
        syntax: 'massban <user> <user> ... [duration] [--urgent] [--silent] [--rule <id> | --r <id>] [reason] [--mn <note>]',
        desc: 'bans 2 to 25 users with the same reason. quote names with spaces and use `--reason` after a list of names. asks for confirmation.\neach ban works like `ban` and gets its own infraction, DM and transcript. the reply lists what happened to each user.',
        perm: 'Ban Members'
    },
    kick: {
        summary: 'kick a user',
        syntax: 'kick <user> [--silent] [--rule <id> | --r <id>] [reason] [--mn <note>]',
        desc: 'kicks a user.\nthe user is removed from the server and an infraction is recorded. their messages are kept, and they can rejoin with a new invite. cite a rule with [--rule <id> | --r <id>], or give a [reason].',
        perm: 'Kick Members'
    },
    softban: {
        summary: 'ban + instantaneous unban; purges recent messages + kicks the user essentially',
        syntax: 'softban <user> [--silent] [--rule <id> | --r <id>] [reason] [--mn <note>]',
        desc: 'ban → immediate unban. removes guild membership without restricting re-entry.\nmessage retention governed by `bancleanup`. manual ban reversals within 60s are classified as softbans.',
        perm: 'Ban Members'
    },
    mute: {
        summary: 'mute / time-out user',
        syntax: 'mute <user> [duration] [--silent] [--rule <id> | --r <id>] [reason] [--mn <note>]',
        desc: 'native discord timeout.\ndurations exceeding discord\'s 28-day cap are renewed automatically. indefinite timeouts persist until revoked.\ndefault duration: `permanent`\naliases: `m`, `timeout`',
        perm: 'Timeout Members'
    },
    unban: {
        summary: 'lift a ban',
        syntax: 'unban <user> [reason]',
        desc: 'unbans a user by mention or id. their open ban infraction is closed too, so a timed ban stops counting. refuses when they aren\'t banned. alias: `pardon`.',
        perm: 'Ban Members'
    },
    setnick: {
        summary: 'change a user\'s server-specific display name',
        syntax: 'setnick <user> <nickname>',
        desc: 'sets a member\'s server nickname. with no nickname it changes nothing. `reset` clears it. the user can be a mention, an id, or a name okite will confirm. reply to their message to skip <user>. alias: `nick`.',
        perm: 'Manage Nicknames'
    },
    modmail: {
        summary: 'setup remote-tickets',
        syntax: 'modmail\nmodmail setup #channel [server] [noping]\nmodmail off\nmodmail greeting <text|reset>\nmodmail closing <text|reset>\nmodmail block|unblock @user\nmodmail open @user <message>',
        desc: 'bidirectional DM ↔ guild thread relay.\n`reply` — server identity\n`modreply` — moderator identity\n`close` — terminate session, lock thread and export transcript\nnon-command thread messages remain internal. concurrent guild sessions supported via `/modmail switch`.\nalias: `mm`',
        perm: 'Manage Messages (setup: Manage Channels)'
    },
    reply: {
        summary: 'reply to a modmail ticket (anon)',
        syntax: 'reply <message>',
        desc: 'send a message to the ticket user under the server name and icon. attachments supported. `modreply` exposes your identity. alias: `r`.',
        perm: 'Manage Messages'
    },
    modreply: {
        summary: 'reply as yourself in a modmail ticket (EXPOSES USERNAME)',
        syntax: 'modreply <message>',
        desc: 'send a message to the ticket user under your name and avatar. attachments supported. `reply` sends as the server. alias: `mr`.',
        perm: 'Manage Messages'
    },
    close: {
        summary: 'close a modmail ticket',
        syntax: 'close [reason] [--silent]',
        desc: 'closes the modmail ticket you are in. the user gets the reason by DM unless you add `--silent`. the thread is locked and a transcript goes to the log.',
        perm: 'Manage Messages'
    },
    whois: {
        summary: 'member info',
        syntax: 'whois [user]',
        desc: 'aggregated user metadata, guild membership, roles, active timeout, boost status, infraction history, mod-notes and modmail tickets.\nresolution: username / display name / nickname / mention / ID\nnon-members: ID only\naliases: `userinfo`, `ui`',
        perm: 'Manage Messages'
    },
    note: {
        summary: 'add a mod-only note for a user',
        syntax: 'note @user <text>\nnote @user\nnote remove @user <number>',
        desc: 'staff-only user annotations. independent of infraction records.\nexposed via `whois`, `note` and modmail. no outbound DM.\nalias: `notes`',
        perm: 'Manage Messages'
    },
    modstats: {
        summary: 'view mod-stats',
        syntax: 'modstats [days] [@mod]',
        desc: 'counts infractions by type, closed modmail tickets and decided appeals per mod over the last 30 days, or the number of days you give. voided infractions and accepted appeals count too.',
        perm: 'Manage Messages'
    },
    serverinfo: {
        summary: 'view serverinfo',
        syntax: 'serverinfo',
        desc: 'owner, creation date, members and how many are online, channels by type, roles, emojis, stickers, boost level, verification level, media filter, 2FA for mods, vanity link and notable features, with the server banner on top. aliases: `si`, `server`, `guildinfo`.',
        perm: 'none'
    },
    roles: {
        summary: 'list all server roles',
        syntax: 'roles',
        desc: 'every role from the top down, with how many members have it, its color and whether it is hoisted, admin, a bot role or the booster role.',
        perm: 'none'
    },
    voice: {
        summary: 'move members b/w voice channels',
        syntax: 'move #to-channel [@user | #from-channel]',
        desc: 'moves one member, everyone in a channel, or everyone in your current voice channel to another voice channel. alias: `move`.',
        perm: 'Move Members'
    },
    joingate: {
        summary: 'kicks newly-created accounts',
        syntax: 'joingate\njoingate on|off\njoingate days <1-365>\njoingate action kick|mute|log\njoingate mute <duration>\njoingate noavatar on|off\njoingate allow|unallow @user',
        desc: 'restricts newly-created accounts (default: `7d`). `action`: `kick` (DM with rejoin time) / `mute` / `log`. `noavatar on` catches default avatars; `allow` exempts a user. alias: `gate`.',
        perm: 'Manage Channels'
    },
    lockdown: {
        summary: 'locks-down every channel',
        syntax: 'lockdown on [reason] [--quiet]\nlockdown off\nlockdown',
        desc: 'for raids. stops everyone who is not staff from sending messages, creating threads or posting in every channel @everyone can see, and posts `channel locked.` in each one unless you add `--quiet`. `lockdown off` puts back exactly the permissions each channel had, removes those notes and posts `channel unlocked.`',
        perm: 'Manage Channels'
    },
    role: {
        summary: 'add / remove / create a role',
        syntax: 'role add <user> <role> [duration]\nrole remove <user> <role>\nrole create <name> [#color]',
        desc: 'add / remove / create roles (raw). accepts mention, ID, or exact name; optional duration auto-removes. respects role hierarchy and issuer permissions; recorded in audit log.',
        perm: 'Manage Roles'
    },
    slowmode: {
        summary: 'set or revert a channel\'s slowmode',
        syntax: 'slowmode <time> [#channel]\nslowmode revert [#channel]',
        desc: 'sets slowmode to a time like `5s`, `10s`, `2m`, `1h` (up to 6 hours), or `off`. `revert` goes back to the slowmode the channel had before the last change, or to none if okite has no record of one. the previous value is kept in memory until okite restarts. [#channel] defaults to the current one. alias: `slow`.',
        perm: 'Manage Channels'
    },
    forward: {
        summary: 'forward a message via okite',
        syntax: 'forward [#channel ...] (as a reply)\nforward <message link or ID> [#channel ...]',
        desc: 'reply with `forward` to pick channels, or mention up to 25 channels in this server. IDs use the current channel. use a message link for another channel. also available under Apps → forward.',
        perm: 'Administrator'
    },
    sendmessage: {
        summary: 'send message as okite',
        syntax: 'sendmessage #channel [message]',
        desc: 'bot-authored message relay with native attachment support.\nleading prefix commands execute under the invoking administrator\'s identity. backtick-wrapped commands are treated as plaintext.\nattachment limit: `10` (prefix) / `3` (slash)\nnested relays: disabled\nmention parsing: enabled\naudit logging: mandatory\nalias: `say`',
        perm: 'Administrator'
    },
    unmute: {
        summary: 'unmute / remove a user\'s timeout',
        syntax: 'unmute <user> [--silent] [reason] [--mn <note>]',
        desc: 'unmutes a user.\nthe timeout is removed and the open mute infraction is closed, so it stops being renewed. alias: `untimeout`.',
        perm: 'Timeout Members'
    },
    purge: {
        summary: 'purge',
        syntax: 'purge <count> [user ...]\npurge <count> [--exact] --has <word or phrase>',
        desc: 'bulk message deletion. supports user, keyword and reply-range filtering.\n`--has` / `--keyword` — case-insensitive substring match\n`--exact` — whole-word / phrase match; precedes `--has`\nscan limit: `1000`\nuser filters: `10` (prefix) / `3` (slash)\nrange confirmation threshold: `200`\nmessages older than 14d fall back to individual deletion. purge logs precede deletion.',
        perm: 'Manage Messages'
    },
    'obliterate': {
        summary: 'purges all messages by a user server-wide',
        syntax: 'obliterate <user>',
        desc: 'guild-wide message purge by author ID.\nscope: accessible text channels, threads and voice-channel chats\nlookback: unrestricted\nconfirmation: mandatory\nirreversible. subject to discord rate limits.',
        perm: 'Manage Messages'
    },
    cite: {
        summary: 'cite a rule against a message',
        syntax: 'cite <rule id | --rule <id> | --r <id>> [--silent] [--mn <note>]\ncite custom <reason> [--silent] [--mn <note>]',
        desc: 'cites a rule against a message.\nused as a reply. the message, its attachments and the rule are logged to the citation-logs, and an infraction is recorded for the author. then the message is deleted (unless `autopurge parent` is off). nothing is deleted before the log write succeeds.',
        perm: 'Manage Messages'
    },
    lock: {
        summary: 'lock a channel',
        syntax: 'lock [#channel]',
        desc: 'locks a channel.\nsend messages (and in threads) is denied for @everyone and every role with an explicit allow there, and the changed roles are recorded. [#channel] defaults to the current one.',
        perm: 'Manage Channels'
    },
    unlock: {
        summary: 'unlocks a locked channel',
        syntax: 'unlock [#channel]',
        desc: 'unlocks a channel.\nsend messages is restored for the roles `lock` recorded. [#channel] defaults to the current one.',
        perm: 'Manage Channels'
    },
    warn: {
        summary: 'warn a member',
        syntax: 'warn <user> [rule|custom | --rule <id> | --r <id>] [duration] [--silent] [reason] [--mn <note>]',
        desc: 'records a warning on the member and DMs them. works as a reply to their message too. alias for `infraction add`.',
        perm: 'Manage Messages'
    },
    unwarn: {
        summary: 'void a warn',
        syntax: 'unwarn <id> [reason] [--silent] [--mn <note>]',
        desc: 'voids an infraction so it stops counting. the reason is optional here. alias for `infraction void`.',
        perm: 'Manage Messages'
    },
    warns: {
        summary: 'view infractions',
        syntax: 'warns <id>',
        desc: 'opens one infraction by its number. alias for `infraction view`.',
        perm: 'Manage Messages'
    },
    infraction: {
        summary: 'lists users\' infractions',
        syntax: 'infraction\ninfraction view <id>\ninfraction user <user>\ninfraction moderator <user>\ninfraction recent\ninfraction add <user> [rule|custom | --rule <id> | --r <id>] [duration] [--silent] [reason] [--mn <note>]\ninfraction edit <id> <reason>\ninfraction void <id> <reason> [--silent] [--mn <note>]\ninfraction restore <id>\ninfraction delete <id> [--silent] [--mn <note>]',
        desc: 'guild-scoped infraction index. case IDs are sequential and non-reusable.\n`view` — case lookup\n`user` — target history\n`moderator` — issuer history\n`recent` — latest 25 records\n`add` — manual entry\n`edit` — amend reason\n`void` — invalidate without deletion\n`restore` — reinstate voided record\n`delete` — irreversible deletion; logged prior to execution\naliases: `cases`, `case`, `modlog`, `modlogs`, `infractions`, `inf`, `history`',
        perm: 'Manage Messages'
    },
    alias: {
        summary: 'set a command alias',
        syntax: 'alias add <name> <command...>\nalias remove <name>\nalias list',
        desc: 'makes your own commands.\na command word is defined that expands to another command before it runs, e.g. `alias add warn infraction add`. `$1` to `$9` are the words typed after it, `$*` is all of them. placeholders written as <user> or <duration> take the next word typed, and <reason...> takes the rest.',
        perm: 'Manage Channels'
    },
    setlog: {
        summary: 'configure log-channels by log-type',
        syntax: 'setlog <#channel> [general|citation|purge|moderation|messages|members|voice|server]\nsetlog reset [type]',
        desc: 'routes a log type to a channel.\n`purge` falls back to `messages`, then `general`. other unset types use `general`, which is the default when [type] is omitted. `reset` clears one. the channel must be a text channel that can be written to.',
        perm: 'Manage Channels'
    },
    logchannels: {
        summary: 'view log-channels',
        syntax: 'logchannels',
        desc: 'shows the log channels.\nevery log type is listed with its destination. `purge` uses `messages` before falling back to `general`.',
        perm: 'Manage Channels'
    },
    prefix: {
        summary: 'view / configure bot prefix',
        syntax: 'prefix\nprefix set <prefix>\nprefix reset',
        desc: 'shows or changes the prefix.\n`prefix set <prefix>` takes 1 to 5 characters, `prefix reset` goes back to the default. per server.',
        perm: 'Manage Channels'
    },
    autopurge: {
        summary: 'configure auto-purge',
        syntax: 'autopurge\nautopurge commands on|off\nautopurge parent on|off\nautopurge result on|off',
        desc: 'auto-deletes after use.\nthree per-server switches. `commands` deletes the command and its reply once it has done something. refusals, errors and commands that only show information stay. `parent` deletes the cited message once it has been logged. `result` deletes only the bot\'s "purged N messages." reply, about 5 seconds after a `!purge`, and works on its own.',
        perm: 'Manage Channels'
    },
    autocorrect: {
        summary: 'auto-corrects minor command typos',
        syntax: 'autocorrect\nautocorrect on|off',
        desc: 'fixes mistyped commands.\nwhen on, a mistyped command word runs if exactly one command fits, and the correction is shown. only command and subcommand words are corrected, never users, ids, rules or reasons.',
        perm: 'Manage Channels'
    },
    requirerule: {
        summary: 'forces a rule requirement for every mod-action',
        syntax: 'requirerule\nrequirerule on|off',
        desc: 'makes a rule compulsory.\nwhen on, `ban`, `kick`, `softban`, `mute` and `infraction add` need a rule id, or `custom` with a reason. when off (the default), the rule is optional and none is recorded as custom. per server.',
        perm: 'Manage Channels'
    },
    userdms: {
        summary: 'DM users on mod-actions (ban, kick, etc.)',
        syntax: 'userdms\nuserdms on|off\nuserdms <ban|kick|mute|unmute|warn|cite|void> on|off\nuserdms moderator on|off',
        desc: 'DMs members when a moderator acts on them. it is on by default, and `userdms off` turns it off. okite DMs a member when they are banned, softbanned, kicked, muted, unmuted or warned. they also get one when their mute ends, when one of their messages is cited, or when an infraction against them is voided or deleted. the DM says what happened, why, for how long, and the infraction number.\nthe slash form is `/userdms enabled:true`, `/userdms action:ban send:false` and `/userdms show_moderator:true`. the moderator\'s name is hidden unless you turn it on. add `--silent` (or `-s`) to a command, or `silent:true` on the slash form, to skip the DM for that one action. add `--mn <note>` or `--modnote <note>` (it takes the rest of the line, so put it last) or `modnote` on the slash form to put a note from the moderator in the DM; it also shows in that action\'s log. the DM goes out before a ban or kick, so it can still be delivered. if their DMs are closed, the moderator is told. alias: `dms`.',
        perm: 'Manage Channels'
    },
    watchdog: {
        summary: 'catch compromised accounts',
        syntax: 'watchdog\nwatchdog on|off\nwatchdog action mute|softban|kick|ban\nwatchdog channels <2-10>\nwatchdog seconds <5-300>\nwatchdog mute <duration>',
        desc: 'flags identical payloads across multiple channels. staff exempt.\n**trigger criteria**\n`3` channels within `30s` by default\nURL / attachment / minimum `20 chars`\n**mitigation**\nduplicate deletion, infraction entry, user DM and mod-role ping.\nactions: `mute` / `softban` / `kick` / `ban`\ndefault: `mute 1d`\ndefault state: `enabled`',
        perm: 'Manage Channels'
    },
    honeypot: {
        summary: 'set honeypot channel for compromised accounts',
        syntax: 'honeypot\nhoneypot #channel [softban|ban|mute]\nhoneypot invite on|off\nhoneypot off',
        desc: 'auto-moderates a designated bait channel (staff exempt). default: softban (1d purge), or ban / mute via `action`. deletes the message and logs an infraction. `invite on` (default: off) sends a 7d single-use rejoin invite.',
        perm: 'Manage Channels'
    },
    appeals: {
        summary: 'allows members to appeal mod-actions via post-action DM',
        syntax: 'appeals\nappeals setup #channel\nappeals off\nappeals add <question> | <hint>\nappeals remove <number>\nappeals block @user\nappeals unblock @user',
        desc: 'configure appeals for individual infractions.\n**constraints**\nquestions: `7 max`\nlabel: `45 chars`\nplaceholder: `100 chars`\ntemplate variable: `{action}`\n**resolution**\n`accept` — void case; revoke applicable sanction\n`deny` — reject; enforce 7d resubmission cooldown\n`deny + block` — reject; blacklist appellant\ndependency: `userdms`\nincompatible with `--silent`\nalias: `appeal`',
        perm: 'Manage Channels'
    },
    modrole: {
        summary: 'set a mod-role',
        syntax: 'modrole\nmodrole @role\nmodrole off',
        desc: 'sets a role that okite pings on alerts that need someone now: a compromised account caught by the watchdog, and the save-attachments prompts after a ban.',
        perm: 'Manage Channels'
    },
    bancleanup: {
        summary: 'clear a banned user\'s messages once their transcript is built',
        syntax: 'bancleanup\nbancleanup on|off [days]',
        desc: 'configure post-ban archival and message deletion.\n`on` — archive transcripts and attachments, then purge\n`off` — defer deletion pending moderator input\nscope: `ban` / `softban`\nlookback: `1–30d`\ndefault: `7d`, `enabled`\noverride: `--urgent`',
        perm: 'Manage Channels'
    },
    messagelogs: {
        summary: 'enable / disable message logs',
        syntax: 'messagelogs\nmessagelogs on|off',
        desc: 'turns message logging on for this server. it is **off by default**.\nwhen on, okite caches messages for 31 days for edit and delete logs and indexes message ids for 7 days for ban transcripts. run `/messagelogs` without options to check the current setting.',
        perm: 'Manage Channels'
    },
    timezone: {
        summary: 'configure server\'s timezone',
        syntax: 'timezone\ntimezone <zone>\ntimezone reset',
        desc: 'sets the server time zone.\ntimes written into text, like the purge preview, are shown in it. discord timestamps follow each reader\'s own zone. <zone> is an offset like `UTC+5:30` or `-4`, or a name like `Asia/Kolkata`. `reset` goes back to the default. alias: `tz`.',
        perm: 'Manage Channels'
    },
    perms: {
        summary: 'configure a role\'s permissions across a category',
        syntax: '/perms set <category> <role>\n/perms clear <category> <role>',
        desc: '`set` opens a card where you pick where (the whole category, the category only, or some of its channels) and which permissions to allow or deny. permissions you leave out stay as they are. `clear` removes the role\'s permissions from the category and every channel in it, after you confirm. slash only, since it needs menus.',
        perm: 'Administrator'
    },
    rule: {
        summary: 'configure server-rules',
        syntax: 'rule list [id]\nrule list --has <word or phrase>\nrule remove <id>',
        desc: 'lists or removes rules. use `rule list <id>` to see a single rule or a whole block (for example, `r1`), or `rule list --has <word or phrase>` to search rule titles, descriptions and text.\nrules are stored per server, and every infraction keeps a snapshot of the rule text from when it was recorded. use `/rule add` to add one.',
        perm: 'Manage Channels'
    },
    'security-audit': {
        summary: 'audit server for potential security vulnerabilities',
        syntax: 'security-audit',
        desc: 'audits the server for risky configuration and sends the result only to you, with the full report attached.\nflags roles that hold escalated permissions (split by whether they sit below or above okite), Administrator roles, roles that can hand out an Administrator role, other bots with Administrator, and @everyone permissions. also checks staff and log channels visible to everyone, overrides that delegate management, channels that open up a private category, the verification level, explicit media filter, 2FA, invites, webhooks and the widget. aliases: `audit`, `securityaudit`.',
        perm: 'Manage Server'
    },
    ping: {
        summary: 'show latency / uptime',
        syntax: 'ping',
        desc: 'shows latency + uptime.\ngateway ping\ndiscord API latency\ndatabase latency (sqlite / mongodb)\nuptime',
        perm: 'Manage Messages'
    },
    help: {
        summary: 'seek help',
        syntax: 'help [command]',
        desc: 'lists the commands.\nevery command is listed by group, along with the server\'s own aliases. with [command], it shows that command\'s syntax, description and required permission, and an alias shows what it runs.',
        perm: 'Manage Messages'
    }
};

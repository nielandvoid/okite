module.exports = {
    ban: {
        summary: 'ban a user and keep a transcript of their last 7 days',
        syntax: 'ban <user> [duration] [--urgent] [--silent] [--rule <id>] [reason] [--mn <note>]',
        desc: 'bans a user.\nwith ban cleanup on (the default, see `bancleanup`) a transcript (.txt and .md) of their messages from every channel is posted to the log channel, their attachments are archived there, and the messages are deleted from chat. specify [duration] for tempban. reply to a message to skip the <user>. `--urgent` is for potentially illegal / heavily problematic content: the ban lands first. their newest messages are deleted at once and the rest right after. nothing is saved or logged.',
        perm: 'Ban Members'
    },
    massban: {
        summary: 'ban several users at once',
        syntax: 'massban <user> <user> ... [duration] [--urgent] [--silent] [--rule <id>] [reason] [--mn <note>]',
        desc: 'bans 2 to 25 users with the same reason. asks for confirmation.\neach ban works like `ban` and gets its own infraction, DM and transcript. the reply lists what happened to each user.',
        perm: 'Ban Members'
    },
    kick: {
        summary: 'kick a user and record an infraction',
        syntax: 'kick <user> [--silent] [--rule <id>] [reason] [--mn <note>]',
        desc: 'kicks a user.\nthe user is removed from the server and an infraction is recorded. their messages are kept, and they can rejoin with a new invite. cite a rule with [--rule <id>], or give a [reason].',
        perm: 'Kick Members'
    },
    softban: {
        summary: 'ban and unban at once to clear a user\'s recent messages',
        syntax: 'softban <user> [--silent] [--rule <id>] [reason] [--mn <note>]',
        desc: 'softbans a user.\nthe user is banned and unbanned in one step, so they can rejoin. their messages from the last 7 days are handled the same way as `ban`. a transcript goes to the citation-logs, staff decide what happens to the attachments within 24 hours, and then the messages are deleted. recorded as a softban. a ban lifted by hand within a minute is recorded as one too.',
        perm: 'Ban Members'
    },
    mute: {
        summary: 'time a user out',
        syntax: 'mute <user> [duration] [--silent] [--rule <id>] [reason] [--mn <note>]',
        desc: 'mutes a user.\ndiscord\'s timeout is applied for [duration], or until lifted when none is given. a timeout can\'t exceed 28 days, so it is re-applied until the duration ends. aliases: `m`, `timeout`.',
        perm: 'Timeout Members'
    },
    unban: {
        summary: 'lift a ban',
        syntax: 'unban <user> [reason]',
        desc: 'unbans a user by mention or id. their open ban infraction is closed too, so a timed ban stops counting. refuses when they aren\'t banned. alias: `pardon`.',
        perm: 'Ban Members'
    },
    setnick: {
        summary: 'change a member\'s nickname',
        syntax: 'setnick <user> <nickname>',
        desc: 'sets a member\'s server nickname. with no nickname it changes nothing. `reset` clears it. the user can be a mention, an id, or a name okite will confirm. reply to their message to skip <user>. alias: `nick`.',
        perm: 'Manage Nicknames'
    },
    modmail: {
        summary: 'remote tickets: members talk to the mods through okite\'s DMs',
        syntax: 'modmail\nmodmail setup #channel [server] [noping]\nmodmail off\nmodmail greeting <text|reset>\nmodmail closing <text|reset>\nmodmail block|unblock @user\nmodmail open @user <message>',
        desc: 'a member DMs okite (or uses `/modmail open` there), picks the server, and a remote-ticket opens. their first message only brings up that prompt. after that, everything they send goes to a ticket thread in the modmail channel, where a card shows who they are, their infractions and notes.\nin the thread, the member\'s messages and your replies build up in one card per round. `reply` answers them as the server (`modreply` signs it with your name), and plain messages stay between mods. the member sees nothing while they type. each reply sends them one card with what they wrote and your answer, and a second reply before they write again replaces that card.\nmembers end a ticket by typing `close` or with `/modmail close`, and pick which server they are talking to with `/modmail switch`. you end it with `close`. closing locks the thread and logs a transcript. alias: `mm`.',
        perm: 'Manage Messages (setup: Manage Channels)'
    },
    reply: {
        summary: 'answer a modmail ticket',
        syntax: 'reply <message>',
        desc: 'sends your message to the user of this modmail ticket under the server\'s name and icon. you can also attach files. `modreply` sends it under your name and picture instead. alias: `r`.',
        perm: 'Manage Messages'
    },
    modreply: {
        summary: 'answer a modmail ticket as yourself',
        syntax: 'modreply <message>',
        desc: 'sends your message to the user of this modmail ticket under your name and picture. you can also attach files. `reply` sends it as the server instead. alias: `mr`.',
        perm: 'Manage Messages'
    },
    close: {
        summary: 'close a modmail ticket',
        syntax: 'close [reason] [--silent]',
        desc: 'closes the modmail ticket you are in. the user gets the reason by DM unless you add `--silent`. the thread is locked and a transcript goes to the log.',
        perm: 'Manage Messages'
    },
    whois: {
        summary: 'everything about a member in one card',
        syntax: 'whois [user]',
        desc: 'account age, join date, nickname, roles, timeout and boost status, then their infractions with the latest three, mod notes and modmail tickets. works for people who left or were banned too. aliases: `userinfo`, `ui`.',
        perm: 'Manage Messages'
    },
    note: {
        summary: 'private mod notes on a user',
        syntax: 'note @user <text>\nnote @user\nnote remove @user <number>',
        desc: 'notes are for things that are not infractions, like "alt of x" or "talked to them in DMs". only mods see them, in `note @user`, `whois` and modmail tickets. the user is never told. alias: `notes`.',
        perm: 'Manage Messages'
    },
    modstats: {
        summary: 'how many actions each mod took',
        syntax: 'modstats [days] [@mod]',
        desc: 'counts infractions by type, closed modmail tickets and decided appeals per mod over the last 30 days, or the number of days you give. voided infractions and accepted appeals count too.',
        perm: 'Manage Messages'
    },
    serverinfo: {
        summary: 'everything about this server in one card',
        syntax: 'serverinfo',
        desc: 'owner, creation date, members and how many are online, channels by type, roles, emojis, stickers, boost level, verification level, media filter, 2FA for mods, vanity link and notable features, with the server banner on top. aliases: `si`, `server`, `guildinfo`.',
        perm: 'none'
    },
    roles: {
        summary: 'list every role in the server',
        syntax: 'roles',
        desc: 'every role from the top down, with how many members have it, its color and whether it is hoisted, admin, a bot role or the booster role.',
        perm: 'none'
    },
    voice: {
        summary: 'move members between voice channels',
        syntax: 'move #to-channel [@user | #from-channel]',
        desc: 'moves one member, everyone in a channel, or everyone in your current voice channel to another voice channel. alias: `move`.',
        perm: 'Move Members'
    },
    joingate: {
        summary: 'stop brand-new accounts at the door',
        syntax: 'joingate\njoingate on|off\njoingate days <1-365>\njoingate action kick|mute|log\njoingate mute <duration>\njoingate noavatar on|off\njoingate allow|unallow @user',
        desc: 'when someone joins with an account younger than the minimum (7 days by default), you can choose between kicking them with a DM saying when they can come back, muting them, or only logging it via `action`. it can also catch accounts with no profile picture. `allow` lets a specific person through. alias: `gate`.',
        perm: 'Manage Channels'
    },
    lockdown: {
        summary: 'lock every public channel at once',
        syntax: 'lockdown on [reason] [--quiet]\nlockdown off\nlockdown',
        desc: 'for raids. stops everyone who is not staff from sending messages, creating threads or posting in every channel @everyone can see, and posts `channel locked.` in each one unless you add `--quiet`. `lockdown off` puts back exactly the permissions each channel had, removes those notes and posts `channel unlocked.`',
        perm: 'Manage Channels'
    },
    role: {
        summary: 'give, take or create a role',
        syntax: 'role add <user> <role> [duration]\nrole remove <user> <role>\nrole create <name> [#color]',
        desc: 'gives a member a role or takes one away, or creates a new role with no permissions at the bottom of the list. give a duration like `7d` and okite takes the role away again when it runs out. the role can be a mention, an id or its exact name. you can only hand out roles below your top role, and not ones with permissions you lack. the audit log shows who ran it.',
        perm: 'Manage Roles'
    },
    slowmode: {
        summary: 'set or revert a channel\'s slowmode',
        syntax: 'slowmode <time> [#channel]\nslowmode revert [#channel]',
        desc: 'sets slowmode to a time like `5s`, `10s`, `2m`, `1h` (up to 6 hours), or `off`. `revert` goes back to the slowmode the channel had before the last change, or to none if okite has no record of one. the previous value is kept in memory until okite restarts. [#channel] defaults to the current one. alias: `slow`.',
        perm: 'Manage Channels'
    },
    sendmessage: {
        summary: 'send a message as okite in a channel',
        syntax: 'sendmessage #channel [message]',
        desc: 'sends a message as the bot. you need to be able to send messages in that channel yourself. mentions in it do not ping, except `@everyone` and `@here` when an admin sends it. every use is written to the moderation log. alias: `say`.\nto relay pictures, videos or other files, attach them to your own message (up to 10 with the prefix form, 3 with `/sendmessage`); okite uploads them again in the channel with your text, and the text is optional when there is a file. you need to be able to attach files there yourself, and the total has to fit the server\'s upload limit.',
        perm: 'Manage Messages'
    },
    unmute: {
        summary: 'lift a user\'s timeout',
        syntax: 'unmute <user> [--silent] [reason] [--mn <note>]',
        desc: 'unmutes a user.\nthe timeout is removed and the open mute infraction is closed, so it stops being renewed. alias: `untimeout`.',
        perm: 'Timeout Members'
    },
    purge: {
        summary: 'delete the latest messages in this channel',
        syntax: 'purge <count> [user ...]',
        desc: 'deletes recent messages.\nthe latest <count> messages are removed, up to 1000. you can limit it to up to 10 users, given as mentions, ids or names. a name asks you to confirm who you meant. as a reply, `purge` deletes from the replied message through the command itself. messages under 14 days old are deleted in bulk; older ones are deleted one by one, which is slower. ranges over 200 need confirmation, and the purge is logged before anything is deleted.',
        perm: 'Manage Messages'
    },
    'obliterate': {
        summary: 'delete everything a user has sent, in every channel',
        syntax: 'obliterate <user>',
        desc: 'deletes every message from one user that okite can reach: all channels, threads and voice chats, all the way back.\nit asks you to confirm first, writes to the log channel before anything is deleted, and posts a transcript when it ends. messages under 14 days old are deleted in bulk and older ones one at a time, so a large server can take hours. you can stop it from the progress message. only one runs per server at a time. works as a prefix command too: `!obliterate @user`, or as a reply to one of their messages. there the confirm and progress messages are visible in the channel, not private.',
        perm: 'Manage Messages'
    },
    cite: {
        summary: 'cite a rule against a message',
        syntax: 'cite <rule id> [--silent] [--mn <note>]\ncite custom <reason> [--silent] [--mn <note>]',
        desc: 'cites a rule against a message.\nused as a reply. the message, its attachments and the rule are logged to the citation-logs, and an infraction is recorded for the author. then the message is deleted (unless `autopurge parent` is off). nothing is deleted before the log write succeeds.',
        perm: 'Manage Messages'
    },
    lock: {
        summary: 'stop members sending messages in a channel',
        syntax: 'lock [#channel]',
        desc: 'locks a channel.\nsend messages (and in threads) is denied for @everyone and every role with an explicit allow there, and the changed roles are recorded. [#channel] defaults to the current one.',
        perm: 'Manage Channels'
    },
    unlock: {
        summary: 'let members send messages in a channel again',
        syntax: 'unlock [#channel]',
        desc: 'unlocks a channel.\nsend messages is restored for the roles `lock` recorded. [#channel] defaults to the current one.',
        perm: 'Manage Channels'
    },
    warn: {
        summary: 'warn a member (same as infraction add)',
        syntax: 'warn <user> [rule|custom] [duration] [--silent] [reason] [--mn <note>]',
        desc: 'records a warning on the member and DMs them. works as a reply to their message too. alias for `infraction add`.',
        perm: 'Manage Messages'
    },
    unwarn: {
        summary: 'void a warning (same as infraction void)',
        syntax: 'unwarn <id> [reason] [--silent] [--mn <note>]',
        desc: 'voids an infraction so it stops counting. the reason is optional here. alias for `infraction void`.',
        perm: 'Manage Messages'
    },
    warns: {
        summary: 'view an infraction (same as infraction view)',
        syntax: 'warns <id>',
        desc: 'opens one infraction by its number. alias for `infraction view`.',
        perm: 'Manage Messages'
    },
    infraction: {
        summary: 'view and manage recorded infractions',
        syntax: 'infraction\ninfraction view <id>\ninfraction user <user>\ninfraction moderator <user>\ninfraction recent\ninfraction add <user> [rule|custom] [duration] [--silent] [reason] [--mn <note>]\ninfraction edit <id> <reason>\ninfraction void <id> <reason> [--silent] [--mn <note>]\ninfraction restore <id>\ninfraction delete <id> [--silent] [--mn <note>]',
        desc: 'views and manages infractions.\neach server numbers its own, from #1. `user` lists what was done to a member, and `moderator` lists what a moderator issued. `recent`, or the command on its own, lists the latest 25 in the server. a bare number like `!cases 57` opens that one. `void` keeps an infraction on record but stops it counting; `restore` undoes that. `delete` removes one for good after a confirmation, and writes it to the citation-logs first; its number is not reused. aliases: `cases`, `case`, `modlog`, `modlogs`, `infractions`, `inf`, `history`.',
        perm: 'Manage Messages'
    },
    alias: {
        summary: 'make your own commands that run other commands',
        syntax: 'alias add <name> <command...>\nalias remove <name>\nalias list',
        desc: 'makes your own commands.\na command word is defined that expands to another command before it runs, e.g. `alias add warn infraction add`. `$1` to `$9` are the words typed after it, `$*` is all of them. placeholders written as <user> or <duration> take the next word typed, and <reason...> takes the rest.',
        perm: 'Manage Channels'
    },
    setlog: {
        summary: 'choose where each kind of log is sent',
        syntax: 'setlog <#channel> [general|citation|purge|moderation|messages|members|voice|server]\nsetlog reset [type]',
        desc: 'routes a log type to a channel.\nunset types fall back to `general`, and `general` is the default when [type] is omitted. `reset` clears one. the channel must be a text channel that can be written to.',
        perm: 'Manage Channels'
    },
    logchannels: {
        summary: 'show which channel each log type goes to',
        syntax: 'logchannels',
        desc: 'shows the log channels.\nevery log type is listed with the channel it resolves to, including the `general` fallback.',
        perm: 'Manage Channels'
    },
    prefix: {
        summary: 'show or change the prefix for prefix commands',
        syntax: 'prefix\nprefix set <prefix>\nprefix reset',
        desc: 'shows or changes the prefix.\n`prefix set <prefix>` takes 1 to 5 characters, `prefix reset` goes back to the default. per server.',
        perm: 'Manage Channels'
    },
    autopurge: {
        summary: 'show or change the auto-purges',
        syntax: 'autopurge\nautopurge commands on|off\nautopurge parent on|off\nautopurge result on|off',
        desc: 'auto-deletes after use.\nthree per-server switches. `commands` deletes the command and its reply once it has done something. refusals, errors and commands that only show information stay. `parent` deletes the cited message once it has been logged. `result` deletes only the bot\'s "purged N messages." reply, about 5 seconds after a `!purge`, and works on its own.',
        perm: 'Manage Channels'
    },
    autocorrect: {
        summary: 'run mistyped commands when they can only mean one thing',
        syntax: 'autocorrect\nautocorrect on|off',
        desc: 'fixes mistyped commands.\nwhen on, a mistyped command word runs if exactly one command fits, and the correction is shown. only command and subcommand words are corrected, never users, ids, rules or reasons.',
        perm: 'Manage Channels'
    },
    requirerule: {
        summary: 'require a rule for every moderation action',
        syntax: 'requirerule\nrequirerule on|off',
        desc: 'makes a rule compulsory.\nwhen on, `ban`, `kick`, `softban`, `mute` and `infraction add` need a rule id, or `custom` with a reason. when off (the default), the rule is optional and none is recorded as custom. per server.',
        perm: 'Manage Channels'
    },
    userdms: {
        summary: 'DM users when a moderator acts on them',
        syntax: 'userdms\nuserdms on|off\nuserdms <ban|kick|mute|unmute|warn|cite|void> on|off\nuserdms moderator on|off',
        desc: 'DMs members when a moderator acts on them. it is on by default, and `userdms off` turns it off. okite DMs a member when they are banned, softbanned, kicked, muted, unmuted or warned. they also get one when their mute ends, when one of their messages is cited, or when an infraction against them is voided or deleted. the DM says what happened, why, for how long, and the infraction number.\nthe slash form is `/userdms enabled:true`, `/userdms action:ban send:false` and `/userdms show_moderator:true`. the moderator\'s name is hidden unless you turn it on. add `--silent` (or `-s`) to a command, or `silent:true` on the slash form, to skip the DM for that one action. add `--mn <note>` or `--modnote <note>` (it takes the rest of the line, so put it last) or `modnote` on the slash form to put a note from the moderator in the DM; it also shows in that action\'s log. the DM goes out before a ban or kick, so it can still be delivered. if their DMs are closed, the moderator is told. alias: `dms`.',
        perm: 'Manage Channels'
    },
    watchdog: {
        summary: 'catch compromised accounts spamming the same message',
        syntax: 'watchdog\nwatchdog on|off\nwatchdog action mute|softban|kick|ban\nwatchdog channels <2-10>\nwatchdog seconds <5-300>\nwatchdog mute <duration>',
        desc: 'on by default. when someone who is not staff posts the same message in 3 channels within 30 seconds, okite times them out for a day and deletes the copies. the message has to have a link, a file or 20+ characters. it is recorded as an infraction, they get a DM telling them to secure their account, and the mod role (see `modrole`) is pinged in the log.\nyou can choose whether to mute, softban, kick or ban them via `action`. a softban removes their messages from the last day and lets them rejoin, a kick just removes them, and a ban lasts the `mute` length (`perm` for good). for a softban or kick, the DM goes out first with a one-use rejoin invite when okite can make one. change how many channels, how many seconds and how long the timeout is with the other options. the usual case is a hijacked account posting a scam image everywhere.',
        perm: 'Manage Channels'
    },
    honeypot: {
        summary: 'set a trap channel that bots post in and people do not',
        syntax: 'honeypot\nhoneypot #channel [softban|ban|mute]\nhoneypot invite on|off\nhoneypot off',
        desc: 'anyone who is not staff and posts in the honeypot channel is softbanned by default, which removes their messages from the last day. you can choose whether to ban or mute them for a day instead via `action`. the message is deleted, an infraction is recorded and it is logged. name the channel something nobody should type in, and tell members not to.\nwith `invite on` (off by default), a softban DM includes a one-use invite that lasts 7 days, since the account was most likely compromised.',
        perm: 'Manage Channels'
    },
    appeals: {
        summary: 'let members appeal bans, mutes, kicks and warnings from their DM',
        syntax: 'appeals\nappeals setup #channel\nappeals off\nappeals add <question> | <hint>\nappeals remove <number>\nappeals block @user\nappeals unblock @user',
        desc: 'when on, the DM for a ban, mute, kick or warning gets an Appeal button. it opens a form titled like "r/Server - Appeal Ban" with the server\'s questions (up to 7, each up to 45 characters with an optional hint; `{action}` in a question becomes banned, muted, kicked or warned). with no questions of its own, each action gets two default questions worded for it. the answers are posted in the appeal channel with the infraction and Accept / Deny / Deny + Block buttons for anyone with Ban Members. accept lifts the ban or mute, voids the infraction and DMs them; deny DMs them with an optional note, and they can appeal that action again after 7 days; deny and block also stops them appealing at all (undo with `appeals unblock`). appeals need the action\'s DM on (`userdms`), and a --silent action has no appeal button. alias: `appeal`.',
        perm: 'Manage Channels'
    },
    modrole: {
        summary: 'pick the role pinged on urgent alerts',
        syntax: 'modrole\nmodrole @role\nmodrole off',
        desc: 'sets a role that okite pings on alerts that need someone now: a compromised account caught by the watchdog, and the save-attachments prompts after a ban.',
        perm: 'Manage Channels'
    },
    bancleanup: {
        summary: 'clear a banned user\'s messages once their transcript is built',
        syntax: 'bancleanup\nbancleanup on|off [days]',
        desc: '**on by default.** when on, `ban` and `softban` save a transcript and the attachments from the user\'s last [days] days of messages, 7 by default and up to 30. then those messages are deleted from chat right away. the log channel gets a card with **archive** and **erase** buttons, for anything that should not have been saved. when off, their messages stay up until staff answer the save prompt. `ban --urgent` is unchanged and deletes without saving anything.',
        perm: 'Manage Channels'
    },
    messagelogs: {
        summary: 'turn message edit / delete logs and ban transcripts on or off',
        syntax: 'messagelogs\nmessagelogs on|off',
        desc: 'turns message logging on for this server. it is **off by default**.\nwhen on, okite keeps a 72 hour copy of messages so edits and deletes can be logged with their text, and indexes message ids for ban transcripts. when off, nothing is stored, edits and deletes are not logged, and a ban has no transcript. per server.',
        perm: 'Manage Channels'
    },
    timezone: {
        summary: 'set the time zone the bot uses for this server',
        syntax: 'timezone\ntimezone <zone>\ntimezone reset',
        desc: 'sets the server time zone.\ntimes written into text, like the purge preview, are shown in it. discord timestamps follow each reader\'s own zone. <zone> is an offset like `UTC+5:30` or `-4`, or a name like `Asia/Kolkata`. `reset` goes back to the default. alias: `tz`.',
        perm: 'Manage Channels'
    },
    perms: {
        summary: 'set or clear a role\'s permissions across a category',
        syntax: '/perms set <category> <role>\n/perms clear <category> <role>',
        desc: '`set` opens a card where you pick where (the whole category, the category only, or some of its channels) and which permissions to allow or deny. permissions you leave out stay as they are. `clear` removes the role\'s permissions from the category and every channel in it, after you confirm. slash only, since it needs menus.',
        perm: 'Administrator'
    },
    rule: {
        summary: 'manage this server\'s rules',
        syntax: 'rule list\nrule remove <id>',
        desc: 'lists or removes rules.\nrules are stored per server, and every infraction keeps a snapshot of the rule text from when it was recorded. use `/rule add` to add one.',
        perm: 'Manage Channels'
    },
    'security-audit': {
        summary: 'audit the server\'s roles, channels and settings',
        syntax: 'security-audit',
        desc: 'audits the server for risky configuration and sends the result only to you, with the full report attached.\nflags roles that hold escalated permissions (split by whether they sit below or above okite), Administrator roles, roles that can hand out an Administrator role, other bots with Administrator, and @everyone permissions. also checks staff and log channels visible to everyone, overrides that delegate management, channels that open up a private category, the verification level, explicit media filter, 2FA, invites, webhooks and the widget. aliases: `audit`, `securityaudit`.',
        perm: 'Manage Server'
    },
    ping: {
        summary: 'show latency to discord and the database, and uptime',
        syntax: 'ping',
        desc: 'shows latency and uptime.\nwebsocket heartbeat, discord api round trip, database latency (supabase and mongodb), and time since the last start.',
        perm: 'Manage Messages'
    },
    help: {
        summary: 'list every command, or explain one',
        syntax: 'help [command]',
        desc: 'lists the commands.\nevery command is listed by group, along with the server\'s own aliases. with [command], it shows that command\'s syntax, description and required permission, and an alias shows what it runs.',
        perm: 'Manage Messages'
    }
};

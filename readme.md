# Okité 掟
![visual](okite_banner.gif)

node + discord.js

## prefix commands
most commands also work with a prefix (default `!`, change it per server with `/prefix set` or `!prefix set <prefix>` (`reset` goes back to the default, no argument shows the current one); the default comes from `PREFIX` in `.env`; without MongoDB the prefix is stored in `config.json` and applies to every server): `!ban @user [--urgent] [reason]`, `!massban @a @b ... [reason]` (2 to 25 users, after confirmation), `!infraction view|user|moderator|recent|add|edit|void|restore` (`!cases` or `!modlog` on its own lists the latest 25, `!cases 57` opens one), `!lock`, `!unlock`, `!setlog`, `!rule list|remove`, and `!cite <rule id>` / `!cite custom <reason>` sent as a reply to the message you want to cite. `!help` lists the commands. you can also reply to a message; `!ban [reason]`, `!infraction user`, `!infraction moderator` and `!infraction add <reason>` target the message author if you omit the user, `!purge <count> [user ...]` deletes the latest messages (up to 1000, optionally only from up to 10 users, as mentions, ids or names, e.g. `!purge 200 @a @b` or `!purge 200 someuser` (names prompt for confirmation), scan limit: 3000 messages), and `!purge` as a reply deletes everything from that message through your command. both use the same transcript-first logging and 200-message confirmation as the range purge. same perms as slash commands. prefix replies aren’t ephemeral. **autocorrect** (opt-in, `/autocorrect enabled:true` or `!autocorrect on`): a typo runs the corrected command if there’s only one match (`!infracton view 5`, `!purg 5`, `!infraction mod @x`), with the correction shown in the reply. if there are multiple matches, you get a prompt. autocorrect only applies to command and subcommand names. args stay as typed. common aliases (`!warn @user <reason>` for `!infraction add`, `!unwarn <id> [reason]` for `!infraction void`, `!warns <id>` for `!infraction view`, `!cases`, `!infractions`, `!inf`, `!history @user`, `!rule rm r1`) always work, even with autocorrect off. there are three independent **auto-purges** (`/autopurge target:<commands|parent|result> enabled:<bool>` or `!autopurge commands|parent|result on|off`, `!autopurge` shows them): **commands** (off by default) deletes your prefix command and the bot's reply after a successful action; refusals, errors and read-only answers stay, and **result** (off by default) deletes only the bot's "purged N messages." reply about 5 seconds after a `!purge`, and **parent** (on by default) deletes the original message after logging it, for `lookup`, `!cite` and `!infraction add` sent as a reply. deletions show up in the message delete log.  context-menu actions (mark / purge range, reply) and `/rule add` stay slash / right-click only.

- `/requirerule [enabled]` (or `!requirerule on|off`): opt-in per guild. when on, `ban`, `kick`, `softban`, `mute` and `infraction add` need a rule id, or `custom` with a reason, and are refused without one. when off (the default) the rule is optional. leaving it blank counts as custom. run the command without arguments to check the setting.
- `!ban nielandvoid`, `!mute niel 1h` and `!unban niel` accept a single-word name. okite fuzzy matches usernames, display names and server nicks (`!unban` checks the ban list). the prompt lists up to 5 matches with IDs and doesn't ping anyone. only the invoker can confirm. use the buttons or reply `y` / `n` for one match, or `1` to `5` for multiple matches. `n` cancels. the prompt expires after 60s. replies use the message author instead. for `!whois` and `!massban`, use mentions or IDs.
- `/modmail setup|off|settings|greeting|closing|block|unblock|open|reply|close` (`!modmail`, `!reply`, `!modreply`, `!close`, Manage Messages, setup needs Manage Channels): DM okite or use `/modmail open` in DMs. the first message prompts you to pick a server. subsequent DMs go to a ticket thread in a mod-only text or forum channel, where a card shows the user, account age, join date, infractions, notes and earlier tickets, with Reply, Reply as mod, Claim and Close buttons. each card shows the member's messages and the mod's reply. replying again before the member does updates the same DM and pings them again. members close a ticket by typing `close` or with `/modmail close`, and pick the server with `/modmail switch` when they have more than one open (replying to a server's card also reaches that server). closing locks the thread and logs a transcript. `/modmail` lists different options in DMs and in the server.
- `/whois [user]` (`!whois`, `!ui`, Manage Messages): lists account age, join date, nickname, roles, timeout and boost status, infraction counts, the last three cases, mod notes and modmail tickets. also works for former members and banned users.
- `/note add|list|remove` (`!note @user <text>`, `!note @user`, `!note remove @user 2`, Manage Messages): private mod notes that are not infractions. they show in `/whois` and on modmail tickets, without notifying the user.
- `/modstats [days] [moderator]` (`!modstats 30 @mod`, Manage Messages): infractions by type (voided ones included), closed modmail tickets and decided appeals (accepted and denied) per mod, over the last 30 days by default.
- `/serverinfo` (`!serverinfo`, `!si`): owner, creation date, members and online count, channels by type, roles, emojis, stickers, boost level, verification, media filter, 2FA for mods, vanity link and notable features, with the banner on top.
- `/roles` (`!roles`): lists roles from highest to lowest, with member counts, colors and flags for hoisted, admin, bot and booster roles.
- `/voice move to [user] [from]` (`!move #to [@user|#from]`, Move Members): moves a single member or an entire VC. defaults to your current VC if neither `user` nor `from` is set. you need access to both channels.
- `/joingate [enabled] [days] [action] [mute] [noavatar] [allow] [unallow]` (`!joingate on|off`, `!joingate days 7`, Manage Channels): off by default. accounts below the age threshold (default 7d), optionally including accounts without avatars, are kicked with a DM saying when they can rejoin, muted, or just logged. setting it to kick or mute needs Kick Members or Timeout Members.
- `/lockdown on|off|status` (`!lockdown on [--reason <text>] [--quiet]`, `!lockdown off`, Manage Channels): locks all channels visible to `@everyone` for non-staff, posting `channel locked.` in each unless quiet. `off` restores the original channel overrides, removes those notes and posts `channel unlocked.`
- `/role add|remove user role [reason] [duration]`, `/role create name [color] [hoist] [mentionable]` (`!role add @user <role> [duration] [--reason <text>]`, `!role remove @user <role> [--reason <text>]`, `!role create <name> [#color]`, Manage Roles): adds or removes a role. `create` makes a role with no permissions. specify a duration like `7d` to remove it automatically after a week. accepts a role mention, ID or exact name. both the role and the member have to be below you. you can't assign perms you don't have. the audit log lists who ran the command.
- `/perms set category role` and `/perms clear category role` (Administrator): `set` prompts for a category, its channels or both, then the permissions to allow or deny. unspecified permissions stay as they are. `clear` removes the role's permissions from the category and every channel in it after confirmation. both are logged.
- `/setnick user [nickname]` (`!setnick <user> <nickname>`, Manage Nicknames): changes a member's nickname. `reset` clears it. no nickname, no change. the user can be a plain name (see above).
- `/slowmode set <time> [channel]` and `/slowmode revert [channel]` (`!slowmode 5s`, `!slowmode revert`, Manage Channels): sets slowmode to a time like `5s`, `10s`, `2m`, up to 6h, or `off`. `revert` restores the previous value. it’s only stored in memory, so after a restart `revert` disables slowmode.
- `/sendmessage channel [message] [file] [file2] [file3]` (`!sendmessage #channel [message]`, Manage Messages): posts as okite. up to 3 attachments via slash or 10 via prefix. text is optional with a file. you need permission to send messages and attach files in the destination channel. server upload limits apply. mentions don't ping, except `@everyone` and `@here` for admins. the moderation log lists the file names.
- `/security-audit` (`!security-audit`, `!audit`, Manage Server): checks the server's roles, channels and settings. the full report is attached to a private reply. it lists @everyone permissions, roles with Administrator or other escalated permissions (grouped by position above or below okite), a role with Manage Roles that can assign an Administrator role, other bots with Administrator, staff and log channels that everyone can see, Manage Channels overrides for `@everyone` or individual users, public channels in private categories, the verification level, explicit media filter and 2FA setting, permanent invites, member-made webhooks and the widget. okite's own permissions are checked too. nothing is stored and nothing is changed.
- `/userdms [enabled] [action] [send] [show_moderator]` (`!userdms on|off`, `!userdms ban off`, `!userdms moderator on`, Manage Channels): DMs to the member when they are banned, softbanned, kicked, muted, unmuted or warned, when their mute ends, when one of their messages is cited, or when an infraction against them is voided or deleted. **on by default**, and `/userdms enabled:false` turns them off for the server. each of ban, kick, mute, unmute, warn, cite and void can be switched on or off on its own, and the moderator's name is hidden unless you turn it on. the DM lists the server, action, reason, rule, duration and infraction number. for bans and kicks, the DM goes out first. if DMs are closed, the mod gets an error. add `--silent` (or `-s`) to `!ban`, `!kick`, `!softban`, `!mute`, `!unmute`, `!cite`, `!infraction add`, `!infraction void` or `!infraction delete`, or `silent:true` on the slash command, to skip the DM for that one action. add `-mn <note>` or `--modnote <note>` or `modnote` on the slash command to include a note from the moderator in the DM, shown under the reason; it is also added to that action's log. unmute DMs also apply when a mute expires. the cards are coloured by action; deep red is for bans, soft red for softbans and kicks, periwinkle for mutes, lime for unmutes, lavender for warnings and citations, sky blue for voided or deleted infractions.
- `/watchdog [enabled] [action] [channels] [seconds] [mute]` (`!watchdog on|off`, `!watchdog action mute|softban|kick|ban`, Manage Channels): **on by default**. flags identical payloads across channels. staff exempt. if a user posts the same message (with a link, a file, or 20+ characters) in 3 channels within 30 seconds, okite times them out for a day, deletes the copies, records an infraction, DMs them to secure their account and pings the mod role in the log. channel count, interval and duration are configurable. `action` options: mute (the default), softban (their last day of messages removed, free to rejoin), kick, or ban for the `mute` length (`perm` for permanent). for softban and kick the DM goes first, with a one-use rejoin invite. the log card lists the available actions (Softban, Kick or Ban after a mute, Ban after a kick or softban) and Purge 7d, which deletes their messages from the last week.
- `/modrole [role] [off]` (`!modrole @role`, Manage Channels): sets the role to ping for compromised accounts and attachment prompts after a ban.
- `/honeypot [channel] [action] [off]` (`!honeypot #channel [softban|ban|mute]`, `!honeypot off`, Manage Channels): a trap channel. anyone who is not staff and posts there is softbanned by default (which removes their messages from the last day), or banned, or muted for a day; the message is deleted, an infraction is recorded and it is logged. with `invite:true` (off by default) the softban DM includes a one-use, 7-day invite to rejoin.
- `/appeals setup|off|add|remove|block|unblock|list` (`!appeals`, `!appeals setup #channel`, `!appeals add <question> | <hint>`, `!appeals block @user`, Manage Channels): appeals for bans, mutes, kicks and warnings. when on, those DMs get an Appeal button that opens a form titled like "r/Server - Appeal Ban" with the server's questions (up to 7; `{action}` in a question becomes banned, muted, kicked or warned; until you add your own, each action gets two default questions worded for it). answers are posted in the appeal channel with the infraction and Accept / Deny / Deny + Block buttons (Ban Members). accept lifts the ban or mute, voids the infraction and DMs them; deny DMs them with an optional note and they can appeal that action again after 7 days; deny and block stops them appealing altogether. the Appeal button is in the DM, so `userdms` has to be on. `--silent` skips the DM. appeals are stored in MongoDB (or in memory without it). if a mute ends or a ban is lifted before anyone answers, the available options change to Void infraction (clears the record and DMs them), Review (opens the case) and Ok (closes it, record kept).
- `/bancleanup [enabled] [days]` (or `!bancleanup on|off 7`): **on by default** (Manage Channels). when on, `ban` and `softban` scan the user’s messages across accessible channels (lookback: 7d by default, 30d max), post a transcript and archive the attachments in the log channel, then delete those messages from chat right away. the log card has archive / erase buttons. it works without `/messagelogs`. when off, their messages stay up until staff answer the save prompt. `ban --urgent` still deletes immediately and saves nothing.
- `/messagelogs [enabled]` (or `!messagelogs on|off`): **off by default**, opt-in per server (Manage Channels). when on, okite caches messages for 31 days for edit and delete logs, and indexes message IDs for ban transcripts. `/bancleanup` works independently. run `/messagelogs` without options to check the setting.
- purge logs: a plain-text preview of the purged messages (whole messages, up to `PURGE_PREVIEW_CHARS`, default 2600, at most 3000, then `… and N more in the transcript`) and the full transcript attached as `.txt` and `.md`, all in one message. the time before each preview line is monospace so names line up; it uses the server's time zone, set with `/timezone UTC+5:30` (or `!timezone`, `-4`, or a name like `Asia/Kolkata`; `reset` clears it). `LOG_TIMEZONE` in `.env` is the default for servers that have not set one, and UTC when neither is set. the zone is used for times written into text (the purge preview); Discord timestamps, like the dates in infraction history, follow each reader's own time zone. without MongoDB the setting is one value for the whole bot.

`/infraction edit` or the **Edit** button changes the cited rule, reason or duration. `!infraction edit 129 -r 4.1 -R repeated requests` replaces the citation and reason. `--rule none` removes the citation and keeps the reason. `!infraction edit 129 --duration 3d` sets a total of three days from the original action; `perm` removes the expiry. duration edits apply to active mutes, bans and manual entries. changing a mute or ban requires the corresponding moderation permission and sends an update DM if enabled, unless you pass `--silent`.

## filtered purges

`!purge @user -h discord.gg/example -C "Study Rooms"` searches one category, including its threads. `--category` (`-C`) accepts an exact name (case-insensitive), a category ID, `here` for the current category, or a channel mention. `-c #general` selects just that channel; `-C #general` selects its category. use one scope per command. `/purge` has a category picker.

`!purge @user --has discord.gg/example --channels all` matches that user's posts containing the link across channels both you and okite can moderate. omit `--channels` for the current channel, or list mentions or IDs: `!purge @user -c #general #doubts -h discord.gg/example -t 1h`. `--exact` (`-e`) matches a whole word or phrase.

reply with `!purge --links -c all` to match the same author's posts containing any link from the reply target, or `!purge --same -c all` for identical text. `!purge @user -t 10m -c all` matches that user's last ten minutes. without a count, the default lookback is 24h; `--since` (`-t`) accepts up to 31d.

`!purge 20 @user -c all` selects the latest 20 matches total. scoped purges cap at 1000 matches and require confirmation. answer `y` / `n` in the same channel or use the buttons within 60 seconds. `/purge` accepts the same channel and time filters.

## ban, kick, softban, mute

prefix options can be mixed and used in any order after the target. case matters: `-r` selects a rule and `-R` gives the reason.

| option | short form |
| --- | --- |
| `--rule` | `-r` |
| `--reason` | `-R` |
| `--duration` | `-d` |
| `--modnote` | `-mn` |
| `--silent` | `-s` |
| `--urgent` | `-u` |

- `!mute @user 9h spam`, `!mute @user -d 9h -R spam` and `!mute @user --reason spam --duration 9h` are equivalent. `--duration` also works with `ban`, `massban`, `warn`, `infraction add` and `role add`.
- `!mute @user 3d --rule 4.1 --reason repeated requests` accepts `4.1` or `r4_1` for the same rule, or `4` for the whole section. `!mute @user 3d 4.1` also works. use `--reason` for literal text, including numbers.
- `/ban user [duration] [rule] [reason] [urgent]` (`!ban @user [duration] [--urgent] [--rule 4] [--reason <text>]`): specify a duration for a tempban. otherwise the ban is permanent. their messages are handled by ban cleanup as described above.
- `/kick user [rule] [reason]`, `/softban user [rule] [reason]` (ban followed by an immediate unban; same transcript and cleanup as a regular ban), `/mute user [duration] [rule] [reason]`, `/unmute user`, `/unban user [reason]` (a mention or an id; refuses when they aren't banned). prefix: `!kick`, `!softban`, `!mute @user 1h reason`, `!unmute`, `!unban`. `ban` and `softban` refuse a user who is already banned.
- durations: `30m`, `12h`, `7d`, `2w`, `1d12h`, or `permanent` (the default). `/infraction add` also accepts a duration; `!infraction add @user r4 7d reason` and `... r4 reason 7d` both work.
- mutes use native Discord timeouts (28d cap). okite auto-renews longer and permanent mutes and reapplies them on rejoin. `/unmute` or manually clearing the timeout ends the mute. expiry checks run every minute for bans and mutes, including after a restart.
- every one of these is recorded as an infraction (kick, softban, mute and ban types) and shows up in `/infraction user`. kick needs **Kick Members**, mute and unmute need **Timeout Members**, ban and softban need **Ban Members**.

## restarts and backups
okite uses SQLite and local files to keep state between restarts:
- **message cache:** the last 31 days of messages (text, author, attachment details; bots excluded) are written to the `message_cache` table in SQLite (`db/sqlite.sql` is applied automatically). on a discord.js cache miss, edit and delete logs fall back to this table for the author and message text. rows older than 31 days are pruned automatically.
- **pending writes:** on `SIGINT` / `SIGTERM`, okite tries to write to the database before exiting. any pending writes go to `data/spool.json` for retry on startup. a forced shutdown can cause a few seconds of data loss.
- **purge marks:** the first click of `mark / purge range` is saved to `data/state.json` and restored (marks older than 6 hours are dropped).
- settings, infractions, timed bans and mutes, and pending ban prompts are stored in the database. `OKITE_DATA_DIR` sets the path to the local data directory.
- Discord doesn’t replay missed events after a restart. the checks below cover some of them.

## catch-up after downtime
on startup, okite checks for changes since the last saved timestamp. recovered entries are marked `(while offline)`.
- the Discord audit log lists bans, unbans, kicks, timeouts and role changes, including the mod and reason where available. manual bans also get logged as infractions with transcripts unless already recorded.
- okite compares channels and roles against the last saved list to check for additions, deletions and renames. the list updates every 5 minutes and on clean shutdown. the log also shows the change in member count.
- messages from the last 24 hours that are gone from their channels are logged with author and text, as a transcript file if there are more than 5 in one channel. edited ones are logged with before and after, and messages sent during the gap are stored so they can be logged later.
- the summary in the general log lists downtime, recovered events and any failed checks.

okite saves the current timestamp to the database and `data/state.json` every 15 seconds and on clean shutdown. by default, downtime under 30 seconds is ignored.

joins, leaves and messages sent and deleted during downtime can't be recovered. events in the last 15 seconds before a crash may be logged twice. missing messages count as deleted, but the comparison alone doesn't show who deleted them.

set `CATCHUP=off` in `.env` to skip these checks. `CATCHUP_MIN_GAP_SECONDS` sets the minimum downtime (default 30s). `CATCHUP_MAX_REQUESTS` limits Discord API requests per server (default 300).

## ping
`/ping` (anyone) or `!ping` (staff) lists gateway latency, Discord API latency, database latency (SQLite and MongoDB if configured) and uptime.

## aliases
an alias is a prefix command you define that runs another command. `!alias add flagcase infraction add` lets you use `!flagcase @user r4 spamming` instead of `!infraction add @user r4 spamming`. `!alias list` lists the current aliases and `!alias remove <name>` deletes one. `/alias` does the same and needs Manage Channels.
- args append by default. for positional args use `$1` to `$9` for single arguments and `$*` for everything after the highest `$n` you used (or every argument if you used none): `!alias add shush mute $1 1h $*` makes `!shush @user being rude` run `!mute @user 1h being rude`.
- aliases can’t shadow built-ins. the first word must be an okite command, not `alias` or another alias. max 50 per guild.
- aliases inherit the original command’s perms. with autocorrect on, a mistyped alias name is corrected too.
- aliases are prefix-only. stored per guild in MongoDB, otherwise shared across guilds via `config.json`.

## logging
purge logs include the full transcript as `.txt` and `.md` files. logged events include:
- mod actions: rule citations, purges, staff replies, `/setlog` and `/rule` changes, `/lock` and `/unlock`, `/infraction` lookups and edits
- events: message deletes, edits and bulk deletes, joins and leaves, kicks, bans and unbans, role, nickname and timeout changes, channel and role creation and deletion, voice joins, leaves and moves

message edit and delete logs need `/messagelogs`. ban transcripts are built by `/bancleanup` (on by default) or when `/messagelogs` is on. the event logs need the **Server Members** and **Message Content** privileged intents turned on in the developer portal, and the bot needs **View Audit Log** to check who deleted a message, kicked or banned a member when there’s a matching audit entry.

## reduced mode
the Server Members and Message Content intents are privileged; Discord can lock them for an app until it passes review. if Discord refuses them (`Used disallowed intents`), okite logs `reduced mode` and logs in again without them instead of staying offline. slash commands and context menus keep working (`/ban`, `/kick`, `/mute`, `/infraction`, `/rule`, `/lock`, `lookup`, mark / purge range, reply). prefix commands (`!ban`, `!purge` ...), message text in the logs and join / leave / role / nickname logs are off until the intents are approved.

## prerequisites
* **node.js** (v24 or higher recommended)
* a Discord bot token & client ID

## self-host
1. clone the repo
2. configure `.env`:
   ```env
   DISCORD_TOKEN=your_bot_token_here
   CLIENT_ID=your_client_id_here
   # optional
   MONGODB_URI=...          # per-server rules, log channel, lock state
   OKITE_DATA_DIR=...       # optional directory for okite.sqlite and local state (default: data/)
   ```
3. install dependencies & deploy commands:
   ```bash
   npm i
   node deploy.js
   ```
4. start the bot:
   ```bash
   node index.js
   ```

## server setup
1. invite the bot to your server with `bot` and `applications.commands` scopes
2. set your log channel:
   `/setlog channel:#okite-logs` (general), optionally `/setlog channel:#citations type:citation` and `/setlog channel:#purges type:purge` — unset types fall back to the general channel
3. right-click any message ➔ **Apps** ➔ **lookup** or **mark / purge range**

## rules configuration
`rules.json` holds the default rules, used by any server that has not set its own with `/rule add`. it follows the structure of a code of conduct: rules 1 to 9 with numbered sub-rules (`r1_1` is rule 1.1), and each entry is what a moderator picks when citing:
```json
{
    "id": "r1_3",
    "group": "Civil Discourse",
    "label": "Rule 1.3: Courtesy",
    "desc": "Treat people with respect; report instead of retaliating.",
    "text": ">>> **Rule #1.3: Courtesy**\n- Be polite and treat others with dignity.\n- ..."
}
```
- `label` and `desc` show in the menu (100 characters each at most), `text` is the notice posted in the channel (2000 at most). a menu holds 24 rules plus `custom`.
- list lines in `text` start with `- `; they show as bullets in the notice, in `/rule list` and on infraction cards.
- `group` is optional; two or more rules in a row with the same group (`r1_1`, `r1_2` ...) are listed in `/rule list` under one heading, `r1 / Civil Discourse`.

## license
MIT

[privacy](privacy.md)

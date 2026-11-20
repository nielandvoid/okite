# Okite 掟
![visual](okite_visual.png)
server-wide moderation stack / toolkit for discord

node + discord.js

## prefix commands
most commands also work with a prefix (default `!`, change it per server with `/prefix set` or `!prefix set <prefix>` (`reset` goes back to the default, no argument shows the current one); the default comes from `PREFIX` in `.env`; without MongoDB the prefix is stored in `config.json` and applies to every server): `!ban @user [--urgent] [reason]`, `!infraction view|user|moderator|recent|add|edit|void|restore`, `!lock`, `!unlock`, `!setlog`, `!rule list|remove`, and `!cite <rule id>` / `!cite custom <reason>` sent as a reply to the message you want to cite. `!help` lists them. you can also reply to a message: `!ban [reason]`, `!infraction user`, `!infraction moderator` and `!infraction add <reason>` target the message author if you omit the user, `!purge <count> [user ...]` deletes the latest messages (up to 1000, optionally only from up to 10 users, e.g. `!purge 200 @a @b`, scan limit: 3000 messages), and `!purge` as a reply deletes everything from that message through your command. both use the same transcript-first logging and 200-message confirmation as the range purge. same perms as slash commands. prefix replies aren’t ephemeral. **autocorrect** (opt-in, `/autocorrect enabled:true` or `!autocorrect on`): a typo runs the corrected command if there’s only one match (`!infracton view 5`, `!purg 5`, `!infraction mod @x`), with the correction shown in the reply. if there are multiple matches, you get a prompt. autocorrect only applies to command and subcommand names. args stay as typed. common aliases (`!infractions`, `!inf`, `!history @user`, `!rule rm r1`) always work, even with autocorrect off. there are two independent **auto-purges** (`/autopurge target:<commands|parent> enabled:<bool>` or `!autopurge commands|parent on|off`, `!autopurge` shows both): **commands** (off by default) deletes your prefix command and the bot's reply the moment it has run, and **parent** (on by default) deletes the original message after logging it, for `lookup`, `!cite` and `!infraction add` sent as a reply. deletions show up in the message delete log.  context-menu actions (mark / purge range, reply) and `/rule add` stay slash / right-click only.

- `/requirerule [enabled]` (or `!requirerule on|off`): opt-in per guild. when on, `ban`, `kick`, `softban`, `mute` and `infraction add` need a rule id, or `custom` with a reason, and are refused without one. when off (the default) the rule is optional. leaving it blank counts as custom. run the command without arguments to check the setting.
- `/messagelogs [enabled]` (or `!messagelogs on|off`): **off by default**, opt-in per server (Manage Channels). when on, okite caches messages for 72 hours for edit and delete logs, and indexes message IDs for ban transcripts. `/bancleanup` works independently. run `/messagelogs` without options to check the setting.
- purge logs: a plain-text preview of the purged messages (whole messages, up to `PURGE_PREVIEW_CHARS`, default 2600, at most 3000, then `… and N more in the transcript`) and the full transcript attached as `.txt` and `.md`, all in one message. the time before each preview line is monospace so names line up; it uses the server's time zone, set with `/timezone UTC+5:30` (or `!timezone`, `-4`, or a name like `Asia/Kolkata`; `reset` clears it). `LOG_TIMEZONE` in `.env` is the default for servers that have not set one, and UTC when neither is set. the zone is used for times written into text (the purge preview); Discord timestamps, like the dates in infraction history, follow each reader's own time zone. without MongoDB the setting is one value for the whole bot.

## ban, kick, softban, mute
- `/ban user [duration] [rule] [reason] [urgent]` (`!ban @user [duration] [--urgent] [--rule r4] [reason]`): with a duration the ban lifts itself when it expires; without one it is permanent. the user's messages are kept for the transcript-and-decide flow described above.
- `/kick user [rule] [reason]`, `/softban user [rule] [reason]` (bans then unbans straight away to clear their messages, through the same transcript flow), `/mute user [duration] [rule] [reason]`, `/unmute user`. prefix: `!kick`, `!softban`, `!mute @user 1h reason`, `!unmute`.
- durations: `30m`, `12h`, `7d`, `2w`, `1d12h`, or `permanent` (the default). `/infraction add` also accepts a duration; `!infraction add @user r4 7d reason` and `... r4 reason 7d` both work.
- mutes use native Discord timeouts (28d cap). okite auto-renews longer and permanent mutes and reapplies them on rejoin. `/unmute` or manually clearing the timeout ends the mute. expiry checks run every minute for bans and mutes, including after a restart.
- every one of these is recorded as an infraction (kick, softban, mute and ban types) and shows up in `/infraction user`. kick needs **Kick Members**, mute and unmute need **Timeout Members**, ban and softban need **Ban Members**.
- timed bans and mutes need the extra columns in `db/infractions_duration.sql`. without them, bans and mutes don’t expire automatically.

## restarts and backups
okite uses Supabase and local files to keep state between restarts:
- **message cache:** the last 72 hours of messages (text, author, attachment details; bots excluded) are written to the `message_cache` table in small batches (run `db/message_cache.sql`). on a discord.js cache miss, edit and delete logs fall back to this table for the author and message text. rows older than 72 hours are pruned automatically.
- **pending writes:** on `SIGINT` / `SIGTERM`, okite tries to write to the database before exiting. any pending writes go to `data/spool.json` for retry on startup. a forced shutdown can cause a few seconds of data loss.
- **purge marks:** the first click of `mark / purge range` is saved to `data/state.json` and restored (marks older than 6 hours are dropped).
- settings, infractions, timed bans and mutes, and pending ban prompts are stored in the database. `OKITE_DATA_DIR` sets the path to the local data directory.
- Discord doesn’t replay missed events after a restart. the checks below cover some of them.

## catch-up after downtime
every start, okite works out what it missed while it was offline and logs it, each entry marked "(while offline)":
- **moderation events:** bans, unbans, kicks, timeouts and role changes made by people in Discord, replayed from the audit log with who did them and why. a ban made by hand is also recorded as an infraction (and offered the usual transcript), unless okite had already recorded it just before stopping.
- **channels and roles:** created, deleted or renamed, compared against a snapshot taken every 5 minutes (and on a clean shutdown), plus the change in member count.
- **messages:** the stored copies of the last 24 hours are compared with the channels as they are now. gone messages are logged with their author and text (a transcript file if more than 5 in a channel), edited messages with before and after, and messages sent during the gap are remembered for later.
- a summary embed in the general log channel says how long okite was down and what was found, with notes on anything it could not check.
- how it knows when it went down: a timestamp saved every 15 seconds (and on a clean shutdown) to the database and `data/state.json`. run `db/catch_up.sql` for the database part. quick restarts under 30 seconds are skipped.
- limits: joins and leaves are not recorded by Discord, and a message sent and deleted entirely while okite was offline was never seen, so neither can be recovered. an event in the last 15 seconds before a crash may be logged twice. a message missing from a channel is reported as deleted, but it could also have been removed another way. each server is limited to 300 Discord requests per catch-up.
- settings (in `.env`): `CATCHUP=off` turns it off, `CATCHUP_MIN_GAP_SECONDS` (default 30), `CATCHUP_MAX_REQUESTS` (default 300).

## ping
`/ping` (anyone) or `!ping` (staff) lists gateway latency, Discord API latency, database latency (Supabase and MongoDB if configured) and uptime.

## aliases
make your own prefix commands that run another command: `!alias add warn infraction add` makes `!warn @user r4 spamming` do exactly what `!infraction add @user r4 spamming` does, and `!alias add unwarn infraction void` makes `!unwarn 12 reason` void infraction 12. `!alias list` shows them, `!alias remove <name>` deletes one (the same three exist as `/alias`, needing Manage Channels).
- your arguments are added to the end. to place them yourself use `$1` to `$9` (the nth argument) and `$*` (everything after the highest `$n` used, or every argument when none is used): `!alias add shush mute $1 1h $*` makes `!shush @user being rude` run `!mute @user 1h being rude`.
- an alias can't reuse the name of a command, must start with one of okite's commands, and can't point at another alias or at `alias`. a server can have 50.
- an alias runs with the permissions of the command it points at, so it can't be used to get around them. with autocorrect on, a mistyped alias name is fixed too.
- aliases are prefix commands only; slash commands can't be added on the fly. with MongoDB they are saved per server, otherwise in `config.json` for the whole bot.

## logging
everything goes to the log channel as embeds (purge transcripts are attached as full `.txt` files):
- mod actions: rule citations, purges, staff replies, `/setlog`, `/rule` changes, `/lock` / `/unlock`, `/infraction` lookups and edits
- events: message delete / edit / bulk delete, joins, leaves, kicks, bans, unbans, role / nickname / timeout changes, channel + role create / delete, voice join / leave / move

message edit / delete logs and ban transcripts need `/messagelogs` turned on for the server. the event logs need the **Server Members** and **Message Content** privileged intents enabled in the developer portal. the bot also needs **View Audit Log** to name who performed a deletion, kick, ban etc.

## reduced mode
the Server Members and Message Content intents are privileged; Discord can lock them for an app until it passes review. if Discord refuses them (`Used disallowed intents`), okite logs `reduced mode` and logs in again without them instead of staying offline. slash commands and context menus keep working (`/ban`, `/kick`, `/mute`, `/infraction`, `/rule`, `/lock`, `lookup`, mark / purge range, reply). prefix commands (`!ban`, `!purge` ...), message text in the logs and join / leave / role / nickname logs are off until the intents are approved.

## prerequisites
* **node.js** (v18.x or higher recommended)
* a Discord bot token & client ID

## self-host
1. clone the repo
2. configure `.env`:
   ```env
   DISCORD_TOKEN=your_bot_token_here
   CLIENT_ID=your_client_id_here
   # optional
   MONGODB_URI=...          # per-server rules, log channel, lock state
   SUPABASE_URL=...         # infractions (run db/infractions.sql, or db/infractions_migration_cases.sql plus db/infractions_reason.sql on an existing table, plus db/infractions_duration.sql, db/ban_snapshots.sql for `/ban`, db/message_cache.sql for restart-proof delete logs, and db/catch_up.sql for the catch-up after downtime)
   SUPABASE_SERVICE_KEY=...   # run db/infractions.sql (or db/infractions_migration_cases.sql on an existing table)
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

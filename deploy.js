const { REST, Routes, ApplicationCommandType, ContextMenuCommandBuilder, SlashCommandBuilder, PermissionFlagsBits, ChannelType } = require("discord.js"); require("dotenv").config(); const help = require("./help");
const { guildModmail, dmModmail } = require("./modmail-commands");

const commands = [
    new ContextMenuCommandBuilder()
        .setName("cite")
        .setType(ApplicationCommandType.Message)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages),

    new ContextMenuCommandBuilder()
        .setName("mark / purge range")
        .setType(ApplicationCommandType.Message)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages),

    new ContextMenuCommandBuilder()
        .setName("reply")
        .setType(ApplicationCommandType.Message)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages),

    new ContextMenuCommandBuilder()
        .setName("react")
        .setType(ApplicationCommandType.Message)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages),

    new ContextMenuCommandBuilder()
        .setName("forward")
        .setType(ApplicationCommandType.Message)
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

    new SlashCommandBuilder()
        .setName("setlog")
        .setDescription(help.setlog.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
        .addChannelOption(option =>
            option.setName("channel")
                .setDescription("log-channel")
        )
        .addBooleanOption(option =>
            option.setName("reset")
                .setDescription("clear this log type instead of setting a channel")
        )
        .addStringOption(option =>
            option.setName("type")
                .setDescription("which logs go to this channel (default: general)")
                .addChoices(
                    { name: "general (everything else, and fallback)", value: "general" },
                    { name: "citation (rule citations)", value: "citation" },
                    { name: "purge (purge transcripts)", value: "purge" },
                    { name: "moderation (bans, kicks, locks, staff replies)", value: "moderation" },
                    { name: "security (warden, watchdog, vanguard, sentinel triggers)", value: "security" },
                    { name: "blackbox (log deletions, admin only)", value: "blackbox" },
                    { name: "honeypot (decoy channel)", value: "honeypot" },
                    { name: "messages (edits and deletes)", value: "messages" },
                    { name: "members (joins, leaves, role / nickname changes)", value: "members" },
                    { name: "invites (invite activity)", value: "invites" },
                    { name: "voice (voice joins, leaves, moves)", value: "voice" },
                    { name: "server (channel / role changes, rules)", value: "server" }
                )
        ),

    new SlashCommandBuilder()
        .setName("prefix")
        .setDescription(help.prefix.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
        .addSubcommand(sub =>
            sub.setName("show")
               .setDescription("show the current prefix")
        )
        .addSubcommand(sub =>
            sub.setName("set")
               .setDescription("set a new prefix")
               .addStringOption(o => o.setName("prefix").setDescription("the new prefix (5 chars)").setMaxLength(5).setRequired(true))
        )
        .addSubcommand(sub =>
            sub.setName("reset")
               .setDescription("go back to the default prefix")
        ),

    new SlashCommandBuilder()
        .setName("autopurge")
        .setDescription(help.autopurge.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
        .addStringOption(o => o.setName("target").setDescription("which auto-purge")
            .addChoices(
                { name: "commands (the prefix command and the bot's reply)", value: "commands" },
                { name: "parent (the message being cited or infractioned)", value: "parent" },
                { name: "result (the purge result reply, like purged 2 messages)", value: "result" }
            ))
        .addBooleanOption(o => o.setName("enabled").setDescription("enable / disable auto-purge")),

    new SlashCommandBuilder()
        .setName("autocorrect")
        .setDescription(help.autocorrect.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
        .addBooleanOption(o => o.setName("enabled").setDescription("enable / disable autocorrect")),

    new SlashCommandBuilder()
        .setName("timezone")
        .setDescription(help.timezone.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
        .addStringOption(o => o.setName("zone").setDescription("UTC+5:30, -4, or a name like Asia/Kolkata; reset for the default (no option shows it)")),

    new SlashCommandBuilder()
        .setName("requirerule")
        .setDescription(help.requirerule.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
        .addBooleanOption(o => o.setName("enabled").setDescription("enable / disable rule requirement")),

    new SlashCommandBuilder()
        .setName("messagelogs")
        .setDescription(help.messagelogs.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
        .addBooleanOption(o => o.setName("enabled").setDescription("enable / disable message logs")),

    new SlashCommandBuilder()
        .setName("userdms")
        .setDescription(help.userdms.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
        .addBooleanOption(o => o.setName("enabled").setDescription("enable / disable user DMs"))
        .addStringOption(o => o.setName("action").setDescription("an action to turn the DM on or off for (use with send)")
            .addChoices({ name: "ban (includes softban)", value: "ban" }, { name: "kick", value: "kick" }, { name: "mute", value: "mute" }, { name: "unmute (includes a mute ending)", value: "unmute" }, { name: "warn", value: "warn" }, { name: "cite", value: "cite" }, { name: "void or delete an infraction", value: "void" }))
        .addBooleanOption(o => o.setName("send").setDescription("enable / disable DMs for the selected action"))
        .addBooleanOption(o => o.setName("show_moderator").setDescription("enable / disable moderator names in DMs (default: off)")),

    new SlashCommandBuilder()
        .setName("watchdog")
        .setDescription(help.watchdog.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
        .addBooleanOption(o => o.setName("enabled").setDescription("enable / disable watchdog"))
        .addIntegerOption(o => o.setName("channels").setDescription("channel count (2-10, default 3)").setMinValue(2).setMaxValue(10))
        .addIntegerOption(o => o.setName("seconds").setDescription("time window in seconds (5-300, default 30)").setMinValue(5).setMaxValue(300))
        .addIntegerOption(o => o.setName("minchars").setDescription("minimum characters without URL/file (1-200, default 5)").setMinValue(1).setMaxValue(200))
        .addStringOption(o => o.setName("mute").setDescription("timeout or ban duration, e.g. 1h, 1d or perm; default 1d (10 chars)").setMaxLength(10))
        .addStringOption(o => o.setName("action").setDescription("what happens to the account (default mute)").addChoices({ name: "mute", value: "mute" }, { name: "softban", value: "softban" }, { name: "kick", value: "kick" }, { name: "ban", value: "ban" }))
        .addBooleanOption(o => o.setName("pingmodrole").setDescription("ping modrole on trigger (default false)")),

    new SlashCommandBuilder()
        .setName("honeypot")
        .setDescription(help.honeypot.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
        .addChannelOption(o => o.setName("channel").setDescription("decoy channel"))
        .addStringOption(o => o.setName("action").setDescription("action on trigger (default: softban)")
            .addChoices({ name: "softban (1d purge)", value: "softban" }, { name: "ban", value: "ban" }, { name: "mute (1d)", value: "mute" }))
        .addBooleanOption(o => o.setName("invite").setDescription("one-use rejoin invite via DM (softban only)"))
        .addBooleanOption(o => o.setName("customize").setDescription("edit decoy header and text (markdown ok)"))
        .addBooleanOption(o => o.setName("off").setDescription("disable honeypot")),

    new SlashCommandBuilder()
        .setName("modrole")
        .setDescription(help.modrole.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
        .addRoleOption(o => o.setName("role").setDescription("the role to ping on alerts"))
        .addBooleanOption(o => o.setName("off").setDescription("stop pinging a role")),

    new SlashCommandBuilder()
        .setName("appeals")
        .setDescription(help.appeals.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
        .addSubcommand(sub => sub.setName("setup").setDescription("turn appeals on and pick the channel they go to")
            .addChannelOption(o => o.setName("channel").setDescription("where appeals are posted for the mods").setRequired(true)))
        .addSubcommand(sub => sub.setName("off").setDescription("stop taking appeals"))
        .addSubcommand(sub => sub.setName("add").setDescription("add a question to the appeal form (up to 7, {action} becomes banned/muted/kicked/warned)")
            .addStringOption(o => o.setName("question").setDescription("the question (45 chars)").setRequired(true).setMaxLength(45))
            .addStringOption(o => o.setName("hint").setDescription("grey example text inside the answer box (100 chars)").setMaxLength(100)))
        .addSubcommand(sub => sub.setName("remove").setDescription("remove a question")
            .addIntegerOption(o => o.setName("number").setDescription("question number (1-7)").setRequired(true).setMinValue(1).setMaxValue(7)))
        .addSubcommand(sub => sub.setName("block").setDescription("stop a user from appealing")
            .addUserOption(o => o.setName("user").setDescription("user").setRequired(true)))
        .addSubcommand(sub => sub.setName("unblock").setDescription("unblock user")
            .addUserOption(o => o.setName("user").setDescription("user").setRequired(true)))
        .addSubcommand(sub => sub.setName("list").setDescription("show the appeal settings and questions")),

    new SlashCommandBuilder()
        .setName("bancleanup")
        .setDescription(help.bancleanup.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
        .addBooleanOption(o => o.setName("enabled").setDescription("enable / disable ban cleanup"))
        .addIntegerOption(o => o.setName("days").setDescription("lookback period in days (1-30, default 7)").setMinValue(1).setMaxValue(30)),

    new SlashCommandBuilder()
        .setName("alias")
        .setDescription(help.alias.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
        .addSubcommand(sub =>
            sub.setName("add")
               .setDescription("add or replace an alias, e.g. name warn, command infraction add")
               .addStringOption(o => o.setName("name").setDescription("alias name: letters, numbers, - or _ (20 chars)").setMaxLength(20).setRequired(true))
               .addStringOption(o => o.setName("command").setDescription("command to run, use $1..$9 or $* for arguments (200 chars)").setMaxLength(200).setRequired(true))
        )
        .addSubcommand(sub =>
            sub.setName("remove")
               .setDescription("remove an alias")
               .addStringOption(o => o.setName("name").setDescription("the alias to remove").setAutocomplete(true).setRequired(true))
        )
        .addSubcommand(sub =>
            sub.setName("list")
               .setDescription("list aliases")
        ),

    new SlashCommandBuilder()
        .setName("security-audit")
        .setDescription(help['security-audit'].summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),

    new SlashCommandBuilder()
        .setName("ping")
        .setDescription(help.ping.summary),

    new SlashCommandBuilder()
        .setName("help")
        .setDescription(help.help.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
        .addStringOption(option =>
            option.setName("command")
                .setDescription("the command to explain")
                .setRequired(false)
        ),

    new SlashCommandBuilder()
        .setName("logchannels")
        .setDescription(help.logchannels.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels),

    new SlashCommandBuilder()
        .setName("rule")
        .setDescription(help.rule.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
        .addSubcommand(sub => sub.setName("setup").setDescription("publish rules in threads")
            .addChannelOption(o => o.setName("channel").setDescription("rules channel").addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement).setRequired(true)))
        .addSubcommand(sub =>
            sub.setName("add")
               .setDescription("add a new server rule")
        )
        .addSubcommand(sub => sub.setName("edit").setDescription("edit a rule")
            .addStringOption(o => o.setName("id").setDescription("rule ID").setAutocomplete(true).setRequired(true)))
        .addSubcommand(sub =>
            sub.setName("remove")
               .setDescription("remove one rule or clear the list")
               .addStringOption(opt =>
                   opt.setName("id")
                      .setDescription("rule ID or all")
                      .setAutocomplete(true)
                      .setRequired(true)
               )
        )
        .addSubcommand(sub =>
            sub.setName("list")
               .setDescription("list all rules configured for this server")
        )
        .addSubcommand(sub => sub.setName("export").setDescription("download server rules as JSON"))
        .addSubcommand(sub => sub.setName("import").setDescription("append rules from JSON")
            .addAttachmentOption(o => o.setName("file").setDescription("rules JSON").setRequired(true))),

    new SlashCommandBuilder()
        .setName("nativeinfractions")
        .setDescription(help.nativeinfractions.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
        .addBooleanOption(o => o.setName("bans").setDescription("record native bans as infractions (default on)"))
        .addBooleanOption(o => o.setName("kicks").setDescription("record native kicks as infractions (default on)"))
        .addBooleanOption(o => o.setName("mutes").setDescription("record native timeouts as infractions (default off)")),

    new SlashCommandBuilder()
        .setName("lock")
        .setDescription(help.lock.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
        .addChannelOption(option =>
            option.setName("channel")
                .setDescription("channel")
                .setRequired(false)
        ),

    new SlashCommandBuilder()
        .setName("ban")
        .setDescription(help.ban.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
        .addUserOption(o => o.setName("user").setDescription("user").setRequired(true))
        .addStringOption(o => o.setName("duration").setDescription("duration (default: permanent) (long-option --duration / -d)").setAutocomplete(true))
        .addStringOption(o => o.setName("rule").setDescription("rule ID (4, 4.1 or r4_1) or custom (long-option --rule / -r)").setAutocomplete(true))
        .addStringOption(o => o.setName("reason").setDescription("ban reason (long-option --reason / -R) (400 chars)").setMaxLength(400))
        .addBooleanOption(o => o.setName("urgent").setDescription("delete the last 7 days immediately, save nothing (long-option --urgent / -U)"))
        .addBooleanOption(o => o.setName("silent").setDescription("skip the DM (long-option --silent / -s)"))
        .addStringOption(o => o.setName("modnote").setDescription("add an extra note (long-option --modnote / -mn)").setMaxLength(500)),

    new SlashCommandBuilder()
        .setName("purge")
        .setDescription(help.purge.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
        .addIntegerOption(o => o.setName("count").setDescription("message count across selected channels (1-1000)").setMinValue(1).setMaxValue(1000))
        .addUserOption(o => o.setName("user1").setDescription("user-1"))
        .addUserOption(o => o.setName("user2").setDescription("user-2"))
        .addUserOption(o => o.setName("user3").setDescription("user-3"))
        .addStringOption(o => o.setName("keyword").setDescription("filter by word or phrase (long-option --keyword / --has / -h) (200 chars)").setMaxLength(200))
        .addBooleanOption(o => o.setName("exact").setDescription("match whole words or phrases (long-option --exact / -e)"))
        .addStringOption(o => o.setName("channels").setDescription("all, channel mentions or IDs; defaults to this channel (long-option --channels / -c)").setMaxLength(1000))
        .addChannelOption(o => o.setName("category").setDescription("channels and threads in one category (long-option --category / -C)").addChannelTypes(ChannelType.GuildCategory))
        .addStringOption(o => o.setName("since").setDescription("lookback up to 31d; defaults to 24h without a count (long-option --since / -t)").setMaxLength(32)),

    new SlashCommandBuilder()
        .setName("obliterate")
        .setDescription(help['obliterate'].summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
        .addUserOption(o => o.setName("user").setDescription("the user whose messages to delete everywhere").setRequired(true)),

    new SlashCommandBuilder()
        .setName("kick")
        .setDescription(help.kick.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
        .addUserOption(o => o.setName("user").setDescription("user").setRequired(true))
        .addStringOption(o => o.setName("rule").setDescription("rule ID (4, 4.1 or r4_1) or custom (long-option --rule / -r)").setAutocomplete(true))
        .addStringOption(o => o.setName("reason").setDescription("reason (long-option --reason / -R) (400 chars)").setMaxLength(400))
        .addBooleanOption(o => o.setName("silent").setDescription("skip the DM (long-option --silent / -s)"))
        .addStringOption(o => o.setName("modnote").setDescription("add an extra note (long-option --modnote / -mn)").setMaxLength(500)),

    new SlashCommandBuilder()
        .setName("softban")
        .setDescription(help.softban.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
        .addUserOption(o => o.setName("user").setDescription("user").setRequired(true))
        .addStringOption(o => o.setName("rule").setDescription("rule ID (4, 4.1 or r4_1) or custom (long-option --rule / -r)").setAutocomplete(true))
        .addStringOption(o => o.setName("reason").setDescription("reason (long-option --reason / -R) (400 chars)").setMaxLength(400))
        .addBooleanOption(o => o.setName("silent").setDescription("skip the DM (long-option --silent / -s)"))
        .addStringOption(o => o.setName("modnote").setDescription("add an extra note (long-option --modnote / -mn)").setMaxLength(500)),

    new SlashCommandBuilder()
        .setName("mute")
        .setDescription(help.mute.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
        .addUserOption(o => o.setName("user").setDescription("user").setRequired(true))
        .addStringOption(o => o.setName("duration").setDescription("duration (default: permanent) (long-option --duration / -d)").setAutocomplete(true))
        .addStringOption(o => o.setName("rule").setDescription("rule ID (4, 4.1 or r4_1) or custom (long-option --rule / -r)").setAutocomplete(true))
        .addStringOption(o => o.setName("reason").setDescription("reason (long-option --reason / -R) (400 chars)").setMaxLength(400))
        .addBooleanOption(o => o.setName("silent").setDescription("skip the DM (long-option --silent / -s)"))
        .addStringOption(o => o.setName("modnote").setDescription("add an extra note (long-option --modnote / -mn)").setMaxLength(500)),

    new SlashCommandBuilder()
        .setName("setnick")
        .setDescription(help.setnick.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageNicknames)
        .addUserOption(o => o.setName("user").setDescription("user").setRequired(true))
        .addStringOption(o => o.setName("nickname").setDescription("new nickname or reset (32 chars)").setMaxLength(32)),

    new SlashCommandBuilder()
        .setName("role")
        .setDescription(help.role.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
        .addSubcommand(sub => sub.setName("add").setDescription("give a member a role")
            .addUserOption(o => o.setName("user").setDescription("user").setRequired(true))
            .addRoleOption(o => o.setName("role").setDescription("role").setRequired(true))
            .addStringOption(o => o.setName("reason").setDescription("shown in the audit log (long-option --reason / -R) (300 chars)").setMaxLength(300))
            .addStringOption(o => o.setName("duration").setDescription("take it away again after this long, like 1h, 7d or 2w (long-option --duration / -d)")))
        .addSubcommand(sub => sub.setName("remove").setDescription("take a role from a member")
            .addUserOption(o => o.setName("user").setDescription("user").setRequired(true))
            .addRoleOption(o => o.setName("role").setDescription("role").setRequired(true))
            .addStringOption(o => o.setName("reason").setDescription("shown in the audit log (long-option --reason / -R) (300 chars)").setMaxLength(300)))
        .addSubcommand(sub => sub.setName("create").setDescription("create a role with no permissions")
            .addStringOption(o => o.setName("name").setDescription("the role name (100 chars)").setRequired(true).setMaxLength(100))
            .addStringOption(o => o.setName("color").setDescription("hex code, like #7ee8a8"))
            .addBooleanOption(o => o.setName("hoist").setDescription("show members with it separately in the member list"))
            .addBooleanOption(o => o.setName("mentionable").setDescription("let anyone @mention it"))),

    new SlashCommandBuilder()
        .setName("slowmode")
        .setDescription(help.slowmode.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
        .addSubcommand(sub => sub.setName("set").setDescription("set a channel's slowmode")
            .addStringOption(o => o.setName("time").setDescription("like 5s, 10s, 2m, 1h (up to 6h), or off").setRequired(true))
            .addChannelOption(o => o.setName("channel").setDescription("defaults to this channel")))
        .addSubcommand(sub => sub.setName("revert").setDescription("go back to the slowmode before the last change")
            .addChannelOption(o => o.setName("channel").setDescription("defaults to this channel"))),

    new SlashCommandBuilder()
        .setName("sendmessage")
        .setDescription(help.sendmessage.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
        .addChannelOption(o => o.setName("channel").setDescription("where to send it (defaults to current channel)"))
        .addStringOption(o => o.setName("message").setDescription("what to send (optional when a file is attached) (2000 chars)").setMaxLength(2000))
        .addStringOption(o => o.setName("schedule").setDescription("when to send (long-option --schedule / -s, e.g. 2h, tomorrow 9am, 26/12/2026 18:30 IST)").setMaxLength(100))
        .addAttachmentOption(o => o.setName("file").setDescription("file-1"))
        .addAttachmentOption(o => o.setName("file2").setDescription("file-2"))
        .addAttachmentOption(o => o.setName("file3").setDescription("file-3")),

    new SlashCommandBuilder()
        .setName("scheduled")
        .setDescription(help.scheduled.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
        .addSubcommand(sub => sub.setName("list").setDescription("list pending scheduled messages"))
        .addSubcommand(sub => sub.setName("cancel").setDescription("cancel a pending scheduled message")
            .addStringOption(o => o.setName("id").setDescription("scheduled message ID (or 8-char prefix)").setRequired(true).setMaxLength(64))),

    new SlashCommandBuilder()
        .setName("unban")
        .setDescription(help.unban.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
        .addUserOption(o => o.setName("user").setDescription("user (ID accepted)").setRequired(true))
        .addStringOption(o => o.setName("reason").setDescription("reason (long-option --reason / -R) (400 chars)").setMaxLength(400)),

    new SlashCommandBuilder()
        .setName("unmute")
        .setDescription(help.unmute.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
        .addUserOption(o => o.setName("user").setDescription("user").setRequired(true))
        .addStringOption(o => o.setName("reason").setDescription("reason (long-option --reason / -R) (400 chars)").setMaxLength(400))
        .addBooleanOption(o => o.setName("silent").setDescription("skip the DM (long-option --silent / -s)"))
        .addStringOption(o => o.setName("modnote").setDescription("add an extra note (long-option --modnote / -mn)").setMaxLength(500)),

    new SlashCommandBuilder()
        .setName("infraction")
        .setDescription(help.infraction.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
        .addSubcommand(sub =>
            sub.setName("view")
               .setDescription("show one infraction in full")
               .addIntegerOption(o => o.setName("id").setDescription("infraction number").setAutocomplete(true).setRequired(true))
        )
        .addSubcommand(sub =>
            sub.setName("user")
               .setDescription("a user's infraction history")
               .addUserOption(o => o.setName("user").setDescription("user").setRequired(true))
        )
        .addSubcommand(sub =>
            sub.setName("moderator")
               .setDescription("infractions issued by a moderator")
               .addUserOption(o => o.setName("user").setDescription("the moderator").setRequired(true))
        )
        .addSubcommand(sub =>
            sub.setName("recent")
               .setDescription("the latest infractions in this server")
        )
        .addSubcommand(sub =>
            sub.setName("add")
               .setDescription("record an infraction without a cited message")
               .addUserOption(o => o.setName("user").setDescription("user").setRequired(true))
               .addStringOption(o => o.setName("rule").setDescription("rule ID (4, 4.1 or r4_1) or custom (long-option --rule / -r)").setAutocomplete(true))
               .addStringOption(o => o.setName("duration").setDescription("duration (default: permanent) (long-option --duration / -d)").setAutocomplete(true))
               .addStringOption(o => o.setName("reason").setDescription("reason (long-option --reason / -R) (1000 chars)").setMaxLength(1000))
               .addBooleanOption(o => o.setName("silent").setDescription("skip the DM (long-option --silent / -s)"))
               .addStringOption(o => o.setName("modnote").setDescription("add an extra note (long-option --modnote / -mn)").setMaxLength(500))
        )
        .addSubcommand(sub =>
            sub.setName("edit")
               .setDescription("edit the rule, reason or total duration of an infraction")
               .addIntegerOption(o => o.setName("id").setDescription("infraction number").setAutocomplete(true).setRequired(true))
               .addStringOption(o => o.setName("rule").setDescription("rule ID (4, 4.1 or r4_1) or none to remove (long-option --rule / -r)").setAutocomplete(true))
               .addStringOption(o => o.setName("reason").setDescription("the new reason (long-option --reason / -R) (1000 chars)").setMaxLength(1000))
               .addStringOption(o => o.setName("duration").setDescription("total duration from the original start, e.g. 3d or perm (long-option --duration / -d)").setMaxLength(64).setAutocomplete(true))
               .addBooleanOption(o => o.setName("silent").setDescription("skip the duration update DM (long-option --silent / -s)"))
        )
        .addSubcommand(sub =>
            sub.setName("void")
               .setDescription("mark an infraction as void (kept on record, not counted)")
               .addIntegerOption(o => o.setName("id").setDescription("infraction number").setAutocomplete(true).setRequired(true))
               .addStringOption(o => o.setName("reason").setDescription("why it's being voided (long-option --reason / -R) (500 chars)").setRequired(true).setMaxLength(500))
               .addBooleanOption(o => o.setName("silent").setDescription("skip the DM (long-option --silent / -s)"))
               .addStringOption(o => o.setName("modnote").setDescription("add an extra note (long-option --modnote / -mn)").setMaxLength(500))
        )
        .addSubcommand(sub =>
            sub.setName("restore")
               .setDescription("restore a voided infraction")
               .addIntegerOption(o => o.setName("id").setDescription("infraction number").setAutocomplete(true).setRequired(true))
        )
        .addSubcommand(sub =>
            sub.setName("delete")
               .setDescription("delete an infraction for good (written to the log first)")
               .addIntegerOption(o => o.setName("id").setDescription("infraction number").setAutocomplete(true).setRequired(true))
               .addBooleanOption(o => o.setName("silent").setDescription("skip the DM (long-option --silent / -s)"))
               .addStringOption(o => o.setName("modnote").setDescription("add an extra note (long-option --modnote / -mn)").setMaxLength(500))
        ),

    new SlashCommandBuilder()
        .setName("unlock")
        .setDescription(help.unlock.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
        .addChannelOption(option =>
            option.setName("channel")
                .setDescription("channel")
                .setRequired(false)
        ),

    new SlashCommandBuilder()
        .setName("whois")
        .setDescription(help.whois.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
        .addUserOption(o => o.setName("user").setDescription("user (default: you)")),

    new SlashCommandBuilder()
        .setName("avatar")
        .setDescription(help.avatar.summary)
        .addUserOption(o => o.setName("user").setDescription("user (default: you)")),

    new SlashCommandBuilder()
        .setName("avatarconfig")
        .setDescription("enable / disable the avatar command")
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
        .addBooleanOption(o => o.setName("enabled").setDescription("on / off")),

    new SlashCommandBuilder()
        .setName("responses")
        .setDescription("enable / disable @Okité ping responses")
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
        .addBooleanOption(o => o.setName("enabled").setDescription("on / off")),

    new SlashCommandBuilder()
        .setName("note")
        .setDescription(help.note.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
        .addSubcommand(sub => sub.setName("add").setDescription("add a private mod note")
            .addUserOption(o => o.setName("user").setDescription("user").setRequired(true))
            .addStringOption(o => o.setName("text").setDescription("the note (1500 chars)").setRequired(true).setMaxLength(1500)))
        .addSubcommand(sub => sub.setName("list").setDescription("show the notes on a user")
            .addUserOption(o => o.setName("user").setDescription("user").setRequired(true)))
        .addSubcommand(sub => sub.setName("remove").setDescription("delete a note")
            .addUserOption(o => o.setName("user").setDescription("user").setRequired(true))
            .addIntegerOption(o => o.setName("number").setDescription("note number").setRequired(true).setMinValue(1))),

    new SlashCommandBuilder()
        .setName("invites")
        .setDescription(help.invites.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
        .addSubcommand(sub =>
            sub.setName("user")
                .setDescription("show a user's invite count and which invite they joined from")
                .addUserOption(o => o.setName("user").setDescription("target user (default: you)"))
        )
        .addSubcommand(sub =>
            sub.setName("source")
                .setDescription("show which invite a user joined from")
                .addUserOption(o => o.setName("user").setDescription("target user").setRequired(true))
        )
        .addSubcommand(sub =>
            sub.setName("leaderboard")
                .setDescription("top inviters in this server")
        ),

    new SlashCommandBuilder()
        .setName("modstats")
        .setDescription(help.modstats.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
        .addIntegerOption(o => o.setName("days").setDescription("days to include (1-365, default 30)").setMinValue(1).setMaxValue(365))
        .addUserOption(o => o.setName("moderator").setDescription("only this mod")),

    new SlashCommandBuilder()
        .setName("serverinfo")
        .setDescription(help.serverinfo.summary),

    new SlashCommandBuilder()
        .setName("roles")
        .setDescription(help.roles.summary),

    new SlashCommandBuilder()
        .setName("voice")
        .setDescription(help.voice.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.MoveMembers)
        .addSubcommand(sub => sub.setName("move").setDescription("move a member, or everyone in a channel")
            .addChannelOption(o => o.setName("to").setDescription("where to move them").addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice).setRequired(true))
            .addUserOption(o => o.setName("user").setDescription("one member to move"))
            .addChannelOption(o => o.setName("from").setDescription("move everyone in this channel (defaults to yours)").addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice))),

    new SlashCommandBuilder()
        .setName("warden")
        .setDescription(help.warden.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
        .addSubcommand(sub => sub.setName("gate").setDescription("account age / default PFP filter")
            .addBooleanOption(o => o.setName("enabled").setDescription("on / off"))
            .addIntegerOption(o => o.setName("days").setDescription("min account age in days (1-365, default 7)").setMinValue(1).setMaxValue(365))
            .addStringOption(o => o.setName("action").setDescription("action on match").addChoices(
                { name: "kick", value: "kick" },
                { name: "mute", value: "mute" },
                { name: "log only", value: "log" }))
            .addStringOption(o => o.setName("mute").setDescription("mute duration (e.g. 1h, 1d)"))
            .addBooleanOption(o => o.setName("noavatar").setDescription("filter default / no PFP"))
            .addBooleanOption(o => o.setName("quips").setDescription("randomized blacklist reasons (on / off)"))
            .addUserOption(o => o.setName("whitelist").setDescription("whitelist user"))
            .addUserOption(o => o.setName("blacklist").setDescription("blacklist user (auto-kick on join)"))
            .addStringOption(o => o.setName("reason").setDescription("custom blacklist reason (overrides quips for this user)").setMaxLength(200))
            .addUserOption(o => o.setName("unblacklist").setDescription("remove user from blacklist")))
        .addSubcommandGroup(group => group.setName("antiraid").setDescription("invite bursts + link chains")
            .addSubcommand(sub => sub.setName("status").setDescription("show settings + last wave"))
            .addSubcommand(sub => sub.setName("on").setDescription("enable anti-raid"))
            .addSubcommand(sub => sub.setName("off").setDescription("disable anti-raid"))
            .addSubcommand(sub => sub.setName("lift").setDescription("resume invites + revert slowmode"))
            .addSubcommand(sub => sub.setName("threshold").setDescription("same-invite burst count")
                .addIntegerOption(o => o.setName("joins").setDescription("joins (2-20, default 4)").setMinValue(2).setMaxValue(20).setRequired(true)))
            .addSubcommand(sub => sub.setName("window").setDescription("burst window (seconds)")
                .addIntegerOption(o => o.setName("seconds").setDescription("seconds (10-600, default 60)").setMinValue(10).setMaxValue(600).setRequired(true)))
            .addSubcommand(sub => sub.setName("chain").setDescription("toggle link-chain detection")
                .addBooleanOption(o => o.setName("enabled").setDescription("on / off").setRequired(true)))
            .addSubcommand(sub => sub.setName("slowmode").setDescription("auto-slowmode on trigger")
                .addIntegerOption(o => o.setName("seconds").setDescription("0 off, or 5-60s").setMinValue(0).setMaxValue(60).setRequired(true)))
            .addSubcommand(sub => sub.setName("pingmodrole").setDescription("ping modrole on trigger")
                .addBooleanOption(o => o.setName("enabled").setDescription("on / off").setRequired(true))))
        .addSubcommandGroup(group => group.setName("velocity").setDescription("global join spikes + churn")
            .addSubcommand(sub => sub.setName("status").setDescription("show settings"))
            .addSubcommand(sub => sub.setName("on").setDescription("enable velocity"))
            .addSubcommand(sub => sub.setName("off").setDescription("disable velocity"))
            .addSubcommand(sub => sub.setName("joins").setDescription("joins to trip spike")
                .addIntegerOption(o => o.setName("count").setDescription("joins (4-50, default 10)").setMinValue(4).setMaxValue(50).setRequired(true)))
            .addSubcommand(sub => sub.setName("window").setDescription("spike window (seconds)")
                .addIntegerOption(o => o.setName("seconds").setDescription("seconds (5-120, default 15)").setMinValue(5).setMaxValue(120).setRequired(true)))
            .addSubcommand(sub => sub.setName("churn").setDescription("rejoins / 5m to flag churn")
                .addIntegerOption(o => o.setName("count").setDescription("rejoins (2-10, default 3)").setMinValue(2).setMaxValue(10).setRequired(true)))
            .addSubcommand(sub => sub.setName("pingmodrole").setDescription("ping modrole on trigger")
                .addBooleanOption(o => o.setName("enabled").setDescription("on / off").setRequired(true)))),

    new SlashCommandBuilder()
        .setName("sentinel")
        .setDescription(help.sentinel.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
        .addSubcommand(sub => sub.setName("status").setDescription("show settings"))
        .addSubcommand(sub => sub.setName("on").setDescription("enable sentinel"))
        .addSubcommand(sub => sub.setName("off").setDescription("disable sentinel"))
        .addSubcommand(sub => sub.setName("flood").setDescription("text-flood cap")
            .addIntegerOption(o => o.setName("count").setDescription("msgs (3-20, default 5)").setMinValue(3).setMaxValue(20).setRequired(true))
            .addIntegerOption(o => o.setName("seconds").setDescription("window (2-60s, default 5)").setMinValue(2).setMaxValue(60)))
        .addSubcommand(sub => sub.setName("duplicate-payloads").setDescription("duplicate-payloads cap (0 disables)")
            .addIntegerOption(o => o.setName("count").setDescription("repeats (0 off, or 2-20, default 5)").setMinValue(0).setMaxValue(20).setRequired(true))
            .addIntegerOption(o => o.setName("seconds").setDescription("window (2-120s, default 10)").setMinValue(2).setMaxValue(120))
            .addIntegerOption(o => o.setName("minlength").setDescription("min chars (1-200, default 4)").setMinValue(1).setMaxValue(200)))
        .addSubcommand(sub => sub.setName("wall").setDescription("limit line breaks")
            .addIntegerOption(o => o.setName("lines").setDescription("line breaks per message (0 off, 5-200)").setMinValue(0).setMaxValue(200).setRequired(true)))
        .addSubcommand(sub => sub.setName("chars").setDescription("limit characters")
            .addIntegerOption(o => o.setName("count").setDescription("characters per message (0 off, 1-4000)").setMinValue(0).setMaxValue(4000).setRequired(true)))
        .addSubcommand(sub => sub.setName("threads").setDescription("thread-flood cap / 60s (0 disables)")
            .addIntegerOption(o => o.setName("count").setDescription("threads (0 off, or 2-20, default 3)").setMinValue(0).setMaxValue(20).setRequired(true)))
        .addSubcommand(sub => sub.setName("voice").setDescription("VC join-leave cycling cap / 20s (0 disables)")
            .addIntegerOption(o => o.setName("joins").setDescription("joins (0 off, or 2-30, default 5)").setMinValue(0).setMaxValue(30).setRequired(true)))
        .addSubcommand(sub => sub.setName("mentions").setDescription("mass-mentions cap")
            .addIntegerOption(o => o.setName("count").setDescription("mentions / msg (2-30, default 6)").setMinValue(2).setMaxValue(30).setRequired(true)))
        .addSubcommand(sub => sub.setName("files").setDescription("restricted filetype filter")
            .addBooleanOption(o => o.setName("enabled").setDescription("on / off").setRequired(true)))
        .addSubcommand(sub => sub.setName("pingmodrole").setDescription("ping modrole on trigger")
            .addBooleanOption(o => o.setName("enabled").setDescription("on / off").setRequired(true)))
        .addSubcommand(sub => sub.setName("action").setDescription("action on trigger")
            .addStringOption(o => o.setName("type").setDescription("action").setRequired(true).addChoices(
                { name: "mute", value: "mute" },
                { name: "warn", value: "warn" },
                { name: "kick", value: "kick" },
                { name: "softban", value: "softban" }))
            .addStringOption(o => o.setName("duration").setDescription("mute duration (e.g. 10m, 1h)"))),

    new SlashCommandBuilder()
        .setName("vanguard")
        .setDescription(help.vanguard.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
        .addSubcommandGroup(group => group.setName("antinuke").setDescription("moderation limits and suspensions")
            .addSubcommand(sub => sub.setName("status").setDescription("show settings + suspensions"))
            .addSubcommand(sub => sub.setName("on").setDescription("enable anti-nuke"))
            .addSubcommand(sub => sub.setName("off").setDescription("disable anti-nuke"))
            .addSubcommand(sub => sub.setName("proxy").setDescription("proxy mod commands via modrole")
                .addBooleanOption(o => o.setName("enabled").setDescription("on / off").setRequired(true)))
            .addSubcommand(sub => sub.setName("strip").setDescription("strip roles on trip")
                .addBooleanOption(o => o.setName("enabled").setDescription("on / off").setRequired(true)))
            .addSubcommand(sub => sub.setName("includeadmins").setDescription("include admins below okite (owner only)")
                .addBooleanOption(o => o.setName("enabled").setDescription("on / off").setRequired(true)))
            .addSubcommand(sub => sub.setName("limits").setDescription("per-mod rolling caps")
                .addIntegerOption(o => o.setName("bans").setDescription("bans / window (1-50, default 5)").setMinValue(1).setMaxValue(50))
                .addIntegerOption(o => o.setName("kicks").setDescription("kicks / window (1-50, default 7)").setMinValue(1).setMaxValue(50))
                .addIntegerOption(o => o.setName("window").setDescription("ban/kick window in minutes (1-60, default 10)").setMinValue(1).setMaxValue(60))
                .addIntegerOption(o => o.setName("mutes").setDescription("mutes / mute window (1-100, default 10)").setMinValue(1).setMaxValue(100))
                .addIntegerOption(o => o.setName("mutewindow").setDescription("mute window in minutes (1-180, default 30)").setMinValue(1).setMaxValue(180)))
            .addSubcommand(sub => sub.setName("restore").setDescription("restore suspended mod")
                .addUserOption(o => o.setName("user").setDescription("moderator").setRequired(true))))
        .addSubcommandGroup(group => group.setName("integrity").setDescription("unauthorized bots / webhooks / perms")
            .addSubcommand(sub => sub.setName("status").setDescription("show settings"))
            .addSubcommand(sub => sub.setName("on").setDescription("enable integrity"))
            .addSubcommand(sub => sub.setName("off").setDescription("disable integrity"))
            .addSubcommand(sub => sub.setName("bots").setDescription("unauthorized bot-add alerts")
                .addBooleanOption(o => o.setName("enabled").setDescription("on / off").setRequired(true)))
            .addSubcommand(sub => sub.setName("kickbots").setDescription("auto-kick unauthorized bots")
                .addBooleanOption(o => o.setName("enabled").setDescription("on / off").setRequired(true)))
            .addSubcommand(sub => sub.setName("webhooks").setDescription("rogue webhook alerts")
                .addBooleanOption(o => o.setName("enabled").setDescription("on / off").setRequired(true)))
            .addSubcommand(sub => sub.setName("deletewebhooks").setDescription("auto-delete unauthorized webhooks")
                .addBooleanOption(o => o.setName("enabled").setDescription("on / off").setRequired(true)))
            .addSubcommand(sub => sub.setName("perms").setDescription("perm escalation + setting alerts")
                .addBooleanOption(o => o.setName("enabled").setDescription("on / off").setRequired(true)))
            .addSubcommand(sub => sub.setName("creates").setDescription("channel/role create cap / 5m")
                .addIntegerOption(o => o.setName("limit").setDescription("limit (1-20, default 3)").setMinValue(1).setMaxValue(20).setRequired(true)))),

    new SlashCommandBuilder()
        .setName("lockdown")
        .setDescription(help.lockdown.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
        .addSubcommand(sub => sub.setName("on").setDescription("lock every public channel")
            .addStringOption(o => o.setName("reason").setDescription("shown in the locked channels and the log (long-option --reason / -R) (500 chars)").setMaxLength(500))
            .addBooleanOption(o => o.setName("notice").setDescription("post channel notices by default (long-option --quiet to skip)")))
        .addSubcommand(sub => sub.setName("off").setDescription("reopen every channel the lockdown closed"))
        .addSubcommand(sub => sub.setName("status").setDescription("show whether a lockdown is running")),

    new SlashCommandBuilder()
        .setName("banner")
        .setDescription(help.banner.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
        .addSubcommand(sub => sub.setName("set").setDescription("upload server banner")
            .addAttachmentOption(o => o.setName("image").setDescription("png / jpg / webp / gif (max 8 MB)").setRequired(true)))
        .addSubcommand(sub => sub.setName("show").setDescription("show current banner"))
        .addSubcommand(sub => sub.setName("reset").setDescription("clear banner (use defaults)")),

    new SlashCommandBuilder()
        .setName("perms")
        .setDescription(help.perms.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
        .addSubcommand(sub => sub.setName("set").setDescription("configure role permissions")
            .addChannelOption(o => o.setName("category").setDescription("the category").addChannelTypes(ChannelType.GuildCategory).setRequired(true))
            .addRoleOption(o => o.setName("role").setDescription("role").setRequired(true)))
        .addSubcommand(sub => sub.setName("clear").setDescription("remove a role's permissions from a category and every channel in it")
            .addChannelOption(o => o.setName("category").setDescription("the category").addChannelTypes(ChannelType.GuildCategory).setRequired(true))
            .addRoleOption(o => o.setName("role").setDescription("role").setRequired(true)))
        .addSubcommand(sub => sub.setName("sync").setDescription("match channel overrides to their category")
            .addChannelOption(o => o.setName("category").setDescription("category").addChannelTypes(ChannelType.GuildCategory).setRequired(true))
            .addRoleOption(o => o.setName("role").setDescription("limit sync to this role"))
            .addUserOption(o => o.setName("user").setDescription("limit sync to this member or bot")))
        .addSubcommand(sub => sub.setName("diff").setDescription("compare channel and category overrides")
            .addChannelOption(o => o.setName("category").setDescription("category").addChannelTypes(ChannelType.GuildCategory).setRequired(true))
            .addRoleOption(o => o.setName("role").setDescription("limit comparison to this role"))
            .addUserOption(o => o.setName("user").setDescription("limit comparison to this member or bot")))
        .addSubcommand(sub => sub.setName("copy").setDescription("copy role or member overrides across categories")
            .addChannelOption(o => o.setName("from").setDescription("source category").addChannelTypes(ChannelType.GuildCategory).setRequired(true))
            .addChannelOption(o => o.setName("to").setDescription("destination category").addChannelTypes(ChannelType.GuildCategory).setRequired(true))
            .addRoleOption(o => o.setName("role").setDescription("role to copy"))
            .addUserOption(o => o.setName("user").setDescription("member or bot to copy")))
        .addSubcommand(sub => sub.setName("why").setDescription("explain a member's permission in a channel")
            .addChannelOption(o => o.setName("channel").setDescription("channel or thread").setRequired(true))
            .addUserOption(o => o.setName("user").setDescription("server member").setRequired(true))
            .addStringOption(o => o.setName("permission").setDescription("permission to explain").setAutocomplete(true).setRequired(true))),

    new SlashCommandBuilder()
        .setName("welcome")
        .setDescription(help.welcome.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
        .addSubcommandGroup(group => group.setName("config").setDescription("share welcome settings")
            .addSubcommand(sub => sub.setName("export").setDescription("download the welcome config"))
            .addSubcommand(sub => sub.setName("import").setDescription("import a welcome config")
                .addAttachmentOption(o => o.setName("file").setDescription("welcome config JSON").setRequired(true))))
        .addSubcommand(sub => sub.setName("setup").setDescription("enable welcome cards in a channel")
            .addChannelOption(o => o.setName("channel").setDescription("greetings channel").addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement).setRequired(true))
            .addChannelOption(o => o.setName("rules").setDescription("rules channel for {rules}").addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
            .addStringOption(o => o.setName("author-icon").setDescription("author icon source").addChoices(
                { name: "avatar (default)", value: "avatar" },
                { name: "servericon", value: "servericon" },
                { name: "none", value: "none" }))
            .addStringOption(o => o.setName("author-icon-url").setDescription("custom author icon URL (overrides author-icon)"))
            .addStringOption(o => o.setName("thumbnail").setDescription("thumbnail source").addChoices(
                { name: "none (default)", value: "none" },
                { name: "avatar", value: "avatar" },
                { name: "servericon", value: "servericon" }))
            .addStringOption(o => o.setName("thumbnail-url").setDescription("custom thumbnail URL (overrides thumbnail)"))
            .addBooleanOption(o => o.setName("footer-enabled").setDescription("show footer (default: true)"))
            .addBooleanOption(o => o.setName("footer-icon").setDescription("show servericon in footer (default: true)"))
            .addStringOption(o => o.setName("color").setDescription("accent bar hex (#rrggbb) or none"))
            .addBooleanOption(o => o.setName("ping").setDescription("ping joining member (default: true)"))
            .addBooleanOption(o => o.setName("meta").setDescription("show account age and invite used (default: false)")))
        .addSubcommand(sub => sub.setName("customize").setDescription("edit welcome text and title style"))
        .addSubcommand(sub => sub.setName("media").setDescription("update welcome card style and options")
            .addChannelOption(o => o.setName("channel").setDescription("greetings channel").addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
            .addChannelOption(o => o.setName("rules").setDescription("rules channel for {rules}").addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
            .addStringOption(o => o.setName("author-icon").setDescription("author icon source").addChoices(
                { name: "avatar", value: "avatar" },
                { name: "servericon", value: "servericon" },
                { name: "none", value: "none" }))
            .addStringOption(o => o.setName("author-icon-url").setDescription("custom author icon URL (overrides author-icon)"))
            .addStringOption(o => o.setName("thumbnail").setDescription("thumbnail source").addChoices(
                { name: "none", value: "none" },
                { name: "avatar", value: "avatar" },
                { name: "servericon", value: "servericon" }))
            .addStringOption(o => o.setName("thumbnail-url").setDescription("custom thumbnail URL (overrides thumbnail)"))
            .addBooleanOption(o => o.setName("footer-enabled").setDescription("show footer"))
            .addBooleanOption(o => o.setName("footer-icon").setDescription("show servericon in footer"))
            .addStringOption(o => o.setName("color").setDescription("accent bar hex (#rrggbb) or none"))
            .addBooleanOption(o => o.setName("ping").setDescription("ping joining member"))
            .addBooleanOption(o => o.setName("meta").setDescription("show account age and invite used")))
        .addSubcommand(sub => sub.setName("banner-set").setDescription("upload welcome banner image or GIF")
            .addAttachmentOption(o => o.setName("image").setDescription("png / jpg / webp / gif (max 8 MB)").setRequired(true)))
        .addSubcommand(sub => sub.setName("banner-reset").setDescription("remove welcome banner"))
        .addSubcommand(sub => sub.setName("button-add").setDescription("add a link button")
            .addStringOption(o => o.setName("label").setDescription("button label").setRequired(true).setMaxLength(80))
            .addStringOption(o => o.setName("url").setDescription("http(s) URL").setRequired(true)))
        .addSubcommand(sub => sub.setName("button-remove").setDescription("remove a link button by number")
            .addIntegerOption(o => o.setName("number").setDescription("button number").setRequired(true).setMinValue(1).setMaxValue(25)))
        .addSubcommand(sub => sub.setName("button-clear").setDescription("remove all welcome link buttons"))
        .addSubcommand(sub => sub.setName("test").setDescription("send a sample welcome card")
            .addChannelOption(o => o.setName("channel").setDescription("target channel (default: configured)").addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)))
        .addSubcommand(sub => sub.setName("status").setDescription("show current welcome config"))
        .addSubcommand(sub => sub.setName("off").setDescription("disable welcome cards (keeps settings)")),

    new SlashCommandBuilder()
        .setName("autorole")
        .setDescription(help.autorole.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
        .addSubcommand(sub => sub.setName("add").setDescription("add a role to assign on join")
            .addRoleOption(o => o.setName("role").setDescription("role to assign").setRequired(true)))
        .addSubcommand(sub => sub.setName("remove").setDescription("remove an autorole")
            .addRoleOption(o => o.setName("role").setDescription("role to remove").setRequired(true)))
        .addSubcommand(sub => sub.setName("enable").setDescription("enable autorole"))
        .addSubcommand(sub => sub.setName("disable").setDescription("disable autorole"))
        .addSubcommand(sub => sub.setName("bots").setDescription("toggle assigning autoroles to bots (default: false)")
            .addBooleanOption(o => o.setName("enabled").setDescription("enabled (true/false)").setRequired(true)))
        .addSubcommand(sub => sub.setName("status").setDescription("show current autorole config"))
        .addSubcommand(sub => sub.setName("clear").setDescription("remove all autoroles and disable")),

    new SlashCommandBuilder()
        .setName("reactionroles")
        .setDescription(help.reactionroles.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
        .addSubcommand(sub => sub.setName("create").setDescription("create and post a role-picker container")
            .addChannelOption(o => o.setName("channel").setDescription("target channel").addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement).setRequired(true))
            .addStringOption(o => o.setName("mode").setDescription("picker style").setRequired(true).addChoices(
                { name: "buttons (default)", value: "buttons" },
                { name: "select menu", value: "select" }))
            .addStringOption(o => o.setName("title").setDescription("container title"))
            .addStringOption(o => o.setName("body").setDescription("container description (use \\n for newlines)"))
            .addStringOption(o => o.setName("footer").setDescription("footer text"))
            .addStringOption(o => o.setName("color").setDescription("accent hex color (e.g. #5865f2)"))
            .addBooleanOption(o => o.setName("multi").setDescription("allow multiple roles (default: true)"))
            .addIntegerOption(o => o.setName("max").setDescription("max selectable roles in select mode").setMinValue(1).setMaxValue(25)))
        .addSubcommand(sub => sub.setName("add").setDescription("add a role option to a panel")
            .addStringOption(o => o.setName("panel").setDescription("panel ID from /reactionroles list").setRequired(true))
            .addRoleOption(o => o.setName("role").setDescription("role").setRequired(true))
            .addStringOption(o => o.setName("label").setDescription("custom label (default: role name)").setMaxLength(80))
            .addStringOption(o => o.setName("description").setDescription("description (select mode)").setMaxLength(100))
            .addStringOption(o => o.setName("emoji").setDescription("unicode or custom emoji"))
            .addStringOption(o => o.setName("style").setDescription("button color").addChoices(
                { name: "secondary (gray; default)", value: "secondary" },
                { name: "primary (blurple)", value: "primary" },
                { name: "success (green)", value: "success" },
                { name: "danger (red)", value: "danger" })))
        .addSubcommand(sub => sub.setName("remove").setDescription("remove a role option from a panel")
            .addStringOption(o => o.setName("panel").setDescription("panel ID").setRequired(true))
            .addRoleOption(o => o.setName("role").setDescription("role").setRequired(true)))
        .addSubcommand(sub => sub.setName("edit").setDescription("update panel text, color, mode, or multi-select")
            .addStringOption(o => o.setName("panel").setDescription("panel ID").setRequired(true))
            .addStringOption(o => o.setName("title").setDescription("title (use none to clear)"))
            .addStringOption(o => o.setName("body").setDescription("body (use \\n for newlines; none to clear)"))
            .addStringOption(o => o.setName("footer").setDescription("footer (use none to clear)"))
            .addStringOption(o => o.setName("color").setDescription("accent hex color or reset"))
            .addStringOption(o => o.setName("mode").setDescription("picker style").addChoices(
                { name: "buttons", value: "buttons" },
                { name: "select menu", value: "select" }))
            .addBooleanOption(o => o.setName("multi").setDescription("allow multiple roles"))
            .addIntegerOption(o => o.setName("max").setDescription("max selectable roles in select mode").setMinValue(1).setMaxValue(25)))
        .addSubcommand(sub => sub.setName("post").setDescription("post or move a panel to a channel")
            .addStringOption(o => o.setName("panel").setDescription("panel ID").setRequired(true))
            .addChannelOption(o => o.setName("channel").setDescription("target channel").addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)))
        .addSubcommand(sub => sub.setName("list").setDescription("list reaction role panels"))
        .addSubcommand(sub => sub.setName("delete").setDescription("delete a panel record (and optionally its message)")
            .addStringOption(o => o.setName("panel").setDescription("panel ID").setRequired(true))
            .addBooleanOption(o => o.setName("delete-message").setDescription("also delete the Discord message (default: false)"))),
];


const rest = new REST({version: "10"}).setToken(process.env.DISCORD_TOKEN);


( async () => {
    try {
    console.log("started registering context-menu commands w/ discord..")

    await rest.put(
      Routes.applicationCommands(process.env.CLIENT_ID),
      { body: [...commands, dmModmail()] }
    );
    console.log('registered context-menu commands.');
    const guilds = await rest.get(Routes.userGuilds());
    for (const guild of guilds) {
      await rest.post(Routes.applicationGuildCommands(process.env.CLIENT_ID, guild.id), { body: guildModmail().toJSON() })
        .then(() => console.log(`registered /modmail in ${guild.name}`))
        .catch(err => console.error(`could not register /modmail in ${guild.name}:`, err.message));
    }
  } catch (error) {
    console.error('error registering commands:', error);
  }
}
)();

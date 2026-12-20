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
                    { name: "messages (edits and deletes)", value: "messages" },
                    { name: "members (joins, leaves, role / nickname changes)", value: "members" },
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
        .addStringOption(o => o.setName("mute").setDescription("timeout or ban duration, e.g. 1h, 1d or perm; default 1d (10 chars)").setMaxLength(10))
        .addStringOption(o => o.setName("action").setDescription("what happens to the account (default mute)").addChoices({ name: "mute", value: "mute" }, { name: "softban", value: "softban" }, { name: "kick", value: "kick" }, { name: "ban", value: "ban" })),

    new SlashCommandBuilder()
        .setName("honeypot")
        .setDescription(help.honeypot.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
        .addChannelOption(o => o.setName("channel").setDescription("the trap channel nobody should post in"))
        .addStringOption(o => o.setName("action").setDescription("action (default: softban)")
            .addChoices({ name: "softban (ban and unban, which removes their messages from the last day)", value: "softban" }, { name: "ban", value: "ban" }, { name: "mute for 1 day", value: "mute" }))
        .addBooleanOption(o => o.setName("invite").setDescription("enable / disable one-use rejoin invites via DM (softban only)"))
        .addBooleanOption(o => o.setName("off").setDescription("turn the honeypot off")),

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
        .addSubcommand(sub =>
            sub.setName("add")
               .setDescription("add a new server rule")
        )
        .addSubcommand(sub =>
            sub.setName("remove")
               .setDescription("remove a server rule by ID")
               .addStringOption(opt =>
                   opt.setName("id")
                      .setDescription("the rule ID (e.g. r1)")
                      .setAutocomplete(true)
                      .setRequired(true)
               )
        )
        .addSubcommand(sub =>
            sub.setName("list")
               .setDescription("list all rules configured for this server")
        ),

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
        .setDefaultMemberPermissions(PermissionFlagsBits.BanMembers)
        .addUserOption(o => o.setName("user").setDescription("user").setRequired(true))
        .addStringOption(o => o.setName("duration").setDescription("duration (default: permanent)").setAutocomplete(true))
        .addStringOption(o => o.setName("rule").setDescription("rule ID or custom (long-option --rule / --r)").setAutocomplete(true))
        .addStringOption(o => o.setName("reason").setDescription("ban reason (long-option --reason) (400 chars)").setMaxLength(400))
        .addBooleanOption(o => o.setName("urgent").setDescription("delete the last 7 days immediately, save nothing (long-option --urgent / -u)"))
        .addBooleanOption(o => o.setName("silent").setDescription("skip the DM (long-option --silent / -s)"))
        .addStringOption(o => o.setName("modnote").setDescription("add an extra note, (long-option --modnote / --mn)").setMaxLength(500)),

    new SlashCommandBuilder()
        .setName("purge")
        .setDescription(help.purge.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
        .addIntegerOption(o => o.setName("count").setDescription("message count (1-1000)").setMinValue(1).setMaxValue(1000).setRequired(true))
        .addUserOption(o => o.setName("user1").setDescription("user-1"))
        .addUserOption(o => o.setName("user2").setDescription("user-2"))
        .addUserOption(o => o.setName("user3").setDescription("user-3"))
        .addStringOption(o => o.setName("keyword").setDescription("filter by word or phrase (long-option --keyword / --has) (200 chars)").setMaxLength(200))
        .addBooleanOption(o => o.setName("exact").setDescription("match whole words or phrases (long-option --exact)")),

    new SlashCommandBuilder()
        .setName("obliterate")
        .setDescription(help['obliterate'].summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
        .addUserOption(o => o.setName("user").setDescription("the user whose messages to delete everywhere").setRequired(true)),

    new SlashCommandBuilder()
        .setName("kick")
        .setDescription(help.kick.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.KickMembers)
        .addUserOption(o => o.setName("user").setDescription("user").setRequired(true))
        .addStringOption(o => o.setName("rule").setDescription("rule ID or custom (long-option --rule / --r)").setAutocomplete(true))
        .addStringOption(o => o.setName("reason").setDescription("reason (400 chars)").setMaxLength(400))
        .addBooleanOption(o => o.setName("silent").setDescription("skip the DM (long-option --silent / -s)"))
        .addStringOption(o => o.setName("modnote").setDescription("add an extra note, (long-option --modnote / --mn)").setMaxLength(500)),

    new SlashCommandBuilder()
        .setName("softban")
        .setDescription(help.softban.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.BanMembers)
        .addUserOption(o => o.setName("user").setDescription("user").setRequired(true))
        .addStringOption(o => o.setName("rule").setDescription("rule ID or custom (long-option --rule / --r)").setAutocomplete(true))
        .addStringOption(o => o.setName("reason").setDescription("reason (400 chars)").setMaxLength(400))
        .addBooleanOption(o => o.setName("silent").setDescription("skip the DM (long-option --silent / -s)"))
        .addStringOption(o => o.setName("modnote").setDescription("add an extra note, (long-option --modnote / --mn)").setMaxLength(500)),

    new SlashCommandBuilder()
        .setName("mute")
        .setDescription(help.mute.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
        .addUserOption(o => o.setName("user").setDescription("user").setRequired(true))
        .addStringOption(o => o.setName("duration").setDescription("duration (default: permanent)").setAutocomplete(true))
        .addStringOption(o => o.setName("rule").setDescription("rule ID or custom (long-option --rule / --r)").setAutocomplete(true))
        .addStringOption(o => o.setName("reason").setDescription("reason (400 chars)").setMaxLength(400))
        .addBooleanOption(o => o.setName("silent").setDescription("skip the DM (long-option --silent / -s)"))
        .addStringOption(o => o.setName("modnote").setDescription("add an extra note, (long-option --modnote / --mn)").setMaxLength(500)),

    new SlashCommandBuilder()
        .setName("setnick")
        .setDescription(help.setnick.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageNicknames)
        .addUserOption(o => o.setName("user").setDescription("user").setRequired(true))
        .addStringOption(o => o.setName("nickname").setDescription("new nickname or reset (32 chars)").setMaxLength(32)),

    new SlashCommandBuilder()
        .setName("role")
        .setDescription(help.role.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles)
        .addSubcommand(sub => sub.setName("add").setDescription("give a member a role")
            .addUserOption(o => o.setName("user").setDescription("user").setRequired(true))
            .addRoleOption(o => o.setName("role").setDescription("role").setRequired(true))
            .addStringOption(o => o.setName("reason").setDescription("shown in the audit log (300 chars)").setMaxLength(300))
            .addStringOption(o => o.setName("duration").setDescription("take it away again after this long, like 1h, 7d or 2w")))
        .addSubcommand(sub => sub.setName("remove").setDescription("take a role from a member")
            .addUserOption(o => o.setName("user").setDescription("user").setRequired(true))
            .addRoleOption(o => o.setName("role").setDescription("role").setRequired(true))
            .addStringOption(o => o.setName("reason").setDescription("shown in the audit log (300 chars)").setMaxLength(300)))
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
        .addChannelOption(o => o.setName("channel").setDescription("where to send it").setRequired(true))
        .addStringOption(o => o.setName("message").setDescription("what to send (optional when a file is attached) (2000 chars)").setMaxLength(2000))
        .addAttachmentOption(o => o.setName("file").setDescription("file-1"))
        .addAttachmentOption(o => o.setName("file2").setDescription("file-2"))
        .addAttachmentOption(o => o.setName("file3").setDescription("file-3")),

    new SlashCommandBuilder()
        .setName("unban")
        .setDescription(help.unban.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.BanMembers)
        .addUserOption(o => o.setName("user").setDescription("user (ID accepted)").setRequired(true))
        .addStringOption(o => o.setName("reason").setDescription("reason (400 chars)").setMaxLength(400)),

    new SlashCommandBuilder()
        .setName("unmute")
        .setDescription(help.unmute.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
        .addUserOption(o => o.setName("user").setDescription("user").setRequired(true))
        .addStringOption(o => o.setName("reason").setDescription("reason (400 chars)").setMaxLength(400))
        .addBooleanOption(o => o.setName("silent").setDescription("skip the DM (long-option --silent / -s)"))
        .addStringOption(o => o.setName("modnote").setDescription("add an extra note, (long-option --modnote / --mn)").setMaxLength(500)),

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
               .addStringOption(o => o.setName("rule").setDescription("rule ID or custom (long-option --rule / --r)").setAutocomplete(true))
               .addStringOption(o => o.setName("duration").setDescription("duration (default: permanent)").setAutocomplete(true))
               .addStringOption(o => o.setName("reason").setDescription("reason (1000 chars)").setMaxLength(1000))
               .addBooleanOption(o => o.setName("silent").setDescription("skip the DM (long-option --silent / -s)"))
               .addStringOption(o => o.setName("modnote").setDescription("add an extra note, (long-option --modnote / --mn)").setMaxLength(500))
        )
        .addSubcommand(sub =>
            sub.setName("edit")
               .setDescription("change the recorded reason of an infraction")
               .addIntegerOption(o => o.setName("id").setDescription("infraction number").setAutocomplete(true).setRequired(true))
               .addStringOption(o => o.setName("reason").setDescription("the new reason (1000 chars)").setRequired(true).setMaxLength(1000))
        )
        .addSubcommand(sub =>
            sub.setName("void")
               .setDescription("mark an infraction as void (kept on record, not counted)")
               .addIntegerOption(o => o.setName("id").setDescription("infraction number").setAutocomplete(true).setRequired(true))
               .addStringOption(o => o.setName("reason").setDescription("why it's being voided (500 chars)").setRequired(true).setMaxLength(500))
               .addBooleanOption(o => o.setName("silent").setDescription("skip the DM (long-option --silent / -s)"))
               .addStringOption(o => o.setName("modnote").setDescription("add an extra note, (long-option --modnote / --mn)").setMaxLength(500))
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
               .addStringOption(o => o.setName("modnote").setDescription("add an extra note, (long-option --modnote / --mn)").setMaxLength(500))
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
        .setName("joingate")
        .setDescription(help.joingate.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
        .addBooleanOption(o => o.setName("enabled").setDescription("enable / disable join gate"))
        .addIntegerOption(o => o.setName("days").setDescription("minimum account age in days (1-365, default 7)").setMinValue(1).setMaxValue(365))
        .addStringOption(o => o.setName("action").setDescription("what happens to accounts that are too new").addChoices(
            { name: "kick (they can rejoin once old enough)", value: "kick" },
            { name: "mute (time them out)", value: "mute" },
            { name: "log only", value: "log" }))
        .addStringOption(o => o.setName("mute").setDescription("how long the mute lasts, like 1h or 1d"))
        .addBooleanOption(o => o.setName("noavatar").setDescription("enable / disable filtering accounts without avatars"))
        .addUserOption(o => o.setName("allow").setDescription("let this user through anyway"))
        .addUserOption(o => o.setName("unallow").setDescription("take a user off the allow list")),

    new SlashCommandBuilder()
        .setName("lockdown")
        .setDescription(help.lockdown.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
        .addSubcommand(sub => sub.setName("on").setDescription("lock every public channel")
            .addStringOption(o => o.setName("reason").setDescription("shown in the locked channels and the log (500 chars)").setMaxLength(500))
            .addBooleanOption(o => o.setName("notice").setDescription("post channel notices by default (long-option --quiet to skip)")))
        .addSubcommand(sub => sub.setName("off").setDescription("reopen every channel the lockdown closed"))
        .addSubcommand(sub => sub.setName("status").setDescription("show whether a lockdown is running")),

    new SlashCommandBuilder()
        .setName("perms")
        .setDescription(help.perms.summary)
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
        .addSubcommand(sub => sub.setName("set").setDescription("configure role permissions")
            .addChannelOption(o => o.setName("category").setDescription("the category").addChannelTypes(ChannelType.GuildCategory).setRequired(true))
            .addRoleOption(o => o.setName("role").setDescription("role").setRequired(true)))
        .addSubcommand(sub => sub.setName("clear").setDescription("remove a role's permissions from a category and every channel in it")
            .addChannelOption(o => o.setName("category").setDescription("the category").addChannelTypes(ChannelType.GuildCategory).setRequired(true))
            .addRoleOption(o => o.setName("role").setDescription("role").setRequired(true))),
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
      await rest.put(Routes.applicationGuildCommands(process.env.CLIENT_ID, guild.id), { body: [guildModmail()] })
        .then(() => console.log(`registered /modmail in ${guild.name}`))
        .catch(err => console.error(`could not register /modmail in ${guild.name}:`, err.message));
    }
  } catch (error) {
    console.error('error registering commands:', error);
  }
}
)();

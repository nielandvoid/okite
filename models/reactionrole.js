const mongoose = require('mongoose');

const entrySchema = new mongoose.Schema({
    roleId: { type: String, required: true },
    label: { type: String, default: null },
    description: { type: String, default: null },
    emoji: { type: String, default: null },
    style: { type: String, default: 'secondary' }
}, { _id: false });

const reactionRoleSchema = new mongoose.Schema({
    guildId: { type: String, required: true, index: true },
    panelId: { type: String, required: true },
    channelId: { type: String, default: null },
    messageId: { type: String, default: null },
    title: { type: String, default: null },
    body: { type: String, default: null },
    footer: { type: String, default: null },
    color: { type: Number, default: null },
    mode: { type: String, default: 'buttons' },
    multi: { type: Boolean, default: true },
    max: { type: Number, default: null },
    entries: { type: [entrySchema], default: [] }
}, { timestamps: true });

reactionRoleSchema.index({ guildId: 1, panelId: 1 }, { unique: true });

module.exports = mongoose.model('ReactionRole', reactionRoleSchema);

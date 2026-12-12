const mongoose = require('mongoose');

const departureSchema = new mongoose.Schema({
    guildId: { type: String, required: true, index: true },
    userId: { type: String, required: true },
    username: { type: String, default: null },
    globalName: { type: String, default: null },
    nickname: { type: String, default: null },
    leftAt: { type: Date, default: Date.now, expires: 30 * 24 * 3600 }
});

module.exports = mongoose.model('Departure', departureSchema);

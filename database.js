'use strict';

const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const keys = {
    infractions: ['id'], pending_bans: ['id'], bot_state: ['key'], guild_snapshots: ['guild_id'],
    message_index: ['guild_id', 'message_id'], message_cache: ['guild_id', 'message_id'],
    member_invites: ['guild_id', 'user_id'], anti_raid_waves: ['id'], anti_nuke_suspensions: ['id'],
    scheduled_messages: ['id']
};
const json = new Set(['value', 'data', 'refs', 'attachments', 'stickers', 'evidence_urls', 'user_ids', 'invite_codes', 'banned_ids', 'revoked_codes', 'slowmode_backup', 'removed_roles', 'files']);
const flags = new Set(['has_attachments', 'delete_after']);
const defaultFile = () => path.join(process.env.OKITE_DATA_DIR || path.join(__dirname, 'data'), 'okite.sqlite');

function encode(key, value) {
    if (value == null) return null;
    if (json.has(key)) return JSON.stringify(value);
    if (flags.has(key)) return Number(value);
    if (key.endsWith('_at') || key === 'deadline') {
        const suffix = String(value).match(/\.\d{3}(\d{1,3})/)?.[1] ?? '';
        return new Date(value).toISOString().replace('Z', suffix.padEnd(3, '0') + 'Z');
    }
    return value;
}

function decode(row) {
    const result = { ...row };
    for (const key of Object.keys(result)) {
        if (json.has(key)) result[key] = JSON.parse(result[key]);
        if (flags.has(key)) result[key] = Boolean(result[key]);
    }
    return result;
}

function openDatabase(file = defaultFile()) {
    if (file !== ':memory:') {
        fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
        fs.closeSync(fs.openSync(file, 'a', 0o600));
    }
    const db = new DatabaseSync(file);
    db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON;');
    db.exec(fs.readFileSync(path.join(__dirname, 'db/sqlite.sql'), 'utf8'));
    const columns = new Map(Object.keys(keys).map(table => [
        table, new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name))
    ]));
    function transaction(fn) {
        db.exec('BEGIN IMMEDIATE');
        try {
            const result = fn();
            db.exec('COMMIT');
            return result;
        } catch (err) {
            db.exec('ROLLBACK');
            throw err;
        }
    }
    return {
        db, transaction, close: () => db.close(),
        needsBaseline: () => !!db.prepare("SELECT 1 FROM migration_state WHERE name='supabase' AND completed_at IS NULL").get(),
        finishBaseline: () => db.prepare("UPDATE migration_state SET completed_at=? WHERE name='supabase' AND completed_at IS NULL").run(new Date().toISOString()),
        from(table) {
            if (!columns.has(table)) throw new Error('unknown table');
            return new Query(db, table, columns.get(table), transaction);
        }
    };
}

class Query {
    constructor(db, table, columns, transaction) {
        Object.assign(this, { db, table, columns, transaction });
        this.filters = [];
        this.values = [];
        this.operation = 'read';
    }
    col(name) {
        if (!this.columns.has(name)) throw new Error(`unknown ${this.table} column: ${name}`);
        return `"${name}"`;
    }
    select(names = '*', options = {}) {
        this.fields = names === '*' ? '*' : names.split(',').map(n => this.col(n.trim())).join(',');
        this.countOnly = options.head;
        return this;
    }
    insert(rows) { this.operation = 'insert'; this.rows = Array.isArray(rows) ? rows : [rows]; return this; }
    upsert(rows, options = {}) { this.conflict = options; return this.insert(rows); }
    update(changes) { this.operation = 'update'; this.changes = changes; return this; }
    delete() { this.operation = 'delete'; return this; }
    where(k, op, v) {
        this.filters.push(`${this.col(k)} ${op} ?`);
        this.values.push(encode(k, v));
        return this;
    }
    eq(k,v) { return this.where(k, '=', v); }
    is(k,v) { return this.where(k, 'IS', v); }
    lt(k,v) { return this.where(k, '<', v); }
    lte(k,v) { return this.where(k, '<=', v); }
    gt(k,v) { return this.where(k, '>', v); }
    gte(k,v) { return this.where(k, '>=', v); }
    like(k,v) { return this.where(k, 'LIKE', v); }
    ilike(k,v) { return this.like(k,v); }
    in(k, values) {
        this.filters.push(`${this.col(k)} IN (${values.map(() => '?').join(',')})`);
        this.values.push(...values.map(v => encode(k, v)));
        return this;
    }
    order(k, { ascending = true } = {}) { this.sort = `${this.col(k)} ${ascending ? 'ASC' : 'DESC'}`; return this; }
    limit(n) { this.size = n; return this; }
    range(start, end) { this.offset = start; return this.limit(end - start + 1); }
    single() { this.one = 'required'; return this; }
    maybeSingle() { this.one = 'optional'; return this; }
    then(resolve, reject) { return Promise.resolve(this.execute()).then(resolve, reject); }
    execute() {
        try {
            const rows = this.operation === 'insert' ? this.write() : this.run();
            if (this.countOnly) return { count: rows[0].n, data: null, error: null };
            if (this.one && (rows.length > 1 || (!rows.length && this.one === 'required'))) throw new Error('unexpected row count');
            return { data: this.one ? rows[0] ?? null : rows, error: null };
        } catch (error) {
            if ([1555, 2067].includes(error.errcode)) error.code = '23505';
            return { data: null, error };
        }
    }
    run() {
        let sql;
        const values = [];
        if (this.operation === 'read') {
            sql = `SELECT ${this.countOnly ? 'count(*) AS n' : this.fields || '*'} FROM ${this.table}`;
        } else {
            if (!this.filters.length) throw new Error('unscoped mutation');
            sql = `DELETE FROM ${this.table}`;
            if (this.operation === 'update') {
                const sets = Object.entries(this.changes).map(([k,v]) => {
                    values.push(encode(k,v));
                    return `${this.col(k)}=?`;
                });
                sql = `UPDATE ${this.table} SET ${sets.join(',')}`;
            }
        }
        if (this.filters.length) sql += ` WHERE ${this.filters.join(' AND ')}`;
        values.push(...this.values);
        if (this.sort) sql += ` ORDER BY ${this.sort}`;
        if (this.size != null) {
            sql += ' LIMIT ? OFFSET ?';
            values.push(this.size, this.offset ?? 0);
        }
        if (this.operation !== 'read' && this.fields) sql += ` RETURNING ${this.fields}`;
        return this.db.prepare(sql).all(...values).map(decode);
    }
    write() {
        const statements = new Map();
        const rows = [];
        const primary = keys[this.table];
        const save = () => {
            for (const input of this.rows) {
                const row = { ...input };
                if (primary[0] === 'id') row.id ??= randomUUID();
                const time = this.columns.has('created_at') ? 'created_at' : 'updated_at';
                row[time] ??= new Date().toISOString();
                const names = Object.keys(row).filter(k => row[k] !== undefined);
                const signature = names.join(',');
                let stmt = statements.get(signature);
                if (!stmt) {
                    const cols = names.map(n => this.col(n));
                    let sql = `INSERT INTO ${this.table} (${cols}) VALUES (${cols.map(() => '?')})`;
                    if (this.conflict) {
                        sql += ` ON CONFLICT (${primary}) DO `;
                        const updates = names.filter(k => !primary.includes(k)).map(k => `${this.col(k)}=excluded.${this.col(k)}`);
                        sql += this.conflict.ignoreDuplicates ? 'NOTHING' : `UPDATE SET ${updates}`;
                    }
                    if (this.fields) sql += ` RETURNING ${this.fields}`;
                    stmt = this.db.prepare(sql);
                    statements.set(signature, stmt);
                }
                const args = names.map(k => encode(k, row[k]));
                if (this.fields) rows.push(...stmt.all(...args).map(decode));
                else stmt.run(...args);
            }
            return rows;
        };
        return this.rows.length > 1 && !this.db.isTransaction ? this.transaction(save) : save();
    }
}

module.exports = { openDatabase, defaultFile, keys, encode };

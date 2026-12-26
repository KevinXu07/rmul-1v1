/**
 * 排行榜：只记在线匹配的对局，按能不能用自瞄分成两个榜，存在一个 SQLite 文件里。没有账号，浏览器自己生成一串随机身份码，这里只存它的哈希。
 * DATA_DIR 指定存放目录，设成 :memory: 时不落盘。目录写不了就关掉排行榜，不影响打比赛。
 */
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { cleanName } from '../shared/match.ts';
import { RANK, type Banned, type Board, type BoardRow } from '../shared/protocol.ts';

const NEED = RANK.need, START = 1000, TOP = 100;
/** 使用自瞄的榜、不使用自瞄的榜。前一个沿用分榜以前的表，那时在线匹配都能用自瞄，成绩直接算在这边 */
export const TABLES = ['players', 'players_manual'];
const DAY = 86_400_000;
export const cleanKey = (k: unknown): string => (typeof k === 'string' && /^[a-z0-9]{32}$/.test(k) ? k : '');
export const idOf = (key: string): string => (key ? createHash('sha256').update(key).digest('hex').slice(0, 16) : '');
export const dataDir = (): string => process.env.DATA_DIR || resolve(import.meta.dirname, '../data');

/** Elo。score 是甲方得分：胜 1、平 0.5、负 0。前 10 局变化大一些，好尽快到合适的位置 */
export function elo(a: number, b: number, score: number, ga: number, gb: number): [number, number] {
  const e = 1 / (1 + 10 ** ((b - a) / 400)), k = (n: number) => (n < 10 ? 40 : 20); return [k(ga) * (score - e), k(gb) * (e - score)];
}

/** 比较昵称时忽略大小写、全角半角、空格和看不见的字符 */
const flat = (name: string): string => cleanName(name).normalize('NFKC').toLowerCase().replace(/[\s\p{C}]/gu, '');
/** 没填名字的人都叫这些，不能当成违规昵称封掉 */
const DEFAULTS = new Set(['操作手', 'Operator', '红方', '蓝方', ''].map(flat));
/** 违规昵称已经在打的那一局照常计分，榜上用它代替 */
export const MASK = '***';
/** 警告刷分时不写原因，就用这一句 */
export const FARMING = '刷分，破坏公平竞争';
/** 昵称违规的在封神榜上写这个原因 */
export const MISNAMED = '昵称违规';
export const TEXT_MAX = 200;

export interface Side { id: string; name: string; /** 这局有没有用自己写的自瞄程序 */ prog: boolean }
export interface Row { id: string; name: string; rating: number; games: number; wins: number; prog: number; hidden: number; last: number }
export type Rated = { why: string } | { d: [number, number]; r: [number, number]; n: [number, number] };

/** 一个榜。两个榜各用一套表，分数和局数互不影响 */
class Ladder {
  private db: DatabaseSync; private devs = new Set<string>(); private t: string; private other: string; private g: string; private cache: { at: number; rows: Row[]; total: number } | null = null;
  constructor(db: DatabaseSync, aim: boolean) {
    this.db = db; [this.t, this.other] = aim ? TABLES : [TABLES[1], TABLES[0]]; this.g = aim ? 'games' : 'games_manual';
    db.exec(`CREATE TABLE IF NOT EXISTS ${this.t}(id TEXT PRIMARY KEY, name TEXT NOT NULL, rating REAL NOT NULL, games INTEGER NOT NULL, wins INTEGER NOT NULL, prog INTEGER NOT NULL, hidden INTEGER NOT NULL DEFAULT 0, last INTEGER NOT NULL) STRICT;
      CREATE INDEX IF NOT EXISTS by_rating${aim ? '' : '_manual'} ON ${this.t}(rating DESC);
      CREATE TABLE IF NOT EXISTS ${this.g}(at INTEGER NOT NULL, a TEXT NOT NULL, b TEXT NOT NULL, winner INTEGER NOT NULL, da REAL NOT NULL, db REAL NOT NULL) STRICT;`);
  }
  private get(id: string): Row | undefined { return this.db.prepare(`SELECT * FROM ${this.t} WHERE id=?`).get(id) as unknown as Row | undefined; }
  /** 记一局。winner -1 为平局 */
  record(p: [Side, Side], winner: 0 | 1 | -1, now = Date.now()): Rated {
    if (!p[0].id || !p[1].id) return { why: '有一方是旧版页面，这局不计分' };
    if (p[0].id === p[1].id) return { why: '两边是同一个浏览器，这局不计分' };
    const old = p.map((s) => this.get(s.id)), r = old.map((o) => o?.rating ?? START), g = old.map((o) => o?.games ?? 0);
    const d = elo(r[0], r[1], winner === -1 ? 0.5 : winner === 0 ? 1 : 0, g[0], g[1]);
    // 在另一个榜上被隐藏的人，第一次上这个榜时也隐藏
    const put = this.db.prepare(`INSERT INTO ${this.t}(id,name,rating,games,wins,prog,last,hidden) VALUES(?1,?2,?3,1,?4,?5,?6,COALESCE((SELECT hidden FROM ${this.other} WHERE id=?1),0))
      ON CONFLICT(id) DO UPDATE SET name=excluded.name, rating=excluded.rating, games=games+1, wins=wins+excluded.wins, prog=excluded.prog, last=excluded.last`);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const i of [0, 1]) put.run(p[i].id, p[i].name, r[i] + d[i], winner === i ? 1 : 0, p[i].prog ? 1 : 0, now);
      this.db.prepare(`INSERT INTO ${this.g} VALUES(?,?,?,?,?,?)`).run(now, p[0].id, p[1].id, winner, d[0], d[1]); this.db.exec('COMMIT');
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
    this.cache = null; const n: [number, number] = [g[0] + 1, g[1] + 1], after = [r[0] + d[0], r[1] + d[1]].map(Math.round) as [number, number];
    return { r: after, d: [after[0] - Math.round(r[0]), after[1] - Math.round(r[1])], n };
  }
  /** 前 100 名，加上查询者自己的名次。榜单缓存 3 秒 */
  board(key: string, now = Date.now()): Board {
    const since = now - RANK.days * DAY, on = 'games>=? AND hidden=0 AND last>?';
    if (!this.cache || Math.abs(now - this.cache.at) > 3000) {
      this.devs = new Set((this.db.prepare('SELECT id FROM devs').all() as { id: string }[]).map((r) => r.id));
      this.cache = { at: now, rows: this.db.prepare(`SELECT * FROM ${this.t} WHERE ${on} ORDER BY rating DESC, last DESC LIMIT ?`).all(NEED, since, TOP) as unknown as Row[], total: (this.db.prepare(`SELECT count(*) n FROM ${this.t} WHERE ${on}`).get(NEED, since) as { n: number }).n };
    }
    const id = idOf(key), show = (q: Row, rank: number): BoardRow => ({ rank, name: q.name, rating: Math.round(q.rating), games: q.games, wins: q.wins, prog: !!q.prog, ...(this.devs.has(q.id) ? { dev: true } : {}) });
    const top = this.cache.rows.map((q, i): BoardRow => (q.id === id ? { ...show(q, i + 1), me: true } : show(q, i + 1))); let me = top.find((q) => q.me) ?? null;
    if (!me && id) {
      const q = this.get(id); if (q?.games) { const listed = q.games >= NEED && !q.hidden && q.last > since; me = { ...show(q, listed ? (this.db.prepare(`SELECT count(*) n FROM ${this.t} WHERE ${on} AND rating>?`).get(NEED, since, q.rating) as { n: number }).n + 1 : 0), me: true }; }
    }
    return { total: this.cache.total, top, me };
  }
}
/** 这条警告的主人现在还藏着。两个榜一起隐藏，看哪个都行 */
const HIDDEN = `(${TABLES.map((t) => `EXISTS(SELECT 1 FROM ${t} WHERE id=warns.id AND hidden=1)`).join(' OR ')})`;
export class Ranks {
  readonly db: DatabaseSync; private aim: Ladder; private manual: Ladder; private walls: { at: number; list: Banned[] } | null = null;
  constructor(dir: string) {
    if (dir !== ':memory:') mkdirSync(dir, { recursive: true });
    this.db = new DatabaseSync(dir === ':memory:' ? dir : join(dir, 'ranks.db'));
    this.db.exec('PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA temp_store=MEMORY;');
    // 名字后面标“开发者”的人
    this.db.exec('CREATE TABLE IF NOT EXISTS devs(id TEXT PRIMARY KEY) STRICT;');
    this.aim = new Ladder(this.db, true); this.manual = new Ladder(this.db, false);
    // 每次警告一行；old 是当时的成绩，撤销时用。text 为空是昵称违规，flat 是被禁的昵称；不为空是带内容的警告，flat 留空，seen 表示本人看过了
    this.db.exec("CREATE TABLE IF NOT EXISTS warns(at INTEGER NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, flat TEXT NOT NULL, old TEXT NOT NULL, text TEXT NOT NULL DEFAULT '', seen INTEGER NOT NULL DEFAULT 0) STRICT; CREATE INDEX IF NOT EXISTS warns_flat ON warns(flat);");
    // 以前的表没有后两列。服务器和管理命令可能同时在补，撞上了就当补好了
    const cols = (this.db.prepare('PRAGMA table_info(warns)').all() as { name: string }[]).map((c) => c.name);
    for (const [c, type] of [['text', "TEXT NOT NULL DEFAULT ''"], ['seen', 'INTEGER NOT NULL DEFAULT 0']]) if (!cols.includes(c)) try { this.db.exec(`ALTER TABLE warns ADD COLUMN ${c} ${type}`); } catch (e) { if (!/duplicate column/i.test((e as Error).message)) throw e; }
  }
  /** 能用自瞄的榜，或者不能用自瞄的榜 */
  of(aim: boolean): Ladder { return aim ? this.aim : this.manual; }
  /** 这个人在两个榜上的记录，没有就是 undefined */
  rows(id: string): (Row | undefined)[] { return TABLES.map((t) => this.db.prepare(`SELECT * FROM ${t} WHERE id=?`).get(id) as unknown as Row | undefined); }
  /** 一共警告过他几次，两种都算 */
  warns(id: string): number { return (this.db.prepare('SELECT count(*) n FROM warns WHERE id=?').get(id) as { n: number }).n; }
  /** 他有没有因为昵称违规被警告过 */
  misnamed(id: string): boolean { return !!this.db.prepare("SELECT 1 FROM warns WHERE id=? AND text='' LIMIT 1").get(id); }
  private atomic(f: () => void): void { this.db.exec('BEGIN IMMEDIATE'); try { f(); this.db.exec('COMMIT'); } catch (e) { this.db.exec('ROLLBACK'); throw e; } }
  /** 昵称违规：两个榜的成绩清零，记一次警告，这个昵称不能再拿来匹配。对手以前赢到的分不动。返回这是第几次警告 */
  clear(id: string, name: string, now = Date.now()): number {
    this.atomic(() => {
      this.db.prepare('INSERT INTO warns(at,id,name,flat,old) VALUES(?,?,?,?,?)').run(now, id, name, flat(name), JSON.stringify(this.rows(id)));
      for (const t of TABLES) this.db.prepare(`UPDATE ${t} SET rating=?, games=0, wins=0, prog=0 WHERE id=?`).run(START, id);
    }); return this.warns(id);
  }
  /** 带内容的警告，比如刷分：从两个榜上隐藏，成绩和昵称不动。返回这是第几次警告 */
  warn(id: string, text = FARMING, now = Date.now()): number {
    this.atomic(() => { const old = this.rows(id); this.db.prepare("INSERT INTO warns(at,id,name,flat,old,text) VALUES(?,?,?,'',?,?)").run(now, id, old.find(Boolean)?.name ?? '', JSON.stringify(old), text); this.hide(id, true); }); return this.warns(id);
  }
  /** 最近一条带内容的警告，恢复显示以后就不再给他看 */
  notice(id: string): { text: string; seen: boolean } | undefined {
    const w = this.db.prepare(`SELECT text, seen FROM warns WHERE id=? AND text<>'' AND ${HIDDEN} ORDER BY at DESC, rowid DESC LIMIT 1`).get(id) as { text: string; seen: number } | undefined; return w && { text: w.text, seen: !!w.seen };
  }
  /** 封神榜：被警告隐藏的和昵称违规的，每人一行，最近的在前，违规的昵称不写出来。恢复显示、撤销警告以后就不在上面。缓存 3 秒 */
  wall(now = Date.now()): Banned[] {
    if (this.walls && Math.abs(now - this.walls.at) <= 3000) return this.walls.list; const by = new Map<string, Banned>();
    for (const w of this.db.prepare(`SELECT at, id, name, text FROM warns WHERE text='' OR ${HIDDEN} ORDER BY at DESC, rowid DESC`).all() as { at: number; id: string; name: string; text: string }[]) {
      const b = by.get(w.id) ?? { id: w.id, name: this.banned(w.name) ? MASK : w.name, at: w.at, why: [] }, named = b.why.includes(MISNAMED); by.set(w.id, b);
      if (w.text ? b.why.length === +named : !named) b.why.push(w.text || MISNAMED); // 刷分之类的只写最近一条，昵称违规只写一次
    } this.walls = { at: now, list: [...by.values()].slice(0, TOP) }; return this.walls.list;
  }
  saw(id: string): void { this.db.prepare("UPDATE warns SET seen=1 WHERE id=? AND text<>''").run(id); }
  /** 撤销最近一次警告：昵称违规的还他成绩，清空后又打过的那个榜保留新成绩；带内容的恢复显示，除非警告以前就藏着。没有警告过返回 null */
  undo(id: string): { name: string; text: string; back: number; kept: number; shown: boolean } | null {
    const w = this.db.prepare('SELECT rowid, name, old, text FROM warns WHERE id=? ORDER BY at DESC, rowid DESC LIMIT 1').get(id) as { rowid: number; name: string; old: string; text: string } | undefined; if (!w) return null; const cur = this.rows(id), old = JSON.parse(w.old) as (Row | null)[], shown = !!w.text && old.some((o) => o && !o.hidden); let back = 0, kept = 0;
    this.atomic(() => {
      if (shown) this.hide(id, false); if (!w.text) old.forEach((o, i) => { if (!o?.games) return; if (cur[i]?.games) { kept++; return; } this.db.prepare(`UPDATE ${TABLES[i]} SET rating=?, games=?, wins=?, prog=?, last=? WHERE id=?`).run(o.rating, o.games, o.wins, o.prog, o.last, id); back++; });
      this.db.prepare('DELETE FROM warns WHERE rowid=?').run(w.rowid);
    }); return { name: w.name, text: w.text, back, kept, shown };
  }
  /** 这个昵称有没有被判过违规，换谁来用都一样 */
  banned(name: string): boolean { const f = flat(name); return !DEFAULTS.has(f) && !!this.db.prepare('SELECT 1 FROM warns WHERE flat=? LIMIT 1').get(f); }
  /** 还没看到效果的昵称警告：警告之后没再打过计分的对局，就返回当时的昵称 */
  warning(id: string): string | undefined { return (this.db.prepare(`SELECT name FROM warns w WHERE id=? AND text='' AND ${TABLES.map((t) => `NOT EXISTS(SELECT 1 FROM ${t} WHERE id=w.id AND last>w.at)`).join(' AND ')} ORDER BY at DESC LIMIT 1`).get(id) as { name: string } | undefined)?.name; }
  isDev(id: string): boolean { return !!this.db.prepare('SELECT 1 FROM devs WHERE id=?').get(id); }
  setDev(id: string, on: boolean): void { this.db.prepare(on ? 'INSERT OR IGNORE INTO devs VALUES(?)' : 'DELETE FROM devs WHERE id=?').run(id); }
  /** 两个榜一起隐藏或恢复，返回改了几条 */
  hide(id: string, on: boolean): number { return TABLES.reduce((n, t) => n + Number(this.db.prepare(`UPDATE ${t} SET hidden=? WHERE id=?`).run(on ? 1 : 0, id).changes), 0); }
}
export function openRanks(): Ranks | null {
  try { return new Ranks(dataDir()); } catch (e) { console.error(`排行榜没有启用，打不开数据目录 ${dataDir()}：${(e as Error).message}`); return null; }
}

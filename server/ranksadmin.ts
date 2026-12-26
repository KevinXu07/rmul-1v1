/**
 * 排行榜管理，服务器开着也能用，几秒后生效：
 *   node server/ranksadmin.ts list                    看两个榜的前 100 名和他们的编号
 *   node server/ranksadmin.ts find <文字>             找昵称里带这几个字的人，没上榜的也找得到
 *   node server/ranksadmin.ts warn <编号或昵称> [原因]  刷分等行为：把原因发给他，从两个榜上隐藏，并公布在封神榜上。不写原因就用默认的
 *   node server/ranksadmin.ts clear <编号或昵称>      昵称违规：警告并清空他两个榜的成绩，列入封神榜，这个昵称不能再拿来匹配
 *   node server/ranksadmin.ts undo <编号>             撤销最近一次警告，隐藏的恢复显示，清空的成绩还给他
 *   node server/ranksadmin.ts warns                   看警告记录，写了什么、本人看过没有
 *   node server/ranksadmin.ts hide <编号>             只从榜上隐藏，不清成绩，不警告他，也不上封神榜
 *   node server/ranksadmin.ts show <编号>             恢复显示，从封神榜上拿掉，警告也不再提示他
 *   node server/ranksadmin.ts dev <编号>              在他名字后面标“开发者”，编号在他自己的“排行”页最下面
 *   node server/ranksadmin.ts undev <编号>            去掉“开发者”
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { dataDir, FARMING, Ranks, TABLES, TEXT_MAX, type Row } from './ranks.ts';

const [cmd, id, name] = process.argv.slice(2), file = join(dataDir(), 'ranks.db'), BOARDS = ['使用自瞄', '不使用自瞄'], time = (t: number) => new Date(Number(t)).toLocaleString('zh-CN');
if (!existsSync(file)) { console.error(`没有找到 ${file}，还没人打过计分的对局，或者 DATA_DIR 不对`); process.exit(1); }
const ranks = new Ranks(dataDir()), { db } = ranks, fail = (s: string): void => { console.error(s); process.exitCode = 1; };
const table = (where: string, ...a: string[]): void => TABLES.forEach((t, i) => {
  const L = db.prepare(`SELECT * FROM ${t} WHERE games>0 ${where} ORDER BY rating DESC LIMIT 100`).all(...a) as unknown as Row[]; console.log(`${i ? '\n' : ''}${BOARDS[i]}${L.length ? '' : '：没有'}`);
  if (L.length) console.table(L.map((r) => ({ 编号: r.id, 昵称: r.name, 等级分: Math.round(r.rating), 局数: r.games, 胜: r.wins, 自接自瞄: r.prog ? '是' : '', 已隐藏: r.hidden ? '是' : '', 开发者: ranks.isDev(r.id) ? '是' : '', 警告次数: ranks.warns(r.id) || '', 最近: time(r.last) })));
});
/** 编号或昵称对应到一个人，找不到或者重名时说清楚，返回空 */
function pick(who: string): string {
  if (ranks.rows(who).some(Boolean)) return who; const ids = [...new Set(TABLES.flatMap((t) => (db.prepare(`SELECT id FROM ${t} WHERE name=?`).all(who) as { id: string }[]).map((r) => r.id)))]; if (ids.length === 1) return ids[0];
  fail(ids.length ? `有 ${ids.length} 个人叫“${who}”，改用编号，一个一个处理：\n${ids.map((x) => `  ${x}`).join('\n')}` : '没有这个编号或昵称，先用 list 或 find 查'); return '';
}
/** 警告、隐藏、上封神榜。原因没加引号被拆开的，用空格接回去 */
function warn(who: string, words: string[]): void {
  const text = words.join(' ').replace(/[\s\p{Cc}]+/gu, ' ').trim(); if ([...text].length > TEXT_MAX) return fail(`原因最多 ${TEXT_MAX} 个字，现在有 ${[...text].length} 个`);
  const id = pick(who); if (!id) return; const names = [...new Set(ranks.rows(id).flatMap((r) => (r ? [`“${r.name}”`] : [])))].join('、'), n = ranks.warn(id, text || FARMING);
  console.log(`已警告${names}，从两个榜上隐藏，并列入封神榜，几秒后生效。这是对他的第 ${n} 次警告。\n原因：${text || FARMING}\n所有人都能在封神榜上看到，他下次点匹配时还会弹出来。弄错了就运行：undo ${id}`);
}
/** 两个榜上的昵称可能不一样，要说清楚是哪个违规 */
function clear(who: string, said?: string): void {
  const id = pick(who); if (!id) return; const bad = id === who ? said : who, rows = ranks.rows(id), names = [...new Set(rows.flatMap((r) => (r ? [r.name] : [])))]; if (!bad && names.length > 1) return fail(`他在两个榜上的昵称不一样：${names.map((n) => `“${n}”`).join('、')}。在编号后面写上违规的那个：clear ${id} 昵称`);
  if (bad && !names.includes(bad)) return fail(`他没有用过“${bad}”这个昵称，现在是：${names.map((n) => `“${n}”`).join('、')}`);
  const was = rows.flatMap((r, i) => (r?.games ? [`${BOARDS[i]} ${Math.round(r.rating)} 分、${r.games} 局`] : [])), n = ranks.clear(id, bad ?? names[0]);
  console.log(`已清空“${bad ?? names[0]}”的成绩（${was.join('；') || '本来就没有成绩'}），这是对他的第 ${n} 次警告。`); console.log(ranks.banned(bad ?? names[0]) ? '他已列入封神榜，昵称显示成 ***。这个昵称不能再拿来匹配，他下次匹配时会看到警告。' : '这是没填名字时的默认昵称，不会禁用。'); console.log(`清错了就运行：undo ${id}`);
}
if (cmd === 'list') table('');
else if (cmd === 'find' && id) table("AND instr(lower(name), lower(?))>0", id);
else if (cmd === 'warn' && id) warn(id, process.argv.slice(4));
else if (cmd === 'clear' && id) clear(id, name);
else if (cmd === 'undo' && id) { const u = ranks.undo(id); if (!u) fail('这个编号没有警告记录'); else if (u.text) console.log(`已撤销对“${u.name}”的警告，${u.shown ? '几秒后恢复显示' : '他在这次警告以前就被隐藏，仍然不显示，要恢复就用 show'}`); else console.log(`已撤销对“${u.name}”的警告${u.back ? '，成绩已恢复' : ''}${u.kept ? `。他清空后又打过，有 ${u.kept} 个榜保留现在的成绩` : ''}`); }
else if (cmd === 'warns') { const L = db.prepare('SELECT at, id, name, text, seen FROM warns ORDER BY at DESC, rowid DESC LIMIT 100').all() as { at: number; id: string; name: string; text: string; seen: number }[]; if (L.length) console.table(L.map((w) => ({ 时间: time(w.at), 编号: w.id, 昵称: w.name, 警告: w.text || '昵称违规，清空成绩', 本人看过: w.text ? (w.seen ? '是' : '还没有') : '' }))); else console.log('还没有警告过谁'); }
else if ((cmd === 'hide' || cmd === 'show') && id) { if (ranks.hide(id, cmd === 'hide')) console.log(cmd === 'hide' ? '已隐藏，几秒后生效' : '已恢复显示，几秒后生效'); else fail('没有这个编号'); }
else if ((cmd === 'dev' || cmd === 'undev') && id) {
  if (!/^[0-9a-f]{16}$/.test(id)) fail('编号是 16 位数字和小写字母，在自己的“排行”页最下面复制'); else if (cmd === 'undev' && !ranks.isDev(id)) fail('这个编号没有标成开发者');
  else { ranks.setDev(id, cmd === 'dev'); console.log(cmd === 'dev' ? '已标成开发者。排行榜几秒后显示，对战从下次进房间开始显示' : '已去掉开发者标记'); }
} else fail('用法：list | find <文字> | warn <编号或昵称> [原因] | clear <编号或昵称> | undo <编号> | warns | hide <编号> | show <编号> | dev <编号> | undev <编号>');
db.close(); // 不关会留下自己名下的临时文件，用 sudo 运行时会让服务器写不了

/**
 * 服务器参数（cvar）。名字和含义照 CS 1.6：Owner 在 server.cfg、管理界面的 Configure 页、Console 页里改的是同一张表。
 * live 为 false 的是原版建服对话框里有、本游戏还没有对应功能的项：能存能读，但不起作用，界面上标成灰的。
 * 这个文件不碰网络和房间，测试直接用。
 */
export type CvarKind = 'text' | 'password' | 'number' | 'bool' | 'choice';
export interface CvarDef {
  name: string;
  /** 默认值（都存成字符串，和 cfg 文件里一样） */
  def: string;
  /** 管理界面上的名字，照原版建服对话框（settings.scr）的说法 */
  label: string;
  group: 'server' | 'game' | 'bots';
  kind: CvarKind;
  min?: number;
  max?: number;
  choices?: [value: string, label: string][];
  /** 这一项现在起不起作用 */
  live: boolean;
  /** 补充说明（和原版不一样的地方、什么时候生效） */
  note?: string;
}

export const CVARS: CvarDef[] = [
  { name: 'hostname', def: '猴岛行动服务器', label: '房间名称', group: 'server', kind: 'text', live: true, note: '玩家在大厅的房间列表里、进服以后看到的名字' },
  { name: 'sv_game', def: '猴岛行动', label: '游戏名称', group: 'server', kind: 'text', live: true, note: '本游戏自己的项：你这个房间开的是什么游戏，显示在大厅的房间列表里' },
  { name: 'sv_checkupdate', def: '1', label: '检查新版本', group: 'server', kind: 'bool', live: true, note: '本游戏自己的项：启动时和之后每 6 小时问一次有没有新版本的服务器程序，有就在这里提醒。只提醒，不会自己更新' },
  { name: 'sv_listed', def: '1', label: '在大厅里公开', group: 'server', kind: 'bool', live: true, note: '本游戏自己的项：选了「互联网（打洞）」时，把这个房间列在大厅里，谁都能看到、点进来。关掉以后只有拿到你发的网址的人能进' },
  { name: 'maxplayers', def: '10', label: '最大玩家数', group: 'server', kind: 'number', min: 1, max: 12, live: true, note: '一个服务器最多 12 人（每队 6 人）' },
  { name: 'sv_password', def: '', label: '服务器密码', group: 'server', kind: 'password', live: true, note: '留空就是不设密码' },
  { name: 'rcon_password', def: '', label: 'RCON 密码', group: 'server', kind: 'password', live: true, note: '设了以后，玩家在游戏的控制台里敲 rcon_password 密码，再敲 rcon 指令，就能远程管理；留空是不开。连着输错 5 次要等 10 分钟' },
  { name: 'sv_gamemode', def: 'deathmatch', label: '游戏模式', group: 'server', kind: 'choice', choices: [['deathmatch', '团队死斗'], ['demolition', '爆破']], live: true, note: '本游戏自己的项（原版由地图决定模式）；改了会像换地图一样让所有人重新进服' },
  { name: 'sv_lan', def: '1', label: '只在局域网', group: 'server', kind: 'bool', live: true, note: '关掉（互联网）时要填公网 IP；启动服务器时生效' },
  { name: 'sv_timeout', def: '15', label: '掉线判定（秒）', group: 'server', kind: 'number', min: 5, max: 120, live: true, note: '这么久没有收到任何消息就算掉线（原版默认 60）' },

  { name: 'mp_timelimit', def: '0', label: '地图时间限制（分钟）', group: 'game', kind: 'number', min: 0, max: 600, live: true, note: '有人在线的时间累计到这么多分钟，就宣布比分、重新开一场；0 是不限' },
  { name: 'mp_winlimit', def: '3', label: '胜利回合数', group: 'game', kind: 'number', min: 1, max: 30, live: true, note: '爆破模式先赢这么多回合的一队赢得比赛，然后自动再开一场' },
  { name: 'mp_maxrounds', def: '0', label: '最大回合数', group: 'game', kind: 'number', min: 0, max: 100, live: true, note: '爆破模式一场最多打这么多回合，打满了比分高的一队赢；0 是不限' },
  { name: 'mp_roundtime', def: '2', label: '每回合时间（分钟）', group: 'game', kind: 'number', min: 1, max: 9, live: true, note: '下一回合起生效' },
  { name: 'mp_freezetime', def: '0', label: '冻结时间（秒）', group: 'game', kind: 'number', min: 0, max: 60, live: true, note: '爆破模式每回合开始时所有人定在原地这么多秒，可以买东西、转视角' },
  { name: 'mp_buytime', def: '0.33', label: '购买时间（分钟）', group: 'game', kind: 'number', min: 0.1, max: 1.5, live: true, note: '0.33 分钟是 20 秒' },
  { name: 'mp_startmoney', def: '800', label: '起始金钱', group: 'game', kind: 'number', min: 800, max: 16000, live: true, note: '新进服的人和新的一场比赛生效' },
  { name: 'mp_c4timer', def: '40', label: 'C4 爆炸倒计时（秒）', group: 'game', kind: 'number', min: 10, max: 90, live: true },
  { name: 'mp_footsteps', def: '1', label: '脚步声', group: 'game', kind: 'bool', live: true, note: '关掉以后所有人都没有脚步声' },
  { name: 'mp_forcecamera', def: '0', label: '死亡视角类型', group: 'game', kind: 'choice', choices: [['0', '可以看所有人'], ['1', '只看队友'], ['2', '只看第一人称']], live: true, note: '死后观战的限制；本游戏的观战本来就只看队友，所以 0 和 1 一样，2 是只能用队友的眼睛看' },
  { name: 'mp_fadetoblack', def: '0', label: '阵亡后黑屏', group: 'game', kind: 'bool', live: true, note: '死后画面变黑，直到复活 / 下一回合（不能观战）' },
  { name: 'mp_friendlyfire', def: '0', label: '友军伤害', group: 'game', kind: 'bool', live: true, note: '打开以后能打伤队友，伤害按原版算 35%；杀了队友扣一个击杀、罚 $3300' },
  { name: 'mp_tkpunish', def: '0', label: '惩罚杀队友的人', group: 'game', kind: 'bool', live: true, note: '要先开友军伤害。杀了队友的人：爆破模式在下一回合开始时被处决，团队死斗当场处决' },
  { name: 'mp_autokick', def: '0', label: '踢出挂机和杀队友的人', group: 'game', kind: 'bool', live: true, note: '踢出连着 3 分钟没有任何操作的活人，和一场里杀了 3 个队友的人' },
  { name: 'mp_hostagepenalty', def: '0', label: '伤害人质的惩罚', group: 'game', kind: 'number', min: 0, max: 20, live: false, note: '联机现在没有人质模式，这一项用不上' },
  { name: 'mp_flashlight', def: '1', label: '允许手电筒', group: 'game', kind: 'bool', live: true },
  { name: 'decalfrequency', def: '30', label: '喷漆间隔（秒）', group: 'game', kind: 'number', min: 0, max: 600, live: true },

  { name: 'bot_quota', def: '0', label: '机器人补位人数', group: 'bots', kind: 'number', min: 0, max: 12, live: true, note: '真人加机器人一共凑够这么多人（两队平分），真人进来顶掉机器人；0 是不要机器人' },
  { name: 'bot_difficulty', def: '1', label: '机器人难度', group: 'bots', kind: 'choice', choices: [['0', '简单'], ['1', '普通'], ['2', '困难'], ['3', '专家']], live: true, note: '只改机器人的反应快慢和准头；普通就是原来的样子' },
];
const BY_NAME = new Map(CVARS.map(def => [def.name, def]));

export interface SetResult { ok: boolean; value: string; error?: string }

export class Cvars {
  private values = new Map<string, string>(CVARS.map(def => [def.name, def.def]));
  /** 某一项改了以后调用（名字、新值） */
  onChange: (name: string, value: string) => void = () => {};

  has(name: string): boolean { return BY_NAME.has(name); }
  def(name: string): CvarDef | undefined { return BY_NAME.get(name); }
  get(name: string): string { return this.values.get(name) ?? ''; }
  num(name: string): number { const value = Number(this.get(name)); return Number.isFinite(value) ? value : Number(BY_NAME.get(name)?.def ?? 0); }
  bool(name: string): boolean { return this.num(name) !== 0; }
  all(): Record<string, string> { return Object.fromEntries(this.values); }

  /** 改一项。数值收进范围，选项不认识的拒绝。值没变也算成功（不触发 onChange）。 */
  set(name: string, raw: string): SetResult {
    const def = BY_NAME.get(name);
    if (!def) return { ok: false, value: '', error: 'Unknown command: ' + name };
    let value = String(raw ?? '').replace(/[\u0000-\u001f]/g, '').trim();
    if (def.kind === 'number' || def.kind === 'bool') {
      const n = Number(value);
      if (value === '' || !Number.isFinite(n)) return { ok: false, value: this.get(name), error: '"' + name + '" 要填数字' };
      value = String(def.kind === 'bool' ? (n ? 1 : 0) : Math.max(def.min ?? -Infinity, Math.min(def.max ?? Infinity, n)));
    } else if (def.kind === 'choice') {
      if (!def.choices!.some(([choice]) => choice === value)) return { ok: false, value: this.get(name), error: '"' + name + '" 只能是 ' + def.choices!.map(([choice]) => choice).join(' / ') };
    } else value = value.slice(0, def.name === 'hostname' ? 64 : 32);
    if (value !== this.get(name)) { this.values.set(name, value); this.onChange(name, value); }
    return { ok: true, value };
  }
}

/** 把一行指令拆成词：空白分隔，双引号里的算一个词（和原版的 cfg 写法一样）；// 后面是注释 */
export function tokenize(line: string): string[] {
  const out: string[] = [];
  let i = 0;
  const text = String(line ?? '');
  while (i < text.length) {
    const ch = text[i];
    if (ch === ' ' || ch === '\t' || ch === '\r') { i++; continue; }
    if (ch === '/' && text[i + 1] === '/') break;
    if (ch === '"') { const end = text.indexOf('"', i + 1); out.push(text.slice(i + 1, end < 0 ? text.length : end)); i = end < 0 ? text.length : end + 1; continue; }
    let j = i;
    while (j < text.length && !' \t\r"'.includes(text[j]) && !(text[j] === '/' && text[j + 1] === '/')) j++;
    out.push(text.slice(i, j)); i = j;
  }
  return out;
}

const quote = (value: string): string => /^-?\d+(\.\d+)?$/.test(value) ? value : '"' + value.replace(/"/g, "'") + '"';

/**
 * 把参数表写回 cfg 文本：文件里已经有的行原地改值（注释和别的指令原样留着），文件里没有、又和默认值不一样的补在最后。
 */
export function mergeCfg(text: string, values: Record<string, string>): string {
  const seen = new Set<string>();
  const lines = String(text ?? '').split(/\r?\n/).map(line => {
    const [name] = tokenize(line);
    if (!name || !BY_NAME.has(name) || !(name in values) || seen.has(name)) return line;
    seen.add(name);
    const comment = /\s\/\/.*$/.exec(line)?.[0] ?? '';
    return name + ' ' + quote(values[name]) + comment;
  });
  while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
  for (const def of CVARS) if (!seen.has(def.name) && def.name in values && values[def.name] !== def.def) lines.push(def.name + ' ' + quote(values[def.name]));
  return lines.join('\n') + '\n';
}

/** 第一次运行时写出来的 server.cfg */
export function defaultCfg(): string {
  const group = (id: CvarDef['group']): string => CVARS.filter(def => def.group === id).map(def => (def.name + ' ' + quote(def.def)).padEnd(34) + '// ' + def.label + (def.live ? '' : '（本游戏还不起作用）')).join('\n');
  return '// 服务器配置。参数名照经典射击游戏的习惯；在管理界面里改的会自动写回这个文件。\n// 每次启动服务器时执行一遍。\n\n' + group('server') + '\n\n' + group('game') + '\n\n' + group('bots') + '\n';
}

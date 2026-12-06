/**
 * 对局规则里可以由服务器改的那几个数（建服选项，对应 CS 1.6 的 mp_roundtime、mp_buytime、mp_startmoney、mp_c4timer、mp_winlimit）。
 * 默认值就是原来写死在代码里的数，单机不改它们，行为和以前一样。
 * 联网时服务器按 server.cfg 设好，进服时随 welcome 发给客户端（客户端的购买菜单要按同样的购买时间估算能不能买）。
 * 一个进程只跑一个服，所以直接放在模块里，不挂在 Simulation 上。
 */
export interface Rules {
  /** 爆破模式一回合多少秒（mp_roundtime，原版以分钟计） */
  roundSeconds: number;
  /** 开局 / 复活后多少秒内可以买东西（mp_buytime，原版以分钟计） */
  buySeconds: number;
  /** 起始金钱（mp_startmoney） */
  startMoney: number;
  /** C4 安放后多少秒爆炸（mp_c4timer） */
  c4Seconds: number;
  /** 先赢几回合的一队赢得比赛（mp_winlimit） */
  winLimit: number;
  /** 回合开始时所有人定在原地多少秒，可以买东西、转视角，不能走、不能开枪（mp_freezetime）。只对回合制的模式起作用 */
  freezeSeconds: number;
  /** 友军伤害：1 是能打伤队友（伤害按原版算 35%），0 是打不伤（mp_friendlyfire） */
  friendlyFire: number;
  /** 一场比赛最多打几回合，打满了比分高的一队赢；0 是不限（mp_maxrounds） */
  maxRounds: number;
  /** 杀了队友的人受罚：回合制在下一回合开始时被处决，能复活的模式当场处决（mp_tkpunish） */
  tkPunish: number;
  /** 机器人难度：0 简单、1 普通、2 困难、3 专家（bot_difficulty）。只改反应快慢和打得准不准 */
  botSkill: number;
  /** 脚步声：0 是所有人都没有脚步声（mp_footsteps） */
  footsteps: number;
  /** 死后能看谁：0 随便看，1 只能看队友，2 只能用队友的第一人称视角看（mp_forcecamera） */
  forceCamera: number;
  /** 死后画面变黑，直到下一回合 / 复活（mp_fadetoblack） */
  fadeToBlack: number;
}
export const DEFAULT_RULES: Readonly<Rules> = { roundSeconds: 120, buySeconds: 20, startMoney: 800, c4Seconds: 40, winLimit: 3, freezeSeconds: 0, friendlyFire: 0, maxRounds: 0, tkPunish: 0, botSkill: 1, footsteps: 1, forceCamera: 0, fadeToBlack: 0 };
export const RULES: Rules = { ...DEFAULT_RULES };

const LIMITS: Record<keyof Rules, [number, number]> = { roundSeconds: [60, 540], buySeconds: [5, 90], startMoney: [800, 16000], c4Seconds: [10, 90], winLimit: [1, 30], freezeSeconds: [0, 60], friendlyFire: [0, 1], maxRounds: [0, 100], tkPunish: [0, 1], botSkill: [0, 3], footsteps: [0, 1], forceCamera: [0, 2], fadeToBlack: [0, 1] };
/** 这几项只能是整数 */
const WHOLE = new Set<keyof Rules>(['winLimit', 'startMoney', 'friendlyFire', 'maxRounds', 'tkPunish', 'botSkill', 'footsteps', 'forceCamera', 'fadeToBlack']);

/** 改规则。超出范围的数收回范围里（范围照原版：回合 1～9 分钟、C4 10～90 秒、金钱 800～16000）；不是数的忽略。 */
export function setRules(patch: Partial<Rules>): Rules {
  for (const key of Object.keys(LIMITS) as (keyof Rules)[]) {
    const value = Number(patch[key]);
    if (patch[key] === undefined || !Number.isFinite(value)) continue;
    const [low, high] = LIMITS[key];
    RULES[key] = Math.max(low, Math.min(high, WHOLE.has(key) ? Math.round(value) : value));
  }
  return RULES;
}
export function resetRules(): void { Object.assign(RULES, DEFAULT_RULES); }

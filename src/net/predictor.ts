/**
 * 自己移动的预测和校正（联网时用）。
 *
 * 不做预测的话，按下 W 要等「发给服务器 → 服务器算 → 发回来 → 插值」才看到自己动，本机上也有 0.1 秒以上的拖。
 * 做法和 CS 一样：
 *  - 每 1/60 秒一条带编号的操作。发给服务器的同时，先在本机用同一份移动代码（Simulation.predictMove）走一步，画面马上跟着动；
 *  - 服务器每个快照都说「你的第 N 条操作我用完了，用完之后你在这里」。本机翻出当时自己算的第 N 条之后的位置来对：
 *    对得上（差不到两厘米）就什么都不做；对不上（撞到别人、丢了包、复活）就以服务器的为准，把第 N 条之后的操作重新走一遍；
 *  - 重走之后的位置和画面上正显示的位置之间的差，不是一下子跳过去，而是记成一个偏移慢慢收掉；差得太远（复活、传送）才直接到位。
 *
 * 这里只预测移动（走、跑、蹲、跳、爬梯子、撞墙）。开枪、换枪、掉血仍然以服务器为准；别人挤到自己也是服务器算了以后校正过来。
 * 这个文件不碰浏览器的东西，测试里可以直接和 server/room.ts 对着跑（tests/netPrediction.test.ts）。
 */
import type { Simulation } from '../game/simulation';
import type { Actor, WeaponKind } from '../game/types';
import { CMD, TICK_RATE, cmdInput, type Cmd, type MoveState } from '../../server/protocol';

const STEP = 1 / TICK_RATE;
/** 本机算的和服务器算的差这么多米以内，算预测对了 */
const TOLERANCE = .02;
/** 差得比这个还远就不平滑了，直接到位（复活、被传送） */
const SNAP = 1.5;
/** 偏移每秒收掉的比例（指数）：0.1 秒收掉一大半，看不出回弹 */
const SMOOTH_RATE = 14;

interface Entry { cmd: Cmd; x: number; y: number; z: number }
const at = (a: { x: number; y?: number; z: number }) => ({ x: a.x, y: a.y ?? 0, z: a.z });

export class Predictor {
  /** 只用来算预测的那个「我」，不是画面上的那个角色对象 */
  readonly body: Actor;
  /** 已经发出去、服务器还没确认用掉的操作，以及当时本机算出来的位置 */
  private history: Entry[] = [];
  /** 上一步之前的位置：画面在两步之间插值，显示器不是 60Hz 也不会一顿一顿 */
  private previous = { x: 0, y: 0, z: 0 };
  /** 校正后还没收完的偏移（画面位置 = 预测位置 + 偏移） */
  private offset = { x: 0, y: 0, z: 0 };
  /** 有过第一次服务器的状态以后才开始预测 */
  ready = false;
  /** 回合开始的冻结时间里（mp_freezetime）：服务器不让动，这里也不走。服务器在每个快照里说现在是不是 */
  frozen = false;
  /** 调试和测试用：校正了几次、最近一次差多少米、最大差多少 */
  corrections = 0; lastError = 0; worstError = 0; snaps = 0;

  constructor(private readonly sim: Simulation, template: Actor) {
    this.body = structuredClone(template);
    this.body.health = 0;
  }

  /** 这一步的操作先在本机走掉。 */
  advance(cmd: Cmd): void {
    const body = this.body;
    // 还没拿到服务器的第一份状态时先不走，但操作照样记着：第一份状态到了以后，路上的这几条要补走一遍，否则会一直落后几步
    if (this.ready) {
      this.previous = at(body);
      body.yaw = cmd[CMD.yaw]; body.pitch = cmd[CMD.pitch];
      if (!this.frozen) this.sim.predictMove(body, cmdInput(cmd), STEP);
    }
    this.history.push({ cmd, ...at(body) });
    if (this.history.length > 240) this.history.shift();
  }

  /** 人死了：不预测，位置完全听服务器的。 */
  stop(): void { this.ready = false; this.offset = { x: 0, y: 0, z: 0 }; this.body.health = 0; }

  /**
   * 服务器的结果回来了：它已经用到第 seq 条操作，用完之后的移动状态是 move；other 是不归预测管、但会影响移动的东西。
   */
  reconcile(seq: number, move: MoveState, other: { weapon: WeaponKind; spawnedAt: number }): void {
    const body = this.body, entry = this.history.find(e => e.cmd[CMD.seq] === seq);
    // 第 seq 条本身留着：服务器可能连着几个快照都停在同一条上（它那边没等到新的操作），下次还要拿它来对
    this.history = this.history.filter(e => e.cmd[CMD.seq] >= seq);
    this.frozen = !!(move[7] & 4);
    const respawned = !this.ready || body.spawnedAt !== other.spawnedAt;
    body.weapon = other.weapon; body.spawnedAt = other.spawnedAt; body.health = 100;
    const error = entry ? Math.hypot(entry.x - move[0], entry.y - move[1], entry.z - move[2]) : Infinity;
    if (!respawned && error < TOLERANCE) { this.lastError = error; return; }
    // 以服务器的为准，把它还没用到的操作重新走一遍
    const shown = at(body);
    Object.assign(body, { x: move[0], y: move[1], z: move[2], velX: move[3], velZ: move[4], verticalSpeed: move[5], groundY: move[6], crouched: !!(move[7] & 1), climbing: !!(move[7] & 2) });
    if (entry) Object.assign(entry, at(body));
    for (const e of this.history) {
      if (e.cmd[CMD.seq] <= seq) continue;
      body.yaw = e.cmd[CMD.yaw]; body.pitch = e.cmd[CMD.pitch];
      if (!this.frozen) this.sim.predictMove(body, cmdInput(e.cmd), STEP);
      Object.assign(e, at(body));
    }
    const dx = shown.x - body.x, dy = shown.y - (body.y ?? 0), dz = shown.z - body.z, jump = Math.hypot(dx, dy, dz);
    if (respawned || jump > SNAP) {
      this.offset = { x: 0, y: 0, z: 0 }; this.previous = at(body); this.snaps++;
    } else {
      // 画面不跳：差的这一段先记成偏移，由 view() 慢慢收掉；两步之间插值用的上一个位置也一起挪过去
      this.offset.x += dx; this.offset.y += dy; this.offset.z += dz;
      this.previous.x -= dx; this.previous.y -= dy; this.previous.z -= dz;
      this.corrections++; this.lastError = Number.isFinite(error) ? error : jump; this.worstError = Math.max(this.worstError, this.lastError);
    }
    this.ready = true;
  }

  /** 画面上现在该在哪。alpha 是这一帧处在两步之间的什么位置（0…1），dt 是这一帧过了多久。 */
  view(alpha: number, dt: number): { x: number; y: number; z: number } {
    const keep = Math.exp(-dt * SMOOTH_RATE), o = this.offset, p = this.previous, b = this.body, t = Math.max(0, Math.min(1, alpha));
    o.x *= keep; o.y *= keep; o.z *= keep;
    if (Math.hypot(o.x, o.y, o.z) < .001) o.x = o.y = o.z = 0;
    return { x: p.x + (b.x - p.x) * t + o.x, y: p.y + ((b.y ?? 0) - p.y) * t + o.y, z: p.z + (b.z - p.z) * t + o.z };
  }

  /** 还有多少条操作等着服务器确认 */
  get pending(): number { return Math.max(0, this.history.length - 1); }
}

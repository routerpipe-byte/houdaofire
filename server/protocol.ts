/**
 * 联机协议。客户端（src/net/client.ts）和服务器（server/）共用这一份。
 *
 * 传输是 WebRTC DataChannel，一条连接上开两个通道：
 *  - `state`：不保证送达、不保序（见下面的 STATE_CHANNEL_OPTIONS）。客户端的输入、服务器的状态快照走这里，丢了就丢了，下一个马上到。
 *  - `events`：可靠、保序。击杀、受伤、复活、回合、聊天、名单走这里。
 * 信令只有一步：客户端把 offer 用 HTTP POST 发到 `/rtc/offer`，服务器回 answer。没有 STUN / TURN，服务器必须在公网或同一局域网。
 * 可靠通道和客户端的输入是 JSON 文本。快照（量最大的那一项）对认得的客户端发二进制加增量，见 codec.ts；其余的还是 JSON。
 */
import type { Rules } from '../src/game/rules';
import {WEAPON_KINDS, type Actor, type BombState, type GameEvent, type GroundWeapon, type Grenade, type GameSnapshot, type Phase, type PlayerInput, type Team, type WeaponKind} from '../src/game/types';

/** 房间的模式：团队死斗（阵亡几秒后复活，比分一直累计）或者爆破（回合制，安放和拆除 C4，先赢 3 回合） */
export type NetMode = 'deathmatch' | 'demolition';

export const TICK_RATE = 60;
export const SNAPSHOT_RATE = 20;
/** 一个房间最多几个人（前一半蓝队，后一半红队） */
export const ROOM_SLOTS = 12;
export const CHANNEL_STATE = 'state';
export const CHANNEL_EVENTS = 'events';
export const OFFER_PATH = '/rtc/offer';
/** 传游戏文件的通道（见 fileshare.ts）。玩家经牵线服务进来时，先用一条只有这个通道的连接把游戏从服主那儿拉下来 */
export const CHANNEL_FILES = 'files';
/** 测延迟的通道：大厅的房间列表里每个房间显示的延迟，是门户页连过来、在这个通道上发几个字等回声量出来的 */
export const CHANNEL_PING = 'ping';

/** 信令：POST /rtc/offer 的请求和回答 */
/**
 * state 通道的选项：不保序；一个包 150 毫秒还没送到就不要了（快照 50 毫秒一个，更旧的送到了也没用）。
 * 注意不能写 maxRetransmits: 0（「一次都不重发」）：服务器用的 werift（0.27、0.28 都是）把 0 当成「没设」，
 * 结果服务器发出去的快照其实是「丢了就一直重发」——网络卡 0.4 秒，画面要停 1 秒多（实测，见 pitfalls.md）。
 */
export const STATE_CHANNEL_OPTIONS = { ordered: false, maxPacketLifeTime: 150 } as const;

export interface OfferRequest {
  room: string; name: string; sdp: string;
  /** files：这条连接不是来打游戏的，是来下载游戏文件的（引导页发的）。不带就是进服 */
  kind?: 'files' | 'ping';
  /** near：所有人都出生在同一片空地上，方便样品阶段互相找到。site：调试用，爆破模式里真人每回合直接出生在 A 包点上（不用跑半张图就能试安放和拆除） */
  spawn?: 'near' | 'team' | 'site';
  /** 开房间的人说了算（房间已经在的话这两项不起作用）：模式；每队想要几个人，真人不够的用机器人补（0 是不要机器人，最多 5） */
  mode?: NetMode;
  bots?: number;
  /** 这个窗口自己编的一串随机字符。掉线后带着同一串再连，服务器就认得是同一个人，让他坐回原来的位置 */
  token?: string;
  /**
   * 服务器和这个浏览器在同一台电脑上（客户端连的网址是 127.0.0.1 / localhost 时自己带上）。
   * 带了它，服务器只给本机回环地址（127.0.0.1），对局数据不经过任何网卡。
   * 不带的话浏览器走的是网卡的地址（它从不主动报 127.0.0.1）：哪怕两头在同一台电脑上，Wi-Fi 一掉线这条连接也跟着断——实测过，见 pitfalls.md。
   */
  local?: boolean;
  /** 这个浏览器的长期身份（存在 localStorage 里，换标签页、重开浏览器都不变）。专用服务器用它来封禁（相当于原版的 SteamID，但清浏览器数据就换了，不牢靠） */
  uid?: string;
  /** 服务器设了 sv_password 时要带上 */
  password?: string;
  /** 自检页量出来的这个玩家的网络类型（只有自检带）：cone 对外端口固定、能打洞；symmetric 每连一个地方换一个端口；unknown 没量出来；none 没问到对外地址。服务器只拿它写日志 */
  nat?: string;
  /** 这个客户端认得的二进制快照版本（codec.ts 的 WIRE_VERSION）。和服务器的一样，快照就发二进制加增量；不带或者对不上就照旧发 JSON */
  wire?: number;
}
export interface OfferReply { sdp: string }
/** 信令被拒绝时（HTTP 403 / 429 / 503）回的内容。error：banned 被封禁、bad_password 密码不对、server_full 满员、busy 请求太频繁、not_started 服务器还没开 */
export interface OfferRefusal { error: string; message: string }

/** 一直按着的键 */
export const HELD = { fire: 1, crouch: 2, sprint: 4, use: 8, scoped: 16, light: 32 } as const;
/** 按一下的键 */
export const EDGE = { jump: 1, fire: 2, reload: 4, grenade: 8, secondary: 16, lastWeapon: 32, drop: 64, use: 128 } as const;
/**
 * 客户端每 1/60 秒一条操作，带编号：
 * [编号, yaw, pitch, 移动 x(-1…1), 移动 z, HELD 位, EDGE 位, 数字键栏位(0 没按), 滚轮(-1/0/1), 直接换到的武器(WEAPON_KINDS 下标 +1，0 没有)]
 * 视角（yaw / pitch，弧度）由客户端说了算，服务器直接采用。服务器每一步给每个人用掉一条；用到哪一条在快照里告诉客户端（seq），
 * 客户端据此做预测和校正（src/net/predictor.ts）。
 */
export type Cmd = [seq: number, yaw: number, pitch: number, mx: number, mz: number, held: number, edge: number, slot: number, cycle: number, weapon: number];
export const CMD = { seq: 0, yaw: 1, pitch: 2, mx: 3, mz: 4, held: 5, edge: 6, slot: 7, cycle: 8, weapon: 9 } as const;
/** 一个包里最多带几条（服务器还没确认用掉的都重发，丢包也不会丢键） */
export const MAX_CMDS_PER_PACKET = 16;

/** 客户端 → 服务器，`state` 通道：服务器还没确认的那些操作，从旧到新 */
export interface InputMsg { t: 'in'; c: Cmd[]; /** 收到的最新一个快照是第几步的（服务器据此量延迟：从它发出那个快照，到收到带着这个数的包，过了多久） */ a?: number
  /** 这个客户端现在的帧率（每秒带一次），服务器只是记下来给管理界面看 */
  f?: number;
}
/** 客户端 → 服务器，`events` 通道 */
export type ClientMsg =
  | { t: 'chat'; text: string }
  /** 远程管理（原版的 rcon）：带着密码发一条服务器指令，结果用同名的消息回来 */
  | { t: 'rcon'; password: string; line: string }
  /** 控制台里的 kill：自杀 */
  | { t: 'kill' }
  | { t: 'leave' }
  /** 买东西（B 菜单、图形商店、F1、F2 最后都是一件件地买）。买不买得成由服务器判定 */
  | { t: 'buy'; item: string }
  /** 买子弹：slot 1 主武器、2 手枪；full 是一直买到带满 */
  | { t: 'ammo'; slot: 1 | 2; full: boolean }
  | { t: 'nightvision' }
  /** 电台：一句话加一个录音的名字，发给队友 */
  | { t: 'radio'; text: string; file: string }
  /** 喷漆：贴在哪儿（位置）、朝哪边（四元数） */
  | { t: 'spray'; p: number[]; q: number[] }
  /** 换队（M 键的选队伍菜单） */
  | { t: 'team'; team: Team }
  /** 改名（控制台的 name 指令） */
  | { t: 'name'; name: string };

/** 快照里的一个角色（所有人都看得到的部分），数组是为了省字节。下标见 ACTOR。 */
export type ActorTuple = number[];
export const ACTOR = { id: 0, x: 1, y: 2, z: 3, yaw: 4, pitch: 5, health: 6, weapon: 7, flags: 8, speed: 9, shotTime: 10, hurtTime: 11, throwTime: 12, spawnedAt: 13, kills: 14, deaths: 15, reload: 16 } as const;
export const FLAG = { crouched: 1, moving: 2, sprinting: 4, climbing: 8, airborne: 16, reloading: 32, grenade: 64, c4: 128, primed: 256, protected: 512, stab: 1024, light: 2048 } as const;

/** 只发给本人的部分：子弹、钱、护甲、换枪动作、后坐力 */
export interface SelfState {
  armor: number; money: number; grenades: number;
  inventory: WeaponKind[];
  /** 身上每把枪：[弹匣里, 备弹, 换弹还剩几秒, 下一发还要等几秒] */
  guns: Partial<Record<WeaponKind, [number, number, number, number]>>;
  weaponSwitch?: Actor['weaponSwitch'];
  cs?: Actor['cs'];
  itemAt?: number;
  respawnAt?: number;
  select?: GameSnapshot['weaponSelect'];
  /** 身上带着 C4 */
  hasBomb?: boolean;
  /** 买东西的界面要用：有没有夜视仪、拆弹器，这条命买过几颗手雷 */
  nightVision?: boolean; defuseKit?: boolean; grenadePurchases?: number;
  /** 预测用的精确移动状态（用完 seq 那条操作之后）：[x, y, z, 速度 x, 速度 z, 竖直速度, 脚下地面高度, 1 蹲着 | 2 在梯子上] */
  move: MoveState;
}
/** flags：1 蹲着，2 在梯子上，4 回合开始的冻结时间里（mp_freezetime，这时客户端的预测也不走） */
export type MoveState = [x: number, y: number, z: number, velX: number, velZ: number, verticalSpeed: number, groundY: number, flags: number];
/** 联网事件就是游戏事件；复活时多带一个朝向，客户端把自己的视角转过去 */
export type NetEvent = GameEvent & { yaw?: number };

/** 服务器 → 客户端，`state` 通道，每秒 SNAPSHOT_RATE 次 */
export interface SnapshotMsg {
  t: 'snap';
  tick: number;
  /** 服务器上的游戏时间（秒） */
  time: number;
  /** 服务器已经用到这个人的第几条操作 */
  seq: number;
  score: [blue: number, red: number];
  /** 对局进行到哪了：阶段、第几回合、回合的钟（团队死斗往上走，爆破往下走）、谁赢了这一回合和原因 */
  phase: Phase; round: number; clock: number; winner?: Team | 'draw' | null; reason?: string;
  /** 爆破模式：C4 的状态（里面的角色编号是服务器的编号） */
  bomb?: BombState;
  actors: ActorTuple[];
  you: SelfState;
  /** 地上的枪。占快照的一大半又很少变，所以只在有变化时和每秒一次带上；没带就沿用上一次的 */
  pickups?: GroundWeapon[];
  /** 计分板上的延迟（原版 Tab 最右边那一列）：每个真人的 [角色编号, 毫秒]，每秒带一次；还没量到的人不在里面。机器人没有 */
  pings?: [id: number, ms: number][];
  grenades: Grenade[];
  /** 只管看和听的事件（开枪、弹着点、脚步……），丢了无所谓 */
  fx: NetEvent[];
}
export interface RosterEntry { id: number; name: string; team: Team; /** 是机器人 */ bot?: boolean }
/** 服务器 → 客户端，`events` 通道 */
export type ServerMsg =
  | { t: 'welcome'; id: number; room: string; tickRate: number; snapshotRate: number; /** 游戏里的地图名（cloister、desert、snow），客户端照它加载 */ map: string; mode: NetMode; /** 每队几个人（机器人补位），0 是没有机器人 */ bots: number; /** 是掉线后坐回了原来的位置 */ resumed: boolean; /** 专用服务器才有：服务器名、对局规则、进服公告（motd.txt） */ hostname?: string; rules?: Rules; motd?: string }
  /** 服务器改了对局规则（回合时间、购买时间等），下一回合起生效 */
  | { t: 'rules'; rules: Rules }
  /** rcon 指令的输出 */
  | { t: 'rcon'; out: string[] }
  /** 你换了位置（换队成功）：现在是几号角色 */
  | { t: 'seat'; id: number }
  | { t: 'peers'; peers: RosterEntry[] }
  | { t: 'events'; ev: NetEvent[] }
  | { t: 'chat'; from: string; text: string }
  /** 队友的电台：id 是说话的人 */
  | { t: 'radio'; id: number; text: string; file: string }
  /** 有人喷了漆（每人只留最新的一处） */
  | { t: 'spray'; id: number; p: number[]; q: number[] }
  | { t: 'error'; code: string; message: string };

/** 这些事件只影响画面和声音，跟着快照走不可靠通道；其余的（受伤、击杀、复活、回合、捡枪……）走可靠通道 */
const COSMETIC = new Set<GameEvent['type']>(['shot', 'impact', 'step', 'melee', 'reload', 'grenadeThrow', 'explosion']);
export const isCosmetic = (event: GameEvent): boolean => COSMETIC.has(event.type);

const r3 = (value: number): number => Math.round(value * 1000) / 1000;
/**
 * 服务器：把一个值里所有的数都留到三位小数（毫米、毫秒、千分之一度），一层层往里走，返回新的一份（不动原来的）。
 * 快照里的东西出门前都过一遍：一是位置、时间这些本来是十五六位的小数，写出去又长又没用；
 * 二是二进制编码（codec.ts）只有三位小数以内的数才写得短；三是拿到的是复制品，游戏逻辑之后再改原来的对象不会连累已经发出去的那一份。
 */
export function r3deep<T>(value: T): T {
  if (typeof value === 'number') return (Number.isInteger(value) ? value : r3(value)) as T;
  if (typeof value !== 'object' || value === null) return value;
  if (Array.isArray(value)) return value.map(r3deep) as T;
  const out: Record<string, unknown> = {};
  for (const key in value) out[key] = r3deep((value as Record<string, unknown>)[key]);
  return out as T;
}
const MAX_PITCH = 80 * Math.PI / 180;
export const clampPitch = (pitch: number): number => Math.max(-MAX_PITCH, Math.min(MAX_PITCH, Number.isFinite(pitch) ? pitch : 0));

/** 「按一下」的键攒在一起：[EDGE 位, 栏位, 滚轮, 武器] */
export type Edges = [bits: number, slot: number, cycle: number, weapon: number];
/** 客户端：这一帧里「按一下」的键，并进已经攒着的 */
export function addEdges(into: Edges, input: PlayerInput): Edges {
  into[0] |= (input.jump ? EDGE.jump : 0) | (input.fire && !input.fireHeld ? EDGE.fire : 0) | (input.reload ? EDGE.reload : 0) | (input.grenade ? EDGE.grenade : 0)
    | (input.secondaryFire ? EDGE.secondary : 0) | (input.lastWeapon ? EDGE.lastWeapon : 0) | (input.drop ? EDGE.drop : 0);
  if (input.slot) into[1] = input.slot; if (input.cycle) into[2] = Math.sign(input.cycle); if (input.switchWeapon) into[3] = WEAPON_KINDS.indexOf(input.switchWeapon) + 1;
  return into;
}
/** 客户端：一直按着的键 */
export function heldOf(input: PlayerInput, scoped: boolean, light = false): number {
  return (input.fireHeld ? HELD.fire : 0) | (input.crouch ? HELD.crouch : 0) | (input.sprint ? HELD.sprint : 0) | (input.interact ? HELD.use : 0) | (scoped ? HELD.scoped : 0) | (light ? HELD.light : 0);
}
/** 客户端：攒成这一步的一条操作 */
export function makeCmd(seq: number, yaw: number, pitch: number, input: PlayerInput, scoped: boolean, edges: Edges, light = false): Cmd {
  return [seq, +yaw.toFixed(4), +pitch.toFixed(4), +input.moveX.toFixed(3), +input.moveZ.toFixed(3), heldOf(input, scoped, light), edges[0], edges[1], edges[2], edges[3]];
}
/** 服务器：收到的一条操作先洗一遍（数字、范围），乱来的数据不进游戏逻辑 */
export function cleanCmd(raw: unknown): Cmd | null {
  if (!Array.isArray(raw) || !(raw[0] > 0)) return null;
  const n = (i: number) => Number.isFinite(Number(raw[i])) ? Number(raw[i]) : 0, unit = (i: number) => Math.max(-1, Math.min(1, n(i)));
  return [Math.floor(n(0)), n(1), clampPitch(n(2)), unit(3), unit(4), n(5) & 63, n(6) & 255, n(7) | 0, Math.sign(n(8)), n(9) | 0];
}
/** 服务器：一条没用上的操作被跳过时，里面「按一下」的键并到下一条里，不丢 */
export function carryEdges(from: Cmd, into: Cmd): void {
  into[CMD.edge] |= from[CMD.edge]; if (!into[CMD.slot]) into[CMD.slot] = from[CMD.slot]; if (!into[CMD.cycle]) into[CMD.cycle] = from[CMD.cycle]; if (!into[CMD.weapon]) into[CMD.weapon] = from[CMD.weapon];
}
/** 一条操作 → 游戏逻辑认识的 PlayerInput（服务器和客户端预测都用这一个）。视角不在这里：直接写角色的 yaw / pitch。 */
export function cmdInput(cmd: Cmd): PlayerInput {
  let moveX = cmd[CMD.mx], moveZ = cmd[CMD.mz]; const length = Math.hypot(moveX, moveZ); if (length > 1) { moveX /= length; moveZ /= length; }
  const held = cmd[CMD.held], bits = cmd[CMD.edge], slot = cmd[CMD.slot], cycle = cmd[CMD.cycle], fireHeld = !!(held & HELD.fire);
  return {
    inputSource: 'mouse', moveX, moveZ, lookDX: 0, lookDY: 0, pause: false,
    fireHeld, fire: fireHeld || !!(bits & EDGE.fire), crouch: !!(held & HELD.crouch), sprint: !!(held & HELD.sprint), interact: !!(held & HELD.use) || !!(bits & EDGE.use), aiming: !!(held & HELD.scoped),
    jump: !!(bits & EDGE.jump), reload: !!(bits & EDGE.reload), grenade: !!(bits & EDGE.grenade), secondaryFire: !!(bits & EDGE.secondary), lastWeapon: !!(bits & EDGE.lastWeapon), drop: !!(bits & EDGE.drop),
    slot: slot >= 1 && slot <= 5 ? slot : undefined, cycle: cycle ? Math.sign(cycle) : undefined, switchWeapon: WEAPON_KINDS[cmd[CMD.weapon] - 1] ?? null,
  };
}

/** 服务器：一个角色 → 快照里的一行 */
export function packActor(a: Actor, time: number, airborne: boolean): ActorTuple {
  const gun = a.guns[a.weapon];
  const flags = (a.crouched ? FLAG.crouched : 0) | (a.moving ? FLAG.moving : 0) | (a.sprinting ? FLAG.sprinting : 0) | (a.climbing ? FLAG.climbing : 0) | (airborne ? FLAG.airborne : 0)
    | (gun.reloadLeft > 0 ? FLAG.reloading : 0) | (a.item === 'grenade' ? FLAG.grenade : 0) | (a.item === 'c4' ? FLAG.c4 : 0) | (a.itemPrimed ? FLAG.primed : 0)
    | ((a.spawnProtectionUntil ?? 0) > time ? FLAG.protected : 0) | (a.meleeAttack === 'stab' ? FLAG.stab : 0) | (a.flashlight ? FLAG.light : 0);
  return [a.id, r3(a.x), r3(a.y ?? 0), r3(a.z), r3(a.yaw), r3(a.pitch), a.health, WEAPON_KINDS.indexOf(a.weapon), flags, r3(a.moveSpeed ?? 0), r3(a.shotTime), r3(a.hurtTime), r3(a.throwTime), r3(a.spawnedAt ?? 0), a.kills, a.deaths, r3(gun.reloadLeft)];
}
/** 客户端：把快照里的一行写回角色（位置和朝向另外做插值，这里只管不连续的量） */
export function unpackActor(row: ActorTuple, a: Actor, time: number): void {
  const flags = row[ACTOR.flags];
  a.health = row[ACTOR.health]; a.weapon = WEAPON_KINDS[row[ACTOR.weapon]] ?? 'knife';
  a.crouched = !!(flags & FLAG.crouched); a.moving = !!(flags & FLAG.moving); a.sprinting = !!(flags & FLAG.sprinting); a.climbing = !!(flags & FLAG.climbing);
  a.item = flags & FLAG.grenade ? 'grenade' : flags & FLAG.c4 ? 'c4' : undefined; a.itemPrimed = !!(flags & FLAG.primed);
  a.meleeAttack = flags & FLAG.stab ? 'stab' : 'slash'; a.flashlight = !!(flags & FLAG.light);
  // 画面比快照晚一点（插值），快照里「刚开了一枪」的时刻可能还在画面时间的后面。画面按「过去了多久」算后坐、受击、扔雷的姿势，
  // 时间是负的会算出超过满幅的后坐，所以最晚只到现在。
  a.moveSpeed = row[ACTOR.speed]; a.shotTime = Math.min(row[ACTOR.shotTime], time); a.hurtTime = Math.min(row[ACTOR.hurtTime], time); a.throwTime = Math.min(row[ACTOR.throwTime], time); a.spawnedAt = row[ACTOR.spawnedAt];
  a.guns[a.weapon].reloadLeft = row[ACTOR.reload] ?? 0;
  a.kills = row[ACTOR.kills]; a.deaths = row[ACTOR.deaths];
  a.spawnProtectionUntil = flags & FLAG.protected ? time + 1 : 0;
  // 画面只关心在不在空中
  a.verticalSpeed = 0; a.groundY = flags & FLAG.airborne ? (a.y ?? 0) - 1 : a.y ?? 0;
}
/** 服务器：只发给本人的那部分 */
export function packSelf(a: Actor, select: GameSnapshot['weaponSelect'], frozen = false): SelfState {
  const guns: SelfState['guns'] = {};
  for (const kind of a.inventory) { const g = a.guns[kind]; guns[kind] = [g.ammo, g.reserve, r3(g.reloadLeft), r3(g.cooldown)]; }
  const move: MoveState = [r3(a.x), r3(a.y ?? 0), r3(a.z), r3(a.velX ?? 0), r3(a.velZ ?? 0), r3(a.verticalSpeed ?? 0), r3(a.groundY ?? 0), (a.crouched ? 1 : 0) | (a.climbing ? 2 : 0) | (frozen ? 4 : 0)];
  return { armor: a.armor, money: a.money, grenades: a.grenades, inventory: a.inventory, guns, weaponSwitch: a.weaponSwitch, cs: a.cs, itemAt: a.itemAt, respawnAt: a.respawnAt, select, hasBomb: a.hasBomb, nightVision: a.nightVision, defuseKit: a.defuseKit, grenadePurchases: a.grenadePurchases, move };
}
export function unpackSelf(you: SelfState, a: Actor): void {
  a.armor = you.armor; a.money = you.money; a.grenades = you.grenades; a.inventory = [...you.inventory];
  for (const kind of WEAPON_KINDS) { const g = you.guns[kind]; if (g) Object.assign(a.guns[kind], { ammo: g[0], reserve: g[1], reloadLeft: g[2], cooldown: g[3] }); }
  a.weaponSwitch = you.weaponSwitch; a.cs = you.cs; a.itemAt = you.itemAt; a.respawnAt = you.respawnAt;
  a.hasBomb = !!you.hasBomb; a.nightVision = !!you.nightVision; a.defuseKit = !!you.defuseKit; a.grenadePurchases = you.grenadePurchases ?? 0;
}

/**
 * 外面传进来的一个值当文字用：是文字就原样，是数、真假就写成文字，别的（对象、数组、null、没有）一律当空的。
 * 不能直接用 String()：对方发一个 {"toString":null} 这样的对象过来，String() 会直接出错（2026-11-27 安全审查实测，
 * 当时没有人接这个错，整个服务器进程就退出了）。
 */
export const asText = (value: unknown): string => typeof value === 'string' ? value : typeof value === 'number' || typeof value === 'boolean' ? String(value) : '';

import type {WeaponKind} from './types';
import {MELEE_ATTACKS} from './melee';

export type ArsenalItem = WeaponKind|'armor'|'defuseKit'|'he'|'ammo'|'flash'|'smoke';
export interface LoadoutSpec {
  id:WeaponKind; name:string; family:'rifle'|'smg'|'shotgun'|'pistol'|'sniper'|'melee'; price:number;
  magazine:number; reserve:number; damage:number; head:number; interval:number; reload:number; spread:number; pellets:number;
}

// CS 1.6-inspired roles with original names and values tuned for a short 3v3 mobile match.
// Damage, cycle time, reload time, magazine and price follow Counter-Strike 1.6 (ReGameDLL_CS weapons.h / wpn_*.cpp).
export const LOADOUTS:Record<WeaponKind,LoadoutSpec> = {
  knife:{id:'knife',name:'战术匕首',family:'melee',price:0,magazine:0,reserve:0,damage:MELEE_ATTACKS.slash.damage,head:MELEE_ATTACKS.slash.damage,interval:MELEE_ATTACKS.slash.interval,reload:0,spread:0,pellets:0},
  rifle:{id:'rifle',name:'沙砾突击步枪',family:'rifle',price:2500,magazine:30,reserve:90,damage:36,head:144,interval:.0955,reload:2.45,spread:.006,pellets:1},
  pistol:{id:'pistol',name:'哨兵手枪',family:'pistol',price:500,magazine:12,reserve:100,damage:34,head:136,interval:.225,reload:2.7,spread:.004,pellets:1},
  deagle:{id:'deagle',name:'重锤手枪',family:'pistol',price:650,magazine:7,reserve:35,damage:54,head:216,interval:.3,reload:2.2,spread:.006,pellets:1},
  glock:{id:'glock',name:'雨燕手枪',family:'pistol',price:400,magazine:20,reserve:120,damage:25,head:100,interval:.15,reload:2.2,spread:.004,pellets:1},
  m4:{id:'m4',name:'猎隼卡宾枪',family:'rifle',price:3100,magazine:30,reserve:90,damage:32,head:128,interval:.0875,reload:3.05,spread:.0045,pellets:1},
  sniper:{id:'sniper',name:'寒星狙击步枪',family:'sniper',price:4750,magazine:10,reserve:30,damage:115,head:460,interval:1.45,reload:2.5,spread:.0015,pellets:1},
  smg:{id:'smg',name:'砂蜂冲锋枪',family:'smg',price:1500,magazine:30,reserve:120,damage:26,head:104,interval:.075,reload:2.63,spread:.014,pellets:1},
  shotgun:{id:'shotgun',name:'闷雷霰弹枪',family:'shotgun',price:1700,magazine:8,reserve:32,damage:20,head:80,interval:.875,reload:3.1,spread:.13,pellets:9},
};

/** CS 1.6 里一次买一个弹匣：每种枪一个弹匣多少发、多少钱（7.62 $80、5.56 $60、9mm $20、.45 $25、.50AE $40、.338 $125、霰弹 $65）。 */
export const AMMO_CLIPS:Partial<Record<WeaponKind,{rounds:number;price:number}>> = {rifle:{rounds:30,price:80},m4:{rounds:30,price:60},smg:{rounds:30,price:20},pistol:{rounds:12,price:25},deagle:{rounds:7,price:40},glock:{rounds:30,price:20},sniper:{rounds:10,price:125},shotgun:{rounds:8,price:65}};
export const ITEM_PRICES:Record<Exclude<ArsenalItem,WeaponKind>,number> = {armor:650,defuseKit:400,he:300,ammo:200,flash:200,smoke:300};

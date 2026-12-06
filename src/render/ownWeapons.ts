import type {FirearmKind,WeaponKind} from '../game/types';

// 游戏里的枪模（生成的模型经 tools/weapons/fit_weapon.py 整理，放在 public/assets/runtime/own/<代号>.glb）。
// 八把枪每把在下面的 OWN_WEAPON_TABLE 里都有一项，握持、换弹、上膛的数都从这张表里取。
//
// 加一把枪（或者重做一把）的步骤：
//  1. 整理模型：blender -b --python-exit-code 1 -P tools/weapons/fit_weapon.py -- <原始.glb> tools/weapons/specs/<代号>.json work/weapons/pretone/<代号>.glb
//     枪膛、扳机、握把要和游戏里现有那把（public/assets/runtime/own/<代号>.glb）重合，只等比缩放。
//     再过最后一遍（调贴图、局部收细、补零件，规格里的 tone 一项）：python tools/weapons/tone_glb.py work/weapons/pretone/<代号>.glb tools/weapons/specs/<代号>.json public/assets/runtime/own/<代号>.glb
//     node tools/weapons/inspect_glb.mjs 查一遍。
//     P2 模型的三把（sniper、pistol、glock）中间还要按壳、按面分零件，这几步并在 node tools/weapons/build_p2.mjs <代号> [--fit] [--install] 里。
//  2. 量手的位置：node tools/weapons/contacts.mjs public/assets/runtime/own/<代号>.glb --kind <代号>
//     它最后打印的那一项贴到下面的 OWN_WEAPON_TABLE 里。
//  3. 进游戏看着调（开发版）：?debug=1&windowed=1&capture=active-play&weapon=<代号> 定格在端着枪的画面；
//     加 &shotAge=0.03 看开枪那一刻，capture=reload&reloadProgress=0.3 看换弹的某一刻，再加 &preview=grip&angle=left（right / rear）贴近看手。
//     页面里 __houdao.ownWeapons.<代号> 就是下面这张表里的那一项，改了马上生效，调好了把数抄回来。
//  4. 这把枪的文件重新出过，就把 OWN_WEAPON_VERSION 改一下（不然浏览器还用旧的）。
//  5. tests/ownWeapons.test.ts 会把表里每一把都查一遍（节点齐不齐、手是不是贴在枪上、枪管指不指准星、换弹时手跟没跟），不用为新枪另写测试。
//
// 几样特别的：
//  - 刀不走这张表：它由 knifeModel.ts 单独加载，刀身朝上（+y），握法和挥砍动作在 knifeMotion.ts。见下面的 OWN_KNIFE。
//  - 狙击枪的栓柄在哪儿、抬多高写在表里的 boltHandle；霰弹枪护木拉多远写在 pumpTravel。
//  - 开枪时栓跟着后坐退多少还是 weapons.ts 里按代号写死的（手枪约 2.5 厘米，步枪、冲锋枪、霰弹枪约 1.5 厘米），新模型的栓至少要能退这么多。
type V3=readonly [number,number,number];

/** 一把枪在游戏里要用到的数。坐标都是枪自己的：米，x 右、y 上、z 后（枪口朝 -z），原点在握把顶部、扳机后方。 */
export interface OwnWeapon {
  /** 第一人称：枪的原点放在镜头前的哪儿（镜头在 0，镜头朝 -z）。 */
  view:{x:number;y:number;z:number};
  /** 第一人称：共用的那副手臂，掌心贴在枪的哪儿。left 是托枪的手，right 是扣扳机的手。 */
  viewHands:{left:V3;right:V3};
  /** 别人眼里：两只手握在哪儿。grip 是扣扳机的手，support 是托枪的手。 */
  held:{grip:V3;support:V3};
  /** 用弹匣的枪怎么换弹。contact：手抓弹匣的位置（弹匣装在枪上时）；travel：弹匣抽到头挪了多少；
   * tilt：抽到头时弹匣绕左右轴转多少弧度（负数是底部往后摆；不写就是直着抽）；rotation：抓弹匣时手的朝向（只有别人眼里的手用得上）；
   * rack：装好以后拉栓时左手放哪儿，掏枪上膛也用它；rackTravel：栓往后拉多远（要和模型规格里 bolt 的 travel 一致，拉过头会露洞）。 */
  reload?:{contact:V3;travel:V3;tilt?:number;rotation:V3;rack:V3;rackTravel:number};
  /** 霰弹枪：护木往后拉多远（开枪后、装完弹、掏枪时都用它）。要和模型规格里 pump 的 travel 一致，拉过头护木会套到机匣上。不写就用 weapons.ts 里的默认值。 */
  pumpTravel?:number;
  /** 狙击枪：栓柄。knob 是栓柄那颗球的中心，axisY 是枪膛轴线的高度，lift 是开锁时栓柄绕枪膛轴线往上抬多少弧度。
   * 写了它，开枪后、换完弹、掏枪时都是右手握住这颗球，先抬起再往后拉 reload.rackTravel；不写就是 weapons.ts 里通用的拉栓动作。 */
  boltHandle?:{knob:V3;axisY:number;lift:number};
}

export const OWN_WEAPON_TABLE:Record<FirearmKind,OwnWeapon>={
  // 木托步枪。全长 0.88 米，握把、扳机、枪膛和原来第三人称那把重合；手的位置是 contacts.mjs 量的，再进游戏看着调过。
  // view 照原来那把经典 AK 在画面里的位置摆的。弹匣和原来一样是转着往后下方抽出来的。
  // 拉机柄在枪的右侧，第一人称里手伸过去会被枪挡住，所以 rack 照原版的样子放在机匣左壁靠上，看得见手往后带。
  rifle:{
    view:{x:.22,y:-.19,z:-.32},
    viewHands:{left:[0,.0369,-.3115],right:[.0187,-.04,-.012]},
    held:{grip:[.0452,-.0554,-.007],support:[-.015,-.021,-.37]},
    reload:{contact:[-.0204,-.069,-.1926],travel:[0,-.23,.09],tilt:-.22,rotation:[0,0,Math.PI/2],rack:[-.0162,.09,-.2],rackTravel:.075},
  },
  // 卡宾枪。全长 0.66 米（短枪管、枪托收到底），握把、扳机、枪膛和原来那把重合，所以枪口比原来靠后 21 厘米；view 往镜头这边挪了 8 厘米补回来。
  // 托枪的手从原来的 z=-.33 挪到 -.255（再靠前手指尖会从护木前端露出来、把枪管挡完）；别人眼里托枪的手也跟着往后挪到 -.275。
  // 拉机柄只能退 0.06，再多柄杆就和机匣脱开。
  m4:{
    view:{x:.22,y:-.22,z:-.44},
    viewHands:{left:[-.006,.0358,-.255],right:[.0156,-.055,.03]},
    held:{grip:[.0271,-.065,.032],support:[-.012,.0177,-.275]},
    reload:{contact:[-.0243,-.09,-.1089],travel:[0,-.23,-.025],rotation:[0,0,Math.PI/2],rack:[-.0302,.0812,.0415],rackTravel:.06},
  },
  // 冲锋枪。全长 0.70 米。托枪的手在弹匣前面那段护木上（量手位的工具会把它挪到弹匣井上，那是错的）。
  // rack 是机匣左侧的小凸块，第一人称看得见的就是它；它最多退 0.08。
  smg:{
    view:{x:.22,y:-.21,z:-.52},
    viewHands:{left:[0,.0347,-.37],right:[.0158,-.065,-.09]},
    held:{grip:[.0385,-.065,-.09],support:[-.012,-.004,-.36]},
    reload:{contact:[-.0303,-.115,-.2631],travel:[0,-.21,-.018],rotation:[0,0,Math.PI/2],rack:[-.021,.093,-.262],rackTravel:.075},
  },
  // 霰弹枪（第二版模型，规格是 tools/weapons/specs/shotgun-p2.json）。全长 1.00 米，直托、没有单独的手枪式握把，机匣 4.2 厘米宽。
  // 右手和旧枪一样握在托颈上（掌心在托颈右上），枪托在规格的 tone.slim 里收到 0.82 倍，手才包得住。
  // 护木后端离机匣前端面 7 厘米，最多退 0.065（旧枪是 0.11，照旧枪拉护木会套到机匣上）。
  // 装弹口和旧枪在同一处，弹壳走的路没改。
  shotgun:{
    view:{x:.22,y:-.22,z:-.50},
    viewHands:{left:[0,.0148,-.40],right:[.008,.05,.073]},
    held:{grip:[.015,-.012,.075],support:[-.01,.0035,-.40]},
    pumpTravel:.065,
  },
  // 沙鹰。全长 0.29 米。套筒开枪退 0.025、上膛最多 0.04。抓弹匣的点在弹匣底板正中。
  deagle:{
    view:{x:.17,y:-.19,z:-.48},
    viewHands:{left:[-.0268,-.023,0],right:[.0179,-.023,-.012]},
    held:{grip:[.0179,-.023,-.012],support:[-.0381,-.015,-.03]},
    reload:{contact:[-.002,-.065,-.016],travel:[0,-.17,.043],rotation:[0,0,Math.PI],rack:[-.0295,.076,.0009],rackTravel:.037},
  },
  // 狙击枪（第二版模型，规格是 tools/weapons/specs/sniper-p2.json）。生成出来的枪管短而粗（全长 1.12 米），修复第 1 轮在规格的 tone 里把露在护木外面的那段枪管拉长 21 厘米、
  // 枪管和制退器收细到 0.78 倍：现在全长 1.31 米，枪口在后 -0.876，和经典那把同一处。view 也跟着从 z -.64 挪近到 -.56，瞄准镜在画面里和经典差不多大。
  // 栓柄的球在右侧偏下，开锁时绕枪膛轴线抬 0.5 弧度（球到水平位置），再退 0.08；模型的 bolt 里有栓尾、栓柄和一根平时藏在机匣里的栓体，往后拉时一起出来。
  // 退超过 0.08 栓尾会顶到托腮板的旋钮。rack 写的也是这颗球：拉栓的是右手。
  // 托枪的手在两脚架座后面那段护木底下（量手位的工具给的点落在两脚架里，不能用）。弹匣直着往下抽。
  // 别人眼里托枪的手（held.support）修复第 2 轮从 [-.01,.004,-.19] 放低、挪前到 [-.01,-.012,-.22]：原来手指翻到护木顶上、正挡在瞄准镜物镜前面，现在握在护木侧下方、物镜前头。
  sniper:{
    view:{x:.22,y:-.235,z:-.56},
    viewHands:{left:[0,.0059,-.20],right:[.0161,-.045,.115]},
    held:{grip:[.024,-.06,.032],support:[-.01,-.012,-.22]},
    reload:{contact:[-.0379,-.023,-.0331],travel:[0,-.17,0],rotation:[0,0,Math.PI/2],rack:[.0704,.0171,.0675],rackTravel:.08},
    boltHandle:{knob:[.0704,.0171,.0675],axisY:.061,lift:.5},
  },
  // USP 位置上的手枪（第二版模型，规格是 tools/weapons/specs/pistol-p2.json）。修复第 2 轮在规格的 tone.scale 里整把绕原点缩到 0.9074 倍：
  // 全长从 0.27 米缩到 0.245（经典那把 0.235），下面的握点、抓弹匣的点、上膛的点都是原来量的数乘这个倍数。
  // 弹匣斜约 21 度，行程是 [0,-.17,.066]（照沙鹰的 .043 抽会从弹匣井前壁蹭出来）。套筒最多退 0.036，再多防尘盖前端会空出洞。
  // 握枪的手比量出来的抬高了 1 厘米：照量的放，食指落在扳机护圈下面的空处。
  // view 往镜头这边挪了 6 厘米、抬高 0.8 厘米（z -.48 改成 -.42，y -.18 改成 -.172），画面里和经典那把差不多大。
  pistol:{
    view:{x:.17,y:-.172,z:-.42},
    viewHands:{left:[-.0253,-.0136,.0109],right:[.0138,-.0136,0]},
    held:{grip:[.0158,-.0136,0],support:[-.0388,-.0136,-.0272]},
    reload:{contact:[-.0018,-.0617,-.0064],travel:[0,-.17,.066],rotation:[0,0,Math.PI],rack:[-.0305,.0732,-.0021],rackTravel:.036},
  },
  // Glock（第二版模型，规格是 tools/weapons/specs/glock-p2.json）。全长 0.215 米，带露在握把外面的加长弹匣。
  // 修复第 2 轮在规格里把套筒顶两肩的大倒角收小了（从后面看是方的），套筒尾的防滑槽填平重做成直槽；握点没变。
  // 弹匣斜度约 10 度，行程是 [0,-.17,.0298]（照旧枪的 22 度抽会从握把后壁穿出来）；抓弹匣的点在加长弹匣的底板上。套筒最多退 0.04。
  // 套筒尾比经典那把靠后 2.5 厘米，所以 view 往前放了 2.5 厘米，画面里才不显得更大。
  glock:{
    view:{x:.165,y:-.172,z:-.48},
    viewHands:{left:[-.0229,-.023,.043],right:[.0155,-.023,.031]},
    held:{grip:[.0155,-.023,.031],support:[-.0375,-.015,.01]},
    reload:{contact:[-.002,-.122,.034],travel:[0,-.17,.0298],rotation:[0,0,Math.PI],rack:[-.028,.0733,.0283],rackTravel:.04},
  },
};

/** 刀（public/assets/runtime/own/knife.glb）。刀不是枪，不走上面那张表，由 knifeModel.ts 加载。
 * 坐标：刀尖朝 +y，握柄中心在原点，刀身根部在 y=0.058；握法和挥砍动作（knifeMotion.ts）按这套坐标写的。
 * 用的是刀身压薄的那一版（tools/weapons/knife_finish.py --thin，刀身厚约 6.5 毫米）；不压的话刀身厚 16 毫米，挥到侧对镜头时像一根铁条。
 * 握柄也收细了两成（规格的 tone.slim，42×38 毫米收到 34×30）：原来比拳头粗，手指有一半陷在握柄里。
 * 这两处是「只等比缩放」的例外，面数 11,970 也超了刀 3~6 千的预算，都是为了观感定下来的。
 * heldScale：别人眼里刀放大多少。这把刀握柄粗，不放大。 */
export const OWN_KNIFE={file:'own/knife.glb',heldScale:1};

/** 第一人称开枪时，枪口那盏灯照到枪模上要收着点：strength 是亮度打几折，ahead 是把灯从枪口再往前挪多少米。
 * 枪模的表面有细小起伏，灯又贴着枪口（越近越亮，手枪的套筒离它只有十来厘米），照足了每开一枪枪身上都闪出一片片米白色的斑。
 * 调成这样以后只剩枪口附近微微一亮。 */
export const OWN_MUZZLE_LIGHT={strength:.15,ahead:.25};

/** 重新出过文件就改它，浏览器才会重新下载。 */
export const OWN_WEAPON_VERSION='own-20261202b';

/** 这件武器在表里的那一项。刀不走这张表，所以刀没有。 */
export function ownWeapon(kind:FirearmKind):OwnWeapon;
export function ownWeapon(kind:WeaponKind):OwnWeapon|undefined;
export function ownWeapon(kind:WeaponKind):OwnWeapon|undefined{return kind!=='knife'?OWN_WEAPON_TABLE[kind]:undefined;}

import test from 'node:test';
import assert from 'node:assert/strict';
import {BindTable,BIND_GROUPS,CANON,DEFAULT_BINDS,keyName,parseKeyName,normalizeCommand} from '../src/ui/keybindTable';

test('默认键位：和 kb_def.lst 一样，改键那一层什么都不用做', () => {
  const table = new BindTable();
  assert.equal(table.custom, false);
  assert.equal(table.get('w'), '+forward');
  assert.deepEqual(table.keysFor('+forward'), ['w', 'UPARROW']);
  assert.deepEqual(table.keysFor('+attack'), ['MOUSE1', 'ENTER']);
  for (const [key] of DEFAULT_BINDS) assert.equal(table.resolve(key), null, key);
  assert.equal(table.resolve('p'), null); // 本来就没绑的键
});

test('键盘页列出的每个动作都有「本来的键」，默认键位里的每条指令也都有', () => {
  for (const group of BIND_GROUPS) for (const action of group.actions) assert.ok(CANON[action.command], action.command);
  for (const [, command] of DEFAULT_BINDS) assert.ok(CANON[command], command);
});

test('bind：把 f 改成购买，b 改成使用，互不影响别的键', () => {
  const table = new BindTable();
  table.bind('f', 'buy'); table.bind('b', '+use');
  assert.equal(table.custom, true);
  assert.deepEqual(table.resolve('f'), {command: 'buy', canon: 'KeyB'});
  assert.deepEqual(table.resolve('b'), {command: '+use', canon: 'KeyE'});
  assert.equal(table.resolve('e'), null);   // e 还是默认的「使用」
  assert.equal(table.resolve('w'), null);
});

test('unbind 以后这个键按了没反应；没有默认键的指令直接执行', () => {
  const table = new BindTable();
  table.unbind('b');
  assert.deepEqual(table.resolve('b'), {command: undefined, canon: undefined});
  table.bind('p', 'say 大家好');
  assert.deepEqual(table.resolve('p'), {command: 'say 大家好', canon: undefined});
  table.bind('MWHEELUP', '+jump');
  assert.deepEqual(table.resolve('MWHEELUP'), {command: '+jump', canon: 'Space'});
});

test('改回默认以后又变回「什么都不用做」', () => {
  const table = new BindTable();
  table.bind('f', 'buy'); assert.equal(table.custom, true);
  table.bind('f', 'impulse 100'); assert.equal(table.custom, false);
  table.unbindAll(); assert.equal(table.custom, true); assert.equal(table.get('w'), undefined);
  table.reset(); assert.equal(table.custom, false);
});

test('键盘页的指定：新键排第一，原来的第一个退到备用，再多的作废；抢了别的动作的键', () => {
  const table = new BindTable();
  table.assign('e', 'buy');                       // e 原来是「使用」
  assert.deepEqual(table.keysFor('buy'), ['e', 'b']);
  assert.deepEqual(table.keysFor('+use'), []);
  table.assign('p', 'buy');
  assert.deepEqual(table.keysFor('buy'), ['p', 'e']);
  assert.equal(table.get('b'), undefined);
  table.clear('buy');
  assert.deepEqual(table.keysFor('buy'), []);
});

test('存下来再读回来是同一张表；坏数据退回默认；Esc 和 ~ 存了也不认', () => {
  const table = new BindTable(); table.bind('f', 'buy'); table.unbind('t');
  const again = new BindTable(JSON.parse(JSON.stringify(table.toJSON())));
  assert.deepEqual(again.toJSON(), table.toJSON());
  assert.equal(new BindTable('乱七八糟').custom, false);
  const fixed = new BindTable([['ESCAPE', 'buy'], ['`', 'buy'], ['w', '+forward'], ['不存在的键', 'buy']]);
  assert.deepEqual(fixed.toJSON(), [['w', '+forward']]);
});

test('键名：浏览器的键码和原版键名互相对得上', () => {
  assert.equal(keyName('KeyW'), 'w'); assert.equal(keyName('Digit5'), '5'); assert.equal(keyName('F1'), 'F1');
  assert.equal(keyName('ControlLeft'), 'CTRL'); assert.equal(keyName('ControlRight'), 'CTRL');
  assert.equal(keyName('ArrowUp'), 'UPARROW'); assert.equal(keyName('Backslash'), '\\'); assert.equal(keyName('IntlRo'), undefined);
  assert.equal(parseKeyName('W'), 'w'); assert.equal(parseKeyName('mouse1'), 'MOUSE1'); assert.equal(parseKeyName('mwheelup'), 'MWHEELUP');
  assert.equal(parseKeyName('ctrl'), 'CTRL'); assert.equal(parseKeyName('~'), '`'); assert.equal(parseKeyName(';'), 'SEMICOLON');
  assert.equal(parseKeyName('f13'), undefined); assert.equal(parseKeyName('abc'), undefined);
});

test('指令的写法：引号、大小写、多余空格、两个别名', () => {
  assert.equal(normalizeCommand('"BUY"'), 'buy');
  assert.equal(normalizeCommand('impulse   100'), 'impulse 100');
  assert.equal(normalizeCommand('commandmenu'), '+commandmenu');
  assert.equal(normalizeCommand('centerview'), 'force_centerview');
  assert.equal(normalizeCommand('say Hello World'), 'say Hello World');
});

test('提示里的键名：没改过时一个字都不变，改过以后写现在的键', async () => {
  const {keyLabel, keyLabels, useBindTable} = await import('../src/ui/keybindTable');
  const table = new BindTable(); useBindTable(table);
  try {
    assert.equal(keyLabel('+use', 'E'), 'E');
    assert.equal(keyLabel('+attack', '鼠标左键'), '鼠标左键');
    assert.equal(keyLabel('+attack'), '鼠标左键');
    assert.equal(keyLabels(['+forward', '+moveleft', '+back', '+moveright'], 'WASD'), 'WASD');
    table.bind('f', 'buy');                       // 多绑一个键：B 还是第一个，提示不变
    assert.equal(keyLabel('buy', 'B'), 'B');
    table.unbind('b');                            // B 取消以后，提示改成 F
    assert.equal(keyLabel('buy', 'B'), 'F');
    table.assign('MOUSE3', '+use');               // 键盘页里指定：新键排第一
    assert.equal(keyLabel('+use', 'E'), '鼠标中键');
    table.clear('+jump');
    assert.equal(keyLabel('+jump', '空格'), '未绑定');
    table.unbind('w'); table.bind('t', '+forward');
    assert.equal(keyLabels(['+forward', '+moveleft', '+back', '+moveright'], 'WASD'), '↑ / A / S / D');   // w 取消后前进的第一个键是上箭头
    table.unbind('UPARROW');
    assert.equal(keyLabels(['+forward', '+moveleft', '+back', '+moveright'], 'WASD'), 'TASD');
    table.reset();
    assert.equal(keyLabel('buy', 'B'), 'B');
  } finally { useBindTable(undefined); }
  assert.equal(keyLabel('+use', 'E'), 'E');       // 没有表（手机、测试）时按默认
});

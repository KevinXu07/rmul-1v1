import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG, Match } from '../shared/match.ts';
import { LabTrace, labConfig, presets, type Lab } from '../shared/lab.ts';
import { integrateBall } from '../shared/robot.ts';
import { TICK } from '../shared/spec.ts';

function play(options:Partial<Lab>,team:0|1=1) {
  const cfg=labConfig({...options,duration:10});
  const m=new Match({...DEFAULT_CONFIG},cfg.seed,cfg);
  m.addBot(team,'target'); m.join(team?0:1,'tester'); m.ready(team?0:1);
  const trace=new LabTrace();
  for(let i=0;i<4000 && m.phase!=='over';i++){
    const live=m.phase==='fight';
    m.step();
    if(live) trace.record((m.world.tick-m.world.startTick)*TICK,m.world.robots[team],cfg);
  }
  assert.equal(m.phase,'over');
  return trace;
}
for(const [name,settings] of Object.entries(presets)) test(name,()=>{
  for(const team of [0,1] as const) {
    const trace=play(settings,team);
    const cfg=labConfig(settings), last=trace.samples.at(-1)!;
    assert.ok(trace.rows.flat().every(Number.isFinite));
    assert.equal(last.shots>0,cfg.gun!=='off');
    assert.equal(trace.distance>0.5,cfg.route!=='still');
    if(cfg.spin!=='off') assert.ok(trace.samples.some(s=>s.w>4));
    if(cfg.spin==='reverse') assert.ok(trace.samples.some(s=>s.w< -4));
    if(cfg.gun==='off') assert.equal(last.t,10);
    if(cfg.route==='circle') assert.ok(Math.max(...trace.samples.map(s=>Math.abs(s.y)-1.55))<0.25);
  }
});
test('固定种子重复走位，换种子改变路径',()=>{
 const a=play({seed:17});
 assert.deepEqual(a.samples,play({seed:17}).samples);
 assert.notDeepEqual(a.samples,play({seed:18}).samples);
});
test('无阻力自由落体和横风偏移',()=>{
 const p=integrateBall([0,0,1],[1,0,0],0.1,labConfig({drag:0}));
 assert.ok(Math.abs(p[2]-(1-9.81*0.005))<1e-10);
 const q=integrateBall([0,0,1],[0,20,0],0.01,labConfig({windX:3}));
 assert.ok(q[0]>0 && q[1]<0.2);
});
test('恒速预测按过去样本计分',()=>{
 const trace=new LabTrace(),cfg=labConfig();
 const r=new Match(DEFAULT_CONFIG,12).world.robots[0];
 for(let i=0;i<=120;i++){ r.x=i*TICK; r.vx=1; trace.record(r.x,r,cfg); }
 assert.ok(trace.mean(10)<1e-10);
 assert.ok(Math.abs(trace.mean(11)-0.2)<1e-10);
});

test('仅靶场耐久测试禁用热量，保留弹量、有效命中判定与标准规则',()=>{
  const standard=new Match(DEFAULT_CONFIG,42).world.rules;
  const cfg=labConfig({endurance:true,duration:10,route:'still'});
  const m=new Match({...DEFAULT_CONFIG,aimAssist:false},42,cfg);
  assert.equal(labConfig().endurance,false);
  assert.equal(labConfig(JSON.parse('{"endurance":"false"}')).endurance,false);
  assert.equal(standard.hp,200);
  assert.equal(standard.heatPerShot,10);
  assert.deepEqual(m.world.rules,{...standard,matchTime:10,hp:5000,heatPerShot:0});
  assert.deepEqual(m.world.robots.map(r=>r.hp),[5000,5000]);
  m.join(0,'player');m.addBot(1,'target');m.ready(0);
  for(let seq=1;seq<=4000 && m.phase!=='over';seq++){
    if(m.phase==='fight')m.input(0,[{seq,mx:0,my:0,fire:true,yaw:0,pitch:0,boost:false,spin:false}]);
    m.step();
  }
  const r=m.world.robots[0];
  assert.ok(r.shots>=100);
  assert.equal(r.heat,0);
  assert.equal(r.heatLock,0);
  assert.equal(r.ammo,standard.ammo-r.shots);
  assert.equal(r.hits,0);
  assert.equal(m.meta.results[0].time,10);
  assert.equal(new Match(DEFAULT_CONFIG,42,labConfig()).world.rules.hp,200);
});

test('靶场参数拒绝无效选项并限制数值范围', () => {
  const cfg = labConfig(JSON.parse('{"route":["wave"],"spin":"unknown","gun":"__proto__","duration":999,"grip":-1}'));
  assert.equal(cfg.route, 'random');
  assert.equal(cfg.spin, 'off');
  assert.equal(cfg.gun, 'off');
  assert.equal(cfg.duration, 120);
  assert.equal(cfg.grip, 0.15);
  assert.deepEqual(labConfig(JSON.parse('null')), labConfig());
});

test('定时靶场再来一场复用种子，重置裁判和靶机状态', () => {
  const lab = labConfig({ route: 'random', seed: 1337, duration: 10 });
  const match = new Match({ ...DEFAULT_CONFIG }, lab.seed, lab);
  match.join(1, 'player');
  match.addBot(0, 'target');
  const run = () => {
    match.ready(1);
    const path = [];
    for (let i = 0; i < 4000 && match.phase !== 'over'; i++) {
      match.step();
      const target = match.world.robots[0];
      if (match.phase === 'fight') path.push([target.x, target.y]);
    }
    assert.equal(match.meta.results.length, 1);
    assert.equal(match.world.target, 0);
    assert.ok(path.length >= 1200);
    return path;
  };
  const before = run();
  match.rematch();
  assert.deepEqual(run(), before);
});

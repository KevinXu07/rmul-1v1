import type { Robot } from './robot.ts';
import { TICK } from './spec.ts';

export const routes = { still: '定点', sweep: '横移往返', wave: '正弦摆动', circle: '绕圈', random: '全场随机', dodge: '急停变向' };
export const spins = { off: '关闭', fixed: '恒速', variable: '变速', reverse: '周期反转' };
export const guns = { off: '关闭', pulse: '间歇', auto: '持续' };
export const knobs = {
  speed: ['移动指令', 10, 100, 5, 65, '%'],
  interval: ['换向间隔', 0.4, 4, 0.1, 1.6, 's'],
  omega: ['旋转指令', 2, 14, 0.5, 9.5, 'rad/s'],
  horizon: ['预测时长', 50, 500, 50, 200, 'ms'],
  duration: ['单局时长', 10, 120, 5, 30, 's'],
  grip: ['摩擦系数', 0.15, 1.2, 0.05, 0.9, ''],
  roll: ['滚动阻力', 0, 20, 1, 5, 'N'],
  gravity: ['重力加速度', 1, 15, 0.01, 9.81, 'm/s²'],
  windX: ['横风 X', -8, 8, 0.5, 0, 'm/s'],
  windY: ['纵风 Y', -8, 8, 0.5, 0, 'm/s'],
  drag: ['二次阻力系数', 0, 0.06, 0.001, 0.021, '1/m'],
  spread: ['发射散布', 0, 10, 0.1, 2.4, 'mrad'],
  sigma: ['初速标准差', 0, 1, 0.05, 0.2, 'm/s'],
  exposure: ['画面增益', 0.2, 2, 0.05, 1, '×'],
  noise: ['图传噪声', 0, 6, 0.25, 1, '×'],
  flicker: ['灯光波动', 0, 60, 5, 0, '%'],
} as const;
export type Field = keyof typeof knobs;
export type Lab = Record<Field,number> & { endurance:boolean; seed:number; route:keyof typeof routes; spin:keyof typeof spins; gun:keyof typeof guns };
export const presets: Record<string,Partial<Lab>> = {
  '定点校验': {route:'still'}, '横移往返': {route:'sweep'}, '正弦摆动': {route:'wave'},
  '绕圈移动': {route:'circle'}, '随机走位': {}, '急停变向': {route:'dodge',interval:0.8},
  '原地小陀螺': {route:'still',spin:'fixed'}, '移动小陀螺': {spin:'variable'},
  '随机反击': {gun:'auto'}, '旋转对抗': {spin:'reverse',gun:'pulse',route:'dodge'},
  '湿滑横风': {grip:0.25,roll:2,windX:4,windY:-2}, '暗光干扰': {exposure:0.55,noise:3,flicker:25},
};
export function labConfig(raw: Partial<Lab> = {}): Lab {
  if (!raw || typeof raw !== 'object') raw = {};
  const x = {endurance:raw.endurance===true,seed: 42, route:'random', spin:'off', gun:'off'} as Lab;
  for (const k of Object.keys(knobs) as Field[]) {
    const [,lo,hi,,def] = knobs[k], v = raw[k];
    x[k] = typeof v === 'number' && Number.isFinite(v) ? Math.min(hi,Math.max(lo,v)) : def;
  }
  if (typeof raw.seed === 'number' && Number.isFinite(raw.seed)) x.seed = raw.seed >>> 0;
  if (typeof raw.route === 'string' && Object.hasOwn(routes,raw.route)) x.route=raw.route;
  if (typeof raw.spin === 'string' && Object.hasOwn(spins,raw.spin)) x.spin=raw.spin;
  if (typeof raw.gun === 'string' && Object.hasOwn(guns,raw.gun)) x.gun=raw.gun;
  return x;
}

// 每个物理步只记录当前状态。到期后才对历史预测评分，不读取未来路径。
export class LabTrace {
  samples: {t:number;x:number;y:number;vx:number;vy:number;w:number;shots:number;hp:number}[]=[];
  rows: number[][]=[];
  distance=0;
  record(t:number,r:Robot,lab:Lab) {
    const {x,y,vx,vy,w,shots,hp}=r, last=this.samples.at(-1);
    if(last) this.distance+=Math.hypot(x-last.x,y-last.y);
    const n=Math.round(lab.horizon/1000/TICK), past=this.samples[this.samples.length-n];
    this.samples.push({t,x,y,vx,vy,w,shots,hp});
    if(!past) return;
    const px=past.x+past.vx*n*TICK, py=past.y+past.vy*n*TICK;
    this.rows.push([t,x,y,vx,vy,w,shots,hp,px,py,Math.hypot(px-x,py-y),Math.hypot(past.x-x,past.y-y)]);
  }
  mean(i:number) { return this.rows.reduce((a,b)=>a+b[i],0)/Math.max(1,this.rows.length); }
  csv() { return ['time_s,x_m,y_m,vx_mps,vy_mps,omega_radps,shots,hp,pred_x_m,pred_y_m,error_m,hold_error_m',
    ...this.rows.map(row=>row.map(v=>v.toFixed(5)).join(','))].join('\n'); }
}

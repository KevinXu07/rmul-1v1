import { knobs, labConfig, presets, routes, spins, guns, type Field, type Lab, type LabTrace } from '../../shared/lab.ts';
import { button, el, seg, slider } from './dom.ts';

const key='rmul-lab-v1';
function load():Lab {
  try { return labConfig(JSON.parse(localStorage.getItem(key) || '{}')); }
  catch { return labConfig(); }
}

export function labPanel(start:(cfg:Lab)=>void, back:()=>void): HTMLElement {
  const box=el('div','range-lab');
  let cfg=load();
  const summary=el('p','lab-summary');
  function save() {
    summary.textContent = routes[cfg.route]+'  ·  '+'旋转'+spins[cfg.spin]+'  ·  '+guns[cfg.gun]+'开火  ·  '+cfg.duration+' 秒'+(cfg.endurance?' · 5000 HP · 无热量':'');
    try { localStorage.setItem(key,JSON.stringify(cfg)); } catch { /* 仍可在当前页测试 */ }
  }
  function draw() {
    const grid=el('div','lab-presets');
    for(const [name,settings] of Object.entries(presets)) {
      const preset=labConfig({...settings,seed:cfg.seed,endurance:cfg.endurance});
      const b=button(name,'',()=>{cfg=preset;draw();});
      b.setAttribute('aria-pressed',String(JSON.stringify(cfg)===JSON.stringify(preset)));
      grid.append(b);
    }
    const change=()=>{grid.querySelectorAll('button').forEach(b=>b.setAttribute('aria-pressed','false'));save();};
    const seed=el('input','text'); seed.type='number'; seed.min='0'; seed.max='4294967295';
    seed.value=String(cfg.seed); seed.setAttribute('aria-label','随机种子');
    seed.onchange=()=>{cfg.seed=Number(seed.value)>>>0;seed.value=String(cfg.seed);save();};
    const shuffle=button('换种子','link',()=>{cfg.seed=Math.floor(Math.random()*1e6);seed.value=String(cfg.seed);save();});
    function group(name:string,fields:Field[]) {
      const d=el('details','lab-group',el('summary','',name));
      for(const field of fields) {
        const [label,min,max,step,,unit]=knobs[field];
        d.append(slider(label,min,max,step,cfg[field],v=>v+' '+unit,v=>{cfg[field]=v;change();}));
      }
      return d;
    }
    const route=el('select','text');
    route.setAttribute('aria-label','走位');
    for(const [k,v] of Object.entries(routes)) route.add(new Option(v,k));
    route.value=cfg.route;
    route.onchange=()=>{cfg.route=route.value as Lab['route'];change();};
    const file=el('input'); file.type='file'; file.accept='.json'; file.hidden=true;
    const message=el('div','lab-help');
    file.onchange=async()=>{
      try {
        const f=file.files?.[0];
        if(!f || f.size>16384) throw Error();
        const raw=JSON.parse(await f.text());
        if (!raw || !Number.isInteger(raw.seed) || typeof raw.route !== 'string' || !Object.hasOwn(routes,raw.route)) throw Error();
        cfg=labConfig(raw); draw();
      } catch { message.textContent='无法读取参数，请选用靶场结算导出的 JSON 文件。'; }
    };
    box.replaceChildren(file,
      el('div','lab-head',button('返回训练','link',back),button('导入参数','link',()=>file.click()),button('恢复默认','link',()=>{cfg=labConfig();draw();})),
      message,grid,
      el('div','row',el('span','lab','走位'),route),
      seg('靶场规则',[[0,'标准'],[1,'无热量 · 5000 HP']],Number(cfg.endurance),v=>{cfg.endurance=!!v;change();}),
      seg('小陀螺',Object.entries(spins) as [Lab['spin'],string][],cfg.spin,v=>{cfg.spin=v;change();}),
      seg('开火',Object.entries(guns) as [Lab['gun'],string][],cfg.gun,v=>{cfg.gun=v;change();}),
      el('div','row lab-seed',el('span','lab','随机种子'),seed,shuffle),
      group('运动、预测与时长',['speed','interval','omega','horizon','duration']),
      group('地面、重力与风场',['grip','roll','gravity','windX','windY','drag']),
      group('发射与图传',['spread','sigma','exposure','noise','flicker']),
      el('p','lab-help','单局沿用人机页的出场方、规则和自瞄开关。预设保留种子与靶场规则。间歇开火每 2 秒开放 0.6 秒，仍受视野、热量和弹量限制。'),
      el('div','lab-run',summary,button('开始靶场测试','go',()=>start({...cfg})))
    );
    save();
  }
  draw(); return box;
}

export function report(cfg:Lab,trace:LabTrace):HTMLElement {
  const b=el('div','lab-report');
  const cm=(i:number)=>(trace.mean(i)*100).toFixed(1)+' cm';
  const save=(ext:string,data:string)=>{
    const a=el('a');a.href=URL.createObjectURL(new Blob([data],{type:'text/plain;charset=utf-8'}));
    a.download='rmul-'+cfg.seed+'.'+ext; a.click(); setTimeout(()=>URL.revokeObjectURL(a.href),2000);
  };
  if(cfg.endurance)b.append(el('b','','无热量 · 双方 5000 HP · 仅统计裁判有效命中'));
  b.append(el('b','',routes[cfg.route]+' · 种子 '+cfg.seed+' · 路程 '+trace.distance.toFixed(2)+' m'),
    el('div','',cfg.horizon+' ms 后平均位置误差（模拟器真值）'),
    el('div','lab-summary',trace.rows.length ? '匀速预测 '+cm(10)+'　保持原位 '+cm(11) : '样本不足'),
    button('轨迹 CSV','link',()=>save('csv',trace.csv())),
    button('参数 JSON','link',()=>save('json',JSON.stringify(cfg,null,2))));
  return b;
}

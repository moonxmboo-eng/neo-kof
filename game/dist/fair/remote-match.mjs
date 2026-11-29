const sides = ['p1','p2'];
const fields = ['left','right','up','down','forward','back','light','heavy','dodge','sp1','sp2','super','maxSuper','burst'];
const offline = '当前页面未连接陪练裁判。';
const isCoach = value => /^(T0|L[1-5])$/.test(value);

export function matchNotice(message) {
  let notice = document.getElementById('referee-notice');
  if (!notice && message) {
    notice=document.createElement('div');
    notice.id='referee-notice'; notice.setAttribute('role','status');
    notice.style.cssText='position:fixed;bottom:1rem;left:50%;transform:translateX(-50%);max-width:min(90vw,42rem);padding:.65rem 1rem;background:#191a2a;color:white;border:1px solid #68738b;z-index:20;pointer-events:none';
    document.body.append(notice);
  }
  if (notice) {notice.textContent=message; notice.hidden=!message;}
}
export async function practiceRequest(path, body, signal) {
  const res=await fetch('/api/practice/'+path,{method:body===undefined?'GET':'POST',
    headers:body===undefined?{}:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),
    cache:'no-store',credentials:'same-origin', signal:signal ?? AbortSignal.timeout(path==='benchmark'?130000:12000)});
  let value;
  try {value=await res.json();} catch {throw Error(offline);}
  if (!res.ok) throw Error(value.error || offline);
  return value;
}
export async function availableFor(selection) {
  const protectedMode=['training','arcade','survival'].includes(selection.mode) || [selection.p1Ctrl,selection.p2Ctrl].some(isCoach);
  if (protectedMode) {
    try {
      const status=await practiceRequest('status',undefined,AbortSignal.timeout(3500));
      if (!status.practice || status.edition!=='fairplay-4') throw Error(offline);
    } catch {
      const local = ['127.0.0.1','localhost','[::1]'].includes(location.hostname);
      const installed = 'http://127.0.0.1:5187/';
      matchNotice(local
        ? '当前为离线客户端。运行「启动霓虹拳皇.bat」可连接本机官方陪练；本地双人和脚本互打可直接开局。'
        : '当前页面未连接陪练裁判。请打开组织者提供的比赛网址。');
      if (local && location.port !== '5187') {
        const notice = document.getElementById('referee-notice');
        const link = document.createElement('a');
        link.href = installed;
        link.textContent = '打开本机陪练';
        link.style.cssText = 'margin-inline-start:.75rem;color:#8be7ff;pointer-events:auto';
        notice.append(' ', link);
      }
      return false;
    }
  }
  matchNotice('');
  return true;
}

function humanKeys(raw) {
  const input={};
  for (const key of fields) if (raw?.[key]===true) input[key]=true;
  if (input.left && input.right) {delete input.left;delete input.right;}
  if (input.up && input.down) {delete input.up;delete input.down;}
  if (input.forward && input.back) {delete input.forward;delete input.back;}
  if (input.left || input.right) {delete input.forward;delete input.back;}
  return input;
}

// Complete the local renderer's shape with neutral values. These fields never travel from the referee.
function renderView(result) {
  const snap=result.snapshot;
  for (const side of sides) {
    const f=snap[side];
    Object.assign(f,{displayHp:f.hp,stateFrame:f.moveFrame || 0,maxModeFrames:f.inMaxMode ? 1 : 0,
      hitstopFrames:0,invincibleFrames:0,stunFrames:0,superArmorHits:0,comboDamage:0,lastFrameAdvantage:0});
  }
  Object.assign(snap,{superFlashFrames:0,superFlashActor:null,superFlashMoveName:null});
  return result;
}

export function protectController(controller) {
  const localStart=controller.startMatch.bind(controller);
  const localAdvance=controller.advanceRealtimeMs.bind(controller);
  const localStep=controller.stepFrame.bind(controller);
  const localSnapshot=controller.getDebugSnapshot.bind(controller);
  const localState=controller.getState.bind(controller);
  const localReset=controller.resetRound.bind(controller);
  const localTraining=controller.setTrainingOptions.bind(controller);
  let generation=0, id='', view=null, creating=false, busy=false, failed=false, accumulator=0;
  let pending=[], continuation=null, lastSurvival=null;
  const protectedMatch=()=>sides.some(side=>controller.controlTypes[side]==='ai');
  function close(token) {
    if (token) practiceRequest('live/'+token+'/end',{}).catch(()=>{});
  }
  function invalidate() {
    generation++;
    if (id && id!==lastSurvival) close(id);
    id='';view=null;creating=false;busy=false;failed=false;pending=[];accumulator=0;
  }
  function sideSpec(side) {
    const type=controller.controlTypes[side];
    if (type==='ai') {
      const meta=controller.aiControllers[side];
      return {kind:'coach',level:meta.level,behavior:meta.behavior};
    }
    if (type==='script') return {kind:'script',source:controller.scriptBots[side].source};
    return {kind:'human'};
  }
  function spec() {
    const cfg=controller.getConfig();
    const request={p1:sideSpec('p1'),p2:sideSpec('p2'),p1Char:cfg.p1Char,p2Char:cfg.p2Char,
      rounds:cfg.roundsToWin??2,roundSeconds:Math.round((cfg.roundFrames??5940)/60)};
    if ([request.p1.level,request.p2.level].includes('T0') && cfg.training) request.training=cfg.training;
    if (continuation) request.continuation=continuation;
    return request;
  }
  function setFailure(error,version) {
    if (version!==generation) return;
    failed=true;pending=[];matchNotice(error.message || offline);
  }
  async function start() {
    if (creating || id || failed) return;
    creating=true;
    const version=generation;
    try {
      const opened=await practiceRequest('live',spec());
      if (version!==generation) {close(opened.id);return;}
      id=opened.id;view=renderView(opened);continuation=null;lastSurvival=null;matchNotice('');
    } catch(error) {setFailure(error,version);}
    finally {if(version===generation) creating=false;}
  }
  function sample(overrides) {
    const result={};
    for (const side of sides) {
      const type=controller.controlTypes[side];
      if (type==='human' || type==='manualApi') result[side]=humanKeys(overrides?.[side] ?? (type==='manualApi' ? controller.manualApiInputs[side] : controller.humanInputs[side]));
    }
    return result;
  }
  async function pump() {
    if (!id || busy || failed || !pending.length || view.snapshot.matchOver) return;
    busy=true;
    const version=generation;
    try {
      const result=await practiceRequest('live/'+id+'/step',{frame:view.snapshot.frame,inputs:pending.splice(0,8)});
      if (version!==generation) return;
      view=renderView(result);
      for(const listener of controller.listeners) listener({frame:view.snapshot.frame, events:view.events, snapshot:view.snapshot});
    } catch(error) {setFailure(error,version);}
    finally {if(version===generation){busy=false;if(pending.length) void pump();}}
  }
  function enqueue(count,overrides) {
    if (!id) {void start();return 0;}
    if (failed || view.snapshot.matchOver) return 0;
    const size=Math.min(count,12-pending.length);
    for(let n=0;n<size;n++) pending.push(sample(overrides));
    void pump();
    return size;
  }
  controller.startMatch=cfg=>{
    const carry=cfg.survivalContinuation && id && view?.snapshot.matchResult?.winner==='p1' ? id : null;
    if (lastSurvival && lastSurvival!==carry) close(lastSurvival);
    lastSurvival=carry; invalidate(); continuation=carry;
    return localStart(cfg);
  };
  for (const key of ['setHumanControl','setBuiltinAI','setBotScript','setManualAction']) {
    const original=controller[key].bind(controller);
    controller[key]=(...args)=>{
      // Updating held manual buttons is part of the existing session.
      if (key!=='setManualAction' || controller.controlTypes[args[0]]!=='manualApi') invalidate();
      return original(...args);
    };
  }
  controller.resetRound=()=>{if(protectedMatch())invalidate();return localReset();};
  controller.setTrainingOptions=options=>{
    if (protectedMatch()) {
      controller.config.training={...controller.config.training,...options};
      invalidate();
    }
    return localTraining(options);
  };
  controller.getDebugSnapshot=()=>protectedMatch() && view ? view.snapshot : localSnapshot();
  controller.getProtectedHistory=()=>protectedMatch() ? view?.history??[] : controller.getSimulation().getInputHistory('p1');
  controller.getState=side=>{
    if (!protectedMatch()) return localState(side);
    if (controller.controlTypes[side]==='ai') throw Error('对手私有视角不可读');
    return view?.observations?.[side] ?? null;
  };
  controller.advanceRealtimeMs=ms=>{
    if (!protectedMatch()) return localAdvance(ms);
    if (controller.paused || controller.stepMode!=='realtime' || failed) return [];
    accumulator=Math.min(8,accumulator+Math.min(ms,80)*Math.min(2,controller.speed)*.06);
    const steps=Math.floor(accumulator);
    if (!steps) return [];
    const count=enqueue(steps);
    accumulator-=count;
    return count ? [true] : [];
  };
  controller.stepFrame=(p1,p2)=>{
    if (!protectedMatch()) return localStep(p1,p2);
    if (id) enqueue(1,{p1,p2}); else void start().then(()=>{if(id)enqueue(1,{p1,p2});});
    return {frame:view?.snapshot.frame??0,events:[],snapshot:controller.getDebugSnapshot()};
  };
  return controller;
}

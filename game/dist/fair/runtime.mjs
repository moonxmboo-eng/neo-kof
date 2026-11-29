import {assemble,registrationSource} from './compiler.mjs';
export {registrationSource};
import {executeProgram} from './engine.mjs';

export function compileBotScript(source,name='custom-bot') {
  let program=null, compileError=null, memory=Object.create(null), fault=null;
  try {program=assemble(source);} catch(error){compileError=error.message;}
  return {
    name,source,compileError,
    resetMemory(){memory=Object.create(null);fault=null;},
    execute(obs) {
      const stats={opsUsed:0},t=performance.now();let action={},error=compileError??fault,budgetExceeded=false;
      if(!error){
        try {action=executeProgram(program,obs,memory,null,stats);}
        catch(e){error=e.message;budgetExceeded=e.budget===true;fault=error;}
      }
      const elapsedMs=performance.now()-t;
      return {action,opsUsed:stats.opsUsed,elapsedMs,perfWarning:elapsedMs>6,budgetExceeded,error};
    }
  };
}
// Player code only needs metadata to configure a hosted seat.
export function makeCoach(level, behavior, seed, roster) {
  const info = roster.find(row => row.id === level);
  if (!info) throw Error('未知陪练等级');
  return {id:'builtin-'+level, name:info.name, level, behavior, reactionDelayFrames:info.reactionDelayFrames,
    reset() {}, decide() {throw Error('官方陪练由裁判端运行');}};
}
export function safeRegistration(controller,side,name,decision) {
  if(!['p1','p2'].includes(side))throw Error('side 必须是 p1 或 p2');
  const source=registrationSource(decision);
  const compiled=compileBotScript(source,String(name));
  if(compiled.compileError)throw Error(compiled.compileError);
  return controller.setBotScript(side,String(name),source,4);
}
export function checkedDelay(delay=4){if(delay!==4)throw Error('自定义脚本使用 4 帧观测延迟');return 4;}


import {assemble,registrationSource} from './compiler.mjs';
export {registrationSource};
import {executeProgram} from './engine.mjs';

function compileScript(source, name, timed) {
  let program = null;
  let compileError = null;
  let memory = Object.create(null);
  let fault = null;
  try { program = assemble(source); }
  catch (error) { compileError = error.message; }
  return {
    name, source, compileError,
    resetMemory() { memory = Object.create(null); fault = null; },
    execute(obs) {
      const stats = { opsUsed: 0 };
      const start = timed ? performance.now() : 0;
      let action = {};
      let error = compileError ?? fault;
      let budgetExceeded = false;
      if (!error) {
        try { action = executeProgram(program, obs, memory, null, stats); }
        catch (failure) {
          error = failure.message;
          budgetExceeded = failure.budget === true;
          fault = error;
        }
      }
      if (!timed) return { action, budgetExceeded, error };
      const elapsedMs = performance.now() - start;
      return { action, opsUsed: stats.opsUsed, elapsedMs, perfWarning: elapsedMs > 6, budgetExceeded, error };
    }
  };
}
export function compileBotScript(source, name = 'custom-bot') {
  return compileScript(source, name, true);
}
export function compileBenchmarkBotScript(source) {
  return compileScript(source, 'custom-bot', false);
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

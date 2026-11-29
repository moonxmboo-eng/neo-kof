// The compiler and interpreter share these opcodes. Scripts have no host object or callable value.
export const OP=Object.freeze({
  constant:0, read:1, store:2, field:3, index:4, binary:5, unary:6, jump:7,
  whenFalse:8, whenTrue:9, pop:10, copy:11, output:12, finish:13, math:14,
  loadMemory:15, saveMemory:16, array:17, random:18, whenDefined:19, publicField:20,
  readPublicField:21, readTwoPublicFields:22, binaryConstant:23, returnOutput:24
});
export const BUTTONS=Object.freeze(['left','right','up','down','forward','back','light','heavy','dodge','sp1','sp2','super','maxSuper','burst']);
export const BUDGET=20000;
export const MATH=Object.freeze({abs:Math.abs,min:Math.min,max:Math.max,floor:Math.floor,ceil:Math.ceil,round:Math.round,sign:Math.sign,trunc:Math.tr});
export const BINARY=Object.freeze(['+','-','*','/','%','<','<=','>','>=','===','!==','==','!=']);
export const UNARY=Object.freeze(['!','-','+']);
// Compiled fields address this immutable allowlist instead of the program's literals.
const PUBLIC_FIELDS=Object.freeze(Object.setPrototypeOf(
  'frame roundFrame roundTimerFrames stageWidth distance self opponent projectiles side characterId x y vx vy facing grounded crouching hp maxHp guard maxGuard meter maxMeter maxModeFrames state moveId moveFrame remainingFrames canCancel invulnerable superArmorHits comboCount inMaxMode owner radius id length'.split(' '), null));
const publicFieldIds=new Map();
for (let id=0; id<PUBLIC_FIELDS.length; id++) publicFieldIds.set(PUBLIC_FIELDS[id],id);
export function publicFieldId(name) { return publicFieldIds.get(name); }
export function validName(name) {
  return typeof name==='string' && /^[A-Za-z_$][\w$]{0,47}$/.test(name) &&
    !['__proto__','constructor','prototype','__defineGetter__','__defineSetter__','__lookupGetter__','__lookupSetter__','caller','callee','arguments'].includes(name);
}
function scalar(x) { return x===null || x===undefined || typeof x==='boolean' || (typeof x==='number' && Number.isFinite(x)) || (typeof x==='string' && x.length<=128); }
function number(x) { if(!Number.isFinite(x)) throw Error('需要有限数值'); return x; }
function binary(op,a,b) {
  switch(op) {
    case 0:return number(number(a)+number(b)); case 1:return number(number(a)-number(b)); case 2:return number(number(a)*number(b));
    case 3:return number(number(a)/number(b)); case 4:return number(number(a)%number(b));
    case 5:return number(a)<number(b); case 6:return number(a)<=number(b); case 7:return number(a)>number(b); case 8:return number(a)>=number(b);
    case 9:case 11:return a===b; case 10:case 12:return a!==b;
    default:throw Error('无效运算');
  }
}
// Cache only the name check. The receiver and its own property are checked on every read.
const fieldNamesByProgram=new WeakMap();
function safeField(object,key,fieldNames) {
  if (Array.isArray(object) && key==='length') return object.length;
  if (!object || typeof object!=='object') throw Error('不可读取这个观测字段');
  if (!fieldNames.has(key)) {
    if (!validName(key)) throw Error('不可读取这个观测字段');
    // The compiler exposes fewer than 64 names; bound the cache for direct bytecode callers.
    if (fieldNames.size<64) fieldNames.add(key);
  }
  if (!Object.hasOwn(object,key)) throw Error('不可读取这个观测字段');
  return object[key];
}
function readPublicField(object,id) {
  const key=typeof id==='number' ? PUBLIC_FIELDS[id] : undefined;
  if (Array.isArray(object) && key==='length') return object.length;
  if (!key || !object || typeof object!=='object' || !Object.hasOwn(object,key)) throw Error('不可读取这个观测字段');
  return object[key];
}
function readIndex(object,key) {
  if (!Array.isArray(object) || !Number.isSafeInteger(key) || key<0 || key>=object.length) throw Error('数组索引越界');
  return object[key];
}
const certifiedReturnKeys = new WeakSet();
export function certifyReturnKeys(keys) {
  const copy = [...keys];
  if (copy.some(key => !BUTTONS.includes(key))) throw Error('必须返回按键对象');
  certifiedReturnKeys.add(Object.freeze(copy));
  return copy;
}
function makeOutput(keys, stack) {
  const action = Object.create(null);
  for (let i = keys.length - 1; i >= 0; --i) {
    const value = stack.pop();
    if (typeof value !== 'boolean') throw Error('按键必须是布尔值');
    if (value) action[keys[i]] = true;
  }
  return action;
}
function validateAction(action) {
  if(!action || Object.getPrototypeOf(action)!==null || Object.keys(action).some(k=>!BUTTONS.includes(k)||action[k]!==true))throw Error('必须返回按键对象');
}
function finishAction(action, memory, dirty) {
  if(action.left&&action.right || action.up&&action.down || action.forward&&action.back || (action.forward||action.back)&&(action.left||action.right))throw Error('方向输入冲突');
  if (dirty) Object.assign(memory, dirty);
  return action;
}
function budgetFault() {
  const error = Error('每帧指令预算超限');
  error.budget = true;
  throw error;
}
export function executeProgram(program,obs,memory,context,stats) {
  const code=program.code, literals=program.literals, locals=Array(program.slots);
  locals[0]=obs;
  if(context){locals[1]=context.level;locals[2]=context.behavior;locals[3]=context.tier;}
  const stack=[];let pc=0,ops=0,dirty=null,fieldNames=fieldNamesByProgram.get(program);
  try {
    while(pc<code.length){
      if (++ops > BUDGET) budgetFault();
      const cmd=code[pc++],arg=code[pc++];
      switch(cmd){
        case OP.constant:stack.push(literals[arg]);break;
        case OP.read:stack.push(locals[arg]);break;
        case OP.store:locals[arg]=stack[stack.length-1];break;
        case OP.field:
          if (!fieldNames) {
            fieldNames=new Set();
            fieldNamesByProgram.set(program,fieldNames);
          }
          stack.push(safeField(stack.pop(),literals[arg],fieldNames));
          break;
        case OP.publicField:stack.push(readPublicField(stack.pop(),arg));break;
        // The dispatch paid for the local read. Charge each field before touching it.
        case OP.readPublicField:
          if (++ops > BUDGET) budgetFault();
          stack.push(readPublicField(locals[arg], code[pc + 1]));
          pc += 2;
          break;
        case OP.readTwoPublicFields:{
          if (++ops > BUDGET) budgetFault();
          const object = readPublicField(locals[arg], code[pc + 1]);
          if (++ops > BUDGET) budgetFault();
          stack.push(readPublicField(object, code[pc + 3]));
          pc += 4;
          break;
        }
        case OP.index:{const key=stack.pop();stack.push(readIndex(stack.pop(),key));break;}
        case OP.binary:{const b=stack.pop();stack.push(binary(arg,stack.pop(),b));break;}
        case OP.binaryConstant:{
          const right = literals[arg];
          if (++ops > BUDGET) budgetFault();
          stack.push(binary(code[pc + 1], stack.pop(), right));
          pc += 2;
          break;
        }
        case OP.unary:{const a=stack.pop();stack.push(arg===0?!a:arg===1?-number(a):number(a));break;}
        case OP.jump:pc=arg;break;
        case OP.whenFalse:if(!stack.pop())pc=arg;break;
        case OP.whenTrue:if(stack.pop())pc=arg;break;
        case OP.whenDefined:if(stack.pop()!=null)pc=arg;break;
        case OP.pop:stack.pop();break;
        case OP.copy:stack.push(stack[stack.length-1]);break;
        case OP.output:stack.push(makeOutput(literals[arg], stack));break;
        case OP.finish:{
          const action = stack.pop();
          validateAction(action);
          return finishAction(action, memory, dirty);
        }
        case OP.returnOutput:{
          const keys = literals[arg];
          const action = makeOutput(keys, stack);
          if (++ops > BUDGET) budgetFault();
          // Only frozen compiler keys permit eliding the redundant own-key scan.
          if (!certifiedReturnKeys.has(keys)) validateAction(action);
          return finishAction(action, memory, dirty);
        }
        case OP.math:{const [name,count]=literals[arg],args=stack.splice(stack.length-count,count);stack.push(number(MATH[name](...args.map(number))));break;}
        case OP.loadMemory:{const key=literals[arg];stack.push(dirty&&Object.hasOwn(dirty,key)?dirty[key]:memory[key]);break;}
        case OP.saveMemory:{
          const key=literals[arg],v=stack[stack.length-1];if(!scalar(v))throw Error('记忆只接受标量');
          (dirty??=Object.create(null))[key]=v;break;
        }
        case OP.array:stack.push(stack.splice(stack.length-arg,arg));break;
        case OP.random:if(!context)throw Error('未授权操作');stack.push(context.random());break;
        default:throw Error('未知指令');
      }
    }
    throw Error('本帧没有返回按键');
  } finally {stats.opsUsed=Math.min(ops,BUDGET);}
}

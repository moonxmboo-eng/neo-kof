// The compiler and interpreter share these opcodes. Scripts have no host object or callable value.
export const OP=Object.freeze({
  constant:0, read:1, store:2, field:3, index:4, binary:5, unary:6, jump:7,
  whenFalse:8, whenTrue:9, pop:10, copy:11, output:12, finish:13, math:14,
  loadMemory:15, saveMemory:16, array:17, random:18, whenDefined:19
});
export const BUTTONS=Object.freeze(['left','right','up','down','forward','back','light','heavy','dodge','sp1','sp2','super','maxSuper','burst']);
export const BUDGET=20000;
export const MATH=Object.freeze({abs:Math.abs,min:Math.min,max:Math.max,floor:Math.floor,ceil:Math.ceil,round:Math.round,sign:Math.sign,trunc:Math.tr});
export const BINARY=Object.freeze(['+','-','*','/','%','<','<=','>','>=','===','!==','==','!=']);
export const UNARY=Object.freeze(['!','-','+']);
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
function safeField(object,key) {
  if (Array.isArray(object) && key==='length') return object.length;
  if (!object || typeof object!=='object' || !validName(key) || !Object.hasOwn(object,key)) throw Error('不可读取这个观测字段');
  return object[key];
}
function readIndex(object,key) {
  if (!Array.isArray(object) || !Number.isSafeInteger(key) || key<0 || key>=object.length) throw Error('数组索引越界');
  return object[key];
}
export function executeProgram(program,obs,memory,context,stats) {
  const code=program.code, literals=program.literals, locals=Array(program.slots);
  locals[0]=obs;
  if(context){locals[1]=context.level;locals[2]=context.behavior;locals[3]=context.tier;}
  const stack=[];let pc=0,ops=0,dirty=null;
  try {
    while(pc<code.length){
      if(++ops>BUDGET){const err=Error('每帧指令预算超限');err.budget=true;throw err;}
      const cmd=code[pc++],arg=code[pc++];
      switch(cmd){
        case OP.constant:stack.push(literals[arg]);break;
        case OP.read:stack.push(locals[arg]);break;
        case OP.store:locals[arg]=stack[stack.length-1];break;
        case OP.field:stack.push(safeField(stack.pop(),literals[arg]));break;
        case OP.index:{const key=stack.pop();stack.push(readIndex(stack.pop(),key));break;}
        case OP.binary:{const b=stack.pop();stack.push(binary(arg,stack.pop(),b));break;}
        case OP.unary:{const a=stack.pop();stack.push(arg===0?!a:arg===1?-number(a):number(a));break;}
        case OP.jump:pc=arg;break;
        case OP.whenFalse:if(!stack.pop())pc=arg;break;
        case OP.whenTrue:if(stack.pop())pc=arg;break;
        case OP.whenDefined:if(stack.pop()!=null)pc=arg;break;
        case OP.pop:stack.pop();break;
        case OP.copy:stack.push(stack[stack.length-1]);break;
        case OP.output:{
          const keys=literals[arg],out=Object.create(null);
          for(let i=keys.length-1;i>=0;i--){const v=stack.pop();if(typeof v!=='boolean')throw Error('按键必须是布尔值');if(v)out[keys[i]]=true;}
          stack.push(out);break;
        }
        case OP.finish:{
          const action=stack.pop();
          if(!action || Object.getPrototypeOf(action)!==null || Object.keys(action).some(k=>!BUTTONS.includes(k)||action[k]!==true))throw Error('必须返回按键对象');
          if(action.left&&action.right || action.up&&action.down || action.forward&&action.back || (action.forward||action.back)&&(action.left||action.right))throw Error('方向输入冲突');
          if(dirty)Object.assign(memory,dirty);
          return action;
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

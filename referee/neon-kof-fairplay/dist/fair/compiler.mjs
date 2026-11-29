import {parse} from './vendor/acorn.mjs';
import {OP,BUTTONS,BINARY,UNARY,MATH,validName,publicFieldId,certifyReturnKeys} from './engine.mjs';

const MAX_SOURCE_BYTES=32768;
const LENGTH_FIELD=publicFieldId('length');
function fail(node,reason){throw Error('第 '+(node?.loc?.start.line??1)+' 行 · '+reason);}

export function registrationSource(decision){
  if(typeof decision!=='function')return decision;
  const wrapped='('+Function.prototype.toString.call(decision)+')';
  if(new TextEncoder().encode(wrapped).length>MAX_SOURCE_BYTES)throw Error('脚本上限 32 KiB');
  const fn=parse(wrapped,{ecmaVersion:2022}).body[0]?.expression;
  if(!fn||!['ArrowFunctionExpression','FunctionExpression'].includes(fn.type)||fn.async||fn.generator||fn.params.length>2||fn.params.some(p=>p.type!=='Identifier'))throw Error('回调须是最多两个简单参数的同步函数');
  const obs=fn.params[0]?.name??'obs',memory=fn.params[1]?.name??(obs==='memory'?'mem':'memory');
  const body=wrapped.slice(fn.body.start,fn.body.end);
  return 'function decide('+obs+','+memory+')'+(fn.body.type==='BlockStatement'?body:'{return '+body+';}');
}
// Keep the original width of every fused block, so all branch offsets stay valid.
function fuseInstructions(code, literals) {
  const targets = new Set();
  for (let p = 0; p < code.length; p += 2) {
    const op = code[p];
    if (op === OP.jump || op === OP.whenFalse || op === OP.whenTrue || op === OP.whenDefined) {
      targets.add(code[p + 1]);
    }
  }
  for (let p = 0; p + 2 < code.length; p += 2) {
    if (targets.has(p + 2)) continue;
    const op = code[p], next = code[p + 2];
    if (op === OP.read && next === OP.publicField) {
      if (code[p + 4] === OP.publicField && !targets.has(p + 4)) {
        code[p] = OP.readTwoPublicFields;
        p += 4;
      } else {
        code[p] = OP.readPublicField;
        p += 2;
      }
    } else if (op === OP.constant && next === OP.binary) {
      code[p] = OP.binaryConstant;
      p += 2;
    } else if (op === OP.output && next === OP.finish) {
      const index = code[p + 1];
      literals[index] = certifyReturnKeys(literals[index]);
      code[p] = OP.returnOutput;
      p += 2;
    }
  }
}

export function assemble(source,internal=false) {
  if(typeof source!=='string'||new TextEncoder().encode(source).length>MAX_SOURCE_BYTES)throw Error('脚本上限 32 KiB');
  const tree=parse(source,{ecmaVersion:2022,locations:true});
  const fn=tree.body[0];
  if(tree.body.length!==1||fn?.type!=='FunctionDeclaration'||fn.id?.name!=='decide'||fn.async||fn.generator||fn.params.length!==2||fn.params.some(p=>p.type!=='Identifier'))fail(fn,'需要单个 function decide(obs, mem) 函数');
  const [obs,mem]=fn.params.map(p=>p.name);
  if(obs===mem||!validName(obs)||!validName(mem))fail(fn,'参数名称无效');
  const code=[],literals=[],symbols=new Map(),memoryKeys=new Set(),constants=new Set(),loops=[];
  let nextSlot=internal?4:1;
  symbols.set(obs,0);constants.add(0);
  if(internal){symbols.set('level',1);symbols.set('dummyBehavior',2);symbols.set('tier',3);}
  function emit(op,arg=0){const p=code.length;code.push(op,arg);if(code.length>32768)throw Error('脚本过长');return p;}
  function bind(at){code[at+1]=code.length;}
  function lit(x){let i=literals.indexOf(x);if(i<0){i=literals.length;literals.push(x);}return i;}
  function slot(){if(nextSlot>=256)throw Error('局部变量过多');return nextSlot++;}
  function declare(n,name,fixed){
    if(!validName(name)||[obs,mem,'Math','undefined'].includes(name)||symbols.has(name))fail(n,'变量名保留或重复 '+name);
    const s=slot();symbols.set(name,s);if(fixed)constants.add(s);return s;
  }
  function key(n){
    if(n.computed||n.property.type!=='Identifier'||!validName(n.property.name))fail(n,'需要静态字段名称');
    return n.property.name;
  }
  function memoryKey(n){const k=key(n);memoryKeys.add(k);if(memoryKeys.size>64)fail(n,'记忆字段上限 64');return lit(k);}
  function ref(n,write=false){
    if(n.type==='Identifier'&&symbols.has(n.name)){const s=symbols.get(n.name);if(write&&constants.has(s))fail(n,'常量只读');emit(write?OP.store:OP.read,s);return;}
    if(n.type==='MemberExpression'&&n.object.type==='Identifier'&&n.object.name===mem){emit(write?OP.saveMemory:OP.loadMemory,memoryKey(n));return;}
    fail(n,'只允许写局部变量或自己的记忆字段');
  }
  function expression(n) {
    if(!n)throw Error('缺少表达式');
    switch(n.type) {
      case 'Literal':if(n.regex||n.bigint||!(n.value===null||['boolean','number','string'].includes(typeof n.value))||typeof n.value==='number'&&!Number.isFinite(n.value)||typeof n.value==='string'&&n.value.length>128)fail(n,'不支持这个常量');emit(OP.constant,lit(n.value));break;
      case 'Identifier':if(n.name==='undefined'){emit(OP.constant,lit(null));break;}if(!symbols.has(n.name))fail(n,'未提供的标识符 '+n.name);emit(OP.read,symbols.get(n.name));break;
      case 'MemberExpression':
        if(n.object.type==='Identifier'&&n.object.name===mem){ref(n);break;}
        expression(n.object);
        if(n.computed){expression(n.property);emit(OP.index);}else{
          const k=key(n), id=publicFieldId(k);
          if(id===undefined)fail(n,'不公开的字段 '+k);
          emit(OP.publicField,id);
        }break;
      case 'BinaryExpression':{const i=BINARY.indexOf(n.operator);if(i<0)fail(n,'不支持的比较或算术');expression(n.left);expression(n.right);emit(OP.binary,i);break;}
      case 'LogicalExpression':{expression(n.left);emit(OP.copy);const j=emit(n.operator==='&&'?OP.whenFalse:n.operator==='||'?OP.whenTrue:OP.whenDefined);emit(OP.pop);expression(n.right);bind(j);break;}
      case 'UnaryExpression':{const i=UNARY.indexOf(n.operator);if(i<0)fail(n,'不支持的一元操作');expression(n.argument);emit(OP.unary,i);break;}
      case 'ConditionalExpression':{expression(n.test);const j=emit(OP.whenFalse);expression(n.consequent);const end=emit(OP.jump);bind(j);expression(n.alternate);bind(end);break;}
      case 'ArrayExpression':if(n.elements.length>64)fail(n,'数组太长');for(const v of n.elements)expression(v);emit(OP.array,n.elements.length);break;
      case 'ObjectExpression':{
        const keys=[];for(const p of n.properties){const k=p.key?.type==='Identifier'?p.key.name:p.key?.value;
          if(p.type!=='Property'||p.kind!=='init'||p.method||p.computed||!BUTTONS.includes(k)||keys.includes(k))fail(p,'无效或重复按键 '+String(k));
          keys.push(k);expression(p.value);}
        emit(OP.output,lit(keys));break;
      }
      case 'AssignmentExpression':{
        if(n.operator!=='='){const i=BINARY.indexOf(n.operator.slice(0,-1));if(!['+=','-=','*=','/=','%='].includes(n.operator))fail(n,'不支持的赋值');ref(n.left);expression(n.right);emit(OP.binary,i);}else expression(n.right);
        ref(n.left,true);break;
      }
      case 'UpdateExpression':{
        ref(n.argument);if(!n.prefix)emit(OP.copy);emit(OP.constant,lit(1));emit(OP.binary,n.operator==='++'?0:1);ref(n.argument,true);if(!n.prefix)emit(OP.pop);break;
      }
      case 'CallExpression':{
        if(internal&&n.callee.type==='Identifier'&&n.callee.name==='rng'&&!n.arguments.length){emit(OP.random);break;}
        if(n.callee.type!=='MemberExpression'||n.callee.object.type!=='Identifier'||n.callee.object.name!=='Math')fail(n,'禁止调用外部函数');
        const name=key(n.callee);if(!Object.hasOwn(MATH,name)||n.arguments.length<1||n.arguments.length>8||!['min','max'].includes(name)&&n.arguments.length!==1)fail(n,'未开放的数学函数');
        n.arguments.forEach(expression);emit(OP.math,lit([name,n.arguments.length]));break;
      }
      default:fail(n,'不支持的表达式 '+n.type);
    }
  }
  function scoped(body){const before=new Map(symbols);try{body();}finally{symbols.clear();for(const [k,v] of before)symbols.set(k,v);}}
  function endLoop(loop,continueAt){for(const j of loop.breaks)bind(j);for(const j of loop.continues)code[j+1]=continueAt;loops.pop();}
  function statement(n){
    switch(n.type){
      case 'BlockStatement':scoped(()=>n.body.forEach(statement));break;
      case 'EmptyStatement':break;
      case 'VariableDeclaration':
        for(const d of n.declarations){if(d.id.type!=='Identifier')fail(d,'变量需要名称');if(d.init)expression(d.init);else emit(OP.constant,lit(null));const s=declare(d,d.id.name,n.kind==='const');emit(OP.store,s);emit(OP.pop);}break;
      case 'ExpressionStatement':expression(n.expression);emit(OP.pop);break;
      case 'ReturnStatement':expression(n.argument);emit(OP.finish);break;
      case 'IfStatement':{expression(n.test);const j=emit(OP.whenFalse);statement(n.consequent);if(n.alternate){const end=emit(OP.jump);bind(j);statement(n.alternate);bind(end);}else bind(j);break;}
      case 'ForStatement':case 'WhileStatement':case 'DoWhileStatement':scoped(()=>{
        if(n.init){if(n.init.type==='VariableDeclaration')statement(n.init);else{expression(n.init);emit(OP.pop);}}
        const loop={breaks:[],continues:[]};loops.push(loop);const start=code.length;let end=null;
        if(n.type!=='DoWhileStatement'&&n.test){expression(n.test);end=emit(OP.whenFalse);}
        statement(n.body);const cont=code.length;
        if(n.update){expression(n.update);emit(OP.pop);}
        if(n.type==='DoWhileStatement'){expression(n.test);emit(OP.whenTrue,start);}else emit(OP.jump,start);
        if(end!==null)bind(end);endLoop(loop,cont);
      });break;
      case 'ForOfStatement':scoped(()=>{
        const d=n.left;if(d.type!=='VariableDeclaration'||d.declarations.length!==1||d.declarations[0].id.type!=='Identifier')fail(n,'for of 需要本地变量');
        const a=slot(),i=slot();expression(n.right);emit(OP.store,a);emit(OP.pop);emit(OP.constant,lit(0));emit(OP.store,i);emit(OP.pop);
        const s=declare(d,d.declarations[0].id.name,d.kind==='const');const loop={breaks:[],continues:[]};loops.push(loop);
        const start=code.length;emit(OP.read,i);emit(OP.read,a);emit(OP.publicField,LENGTH_FIELD);emit(OP.binary,5);const end=emit(OP.whenFalse);
        emit(OP.read,a);emit(OP.read,i);emit(OP.index);emit(OP.store,s);emit(OP.pop);statement(n.body);
        const cont=code.length;emit(OP.read,i);emit(OP.constant,lit(1));emit(OP.binary,0);emit(OP.store,i);emit(OP.pop);emit(OP.jump,start);bind(end);endLoop(loop,cont);
      });break;
      case 'BreakStatement':case 'ContinueStatement':{const loop=loops.at(-1);if(n.label||!loop)fail(n,'循环跳转无效');loop[n.type==='BreakStatement'?'breaks':'continues'].push(emit(OP.jump));break;}
      default:fail(n,'不支持的语句 '+n.type);
    }
  }
  statement(fn.body);
  fuseInstructions(code, literals);
  return {code,literals,slots:nextSlot};
}

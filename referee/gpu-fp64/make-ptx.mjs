import { writeFileSync } from 'node:fs';

// One thread holds the two fighters in registers across ticks. Generate both
// copies of the integration code from one template to keep them identical.
const fp64 = n => {
  const b = Buffer.allocUnsafe(8);
  b.writeDoubleLE(n);
  return '0d' + b.readBigUInt64LE().toString(16).padStart(16, '0');
};
const groundY = fp64(580), left = fp64(70), right = fp64(1210);
const leftCorner = fp64(71), rightCorner = fp64(1209);
const zero = fp64(0), half = fp64(0.5);
const gravity = fp64(1.05), combo = fp64(0.12);
const stunDrag = fp64(0.8), idleDrag = fp64(0.72), stop = fp64(0.15);
const fields = ['x', 'y', 'vx', 'vy', 'juggle', 'jumps', 'flags'];
const patched = new Set(['vx', 'vy', 'juggle', 'jumps', 'flags']);
const flag = { ground: 1, crouch: 2, titan: 4, right: 8, landed: 16,
  combo: 32, stunDrag: 64, idleDrag: 128, noPush: 256, noTurn: 512 };
const keptOnPatch = flag.titan | flag.right;
const dynamicOnPatch = flag.ground | flag.crouch | flag.combo | flag.stunDrag | flag.idleDrag | flag.noPush | flag.noTurn;

function accessPair(operation, address) {
  return ['a', 'b'].flatMap((side, fighter) => {
    const base = fighter * 56;
    const instructions = fields.flatMap((field, i) => {
      const isFlags = field === 'flags';
      const type = isFlags ? 'u32' : 'f64';
      const reg = '%' + side + '_' + field;
      const addr = '[' + address + '+' + (base + i * 8) + ']';
      if (operation === 'store') return ['st.global.' + type + ' ' + addr + ', ' + reg + ';'];
      if (operation === 'patch' && !patched.has(field)) return [];
      if (operation === 'patch' && isFlags) {
        return ['ld.global.u32 %tmp_i, ' + addr + ';',
          'and.b32 %tmp_i, %tmp_i, ' + dynamicOnPatch + ';',
          'and.b32 ' + reg + ', ' + reg + ', ' + keptOnPatch + ';',
          'or.b32 ' + reg + ', ' + reg + ', %tmp_i;'];
      }
      return ['ld.global.' + type + ' ' + reg + ', ' + addr + ';'];
    });
    if (operation === 'store') instructions.push('st.global.u32 [' + address + '+' + (base + 52) + '], 0;');
    return instructions;
  }).map(i => '    ' + i).join('\n');
}

function integrate(side) {
  // The grounded-at-entry bit controls this tick's gravity and landing result.
  // When landing, JS immediately overwrites vy, so the gravity add is dead.
  return `
    add.rn.f64 %F_x, %F_x, %F_vx;
    add.rn.f64 %F_y, %F_y, %F_vy;
    and.b32 %tmp_i, %F_flags, ${flag.ground};
    setp.ne.u32 %was_ground, %tmp_i, 0;
    and.b32 %F_flags, %F_flags, ${~0 & ~(flag.ground | flag.landed)};
    setp.ge.f64 %p, %F_y, ${groundY};
    @%p bra F_ground;
    @%was_ground bra F_wall;
    and.b32 %tmp_i, %F_flags, ${flag.combo};
    setp.ne.u32 %p, %tmp_i, 0;
    mov.f64 %tmp_d, ${gravity};
    @%p mul.rn.f64 %tmp_d, %F_juggle, ${combo};
    @%p add.rn.f64 %tmp_d, ${gravity}, %tmp_d;
    add.rn.f64 %F_vy, %F_vy, %tmp_d;
    bra F_wall;
F_ground:
    mov.f64 %F_y, ${groundY};
    mov.f64 %F_vy, ${zero};
    or.b32 %F_flags, %F_flags, ${flag.ground};
    @!%was_ground mov.f64 %F_jumps, ${zero};
    @!%was_ground or.b32 %F_flags, %F_flags, ${flag.landed};
    and.b32 %tmp_i, %F_flags, ${flag.stunDrag | flag.idleDrag};
    setp.eq.u32 %p, %tmp_i, 0;
    @%p bra F_wall;
    setp.eq.u32 %p, %tmp_i, ${flag.stunDrag};
    selp.f64 %tmp_d, ${stunDrag}, ${idleDrag}, %p;
    mul.rn.f64 %F_vx, %F_vx, %tmp_d;
    abs.f64 %tmp_d, %F_vx;
    setp.lt.f64 %p, %tmp_d, ${stop};
    @%p mov.f64 %F_vx, ${zero};
F_wall:
    setp.lt.f64 %p, %F_x, ${left};
    setp.gt.f64 %q, %F_x, ${right};
    @%p mov.f64 %F_x, ${left};
    @%q mov.f64 %F_x, ${right};
    setp.lt.and.f64 %p, %F_vx, ${zero}, %p;
    setp.gt.and.f64 %q, %F_vx, ${zero}, %q;
    or.pred %p, %p, %q;
    @%p mov.f64 %F_vx, ${zero};
`.replaceAll('%F_', '%' + side + '_').replaceAll('F_', side + '_');
}

function boxWidth(side) {
  return `
    and.b32 %tmp_i, %${side}_flags, ${flag.titan};
    setp.ne.u32 %p, %tmp_i, 0;
    selp.f64 %${side}_w, ${fp64(56)}, ${fp64(44)}, %p;
    selp.f64 %${side}_halfW, ${fp64(28)}, ${fp64(22)}, %p;
`;
}
function horizontal(side) {
  return `
    sub.rn.f64 %${side}_l, %${side}_x, %${side}_halfW;
    add.rn.f64 %${side}_r, %${side}_l, %${side}_w;
`;
}
function vertical(side) {
  return `
    and.b32 %tmp_i, %${side}_flags, ${flag.crouch};
    setp.ne.u32 %p, %tmp_i, 0;
    selp.f64 %tmp_d, ${fp64(74)}, ${fp64(96)}, %p;
    and.b32 %tmp_i, %${side}_flags, ${flag.ground};
    setp.ne.u32 %p, %tmp_i, 0;
    @!%p mov.f64 %tmp_d, ${fp64(56)};
    sub.rn.f64 %${side}_top, %${side}_y, %tmp_d;
    add.rn.f64 %${side}_bottom, %${side}_top, %tmp_d;
`;
}


function pushAndFace() {
  return `
    or.b32 %tmp_i, %a_flags, %b_flags;
    and.b32 %tmp_i, %tmp_i, ${flag.noPush};
    setp.ne.u32 %p, %tmp_i, 0;
    @%p bra facing;
${boxWidth('a')}${boxWidth('b')}${horizontal('a')}${horizontal('b')}
    setp.lt.f64 %p, %a_l, %b_r;
    setp.lt.and.f64 %p, %b_l, %a_r, %p;
    @!%p bra facing;
${vertical('a')}${vertical('b')}
    setp.lt.f64 %p, %a_top, %b_bottom;
    setp.lt.and.f64 %p, %b_top, %a_bottom, %p;
    @!%p bra facing;
    sub.rn.f64 %tmp_d, %a_r, %b_l;
    sub.rn.f64 %tmp_y, %b_r, %a_l;
    min.f64 %tmp_d, %tmp_d, %tmp_y;
    mul.rn.f64 %tmp_d, %tmp_d, ${half};
    add.rn.f64 %tmp_d, %tmp_d, ${half};
    and.b32 %tmp_i, %a_flags, ${flag.right};
    setp.ne.u32 %p, %tmp_i, 0;
    setp.eq.and.f64 %p, %a_x, %b_x, %p;
    setp.lt.or.f64 %p, %a_x, %b_x, %p;
    @%p sub.rn.f64 %a_x, %a_x, %tmp_d;
    @%p add.rn.f64 %b_x, %b_x, %tmp_d;
    @!%p add.rn.f64 %a_x, %a_x, %tmp_d;
    @!%p sub.rn.f64 %b_x, %b_x, %tmp_d;
    max.f64 %a_x, %a_x, ${left};
    max.f64 %b_x, %b_x, ${left};
    min.f64 %a_x, %a_x, ${right};
    min.f64 %b_x, %b_x, ${right};
    // y and height did not change, so the second overlap only needs x.
${horizontal('a')}${horizontal('b')}
    setp.lt.f64 %p, %a_l, %b_r;
    setp.lt.and.f64 %p, %b_l, %a_r, %p;
    @!%p bra facing;
    add.rn.f64 %tmp_d, %a_halfW, %b_halfW;
    setp.le.f64 %p, %a_x, ${leftCorner};
    @%p bra pinned_a_left;
    setp.ge.f64 %p, %a_x, ${rightCorner};
    @%p bra pinned_a_right;
    setp.le.f64 %p, %b_x, ${leftCorner};
    @%p bra pinned_b_left;
    setp.ge.f64 %p, %b_x, ${rightCorner};
    @%p bra pinned_b_right;
    bra facing;
pinned_a_left:
    add.rn.f64 %b_x, %a_x, %tmp_d;
    min.f64 %b_x, %b_x, ${right};
    bra facing;
pinned_a_right:
    sub.rn.f64 %b_x, %a_x, %tmp_d;
    max.f64 %b_x, %b_x, ${left};
    bra facing;
pinned_b_left:
    add.rn.f64 %a_x, %b_x, %tmp_d;
    min.f64 %a_x, %a_x, ${right};
    bra facing;
pinned_b_right:
    sub.rn.f64 %a_x, %b_x, %tmp_d;
    max.f64 %a_x, %a_x, ${left};
facing:
    sub.rn.f64 %tmp_d, %a_x, %b_x;
    abs.f64 %tmp_d, %tmp_d;
    setp.le.f64 %p, %tmp_d, ${half};
    @%p bra complete_tick;
    setp.lt.f64 %q, %a_x, %b_x;
    selp.u32 %new_face, ${flag.right}, 0, %q;
    and.b32 %tmp_i, %a_flags, ${flag.ground | flag.noTurn};
    setp.eq.u32 %p, %tmp_i, ${flag.ground};
    @%p and.b32 %a_flags, %a_flags, ${~flag.right};
    @%p or.b32 %a_flags, %a_flags, %new_face;
    xor.b32 %new_face, %new_face, ${flag.right};
    and.b32 %tmp_i, %b_flags, ${flag.ground | flag.noTurn};
    setp.eq.u32 %p, %tmp_i, ${flag.ground};
    @%p and.b32 %b_flags, %b_flags, ${~flag.right};
    @%p or.b32 %b_flags, %b_flags, %new_face;
`;
}

const ptx = `.version 8.0
.target sm_80
.address_size 64

.visible .entry physics(
    .param .u64 initial,
    .param .u64 output,
    .param .u32 matches,
    .param .u32 ticks,
    .param .u32 period,
    .param .u32 phases,
    .param .u32 trace
) {
    .reg .pred %p, %q, %is_trace, %was_ground;
    .reg .b32 %thread_index, %block, %dim, %lane, %n, %remaining, %period, %phases, %trace, %phase, %until_patch;
    .reg .b32 %tmp_i, %a_flags, %b_flags, %new_face;
    .reg .b64 %initial, %output, %offset, %stride, %input_lane, %patch_lane;
    .reg .f64 %a_x, %a_y, %a_vx, %a_vy, %a_juggle, %a_jumps;
    .reg .f64 %b_x, %b_y, %b_vx, %b_vy, %b_juggle, %b_jumps;
    .reg .f64 %a_w, %b_w, %a_halfW, %b_halfW, %a_l, %b_l, %a_r, %b_r;
    .reg .f64 %a_top, %a_bottom, %b_top, %b_bottom, %tmp_d, %tmp_y;

    ld.param.u32 %n, [matches];
    mov.u32 %thread_index, %tid.x;
    mov.u32 %dim, %ntid.x;
    mov.u32 %block, %ctaid.x;
    mad.lo.u32 %lane, %block, %dim, %thread_index;
    setp.ge.u32 %p, %lane, %n;
    @%p ret;
    ld.param.u64 %initial, [initial];
    ld.param.u64 %output, [output];
    ld.param.u32 %remaining, [ticks];
    ld.param.u32 %period, [period];
    ld.param.u32 %phases, [phases];
    ld.param.u32 %trace, [trace];
    setp.ne.u32 %is_trace, %trace, 0;
    mul.wide.u32 %offset, %lane, 112;
    mul.wide.u32 %stride, %n, 112;
    add.u64 %input_lane, %initial, %offset;
    add.u64 %output, %output, %offset;
    mov.u32 %phase, 0;
    mov.u32 %until_patch, %period;
    mov.u64 %patch_lane, %input_lane;
${accessPair('load', '%input_lane')}

next_tick:
    setp.ne.u32 %p, %until_patch, 0;
    @%p bra integrate_both;
    add.u32 %phase, %phase, 1;
    add.u64 %patch_lane, %patch_lane, %stride;
    setp.eq.u32 %p, %phase, %phases;
    @%p mov.u32 %phase, 0;
    @%p mov.u64 %patch_lane, %input_lane;
    mov.u32 %until_patch, %period;
${accessPair('patch', '%patch_lane')}
integrate_both:
    sub.u32 %until_patch, %until_patch, 1;
${integrate('a')}${integrate('b')}${pushAndFace()}
complete_tick:
    sub.u32 %remaining, %remaining, 1;
    setp.eq.u32 %p, %remaining, 0;
    or.pred %p, %p, %is_trace;
    @!%p bra next_tick;
${accessPair('store', '%output')}
    add.u64 %output, %output, %stride;
    setp.ne.u32 %p, %remaining, 0;
    @%p bra next_tick;
    ret;
}
`;

writeFileSync(new URL('./physics.ptx', import.meta.url), ptx);

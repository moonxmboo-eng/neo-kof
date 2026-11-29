# 霓虹拳皇 FP64 GPU 物理切片

每条序列由一个 GPU 线程计算。线程依次调用双人的积分逻辑，再解析推挤并更新朝向，把结果接到下一帧。基准使用合成输入，周期性更新速度、状态、落地/蹲姿标志和空中计数，坐标和朝向沿序列继续演化。八组输入循环使用。结果可逐帧回传，也可只回传每条序列的最后一个状态。

实现范围来自公开 [match-core.mjs:524](../neon-kof-referee/match-core.mjs#L524)、[推挤 :563](../neon-kof-referee/match-core.mjs#L563) 和 [朝向 :606](../neon-kof-referee/match-core.mjs#L606)。适用输入是有限游戏数值、有效布尔值、`±1` 朝向和 [验证器列出的状态](verify.mjs#L16)，在每帧双方均调用积分的前提下保持这三段的计算顺序。落地返回值与推挤后的状态均可核对。完整比赛还涉及输入与脚本决策、停帧、状态迁移、招式判定、投射物、命中与回合结算。

## 本机复现

从仓库根目录用 Windows MSYS、MSYS2 或 Git Bash 运行。构建使用本机 Node.js 和支持 C++20 的 64 位 MinGW-w64 `g++`。运行时由系统 NVIDIA CUDA 驱动即时编译 PTX。

```bash
cd referee/gpu-fp64
nvidia-smi --query-gpu=name,driver_version,memory.total,compute_cap --format=csv
bash build.sh
node verify.mjs
node verify.mjs bench 20000 5940 7 47
node verify.mjs bench 50000 5940 5 47
node verify.mjs bench 20000 5940 5 1
```

[make-ptx.mjs](make-ptx.mjs) 生成 `physics.ptx`，使用显式 `add.rn.f64`、`sub.rn.f64`、`mul.rn.f64` 保持 JS Number 的双精度运算和逐次舍入。[gpu-physics.cpp](gpu-physics.cpp) 从 Windows System32 加载 `nvcuda.dll`，执行 `cuModuleLoadDataEx`、`cuLaunchKernel`，等待 GPU 完成后回读。对拍脚本 [verify.mjs](verify.mjs) 从仓库的裁判内核抽取六个原函数和所需常量，用 Node 原样执行并与 GPU 的输出字节比较，包括 IEEE 754 的 `-0`。

## 对拍与计时

对拍包含 100 个定向边界、8,193 个随机单帧输入、129 条各 2,048 帧和 17 条各 5,940 帧的完整逐帧轨迹，共 373,465 个双人帧状态。17 条长序列另有只回传终态的检查。定向测试覆盖重力、落地、摩擦阈值、场边速度清零、严格接触、边角二次推挤、相同横坐标时按朝向裁决以及转身死区。吞吐测试单独核对各条序列的终态。

原始数据在 [measurements.ndjson](measurements.ndjson)。`kernel_ms` 为 CUDA 事件计时，`batch_ms` 为 C++ 宿主测得的上传、启动、等待和回读总耗时。每个测量命令单独启动进程，记录首次运行，再串行测预热后的重复样本。`cuda_setup_ms` 包含加载驱动、创建上下文、加载 PTX 和分配缓冲。计时起于内存中的输入缓冲上传，止于终态回到宿主内存。复现程序还会生成输入、读写二进制文件并运行 JS 校验。

在 NVIDIA GeForce RTX 5060 Laptop（8,151 MiB，616.64 驱动，CUDA compute 12.0，26 个 SM）实测。以下取暖机样本中位数，基准只回读终态。

| 序列数 × 每条帧数 | 输入更新周期 | 暖机样本 | 内核 | 含传输、同步 | 双人帧/秒 | CUDA 初始化加首批 |
| --- | --- | --- | --- | --- | --- | --- |
| 20,000 × 5,940 | 47 帧 | 7 | 65.398 ms | 67.885 ms | 17.50 亿 | 160.475 ms |
| 50,000 × 5,940 | 47 帧 | 5 | 161.867 ms | 167.701 ms | 17.71 亿 | 261.914 ms |
| 20,000 × 5,940 | 每帧 | 5 | 49.825 ms | 52.668 ms | 22.56 亿 | 143.262 ms |

47 帧更新的两组测试分别实际执行 1.188 亿和 2.97 亿个双人物理帧。20,000 条输入上传 17.92 MB，终态回读 2.24 MB。50,000 条输入上传 44.80 MB，终态回读 5.60 MB。三组终态分别通过 20,000、50,000、20,000 项逐字节对拍。完整轨迹的体积为 `序列数 × 帧数 × 112 bytes`，适用于上述小批量诊断。

## 输入和输出记录

二进制输入依次为四个 little-endian `uint32`（序列数、帧数、输入周期、输入组数），然后按输入组、序列的顺序存放 112 字节的双人记录。每人占 56 字节，依次为 `x, y, vx, vy, airJuggleCount, airJumpsUsed` 六个 binary64、一个标志 `uint32` 和四字节填充。第一组提供初始状态。周期到达后，下一组仅替换输入更新字段，保留累积的坐标、角色体型和朝向。

`gpu-physics.exe input.bin output.bin trace|final repetitions` 从当前工作目录读取构建得到的 `physics.ptx`。`trace` 模式输出按帧、序列排列的记录，`final` 模式按序列输出末帧记录，两者均无头部。输入与输出分别限制在 512 MiB 以内。具体字段编码和数据构造见 [verify.mjs](verify.mjs#L11)。

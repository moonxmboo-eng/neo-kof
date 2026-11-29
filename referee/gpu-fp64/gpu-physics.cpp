#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>

#include <array>
#include <bit>
#include <charconv>
#include <chrono>
#include <cstdint>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <stdexcept>
#include <string>
#include <string_view>
#include <vector>

namespace {

static_assert(std::endian::native == std::endian::little && sizeof(void*) == 8);

// CUDA Driver ABI, bound at runtime. Opaque handles do not need toolkit headers.
using Result = int;
using Device = int;
using Context = void*;
using Module = void*;
using Function = void*;
using Event = void*;
using Stream = void*;
using Address = std::uint64_t;

class Cuda {
    HMODULE dll_ = LoadLibraryExW(L"nvcuda.dll", nullptr, LOAD_LIBRARY_SEARCH_SYSTEM32);

    template <class Signature>
    Signature symbol(const char* name) const {
        if (!dll_) {
            throw std::runtime_error("LoadLibraryExW(System32/nvcuda.dll) failed: " +
                                     std::to_string(GetLastError()));
        }
        const auto address = GetProcAddress(dll_, name);
        if (!address) throw std::runtime_error(std::string("Missing CUDA Driver symbol: ") + name);
        return std::bit_cast<Signature>(address);
    }

public:
#define BIND(member, name, ...) \
    using member##Signature = Result (WINAPI *)(__VA_ARGS__); \
    const member##Signature member = symbol<member##Signature>(#name)

    BIND(init, cuInit, unsigned);
    BIND(driverVersion, cuDriverGetVersion, int*);
    BIND(deviceGet, cuDeviceGet, Device*, int);
    BIND(deviceName, cuDeviceGetName, char*, int, Device);
    BIND(deviceAttribute, cuDeviceGetAttribute, int*, int, Device);
    BIND(ctxCreate, cuCtxCreate_v2, Context*, unsigned, Device);
    BIND(ctxDestroy, cuCtxDestroy_v2, Context);
    BIND(moduleLoad, cuModuleLoadDataEx, Module*, const void*, unsigned, int*, void**);
    BIND(moduleUnload, cuModuleUnload, Module);
    BIND(functionGet, cuModuleGetFunction, Function*, Module, const char*);
    BIND(functionAttribute, cuFuncGetAttribute, int*, int, Function);
    BIND(memAlloc, cuMemAlloc_v2, Address*, std::size_t);
    BIND(memFree, cuMemFree_v2, Address);
    BIND(toDevice, cuMemcpyHtoD_v2, Address, const void*, std::size_t);
    BIND(toHost, cuMemcpyDtoH_v2, void*, Address, std::size_t);
    BIND(eventCreate, cuEventCreate, Event*, unsigned);
    BIND(eventDestroy, cuEventDestroy_v2, Event);
    BIND(eventRecord, cuEventRecord, Event, Stream);
    BIND(eventSync, cuEventSynchronize, Event);
    BIND(eventElapsed, cuEventElapsedTime, float*, Event, Event);
    BIND(launch, cuLaunchKernel, Function, unsigned, unsigned, unsigned,
         unsigned, unsigned, unsigned, unsigned, Stream, void**, void**);
    BIND(errorName, cuGetErrorName, Result, const char**);
    BIND(errorString, cuGetErrorString, Result, const char**);
#undef BIND

    ~Cuda() { if (dll_) FreeLibrary(dll_); }

    void check(Result result, const char* where, std::string_view detail = {}) const {
        if (result == 0) return;
        const char* name = "unknown CUDA result";
        const char* message = "";
        errorName(result, &name);
        errorString(result, &message);
        throw std::runtime_error(std::string(where) + ": " + name + " (" +
                                 std::to_string(result) + ") " + message +
                                 (detail.empty() ? std::string{} : "\n" + std::string(detail)));
    }
};

struct Session {
    const Cuda& cuda;
    Context ctx = nullptr;
    Module module = nullptr;
    Address in = 0, out = 0;
    Event start = nullptr, end = nullptr;
    ~Session() {
        if (end) cuda.eventDestroy(end);
        if (start) cuda.eventDestroy(start);
        if (out) cuda.memFree(out);
        if (in) cuda.memFree(in);
        if (module) cuda.moduleUnload(module);
        if (ctx) cuda.ctxDestroy(ctx);
    }
};

using Clock = std::chrono::steady_clock;
double milliseconds(Clock::time_point before, Clock::time_point after) {
    return std::chrono::duration<double, std::milli>(after - before).count();
}

std::size_t payloadBytes(std::uint64_t records) {
    constexpr std::size_t pairBytes = 112;
    constexpr std::uint64_t byteCap = 512 * 1024 * 1024;
    if (records == 0 || records > byteCap / pairBytes) {
        throw std::runtime_error("Input or output must fit within 512 MiB");
    }
    return static_cast<std::size_t>(records) * pairBytes;
}

unsigned parseRepetitions(std::string_view text) {
    unsigned count = 0;
    const auto result = std::from_chars(text.data(), text.data() + text.size(), count);
    if (result.ec != std::errc{} || result.ptr != text.data() + text.size() || count == 0 || count > 31) {
        throw std::runtime_error("repetitions must be in [1, 31]");
    }
    return count;
}

struct Timing {
    float kernel = 0;
    double upload = 0, download = 0, total = 0;
};

template <class Number>
void printSamples(std::string_view key, const std::vector<Timing>& samples, Number Timing::* field) {
    std::cout << ",\"" << key << "\":[";
    for (std::size_t i = 0; i < samples.size(); ++i) {
        if (i) std::cout << ',';
        std::cout << (samples[i].*field);
    }
    std::cout << ']';
}

int run(int argc, char** argv) {
    if (argc != 5 || (std::string_view(argv[3]) != "trace" && std::string_view(argv[3]) != "final")) {
        throw std::runtime_error("usage: gpu-physics.exe input.bin output.bin trace|final repetitions");
    }
    unsigned trace = std::string_view(argv[3]) == "trace";
    const unsigned repetitions = parseRepetitions(argv[4]);
    std::ifstream fixture(argv[1], std::ios::binary | std::ios::ate);
    if (!fixture) throw std::runtime_error("cannot open input fixture");
    const auto fixtureSize = fixture.tellg();
    fixture.seekg(0);
    std::array<std::uint32_t, 4> header{};
    constexpr auto headerSize = static_cast<std::streamsize>(sizeof(header));
    if (!fixture.read(reinterpret_cast<char*>(header.data()), headerSize)) {
        throw std::runtime_error("missing fixture header");
    }
    auto [n, ticks, period, phases] = header;
    if (!n || n > 100000 || !ticks || ticks > 10000 || !period || !phases) {
        throw std::runtime_error("invalid matches, ticks, period, or phases");
    }
    const auto inputBytes = payloadBytes(std::uint64_t{n} * phases);
    const auto outputBytes = payloadBytes(std::uint64_t{n} * (trace ? ticks : 1));
    if (fixtureSize != headerSize + static_cast<std::streamoff>(inputBytes)) {
        throw std::runtime_error("fixture size does not match its header");
    }
    std::vector<char> input(inputBytes), output(outputBytes);
    if (!fixture.read(input.data(), static_cast<std::streamsize>(input.size()))) {
        throw std::runtime_error("cannot read fixture payload");
    }
    std::ifstream moduleSource("physics.ptx", std::ios::binary);
    if (!moduleSource) throw std::runtime_error("cannot open physics.ptx in working directory; run build.sh");
    const std::string ptx{std::istreambuf_iterator<char>(moduleSource), {}};
    if (ptx.empty()) throw std::runtime_error("empty physics.ptx");

    // Do not populate the driver JIT disk cache outside the experiment directory.
    SetEnvironmentVariableW(L"CUDA_CACHE_DISABLE", L"1");
    const auto started = Clock::now();
    const Cuda cuda;
    Session session{cuda};
    cuda.check(cuda.init(0), "cuInit");
    int version = 0, major = 0, minor = 0, multiprocessors = 0;
    Device device = 0;
    std::array<char, 256> name{};
    cuda.check(cuda.driverVersion(&version), "cuDriverGetVersion");
    cuda.check(cuda.deviceGet(&device, 0), "cuDeviceGet(0)");
    cuda.check(cuda.deviceName(name.data(), static_cast<int>(name.size()), device), "cuDeviceGetName");
    cuda.check(cuda.deviceAttribute(&major, 75, device), "cuDeviceGetAttribute(compute capability major)");
    cuda.check(cuda.deviceAttribute(&minor, 76, device), "cuDeviceGetAttribute(compute capability minor)");
    cuda.check(cuda.deviceAttribute(&multiprocessors, 16, device), "cuDeviceGetAttribute(multiprocessors)");
    cuda.check(cuda.ctxCreate(&session.ctx, 0, device), "cuCtxCreate_v2");
    constexpr int jitErrorLog = 5, jitErrorLogBytes = 6;
    std::array<int, 2> jitOptions{jitErrorLog, jitErrorLogBytes};
    std::array<char, 16384> jitLog{};
    std::array<void*, 2> jitValues{jitLog.data(), reinterpret_cast<void*>(jitLog.size())};
    const auto jitStarted = Clock::now();
    const Result loaded = cuda.moduleLoad(&session.module, ptx.c_str(),
                                          static_cast<unsigned>(jitOptions.size()), jitOptions.data(), jitValues.data());
    jitLog.back() = '\0';
    cuda.check(loaded, "cuModuleLoadDataEx(physics.ptx)", jitLog.data());
    const auto jitCompleted = Clock::now();
    Function kernel = nullptr;
    cuda.check(cuda.functionGet(&kernel, session.module, "physics"), "cuModuleGetFunction(physics)");
    int regs = 0, localBytes = 0;
    cuda.check(cuda.functionAttribute(&regs, 4, kernel), "cuFuncGetAttribute(num registers)");
    cuda.check(cuda.functionAttribute(&localBytes, 3, kernel), "cuFuncGetAttribute(local bytes)");
    cuda.check(cuda.memAlloc(&session.in, input.size()), "cuMemAlloc_v2(input)");
    cuda.check(cuda.memAlloc(&session.out, output.size()), "cuMemAlloc_v2(output)");
    cuda.check(cuda.eventCreate(&session.start, 0), "cuEventCreate(start)");
    cuda.check(cuda.eventCreate(&session.end, 0), "cuEventCreate(end)");
    const auto setupCompleted = Clock::now();

    constexpr unsigned block = 128;
    const unsigned grid = (n + block - 1) / block;
    void* args[]{&session.in, &session.out, &n, &ticks, &period, &phases, &trace};
    auto runBatch = [&]() {
        Timing timing;
        const auto t0 = Clock::now();
        cuda.check(cuda.toDevice(session.in, input.data(), input.size()), "cuMemcpyHtoD_v2");
        const auto t1 = Clock::now();
        cuda.check(cuda.eventRecord(session.start, nullptr), "cuEventRecord(start)");
        cuda.check(cuda.launch(kernel, grid, 1, 1, block, 1, 1, 0, nullptr, args, nullptr), "cuLaunchKernel(physics)");
        cuda.check(cuda.eventRecord(session.end, nullptr), "cuEventRecord(end)");
        cuda.check(cuda.eventSync(session.end), "cuEventSynchronize(end)");
        const auto t2 = Clock::now();
        cuda.check(cuda.toHost(output.data(), session.out, output.size()), "cuMemcpyDtoH_v2");
        const auto t3 = Clock::now();
        cuda.check(cuda.eventElapsed(&timing.kernel, session.start, session.end), "cuEventElapsedTime");
        timing.upload = milliseconds(t0, t1);
        timing.download = milliseconds(t2, t3);
        timing.total = milliseconds(t0, t3);
        return timing;
    };

    const Timing first = runBatch();
    std::vector<Timing> samples;
    for (unsigned i = 0; i < repetitions; ++i) samples.push_back(runBatch());
    std::ofstream result(argv[2], std::ios::binary);
    result.write(output.data(), static_cast<std::streamsize>(output.size()));
    result.close();
    if (!result) {
        throw std::runtime_error("cannot write output fixture");
    }
    std::cout << std::fixed << std::setprecision(6)
              << "{\"backend\":\"CUDA Driver PTX\",\"device\":" << std::quoted(name.data())
              << ",\"driver_api\":" << version << ",\"compute_capability\":\"" << major << '.' << minor << '"'
              << ",\"sms\":" << multiprocessors << ",\"registers_per_thread\":" << regs << ",\"local_bytes_per_thread\":" << localBytes
              << ",\"matches\":" << n << ",\"ticks\":" << ticks << ",\"period\":" << period << ",\"phases\":" << phases
              << ",\"trace\":" << (trace ? "true" : "false") << ",\"block\":" << block << ",\"grid\":" << grid
              << ",\"input_bytes\":" << inputBytes << ",\"output_bytes\":" << outputBytes
              << ",\"cuda_setup_ms\":" << milliseconds(started, setupCompleted)
              << ",\"module_load_ms\":" << milliseconds(jitStarted, jitCompleted)
              << ",\"first_kernel_ms\":" << first.kernel << ",\"first_batch_ms\":" << first.total;
    printSamples("kernel_ms", samples, &Timing::kernel);
    printSamples("upload_ms", samples, &Timing::upload);
    printSamples("download_ms", samples, &Timing::download);
    printSamples("batch_ms", samples, &Timing::total);
    std::cout << "}\n";
    return 0;
}

} // namespace

int main(int argc, char** argv) {
    try {
        return run(argc, argv);
    } catch (const std::exception& error) {
        std::cerr << "gpu-physics: " << error.what() << '\n';
        return 1;
    }
}

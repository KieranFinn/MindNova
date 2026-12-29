// Apple Silicon 使用统一内存。Metal 占用单列观察，不与进程物理内存相加。
#import <Foundation/Foundation.h>
#import <Metal/Metal.h>
#include <atomic>
#include <libproc.h>
#include <mach/mach.h>
#include <sys/resource.h>
#include <sys/sysctl.h>
#include <unistd.h>

namespace budget {
static uint64_t limit = 3500000000ULL;
static std::atomic<uint64_t> peakMetal{0};
static id<MTLDevice> device;
static dispatch_source_t pressure, watchdog;

static bool stressed() {
    int value = 0;
    size_t size = sizeof(value);
    return sysctlbyname("kern.memorystatus_vm_pressure_level", &value, &size, nullptr, 0) == 0 && value > 1;
}

static NSDictionary *measure(bool report) {
    task_vm_info_data_t vm = {};
    mach_msg_type_number_t count = TASK_VM_INFO_COUNT;
    rusage_info_v4 usage = {};
    if (task_info(mach_task_self(), TASK_VM_INFO, (task_info_t)&vm, &count) != KERN_SUCCESS ||
        proc_pid_rusage(getpid(), RUSAGE_INFO_V4, (rusage_info_t *)&usage) != 0) _exit(75);
    uint64_t metal = device.currentAllocatedSize;
    uint64_t last = peakMetal.load();
    while (last < metal && !peakMetal.compare_exchange_weak(last, metal)) {}
    if (vm.phys_footprint >= limit || usage.ri_lifetime_max_phys_footprint >= limit ||
        vm.resident_size_peak >= limit || metal >= limit) _exit(75);
    if (!report) return nil;
    return @{@"resident":@(vm.resident_size), @"peakResident":@(vm.resident_size_peak),
             @"footprint":@(vm.phys_footprint), @"peakFootprint":@(usage.ri_lifetime_max_phys_footprint),
             @"metal":@(metal), @"peakMetal":@(peakMetal.load())};
}

static void start(bool compact) {
    if (compact) limit = 2500000000ULL;
    if (stressed()) _exit(75);
    device = MTLCreateSystemDefaultDevice();
    if (device == nil || !device.hasUnifiedMemory) _exit(76);
    auto queue = dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0);
    pressure = dispatch_source_create(DISPATCH_SOURCE_TYPE_MEMORYPRESSURE, 0,
        DISPATCH_MEMORYPRESSURE_WARN | DISPATCH_MEMORYPRESSURE_CRITICAL, queue);
    dispatch_source_set_event_handler(pressure, ^{ _exit(75); });
    dispatch_resume(pressure);
    watchdog = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0, queue);
    dispatch_source_set_timer(watchdog, DISPATCH_TIME_NOW, 50 * NSEC_PER_MSEC, 5 * NSEC_PER_MSEC);
    dispatch_source_set_event_handler(watchdog, ^{ @autoreleasepool { measure(false); } });
    dispatch_resume(watchdog);
}
}

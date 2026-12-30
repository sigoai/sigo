// Per-process cumulative CPU time, wakeups, and physical footprint via proc_pid_rusage.
// Used by the Desktop idle/recovery benchmark (SIGO-1140) for role attribution.
#include <libproc.h>
#include <mach/mach_time.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/resource.h>

// proc_pid_rusage returns CPU times in Mach ticks. Convert before reporting
// cumulative values and keep the intermediate product wide for long-lived processes.
static unsigned long long nanoseconds(uint64_t ticks, mach_timebase_info_data_t timebase) {
  return (unsigned long long)((__uint128_t)ticks * timebase.numer / timebase.denom);
}

int main(int argc, char **argv) {
  mach_timebase_info_data_t timebase;
  if (mach_timebase_info(&timebase) != KERN_SUCCESS || timebase.denom == 0) {
    return 1;
  }
  for (int i = 1; i < argc; i++) {
    char *end = NULL;
    long pid_value = strtol(argv[i], &end, 10);
    if (end == argv[i] || pid_value <= 0) {
      continue;
    }
    struct rusage_info_v4 info;
    if (proc_pid_rusage((pid_t)pid_value, RUSAGE_INFO_V4, (rusage_info_t *)&info) != 0) {
      continue;
    }
    printf(
        "%ld %llu %llu %llu %llu %llu %llu %llu %llu %llu %llu\n",
        pid_value,
        nanoseconds(info.ri_user_time, timebase),
        nanoseconds(info.ri_system_time, timebase),
        (unsigned long long)info.ri_interrupt_wkups,
        (unsigned long long)info.ri_pkg_idle_wkups,
        (unsigned long long)info.ri_phys_footprint,
        (unsigned long long)info.ri_resident_size,
        (unsigned long long)info.ri_pageins,
        (unsigned long long)info.ri_diskio_bytesread,
        (unsigned long long)info.ri_diskio_byteswritten,
        (unsigned long long)info.ri_logical_writes);
  }
  return 0;
}

// Per-process cumulative CPU time, wakeups, and physical footprint via proc_pid_rusage.
// Used by the Desktop idle/recovery benchmark (SIGO-1140) for role attribution.
#include <libproc.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/resource.h>

int main(int argc, char **argv) {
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
        (unsigned long long)info.ri_user_time,
        (unsigned long long)info.ri_system_time,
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

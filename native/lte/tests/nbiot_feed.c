// SPDX-License-Identifier: BSD-3-Clause
// Runs the NB-IoT bridge over complex float at 1.92 MS/s and prints one JSON
// line per block and per receiver event.
#include "../nbiot_bridge.h"
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
struct file {
  FILE* f;
  uint64_t next, skip_at, skip;
};
static int read_file(void* user, void* out, uint32_t count, uint64_t* first) {
  struct file* in = user;
  // AIRWOLF_NBIOT_TEST_GAP drops samples once, as a stalled radio would.
  if (in->skip && in->next >= in->skip_at) {
    fseek(in->f, (long)(in->skip * 8), SEEK_CUR);
    in->next += in->skip;
    in->skip = 0;
    return -1;
  }
  size_t n = fread(out, 8, count, in->f);
  *first = in->next;
  in->next += n;
  return (int)n;
}
static void emit(void* user, const airwolf_nbiot_block* b) {
  (void)user;
  printf("{\"kind\":\"%s\",\"cell\":%u,\"ports\":%u,\"mode\":%u,\"sfn\":%u,\"subframe\":%u,"
         "\"combined\":%u,\"firstSample\":%llu,\"endSample\":%llu,\"cfoHz\":%.1f,\"snrDb\":%.1f,"
         "\"rsrpDb\":%.1f,\"rsrqDb\":%.1f,\"bytes\":\"",
         b->kind == AIRWOLF_NBIOT_MIB ? "mib" : "sib1", b->n_id_ncell, b->ports, b->mode, b->sfn,
         b->subframe, b->combined, (unsigned long long)b->first_sample,
         (unsigned long long)b->end_sample, b->cfo_hz, isfinite(b->snr_db) ? b->snr_db : -999.,
         isfinite(b->rsrp_db) ? b->rsrp_db : -999., isfinite(b->rsrq_db) ? b->rsrq_db : -999.);
  for (unsigned i = 0; i < b->length; ++i) printf("%02x", b->bytes[i]);
  printf("\"}\n");
}
static void event(void* user, unsigned what) {
  (void)user;
  printf("{\"event\":%u}\n", what);
}
int main(int argc, char** argv) {
  if (argc < 2) return 2;
  struct file in = {fopen(argv[1], "rb"), 0, 0, 0};
  if (!in.f) return 2;
  if (argc > 3) {
    in.skip_at = strtoull(argv[2], NULL, 10);
    in.skip = strtoull(argv[3], NULL, 10);
  }
  airwolf_nbiot_run(&in, read_file, emit, event);
  fclose(in.f);
  return 0;
}

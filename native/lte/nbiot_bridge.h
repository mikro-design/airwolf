// SPDX-License-Identifier: BSD-3-Clause
#pragma once
#include <stdint.h>
#ifdef __cplusplus
extern "C" {
#endif
// NB-IoT anchor-carrier downlink (TS 36.211 10.2): NPSS timing, NSSS cell
// identity and frame number, MIB-NB on the NPBCH and SystemInformationBlock
// Type1-NB on the NPDSCH. Input: complex float baseband at 1.92 MS/s with the
// carrier at 0 Hz. read returns a count, zero at the end of the input, or -1
// after a gap (the search restarts); *first receives the index of the first
// sample at that rate.
typedef int (*airwolf_nbiot_read)(void*, void*, uint32_t, uint64_t*);
enum { AIRWOLF_NBIOT_MIB = 1, AIRWOLF_NBIOT_SIB1 = 2 };
typedef struct {
  unsigned kind;
  // MIB-NB: BCCH-BCH-Message-NB, 34 bits packed most significant first in 5
  // bytes. SIB1-NB: BCCH-DL-SCH-Message-NB, the transport block. Valid for
  // the duration of the callback.
  const uint8_t* bytes;
  unsigned length;
  // Operation mode from the MIB-NB: 0 in-band same PCI, 1 in-band different
  // PCI, 2 guard band, 3 standalone. sfn and subframe: the first contributing
  // subframe (MIB-NB: subframe 0 of its block; SIB1-NB: of the codeword).
  unsigned n_id_ncell, ports, mode, sfn, subframe;
  // Subframes whose soft bits were combined before the CRC passed: NPBCH
  // repetitions of one block, or NPDSCH subframes over all repetitions.
  unsigned combined;
  // Samples (at 1.92 MS/s) from the first contributing subframe to the end of
  // the subframe that decoded.
  uint64_t first_sample, end_sample;
  // Carrier offset from 0 Hz: coarse step plus synchronization estimate.
  float cfo_hz;
  // Narrowband reference signal measurements of the decoding subframe: SNR
  // and RSRQ in dB, RSRP in dB relative to full scale. NaN when unknown.
  float snr_db, rsrp_db, rsrq_db;
} airwolf_nbiot_block;
typedef void (*airwolf_nbiot_emit)(void*, const airwolf_nbiot_block*);
// Receiver events for diagnostics and tests.
enum {
  AIRWOLF_NBIOT_SYNC = 1,        // NPSS timing acquired
  AIRWOLF_NBIOT_CELL = 2,        // two NSSS agreed on cell identity and frame
  AIRWOLF_NBIOT_CANDIDATE = 3,   // an NPBCH CRC passed
  AIRWOLF_NBIOT_UNCONFIRMED = 4, // an NPBCH CRC passed with an inconsistent frame
  AIRWOLF_NBIOT_SIB1_FAILED = 5, // all SIB1-NB repetitions failed the CRC
  AIRWOLF_NBIOT_LOST = 6         // timing or cell lost; the search restarts
};
typedef void (*airwolf_nbiot_event)(void*, unsigned);
void airwolf_nbiot_run(void* user, airwolf_nbiot_read read, airwolf_nbiot_emit emit,
                       airwolf_nbiot_event event);
#ifdef __cplusplus
}
#endif

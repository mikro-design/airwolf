// SPDX-License-Identifier: BSD-3-Clause
#pragma once
// SIB1-NB scheduling, TS 36.213 16.4.1.3 and TS 36.331 5.2.1.2a: a 256-frame
// period (SFN mod 256 = 0) holds NRep repetitions spaced 256/NRep frames
// apart; each repetition is subframe 4 of every other frame over 16 frames,
// from the first frame of Table 16.4.1.3-4. The pinned upstream receiver
// marks frames 0..15 as SIB1-NB for 4 and 8 repetitions (unfilled table
// entries) and soft-combines the following even frames as later repetitions;
// this is the receiver's gate and the test transmitter's schedule.
#include <stdbool.h>
#include <stdint.h>
// schedulingInfoSIB1-NB 0..11 (Table 16.4.1.3-3); 12..15 are reserved.
static inline unsigned airwolf_nbiot_sib1_repetitions(unsigned scheduling) {
  static const unsigned repetitions[3] = {4, 8, 16};
  return scheduling < 12 ? repetitions[scheduling % 3] : 0;
}
static inline unsigned airwolf_nbiot_sib1_tbs(unsigned scheduling) {
  static const unsigned tbs[4] = {208, 328, 440, 680};
  return scheduling < 12 ? tbs[scheduling / 3] : 0;
}
static inline unsigned airwolf_nbiot_sib1_first_frame(unsigned scheduling, unsigned n_id_ncell) {
  switch (airwolf_nbiot_sib1_repetitions(scheduling)) {
  case 4: return 16U * (n_id_ncell % 4);
  case 8: return 16U * (n_id_ncell % 2);
  case 16: return n_id_ncell % 2;
  default: return 0;
  }
}
// Whether subframe sf of frame sfn carries SIB1-NB; *repetition receives its
// repetition index in the period and *index its subframe (0..7) within it.
static inline bool airwolf_nbiot_sib1_subframe(unsigned scheduling, unsigned n_id_ncell,
                                               unsigned sfn, unsigned sf, unsigned* repetition,
                                               unsigned* index) {
  const unsigned count = airwolf_nbiot_sib1_repetitions(scheduling);
  if (!count || sf != 4) return false;
  const unsigned spacing = 256U / count;
  const unsigned x =
      (sfn % 256U + 256U - airwolf_nbiot_sib1_first_frame(scheduling, n_id_ncell)) % 256U;
  const unsigned within = x % spacing;
  if (within >= 16 || within % 2) return false;
  if (repetition) *repetition = x / spacing;
  if (index) *index = within / 2;
  return true;
}

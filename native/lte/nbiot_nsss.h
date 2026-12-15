// SPDX-License-Identifier: BSD-3-Clause
#pragma once
// NSSS of TS 36.211 10.2.7.2.1: d(n) = b_q(m) e^(-j2 pi theta_f n)
// e^(-j pi u n'(n'+1)/131), n = 0..131 (subcarrier first, then OFDM symbols
// 3..13 of subframe 9), with theta_f = (33/132)(n_f/2) mod 4. Only the
// fractional part of theta_f changes the sequence: shift = (n_f/2) mod 4 and
// theta_f = shift/4. The pinned upstream generator multiplies by an integer
// shift instead, so its four sequences are identical and the frame number is
// lost; this is the receiver's and the test transmitter's reference.
#include <srsran/phy/sync/nsss.h>
#include <complex.h>
#include <math.h>
static inline void airwolf_nbiot_nsss(unsigned n_id_ncell, unsigned shift, cf_t* out) {
  const unsigned u = n_id_ncell % 126 + 3, q = n_id_ncell / 126;
  for (unsigned n = 0; n < SRSRAN_NSSS_LEN; ++n) {
    const unsigned np = n % 131, m = n % 128;
    // Reduce the integer phase products exactly before converting to radians.
    const double cyclic = (double)((shift * n) % 4) / 4.0;
    const double chu = (double)((u * np * (np + 1)) % 262) / 262.0;
    const double angle = -2.0 * M_PI * (cyclic + chu);
    out[n] = (float)b_q_m[q][m] * ((float)cos(angle) + I * (float)sin(angle));
  }
}

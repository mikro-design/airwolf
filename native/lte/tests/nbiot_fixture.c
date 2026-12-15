// SPDX-License-Identifier: BSD-3-Clause
// Standalone NB-IoT anchor carrier from the pinned PHY's transmitter: NPSS,
// NSSS, NRS, NPBCH (MIB-NB) and SIB1-NB on the NPDSCH. It shares the upstream
// codec with the receiver, so it is integration evidence, not independent
// PHY accuracy evidence.
//
// nbiot_fixture OUT.cf32 N_ID FRAMES [SFN [HFN [SCHED_SIB1 [SIB1_HEX|- [R14]]]]]
// R14 1: Rel-14 NPBCH rotation and SIB1-NB scrambling.
// writes complex float at 1.92 MS/s, carrier at 0 Hz.
#include <srsran/phy/ch_estimation/chest_dl_nbiot.h>
#include <srsran/phy/dft/ofdm.h>
#include <srsran/phy/phch/npbch.h>
#include <srsran/phy/phch/npdsch.h>
#include <srsran/phy/phch/ra_nbiot.h>
#include <srsran/phy/sync/npss.h>
#include "../nbiot_nsss.h"
#include "../nbiot_schedule.h"
#include <srsran/phy/common/sequence.h>
#include <srsran/phy/utils/bit.h>
#include <srsran/phy/utils/vector.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

// A SIB1-NB captured from a live network, as shipped in the upstream
// transmitter example: 208 bits, schedulingInfoSIB1 0 (TBS 208, 4 repetitions).
static const uint8_t default_sib1[] = {0x43, 0x4d, 0xd0, 0x92, 0x22, 0x06, 0x04, 0x30, 0x28,
                                       0x6e, 0x87, 0xd0, 0x4b, 0x13, 0x90, 0xb4, 0x12, 0xa1,
                                       0x02, 0x1e, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00};

static int parse_hex(const char* text, uint8_t* out, unsigned capacity) {
  unsigned n = 0;
  size_t length = strlen(text);
  if (length % 2) return -1;
  for (size_t i = 0; i < length; i += 2) {
    unsigned value;
    if (n == capacity || sscanf(text + i, "%2x", &value) != 1) return -1;
    out[n++] = (uint8_t)value;
  }
  return (int)n;
}

// hyperSFN-MSB-r13 follows the message choice bits: 8 bits at bit 12.
static void set_hyper_sfn(uint8_t* sib1, uint32_t hfn) {
  uint8_t bits[32];
  srsran_bit_unpack_vector(sib1, bits, 32);
  uint8_t* at = bits + 12;
  srsran_bit_unpack(hfn >> 2, &at, 8);
  srsran_bit_pack_vector(bits, sib1, 32);
}

int main(int argc, char** argv) {
  if (argc < 4) return 2;
  // At most 4096 frames (about 315 MB): a bad count must not fill the disk.
  const int frame_count = atoi(argv[3]);
  if (frame_count < 1 || frame_count > 4096) return 2;
  const uint32_t frames = (uint32_t)frame_count;
  FILE* out = fopen(argv[1], "wb");
  if (!out) return 2;
  uint32_t sfn = argc > 4 ? (uint32_t)atoi(argv[4]) % 1024 : 0;
  uint32_t hfn = argc > 5 ? (uint32_t)atoi(argv[5]) % 1024 : 0;
  const uint32_t sched_sib1 = argc > 6 ? (uint32_t)atoi(argv[6]) : 0;
  uint8_t sib1_template[SRSRAN_NPDSCH_MAX_TBS / 8] = {0};
  int sib1_length = (int)sizeof(default_sib1);
  memcpy(sib1_template, default_sib1, sizeof(default_sib1));
  if (!airwolf_nbiot_sib1_repetitions(sched_sib1)) return 2;
  const int r14 = argc > 8 && atoi(argv[8]) != 0;
  if (argc > 7 && strcmp(argv[7], "-") &&
      (sib1_length = parse_hex(argv[7], sib1_template, sizeof(sib1_template))) < 4)
    return 2;

  srsran_nbiot_cell_t cell;
  memset(&cell, 0, sizeof(cell));
  cell.base.nof_ports = 1;
  cell.base.nof_prb = SRSRAN_NBIOT_DEFAULT_NUM_PRB_BASECELL;
  cell.base.cp = SRSRAN_CP_NORM;
  cell.nbiot_prb = SRSRAN_NBIOT_DEFAULT_PRB_OFFSET;
  cell.n_id_ncell = (uint32_t)atoi(argv[2]);
  cell.nof_ports = 1;
  cell.mode = SRSRAN_NBIOT_MODE_STANDALONE;
  cell.is_r14 = r14;
  if (cell.n_id_ncell >= SRSRAN_NUM_PCI) return 2;

  srsran_mib_nb_t mib;
  memset(&mib, 0, sizeof(mib));
  mib.sched_info_sib1 = sched_sib1;
  mib.sys_info_tag = 3;
  mib.mode = SRSRAN_NBIOT_MODE_STANDALONE;

  const uint32_t re_count = 2 * SRSRAN_CP_NORM_NSYMB * cell.base.nof_prb * SRSRAN_NRE;
  const uint32_t sf_samples = SRSRAN_SF_LEN_PRB_NBIOT;
  cf_t* grid = srsran_vec_cf_malloc(re_count);
  cf_t* scratch = srsran_vec_cf_malloc(re_count);
  cf_t* samples = srsran_vec_cf_malloc(sf_samples);
  cf_t npss[SRSRAN_NPSS_TOT_LEN];
  cf_t nsss[SRSRAN_NSSS_LEN];
  srsran_ofdm_t* ifft = calloc(1, sizeof(*ifft));
  srsran_npss_synch_t* npss_sync = calloc(1, sizeof(*npss_sync));
  srsran_npbch_t* npbch = calloc(1, sizeof(*npbch));
  srsran_npdsch_t* npdsch = calloc(1, sizeof(*npdsch));
  srsran_chest_dl_nbiot_t* chest = calloc(1, sizeof(*chest));
  srsran_softbuffer_tx_t softbuffer;
  if (!grid || !scratch || !samples || !ifft || !npss_sync || !npbch || !npdsch || !chest) return 3;
  cf_t* grids[SRSRAN_MAX_PORTS] = {grid};
  cf_t* scratches[SRSRAN_MAX_PORTS] = {scratch};
  if (srsran_ofdm_tx_init(ifft, SRSRAN_CP_NORM, grid, samples, cell.base.nof_prb)) return 3;
  srsran_ofdm_set_normalize(ifft, true);
  srsran_ofdm_set_freq_shift(ifft, -SRSRAN_NBIOT_FREQ_SHIFT_FACTOR);
  if (srsran_npss_synch_init(npss_sync, sf_samples, srsran_symbol_sz(cell.base.nof_prb)) ||
      srsran_npbch_init(npbch) || srsran_npbch_set_cell(npbch, cell) ||
      srsran_npdsch_init(npdsch) || srsran_npdsch_set_cell(npdsch, cell) ||
      srsran_softbuffer_tx_init(&softbuffer, cell.base.nof_prb) ||
      srsran_chest_dl_nbiot_init(chest, SRSRAN_NBIOT_MAX_PRB) ||
      srsran_chest_dl_nbiot_set_cell(chest, cell))
    return 3;
  srsran_npss_generate(npss);

  srsran_ra_nbiot_dl_dci_t sib1_dci;
  memset(&sib1_dci, 0, sizeof(sib1_dci));
  sib1_dci.alloc.has_sib1 = true;
  sib1_dci.alloc.sched_info_sib1 = mib.sched_info_sib1;
  sib1_dci.mcs_idx = 1;
  srsran_npdsch_cfg_t sib1_cfg;
  int sib1_active = 0;
  srsran_sequence_t sib1_sequence;
  memset(&sib1_sequence, 0, sizeof(sib1_sequence));
  memset(&sib1_cfg, 0, sizeof(sib1_cfg));
  uint8_t sib1[SRSRAN_NPDSCH_MAX_TBS / 8] = {0};
  uint8_t mib_bits[SRSRAN_MIB_NB_LEN];

  // The transmitter encodes a MIB-NB at frame 0 of each 640 ms period and
  // modulates a block at frame 0 of each 80 ms block. Prime both when the
  // waveform starts elsewhere.
  if (sfn % SRSRAN_NPBCH_NUM_FRAMES) {
    srsran_npbch_mib_pack(hfn, sfn - sfn % SRSRAN_NPBCH_NUM_FRAMES, mib, mib_bits);
    srsran_npbch_put_subframe(npbch, mib_bits, scratches, sfn - sfn % SRSRAN_NPBCH_NUM_FRAMES);
  }
  if (sfn % SRSRAN_NPBCH_NUM_REP)
    srsran_npbch_put_subframe(npbch, mib_bits, scratches, sfn - sfn % SRSRAN_NPBCH_NUM_REP);
  memcpy(sib1, sib1_template, (size_t)sib1_length);
  set_hyper_sfn(sib1, hfn);

  for (uint32_t frame = 0; frame < frames; ++frame) {
    for (uint32_t sf = 0; sf < SRSRAN_NOF_SF_X_FRAME; ++sf) {
      srsran_vec_cf_zero(grid, re_count);
      if (sf == 0) {
        if (sfn % SRSRAN_NPBCH_NUM_FRAMES == 0) srsran_npbch_mib_pack(hfn, sfn, mib, mib_bits);
        srsran_npbch_put_subframe(npbch, mib_bits, grids, sfn);
      }
      if (sf == 5)
        srsran_npss_put_subframe(npss_sync, npss, grid, cell.base.nof_prb, cell.nbiot_prb);
      else if (sf == 9 && sfn % 2 == 0) {
        // OFDM symbols 3..13 of the single PRB, subcarrier first.
        airwolf_nbiot_nsss(cell.n_id_ncell, (sfn / 2) % 4, nsss);
        memcpy(grid + 3 * SRSRAN_NRE, nsss, sizeof(nsss));
      } else
        srsran_refsignal_nrs_put_sf(cell, 0, chest->nrs_signal.pilots[0][sf], grid);
      if (sf == 0 && sfn == 0 && hfn % 4 == 0) {
        memcpy(sib1, sib1_template, (size_t)sib1_length);
        set_hyper_sfn(sib1, hfn);
      }
      unsigned index = 0;
      if (airwolf_nbiot_sib1_subframe(sched_sib1, cell.n_id_ncell, sfn, sf, NULL, &index)) {
        // Each repetition is a new grant from its first subframe; a waveform
        // starting inside a repetition leaves that repetition out.
        if (index == 0) {
          srsran_ra_nbiot_dl_grant_t grant;
          memset(&grant, 0, sizeof(grant));
          srsran_ra_nbiot_dl_dci_to_grant(&sib1_dci, &grant, sfn, sf, 0, true, cell.mode);
          if (srsran_npdsch_cfg(&sib1_cfg, cell, &grant, sf)) return 4;
          // TS 36.211 10.2.3.1: the seed holds n_f mod 2 of the codeword's
          // first frame. Upstream's encode_rnti() always uses an even frame,
          // which differs for 16 repetitions in an odd-numbered cell.
          srsran_sequence_free(&sib1_sequence);
          const uint32_t length = sib1_cfg.nbits.nof_bits * sib1_cfg.grant.nof_sf;
          if (r14 ? srsran_sequence_npdsch_bcch_r14(&sib1_sequence, sfn, cell.n_id_ncell, length)
                  : srsran_sequence_npdsch(&sib1_sequence, SRSRAN_SIRNTI, 0, sfn % 2, 2 * sf,
                                           cell.n_id_ncell, length))
            return 4;
          sib1_active = 1;
        }
        if (sib1_active &&
            srsran_npdsch_encode_seq(npdsch, &sib1_cfg, &softbuffer, sib1, &sib1_sequence, grids))
          return 4;
        if (index == 7) sib1_active = 0;
      }
      srsran_ofdm_tx_sf(ifft);
      if (fwrite(samples, sizeof(cf_t), sf_samples, out) != sf_samples) return 5;
    }
    if (++sfn == 1024) {
      sfn = 0;
      hfn = (hfn + 1) % 1024;
    }
  }
  return fclose(out) ? 5 : 0;
}

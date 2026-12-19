// SPDX-License-Identifier: BSD-3-Clause
#include "nbiot_bridge.h"
#include "nbiot_nsss.h"
#include "nbiot_schedule.h"
#include <srsran/phy/mimo/layermap.h>
#include <srsran/phy/mimo/precoding.h>
#include <srsran/phy/modem/demod_soft.h>
#include <srsran/phy/ue/ue_dl_nbiot.h>
#include <srsran/phy/ue/ue_mib_nbiot.h>
#include <srsran/phy/ue/ue_sync_nbiot.h>
#include <srsran/phy/utils/bit.h>
#include <srsran/phy/utils/vector.h>
#include <complex.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>

#define RATE 1920000U
#define SF_SAMPLES 1920U
#define NSSS_SYMBOLS 11U
// Fraction of the NSSS resource elements' energy that a hypothesis explains,
// symbol by symbol: 1 for a clean match, about 1/12 for noise.
#define NSSS_THRESHOLD 0.4f
// Frames without NPSS timing before the next coarse offset. The NPSS repeats
// every frame, so a reachable carrier gives timing within a few.
#define FIND_FRAMES 12U
#define CELL_FRAMES 40U // tracked frames without two agreeing NSSS: false timing
#define MIB_FRAMES 200U // frames after the cell without a consistent MIB-NB
#define NPBCH_BLOCK 8U  // frames carrying one NPBCH block
#define SIB1_TBS_MAX 680U
// The mixer shifts by multiples of 5 kHz, 1/384 of the sample rate, so it
// repeats every 384 samples. Synchronization estimates +/-7.5 kHz (half a
// subcarrier); the NSSS search resolves whole subcarriers (on_nsss). Coarse
// offsets of 10 kHz remain the fallback when timing never finds a cell.
#define MIX_HZ 5000
#define MIX_PERIOD 384U
static const int coarse_steps[] = {0, 2, -2, 4, -4};
// 15 kHz subcarriers in mixer steps, and FFT bins per subframe sample period.
#define SUBCARRIER_STEPS 3
#define FFT_SIZE 128U

struct input {
  void* user;
  airwolf_nbiot_read read;
  int eof, gap, started;
  uint64_t next;
  cf_t* buffer;
  uint64_t buffer_first;
  int step;
  cf_t mixer[MIX_PERIOD];
};

static void set_step(struct input* in, int step) {
  in->step = step;
  for (unsigned k = 0; k < MIX_PERIOD; ++k) {
    const double angle = -2.0 * M_PI * (double)((step * (int)k) % (int)MIX_PERIOD) / MIX_PERIOD;
    in->mixer[k] = (float)cos(angle) + I * (float)sin(angle);
  }
}

static int receive(void* user, cf_t* samples[SRSRAN_MAX_PORTS], uint32_t count,
                   srsran_timestamp_t* ts) {
  struct input* in = user;
  // End of input and gaps return silence: srsRAN reports a failed read on
  // stderr, and the run loop checks these flags before using the subframe.
  if (in->eof || in->gap) {
    memset(samples[0], 0, sizeof(cf_t) * count);
    return (int)count;
  }
  uint64_t first = in->next;
  uint32_t done = 0;
  while (done < count) {
    uint64_t at = 0;
    const int got = in->read(in->user, samples[0] + done, count - done, &at);
    if (got <= 0) {
      if (got == 0)
        in->eof = 1;
      else
        in->gap = 1;
      memset(samples[0] + done, 0, sizeof(cf_t) * (count - done));
      return (int)count;
    }
    if (!in->started) {
      in->started = 1;
      in->next = first = at;
    } else if (at != in->next) {
      // These samples follow a gap: drop them; the restart reads afresh.
      in->gap = 1;
      memset(samples[0] + done, 0, sizeof(cf_t) * (count - done));
      return (int)count;
    }
    in->next = at + (uint64_t)got;
    done += (uint32_t)got;
  }
  if (in->step)
    for (uint32_t k = 0; k < count; ++k) samples[0][k] *= in->mixer[(first + k) % MIX_PERIOD];
  // Synchronization reads a subframe into its buffer, possibly behind samples
  // it kept; other reads discard timing adjustments.
  if (samples[0] >= in->buffer && samples[0] < in->buffer + 10 * SF_SAMPLES)
    in->buffer_first = first - (uint64_t)(samples[0] - in->buffer);
  if (ts) {
    ts->full_secs = (time_t)(first / RATE);
    ts->frac_secs = (double)(first % RATE) / RATE;
  }
  return (int)count;
}

// Per hypothesis: sum over OFDM symbols of |sum over subcarriers of
// received x conj(reference)|^2, normalized by received energy x 12. The
// cyclic shift is constant over a symbol up to e^(-j pi shift k / 2), so each
// symbol's products serve all four shifts.
struct nsss_result {
  int cell, shift;
  float metric;
};
static struct nsss_result nsss_detect(const cf_t* grid, const cf_t* table, int only_cell) {
  struct nsss_result best = {-1, -1, 0};
  float energy = 0;
  for (unsigned n = 0; n < SRSRAN_NSSS_LEN; ++n) {
    const cf_t r = grid[3 * SRSRAN_NRE + n];
    energy += crealf(r) * crealf(r) + cimagf(r) * cimagf(r);
  }
  if (!(energy > 0)) return best;
  static const cf_t rotation[4][4] = {{1, 1, 1, 1}, {1, I, -1, -I}, {1, -1, 1, -1}, {1, -I, -1, I}};
  const int first = only_cell >= 0 ? only_cell : 0,
            last = only_cell >= 0 ? only_cell : SRSRAN_NUM_PCI - 1;
  for (int cell = first; cell <= last; ++cell) {
    const cf_t* ref = table + (size_t)cell * SRSRAN_NSSS_LEN;
    float metric[4] = {0, 0, 0, 0};
    for (unsigned l = 0; l < NSSS_SYMBOLS; ++l) {
      cf_t sum[4] = {0, 0, 0, 0};
      for (unsigned k = 0; k < SRSRAN_NRE; ++k) {
        const unsigned n = l * SRSRAN_NRE + k;
        const cf_t y = grid[3 * SRSRAN_NRE + n] * conjf(ref[n]);
        // Shift s multiplies the reference by e^(-j pi s n / 2); n = 12l + k,
        // so the factor is (-j)^(s k), removed here by j^(s k).
        for (unsigned s = 0; s < 4; ++s) sum[s] += y * rotation[s][k % 4];
      }
      for (unsigned s = 0; s < 4; ++s)
        metric[s] += crealf(sum[s]) * crealf(sum[s]) + cimagf(sum[s]) * cimagf(sum[s]);
    }
    for (int s = 0; s < 4; ++s) {
      const float value = metric[s] / (energy * SRSRAN_NRE);
      if (value > best.metric) best = (struct nsss_result){cell, s, value};
    }
  }
  return best;
}

static float db(float value) { return value > 0 && isfinite(value) ? 10.f * log10f(value) : NAN; }

// Soft bits of one NPBCH subframe for one or two transmit ports. rotation:
// frame mod 8 for the Rel-14 symbol rotation (TS 36.211 10.2.4), or -1.
static int npbch_soft_bits(srsran_ue_mib_nbiot_t* m, unsigned ports, int rotation, float* llr) {
  srsran_npbch_t* q = &m->npbch;
  const int count = (int)q->nof_symbols;
  if (srsran_npbch_cp(m->sf_symbols, q->symbols[0], q->cell, false) != count) return -1;
  if (rotation >= 0)
    srsran_npbch_rotate(q, (uint32_t)rotation, q->symbols[0], q->symbols[0], count, true);
  for (unsigned p = 0; p < ports; ++p)
    if (srsran_npbch_cp(m->ce[p], q->ce[p], q->cell, false) != count) return -1;
  if (ports == 1) {
    srsran_predecoding_single(q->symbols[0], q->ce[0], q->d, NULL, count, 1.0f,
                              srsran_chest_dl_nbiot_get_noise_estimate(&m->chest));
  } else {
    cf_t* x[SRSRAN_MAX_LAYERS] = {q->x[0], q->x[1]};
    srsran_predecoding_diversity(q->symbols[0], q->ce, x, (int)ports, count, 1.0f);
    srsran_layerdemap_diversity(x, q->d, (int)ports, count / (int)ports);
  }
  srsran_demod_soft_demodulate(SRSRAN_MOD_QPSK, q->d, llr, count);
  return 2 * count;
}

enum stage { FIND, CELL, MIB, BROADCAST };

struct receiver {
  struct input in;
  void* user;
  airwolf_nbiot_emit emit;
  airwolf_nbiot_event event;
  cf_t* buffer[SRSRAN_MAX_PORTS];
  cf_t* nsss_table;
  // One NPSS OFDM symbol body (TS 36.211 10.2.7.1.1, before the cover code)
  // and the frame-averaged phase step between consecutive NPSS symbols.
  cf_t npss_symbol[FFT_SIZE];
  cf_t npss_step;
  unsigned npss_frames;
  srsran_nbiot_ue_sync_t sync;
  srsran_ue_mib_nbiot_t mib;
  srsran_nbiot_ue_dl_t dl;
  int mib_ready, dl_ready;
  enum stage stage;
  unsigned frames_in_stage, step_index, empty_cells;
  // Frame count since timing; once the cell is known, frame mod 8 is exact,
  // and after the MIB-NB the absolute SFN.
  unsigned frame;
  int cell, last_shift, last_nsss_frame;
  // NPBCH: soft bits of the current block for one and two ports, without
  // and with the Rel-14 rotation (index ports - 1 + 2 x rotated).
  float* combined[4];
  unsigned block_frames;
  uint64_t block_first;
  int block_decoded;
  // MIB-NB candidate awaiting a second consistent decode.
  int candidate_sfn;
  unsigned candidate_frame;
  uint8_t candidate_bits[SRSRAN_MIB_NB_CRC_LEN];
  srsran_mib_nb_t mib_nb;
  unsigned ports, emitted_tti;
  // Rel-14 NPBCH rotation of the MIB-NB, and the SIB1-NB scrambling tried.
  int r14, sib1_r14;
  int emitted_any;
  uint64_t sib1_first;
  // Frame of the codeword's first subframe: the row's SFN.
  unsigned sib1_frame;
  uint8_t sib1[SIB1_TBS_MAX / 8 + 1];
  // NSSS search one subcarrier either side: e^(-j 2 pi n / 128), and the
  // subframe kept while it is shifted.
  cf_t bin_rotation[FFT_SIZE];
  cf_t shifted_from[SF_SAMPLES];
};

// Back to the NPSS search. srsRAN's reset returns to its search state but
// keeps tracking's one-subframe read; the search needs a whole frame, or it
// misplaces the NPSS and labels subframes wrongly.
static void sync_search(struct receiver* r) {
  srsran_ue_sync_nbiot_reset(&r->sync);
  r->sync.nof_recv_sf = SRSRAN_NOF_SF_X_FRAME;
  r->sync.frame_len = r->sync.nof_recv_sf * r->sync.sf_len;
}

static void report(struct receiver* r, unsigned what) {
  if (r->event) r->event(r->user, what);
}

static void next_step(struct receiver* r) {
  r->step_index = (r->step_index + 1) % (sizeof(coarse_steps) / sizeof(coarse_steps[0]));
  set_step(&r->in, coarse_steps[r->step_index]);
}

static void restart(struct receiver* r, int lost) {
  if (lost) report(r, AIRWOLF_NBIOT_LOST);
  // NPSS timing also locks about one subcarrier off, and NSSS then never
  // matches. Two timings in a row without a cell move to the next coarse offset.
  if (r->stage == CELL && ++r->empty_cells >= 2) {
    r->empty_cells = 0;
    next_step(r);
  }
  sync_search(r);
  r->npss_step = 0;
  r->npss_frames = 0;
  r->stage = FIND;
  r->frames_in_stage = 0;
  r->cell = -1;
  r->last_nsss_frame = -1;
  r->candidate_sfn = -1;
  r->block_frames = 0;
  r->block_decoded = 0;
  r->emitted_any = 0;
  if (r->dl_ready) srsran_nbiot_ue_dl_flush_grant(&r->dl);
}

static srsran_nbiot_cell_t cell_config(const struct receiver* r, unsigned ports,
                                       srsran_nbiot_mode_t mode, int r14) {
  srsran_nbiot_cell_t cell;
  memset(&cell, 0, sizeof(cell));
  cell.base.nof_prb = SRSRAN_NBIOT_DEFAULT_NUM_PRB_BASECELL;
  cell.base.cp = SRSRAN_CP_NORM;
  cell.base.nof_ports = ports;
  cell.nbiot_prb = SRSRAN_NBIOT_DEFAULT_PRB_OFFSET;
  cell.n_id_ncell = (uint32_t)r->cell;
  cell.nof_ports = ports;
  cell.mode = mode;
  cell.is_r14 = r14 != 0;
  if (mode == SRSRAN_NBIOT_MODE_INBAND_SAME_PCI) cell.base.id = (uint32_t)r->cell;
  return cell;
}

static float carrier_offset(struct receiver* r) {
  return (float)r->in.step * (float)MIX_HZ + srsran_ue_sync_nbiot_get_cfo(&r->sync);
}

static void fill_measurements(airwolf_nbiot_block* b, srsran_chest_dl_nbiot_t* chest) {
  b->snr_db = db(srsran_chest_dl_nbiot_get_snr(chest));
  b->rsrp_db = db(srsran_chest_dl_nbiot_get_rsrp(chest));
  b->rsrq_db = db(srsran_chest_dl_nbiot_get_rsrq(chest));
}

// The NSSS at the subframe's frequency and one subcarrier either side; bins
// receives the subcarriers the best match lies above the expected carrier.
static struct nsss_result nsss_search(struct receiver* r, int* bins) {
  static const int tried[] = {0, 1, -1};
  cf_t* x = r->buffer[0];
  struct nsss_result best = {-1, -1, 0};
  *bins = 0;
  memcpy(r->shifted_from, x, sizeof(r->shifted_from));
  for (unsigned t = 0; t < 3; ++t) {
    const int bin = tried[t];
    if (bin)
      for (unsigned n = 0; n < SF_SAMPLES; ++n)
        x[n] = r->shifted_from[n] * r->bin_rotation[((unsigned)bin * n) % FFT_SIZE];
    srsran_ofdm_rx_sf(&r->mib.fft);
    const struct nsss_result found = nsss_detect(r->mib.sf_symbols, r->nsss_table, -1);
    if (found.metric > best.metric) {
      best = found;
      *bins = bin;
    }
  }
  memcpy(x, r->shifted_from, sizeof(r->shifted_from));
  return best;
}

// Subframe 9: NSSS in even frames. Two detections two frames apart with the
// same cell and the next cyclic shift fix the cell and frame mod 8.
static void on_nsss(struct receiver* r) {
  int bins = 0;
  const struct nsss_result found = nsss_search(r, &bins);
  if (found.metric < NSSS_THRESHOLD) return;
  if (bins) {
    // Timing locked a whole subcarrier off (carrier offset beyond 7.5 kHz of
    // the mixer): move the mixer there and synchronize again.
    set_step(&r->in, r->in.step + bins * SUBCARRIER_STEPS);
    r->stage = FIND;
    r->empty_cells = 0;
    restart(r, 0);
    return;
  }
  if (r->last_nsss_frame >= 0 && (int)r->frame - r->last_nsss_frame == 2 && found.cell == r->cell &&
      found.shift == (r->last_shift + 1) % 4) {
    // Frame of this subframe: n_f mod 8 = 2 x shift.
    r->frame = 2U * (unsigned)found.shift;
    r->stage = MIB;
    r->frames_in_stage = 0;
    r->block_frames = 0;
    r->candidate_sfn = -1;
    // The rotation sequences exist only for a Rel-14 cell configuration; the
    // decoder applies them per hypothesis.
    srsran_ue_mib_nbiot_set_cell(&r->mib, cell_config(r, 0, SRSRAN_NBIOT_MODE_STANDALONE, 1));
    report(r, AIRWOLF_NBIOT_CELL);
    return;
  }
  r->cell = found.cell;
  r->last_shift = found.shift;
  r->last_nsss_frame = (int)r->frame;
}

static void emit_mib(struct receiver* r, const uint8_t* bits, unsigned sfn) {
  uint8_t bytes[5] = {0};
  srsran_bit_pack_vector((uint8_t*)bits, bytes, SRSRAN_MIB_NB_LEN);
  airwolf_nbiot_block b;
  memset(&b, 0, sizeof(b));
  b.kind = AIRWOLF_NBIOT_MIB;
  b.bytes = bytes;
  b.length = 5;
  b.n_id_ncell = (unsigned)r->cell;
  b.ports = r->ports;
  b.mode = r->mib_nb.mode;
  b.sfn = sfn;
  b.subframe = 0;
  b.combined = r->block_frames;
  b.first_sample = r->block_first;
  b.end_sample = r->in.buffer_first + SF_SAMPLES;
  b.cfo_hz = carrier_offset(r);
  fill_measurements(&b, &r->mib.chest);
  r->emit(r->user, &b);
}

static int configure_downlink(struct receiver* r) {
  srsran_nbiot_cell_t cell = cell_config(r, r->ports, r->mib_nb.mode, r->sib1_r14);
  if (srsran_nbiot_ue_dl_set_cell(&r->dl, cell)) return -1;
  srsran_nbiot_ue_dl_set_mib(&r->dl, r->mib_nb);
  srsran_nbiot_ue_dl_flush_grant(&r->dl);
  return 0;
}

// Arm SIB1-NB reception at the next repetition. srsRAN's grant starts at the
// next 256-frame period; each repetition decodes alone and the decoder
// combines those that follow, so joining at a repetition saves up to 2.5 s.
// after: the earliest frame the repetition may start in.
static void arm_sib1(struct receiver* r, unsigned after) {
  srsran_ra_nbiot_dl_grant_t grant;
  memset(&grant, 0, sizeof(grant));
  srsran_nbiot_ue_dl_get_sib1_grant(&r->dl, r->frame, &grant);
  for (unsigned d = 0; d < 256; ++d) {
    const unsigned frame = (after + d) % 1024U;
    unsigned index = 1;
    if (airwolf_nbiot_sib1_subframe(r->mib_nb.sched_info_sib1, (unsigned)r->cell, frame, 4, NULL,
                                    &index) &&
        index == 0) {
      grant.start_sfn = frame;
      break;
    }
  }
  srsran_nbiot_ue_dl_set_grant(&r->dl, &grant);
}

static void start_broadcast(struct receiver* r) {
  if (!airwolf_nbiot_sib1_repetitions(r->mib_nb.sched_info_sib1)) return;
  r->sib1_r14 = r->r14;
  if (configure_downlink(r)) return;
  // Called at subframe 0: a repetition starting in this frame is still ahead.
  arm_sib1(r, r->frame);
  r->sib1_first = 0;
  r->stage = BROADCAST;
}

// Subframe 0: combine the NPBCH of the current 8-frame block and try each of
// the eight block scramblings. A pass gives the block index, so with the
// MIB-NB's four SFN bits and frame mod 8 from the NSSS, the whole SFN.
static void on_npbch(struct receiver* r) {
  if (r->frame % NPBCH_BLOCK == 0) {
    r->block_frames = 0;
    r->block_decoded = 0;
  }
  if (r->block_decoded) return;
  srsran_ofdm_rx_sf(&r->mib.fft);
  if (srsran_chest_dl_nbiot_estimate(&r->mib.chest, r->mib.sf_symbols, r->mib.ce, 0) < 0) return;
  srsran_npbch_t* q = &r->mib.npbch;
  const int bits = 2 * (int)q->nof_symbols;
  float llr[2 * SRSRAN_NPBCH_NUM_RE];
  if (r->block_frames == 0) {
    r->block_first = r->in.buffer_first;
    for (unsigned h = 0; h < 4; ++h) memset(r->combined[h], 0, sizeof(float) * (size_t)bits);
  }
  ++r->block_frames;
  for (unsigned h = 0; h < 4; ++h) {
    const unsigned ports = h % 2 + 1;
    if (npbch_soft_bits(&r->mib, ports, h >= 2 ? (int)(r->frame % NPBCH_BLOCK) : -1, llr) != bits)
      return;
    srsran_vec_sum_fff(r->combined[h], llr, r->combined[h], (uint32_t)bits);
  }
  for (unsigned h = 0; h < 4; ++h) {
    const unsigned p = h % 2 + 1;
    const int r14 = h >= 2;
    for (unsigned block = 0; block < SRSRAN_NPBCH_NUM_BLOCKS; ++block) {
      srsran_vec_sc_prod_fff(r->combined[h], 1.f / (float)r->block_frames, q->llr, (uint32_t)bits);
      if (srsran_npbch_decode_frame(q, 0, block, 1, (uint32_t)bits, p) != SRSRAN_SUCCESS) continue;
      report(r, AIRWOLF_NBIOT_CANDIDATE);
      srsran_mib_nb_t mib;
      srsran_npbch_mib_unpack(q->data, &mib);
      const unsigned sfn = (mib.sfn & 0x3C0U) | (block << 3) | (r->frame % NPBCH_BLOCK);
      r->block_decoded = 1;
      if (r->candidate_sfn >= 0) {
        const unsigned expected =
            ((unsigned)r->candidate_sfn + (r->frame - r->candidate_frame)) % 1024U;
        if (expected == sfn && p == r->ports && r14 == r->r14) {
          const unsigned tti = sfn / SRSRAN_NPBCH_NUM_FRAMES;
          r->mib_nb = mib;
          r->frame = sfn;
          if (!r->emitted_any || tti != r->emitted_tti) {
            emit_mib(r, q->data, sfn);
            r->emitted_tti = tti;
            r->emitted_any = 1;
          }
          r->candidate_sfn = (int)sfn;
          r->candidate_frame = r->frame;
          if (r->stage == MIB) start_broadcast(r);
          return;
        }
        report(r, AIRWOLF_NBIOT_UNCONFIRMED);
      }
      r->candidate_sfn = (int)sfn;
      r->candidate_frame = r->frame;
      r->ports = p;
      r->r14 = r14;
      memcpy(r->candidate_bits, q->data, sizeof(r->candidate_bits));
      return;
    }
  }
}

// Only scheduled SIB1-NB subframes reach the decoder, which soft-combines
// every subframe it is given after the grant starts.
static void on_downlink(struct receiver* r, unsigned subframe) {
  if (!airwolf_nbiot_sib1_subframe(r->mib_nb.sched_info_sib1, (unsigned)r->cell, r->frame, subframe,
                                   NULL, NULL))
    return;
  const uint32_t before = r->dl.npdsch_cfg.num_sf;
  int decoded = 0;
  const int result = srsran_nbiot_ue_dl_decode_npdsch(&r->dl, r->buffer[0], r->sib1, r->frame,
                                                      subframe, SRSRAN_SIRNTI);
  if (before == 0 && r->dl.npdsch_cfg.num_sf > 0) {
    r->sib1_first = r->in.buffer_first;
    r->sib1_frame = r->frame;
  }
  if (result == SRSRAN_SUCCESS) {
    airwolf_nbiot_block b;
    memset(&b, 0, sizeof(b));
    b.kind = AIRWOLF_NBIOT_SIB1;
    b.bytes = r->sib1;
    b.length = r->dl.npdsch_cfg.grant.mcs[0].tbs / 8;
    b.n_id_ncell = (unsigned)r->cell;
    b.ports = r->ports;
    b.mode = r->mib_nb.mode;
    b.sfn = r->sib1_frame;
    b.subframe = subframe;
    b.combined = r->dl.npdsch_cfg.num_sf;
    b.first_sample = r->sib1_first;
    b.end_sample = r->in.buffer_first + SF_SAMPLES;
    b.cfo_hz = carrier_offset(r);
    fill_measurements(&b, &r->dl.chest);
    if (b.length && b.length <= sizeof(r->sib1)) r->emit(r->user, &b);
    decoded = 1;
  } else if (result == SRSRAN_ERROR) {
    report(r, AIRWOLF_NBIOT_SIB1_FAILED);
    // The MIB-NB does not say which SIB1-NB scrambling the cell uses (Rel-13,
    // or the Rel-14 frame-dependent one): alternate after a failed grant.
    r->sib1_r14 = !r->sib1_r14;
    if (configure_downlink(r)) return;
  }
  if (!srsran_nbiot_ue_dl_has_grant(&r->dl)) {
    srsran_nbiot_ue_dl_flush_grant(&r->dl);
    // One row per 256-frame period: after a decode, wait for the next period;
    // otherwise try the next repetition.
    if (decoded)
      srsran_nbiot_ue_dl_decode_sib1(&r->dl, r->frame);
    else
      arm_sib1(r, (r->frame + 1) % 1024U);
  }
}

// Fine carrier offset from the NPSS (subframe 5, not yet corrected by
// srsRAN). srsRAN tracks it from cyclic-prefix correlations, which at a weak
// cell's SNR wander by hundreds of Hz: the MIB-NB still decodes, SIB1-NB
// (code rate near 0.4) fails. The phase step between consecutive NPSS symbols
// of one slot (137 samples apart) measures the offset within +-7 kHz; summed
// over the NPSS's 121 resource elements and averaged over frames it settles
// within tens of Hz, and replaces srsRAN's own estimate.
#define NPSS_STEP_FRAMES 4U
static void track_npss(struct receiver* r) {
  static const int cover[11] = {1, 1, 1, 1, -1, -1, 1, 1, 1, -1, 1};
  const cf_t* x = r->buffer[0];
  cf_t z[11];
  for (unsigned l = 3; l < 14; ++l) {
    const unsigned slot = l / 7, s = l % 7;
    const unsigned start = slot * 960U + (s == 0 ? 10U : 138U + (s - 1U) * 137U + 9U);
    cf_t sum = 0;
    for (unsigned t = 0; t < FFT_SIZE; ++t) sum += x[start + t] * conjf(r->npss_symbol[t]);
    z[l - 3] = (float)cover[l - 3] * sum;
  }
  cf_t step = 0;
  for (unsigned l = 3; l < 13; ++l)
    if (l != 6) step += z[l - 2] * conjf(z[l - 3]); // not across the slot boundary
  r->npss_step = 0.8f * r->npss_step + step;
  if (++r->npss_frames < NPSS_STEP_FRAMES) return;
  const float hz = cargf(r->npss_step) / (2.0f * (float)M_PI) * (float)RATE / 137.0f;
  srsran_ue_sync_nbiot_set_cfo_enable(&r->sync, false);
  srsran_ue_sync_nbiot_set_cfo(&r->sync, hz);
}

static void on_subframe(struct receiver* r, unsigned subframe) {
  if (subframe == 0 && r->stage != FIND) {
    r->frame = (r->frame + 1) % 1024U;
    ++r->frames_in_stage;
  }
  switch (r->stage) {
  case FIND:
    r->stage = CELL;
    r->frames_in_stage = 0;
    r->frame = 0;
    report(r, AIRWOLF_NBIOT_SYNC);
    /* fall through */
  case CELL:
    if (subframe == 9) on_nsss(r);
    if (r->stage == CELL && r->frames_in_stage > CELL_FRAMES)
      restart(r, 1);
    else if (r->stage != CELL)
      r->empty_cells = 0;
    return;
  case MIB:
  case BROADCAST:
    if (subframe == 5) track_npss(r);
    if (subframe == 0) on_npbch(r);
    if (r->stage == MIB && r->frames_in_stage > MIB_FRAMES) {
      restart(r, 1);
      return;
    }
    if (r->stage == BROADCAST && subframe != 0 && subframe != 5) on_downlink(r, subframe);
    return;
  }
}

void airwolf_nbiot_run(void* user, airwolf_nbiot_read read, airwolf_nbiot_emit emit,
                       airwolf_nbiot_event event) {
  struct receiver* r = calloc(1, sizeof(*r));
  if (!r) return;
  r->user = user;
  r->emit = emit;
  r->event = event;
  r->in.user = user;
  r->in.read = read;
  for (unsigned k = 0; k < FFT_SIZE; ++k) {
    const double angle = -2.0 * M_PI * (double)k / FFT_SIZE;
    r->bin_rotation[k] = (float)cos(angle) + I * (float)sin(angle);
  }
  for (unsigned t = 0; t < FFT_SIZE; ++t) {
    double re = 0, im = 0;
    for (unsigned n = 0; n < 11; ++n) {
      const double angle = -M_PI * 5.0 * n * (n + 1) / 11.0 + 2.0 * M_PI * (n - 5.5) * t / FFT_SIZE;
      re += cos(angle);
      im += sin(angle);
    }
    r->npss_symbol[t] = (float)re + I * (float)im;
  }
  r->buffer[0] = srsran_vec_cf_malloc(10 * SF_SAMPLES);
  r->nsss_table = srsran_vec_cf_malloc(SRSRAN_NUM_PCI * SRSRAN_NSSS_LEN);
  int allocated = r->buffer[0] && r->nsss_table;
  for (unsigned h = 0; h < 4; ++h)
    allocated = (r->combined[h] = srsran_vec_f_malloc(2 * SRSRAN_NPBCH_NUM_RE)) && allocated;
  if (!allocated) goto done;
  r->in.buffer = r->buffer[0];
  for (unsigned cell = 0; cell < SRSRAN_NUM_PCI; ++cell)
    airwolf_nbiot_nsss(cell, 0, r->nsss_table + (size_t)cell * SRSRAN_NSSS_LEN);
  if (srsran_ue_sync_nbiot_init_multi(&r->sync, SRSRAN_NBIOT_MAX_PRB, receive, 1, &r->in))
    goto done;
  if (srsran_ue_mib_nbiot_init(&r->mib, r->buffer, SRSRAN_NBIOT_MAX_PRB)) goto done;
  r->mib_ready = 1;
  if (srsran_nbiot_ue_dl_init(&r->dl, r->buffer, SRSRAN_NBIOT_MAX_PRB, 1)) goto done;
  r->dl_ready = 1;
  // The MIB-NB decoder needs a cell for its FFT and estimator; NSSS
  // detection uses only the FFT.
  r->cell = 0;
  srsran_ue_mib_nbiot_set_cell(&r->mib, cell_config(r, 0, SRSRAN_NBIOT_MODE_STANDALONE, 1));
  set_step(&r->in, coarse_steps[0]);
  restart(r, 0);
  unsigned unsynced = 0;
  while (!r->in.eof) {
    const int result = srsran_ue_sync_nbiot_zerocopy_multi(&r->sync, r->buffer);
    if (r->in.eof) break;
    if (r->in.gap) {
      r->in.gap = 0;
      r->in.started = 0;
      restart(r, r->stage != FIND);
      continue;
    }
    if (result == 1) {
      unsynced = 0;
      on_subframe(r, srsran_ue_sync_nbiot_get_sfidx(&r->sync));
      continue;
    }
    if (result < 0) break;
    // Back in the NPSS search: a lost cell starts over.
    if (r->stage != FIND) restart(r, 1);
    if (++unsynced >= FIND_FRAMES) {
      unsynced = 0;
      r->empty_cells = 0;
      next_step(r);
      sync_search(r);
    }
  }
done:
  if (r->dl_ready) srsran_nbiot_ue_dl_free(&r->dl);
  if (r->mib_ready) srsran_ue_mib_nbiot_free(&r->mib);
  srsran_ue_sync_nbiot_free(&r->sync);
  free(r->buffer[0]);
  free(r->nsss_table);
  for (unsigned h = 0; h < 4; ++h) free(r->combined[h]);
  free(r);
}

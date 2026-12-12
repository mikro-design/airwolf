// SPDX-License-Identifier: BSD-3-Clause
#pragma once
#include "compat.hpp"
inline gr_complex gr_expj(double x) { return {float(std::cos(x)), float(std::sin(x))}; }

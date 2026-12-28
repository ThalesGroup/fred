// Copyright Thales 2026
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

const ATTRACTION = 0.9;

export function stepTolerance(gap: number) {
  return Math.min(2.5, gap * 0.05) * ATTRACTION;
}

// Distances in CSS pixels, speed in pixels per second. A flick crosses the stops
// freely. Slowing down restores the attraction, even after the pointer stops.
export function magneticOffset(offset: number, gap: number, pace = 0) {
  const strength = ATTRACTION / (1 + (pace / 350) ** 2);
  const reach = Math.min(gap / 2, 42) * Math.sqrt(strength);
  if (Math.abs(offset) >= reach) return offset;
  const hold = reach * 0.36 * strength;
  // Match the pointer's slope at the edge and flatten it at the stop.
  const t = Math.max(0, (Math.abs(offset) - hold) / (reach - hold));
  return Math.sign(offset) * t * t * (reach + (reach + hold) * (1 - t));
}

/**
 * Spots the moment a person comes back from being away: system input idle time that was at least
 * `thresholdMs` drops again. Pure: the caller feeds samples of the system idle time.
 */
export class AwayDetector {
  private longestIdleMs = 0;

  /**
   * Records one sample of "how long since the last keyboard or mouse input". Returns true once, on the
   * sample where input resumed after an idle stretch of at least `thresholdMs`.
   */
  sample(idleMs: number, thresholdMs: number): boolean {
    if (!Number.isFinite(idleMs) || idleMs < 0) return false;
    // Input resets the idle time, so a smaller reading than the last one means the person is back.
    const wasAway = idleMs < this.longestIdleMs && this.longestIdleMs >= thresholdMs;
    this.longestIdleMs = idleMs;
    return wasAway;
  }
}

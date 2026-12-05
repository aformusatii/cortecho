/** How many scan times the store keeps; a house has far fewer arbitration tags. */
const MAX_TAGS = 128;

/**
 * R10: Home Assistant keeps each ESPHome tag's last scan time, and an Echo's
 * arbitration code (`arb.c`) asks for another Echo's `tag.hassmic_<key>` and
 * treats a *changed* state as proof that Home Assistant adopted that Echo. We
 * are Home Assistant here, so we keep the last scan time per tag id.
 *
 * Memory only: a restart loses the times, and the next scans re-attest. The
 * time is strictly increasing per tag even if two scans land in the same
 * millisecond, because only a change counts on the other side.
 */
export class TagScanStore {
  /** tag id (without the "tag." prefix) -> ISO 8601 time, oldest first. */
  private readonly scanned = new Map<string, string>();

  /** Records one scan and returns the new state string. */
  record(tagId: string): string {
    const previous = this.scanned.get(tagId);
    const previousMs = previous ? Date.parse(previous) : 0;
    const at = new Date(Math.max(Date.now(), previousMs + 1)).toISOString();
    this.scanned.delete(tagId);
    this.scanned.set(tagId, at);
    if (this.scanned.size > MAX_TAGS) {
      const oldest = this.scanned.keys().next().value;
      if (oldest !== undefined) this.scanned.delete(oldest);
    }
    return at;
  }

  /** The state for `tag.<id>`, or null when nothing was scanned (HA sends nothing then). */
  stateForEntity(entityId: string): string | null {
    if (!entityId.startsWith('tag.')) return null;
    return this.scanned.get(entityId.slice('tag.'.length)) ?? null;
  }

  clear(): void {
    this.scanned.clear();
  }
}

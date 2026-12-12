import type { FlagLiveEvent } from "@/entities/live-scoreboard/model/events";

export const FIRST_BLOOD_SECONDS = 3.4;

export interface FirstBloodAnnouncement {
  event: FlagLiveEvent;
  start: number;
}

export class FirstBloodQueue {
  private generation?: number;
  private seen = new Set<string>();
  private pending: FirstBloodAnnouncement[] = [];

  update(generation: number, snapshot: readonly FlagLiveEvent[] | undefined, now: number) {
    if (this.generation !== generation) {
      this.pending = [];
      // The first successful poll establishes history. A loading query is not an empty board.
      if (snapshot === undefined) {
        this.generation = undefined;
        return this.pending;
      }

      this.generation = generation;
      this.seen = new Set(snapshot.map(event => event.id));
      return this.pending;
    }

    this.pending = this.pending.filter(item => now < item.start + FIRST_BLOOD_SECONDS);
    const incoming = snapshot?.filter(event => !this.seen.has(event.id)) ?? [];
    for (const event of incoming.sort((a, b) => a.ts - b.ts)) {
      if (this.seen.has(event.id)) {
        continue;
      }

      this.seen.add(event.id);
      const last = this.pending.at(-1);
      this.pending.push({
        event,
        start: last ? last.start + FIRST_BLOOD_SECONDS : now,
      });
    }

    return this.pending;
  }
}

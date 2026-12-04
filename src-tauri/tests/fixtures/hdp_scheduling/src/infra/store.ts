import { type Interval, overlaps } from '../domain/interval.ts';

// TODO: persist reservations instead of keeping them in memory.
export class ReservationStore {
  readonly #reservations: Interval[] = [];

  /** Adds a reservation unless it overlaps an existing one. */
  add(reservation: Interval): boolean {
    if (this.#reservations.some((existing) => overlaps(existing, reservation))) return false;
    this.#reservations.push(reservation);
    return true;
  }

  get size(): number {
    return this.#reservations.length;
  }
}

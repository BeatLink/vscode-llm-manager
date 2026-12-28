// A second press that comes too quickly to be meant for the item it hits.

export const SLIP_IN_MILLISECONDS = 700
const SAME_SPOT_IN_PIXELS = 12

// item: the item's key; x and y: where the press was, absent for one that no pointer made
export type Press = { item: string; at: number; x?: number; y?: number }

// A press that takes a row away brings the next one under the pointer. For a moment after that press, and after the
// redraw that moved the rows, a press on the same spot is the second half of a double press and counts for no other item.
export class RowPresses {
  private last: Press | undefined
  private moved_at: number | undefined

  // Whether a press on a row's button counts
  accepts(press: Press): boolean {
    const { last } = this
    if (last?.x === undefined || last.y === undefined || press.x === undefined || press.y === undefined || press.item === last.item) return true
    const is_same_spot = Math.abs(press.x - last.x) <= SAME_SPOT_IN_PIXELS && Math.abs(press.y - last.y) <= SAME_SPOT_IN_PIXELS
    const since = press.at - Math.max(last.at, this.moved_at ?? 0)
    return !is_same_spot || since >= SLIP_IN_MILLISECONDS
  }
  // A press that can take its row away
  takes_away(press: Press): void {
    this.last = press
    this.moved_at = undefined
  }
  // After each redraw: the rows there are now
  drawn(items: ReadonlySet<string>, at: number): void {
    if (this.last !== undefined && this.moved_at === undefined && !items.has(this.last.item)) this.moved_at = at
  }
}

import type { DrawFrame } from '../../platform/commands.ts';
import type { TextureResource } from '../../platform/contracts.ts';
import { RetainedLayerDecoder } from '../../platform/layer-decoder.ts';
import { RangeWriter, validateVisual } from './ranges.ts';
import { Draw } from './wire.ts';

export interface SnapshotLease {
  tokens: ReadonlyMap<TextureResource, number>;
  release(): void;
}
// Ownership has transferred. The caller must not release or retry the offer.
export class AcceptedSnapshotError extends Error {
  readonly accepted = true;
  constructor(cause: unknown) {
    super('Snapshot accepted but prior lease cleanup failed', { cause });
  }
}
interface Snapshot {
  frame: DrawFrame;
  epoch: number;
  tokens: Map<TextureResource, number>;
  lease: SnapshotLease;
}
interface Flight {
  snapshot: Snapshot;
  serial: number;
  ordered: Uint8Array[];
}

// Single owner; one acknowledged recording, one in flight, one replaceable.
// The producer supplies complete layers and leases for immutable replicas.
// Ordered records are independent of visual leases and never coalesced.
export class SnapshotMailbox {
  readonly #writer: RangeWriter;
  readonly #limit: number;
  #accepted?: Snapshot;
  #active?: Flight;
  #pending?: Snapshot;
  #ordered: Uint8Array[] = [];
  #used = 0;
  #closed = false;
  constructor(root: number, orderedByteLimit: number) {
    if (!Number.isSafeInteger(orderedByteLimit) || orderedByteLimit <= 0)
      throw new RangeError('Invalid transaction budget');
    this.#writer = new RangeWriter(root);
    this.#limit = orderedByteLimit;
  }
  get depth() {
    return Number(!!this.#pending) + Number(!!this.#active);
  }
  get orderedBytes() {
    return this.#used;
  }

  // False means backpressure: no ownership transferred, retry the same commit.
  offer(frame: DrawFrame, epoch: number, lease: SnapshotLease, ordered?: Uint8Array) {
    if (this.#closed) throw new Error('Closed mailbox');
    if (ordered && !ordered.length) throw new Error('Empty transaction');
    if (ordered && ordered.length > this.#limit) throw new RangeError('Transaction exceeds mailbox budget');
    if (this.#used + (ordered?.length ?? 0) > this.#limit) return false;
    validateVisual(frame, epoch);
    const owned = new RetainedLayerDecoder().decode(frame);
    const tokens = new Map<TextureResource, number>();
    for (const resource of owned.resources) {
      const id = lease.tokens.get(resource);
      if (!id || !Number.isInteger(id) || id < 1 || id > 0xffffffff) throw new Error('Missing lease generation');
      tokens.set(resource, id);
    }
    if (new Set(tokens.values()).size !== owned.resources.length) throw new Error('Ambiguous lease');
    if (ordered) {
      this.#ordered.push(new Uint8Array(ordered));
      this.#used += ordered.length;
    }
    const prior = this.#pending;
    this.#pending = { frame: owned, epoch, tokens, lease };
    try {
      prior?.lease.release();
    } catch (error) {
      throw new AcceptedSnapshotError(error);
    }
    return true;
  }

  take() {
    if (this.#active || !this.#pending) return;
    const snapshot = this.#pending;
    // Encode at dispatch so an intervening acknowledgement changes the base.
    const bytes = this.#writer.stage(snapshot.frame, snapshot.epoch, snapshot.tokens);
    const serial = Draw.serial(new DataView(bytes.buffer), 0);
    const ordered = this.#ordered;
    this.#active = { snapshot, serial, ordered };
    this.#ordered = [];
    this.#pending = undefined;
    return { bytes, serial, ordered: ordered.map((item) => item.slice()) };
  }

  // A rejected batch must not have applied any ordered records. Retry them
  // ahead of later transactions, with a complete visual recording.
  acknowledge(serial: number, accepted = true) {
    const flight = this.#active;
    if (!flight || flight.serial !== serial) return false;
    this.#active = undefined;
    const prior = this.#accepted;
    if (accepted) {
      this.#writer.acknowledge(serial);
      this.#accepted = flight.snapshot;
      for (const record of flight.ordered) this.#used -= record.length;
      prior?.lease.release();
    } else {
      this.#writer.recover();
      this.#accepted = undefined;
      this.#ordered = flight.ordered.concat(this.#ordered);
      const obsolete = !!this.#pending;
      this.#pending ??= flight.snapshot;
      try {
        prior?.lease.release();
      } finally {
        if (obsolete) flight.snapshot.lease.release();
      }
    }
    return true;
  }

  // Call only after stopping the consumer. Return unapplied records to the
  // owner for cancellation or replay; teardown is not an acknowledgement.
  close() {
    this.#closed = true;
    const pending = [this.#pending, this.#active?.snapshot, this.#accepted];
    const ordered = (this.#active?.ordered ?? []).concat(this.#ordered);
    this.#pending = this.#accepted = this.#active = undefined;
    this.#ordered = [];
    this.#used = 0;
    this.#writer.recover();
    const errors: unknown[] = [];
    for (const snapshot of pending) {
      try {
        snapshot?.lease.release();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length) throw Object.assign(new AggregateError(errors, 'Snapshot release failed'), { ordered });
    return ordered;
  }
}

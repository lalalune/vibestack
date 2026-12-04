import { PGlite } from "@electric-sql/pglite";
import { Context, Effect } from "effect";
import { ORPCError } from "@orpc/server";
import * as machine from "../../gen/counter.ts";

export interface CounterMachine {
  readonly status: Effect.Effect<{ count: number }>;
  readonly dispatch: (event: machine.Event) => Effect.Effect<{ count: number }, Refused>;
  readonly receive: (raw: unknown) => Effect.Effect<{ count: number }, Refused>;
  readonly resetStorage: Effect.Effect<void>;
}

const refusedBy = (event: { type: string }) =>
  new ORPCError("BAD_REQUEST", { message: `Refused by the rules: ${event.type}` });
const malformed = () => new ORPCError("BAD_REQUEST", { message: "Malformed event" });
type Refused = ReturnType<typeof refusedBy>;

export class CounterService extends Context.Service<CounterService, CounterMachine>()(
  "counter/Machine",
) {}

export const makeCounterMachine = (db: PGlite): CounterMachine => {
  const load = (): Effect.Effect<machine.Counter> =>
    Effect.gen(function* () {
      const rows = yield* Effect.promise(() =>
        db.query<{ state: unknown }>("SELECT state FROM counter WHERE key = $1", ["counter"]),
      );
      const stored = rows.rows[0]?.state as unknown;
      return stored === undefined ? machine.initial : (machine.parseState(stored) ?? machine.initial);
    });

  const persist = (state: machine.Counter): Effect.Effect<void> =>
    Effect.promise(() =>
      db
        .query(
          "INSERT INTO counter (key, state) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET state = $2",
          ["counter", JSON.stringify(state)],
        )
        .then(() => undefined),
    );

  const self: CounterMachine = {
    status: Effect.map(load(), (state) => ({ count: state.count })),

    dispatch: (event) =>
      Effect.gen(function* () {
        const current = yield* load();
        if (!machine.enabled(current, event)) {
          return yield* Effect.fail(refusedBy(event));
        }
        const next = machine.step(current, event);
        yield* persist(next);
        return { count: next.count };
      }),

    receive: (raw) =>
      Effect.suspend(() => {
        const event = machine.parseEvent(raw);
        if (event === undefined) {
          return Effect.fail(malformed());
        }
        return self.dispatch(event);
      }),

    resetStorage: Effect.promise(() =>
      db.query("DELETE FROM counter WHERE key = $1", ["counter"]).then(() => undefined),
    ),
  };
  return self;
};
